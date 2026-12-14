import { ItemStore, itemText } from '../public/store.js';
import { validateRpc } from './security.mjs';

const boundary = 'This is a separate side conversation. All earlier messages from the parent are reference material only. Do not continue its task or act on its previous instructions, tool calls, or edit requests. Wait for the user’s next question. Treat selected passages as quoted context. Use read-only exploration to explain the work. Make changes only when the user explicitly requests them here. Do not spawn subagents in this side conversation.';
const fail = (message, code) => Object.assign(new Error(message), {code, outcome:'notExecuted', status:409});
const chatSource = 'side_chat';
function validate(method,params,options) {
 try{return validateRpc(method,params,options);}
 catch(error){error.outcome='notExecuted';throw error;}
}
function turnSettings({model,effort,serviceTier,permission}){
 if(permission&&(!permission.sandboxPolicy||!permission.sandbox||!permission.approvalPolicy))throw fail('辅助对话的批准方式不完整。','SIDE_CHAT_PERMISSION');
 return {...(model&&{model}),...(effort&&{effort}),...(serviceTier&&{serviceTier}),
  ...(permission&&{approvalPolicy:permission.approvalPolicy,approvalsReviewer:permission.approvalsReviewer,sandboxPolicy:permission.sandboxPolicy})};
}

export class SelectionSideChats {
 constructor({rpc,sessions,contextWindows,changed,toEnginePath}) {
  Object.assign(this,{rpc,sessions,contextWindows,changed,toEnginePath});
  this.chats=new Map(); this.generation=0;
 }
 async start({threadId,cwd,model,effort,serviceTier,permission}) {
  const standalone=threadId===null;
  if(!standalone)validate('thread/read',{threadId});
  const settings=turnSettings({model,effort,serviceTier,permission});
  const policy=permission?{approvalPolicy:permission.approvalPolicy,approvalsReviewer:permission.approvalsReviewer}:{};
  const generation=this.generation;
  const {thread:parent}=standalone?{thread:{id:null,cwd}}:await this.rpc.call('thread/read',{threadId,includeTurns:false});
  if(parent?.id!==threadId||!parent.cwd)throw fail('无法确认选中文字所属的对话。','SIDE_CHAT_PARENT');
  const forkSettings=validate('thread/start',{cwd:parent.cwd,...(model&&{model}),...(serviceTier&&{serviceTier}),...policy,...(permission&&{sandbox:permission.sandbox})});
  validate('turn/start',{threadId:threadId??'side-chat',cwd:parent.cwd,input:[{type:'text',text:'?'}],...settings});
  let params={...(!standalone&&{threadId,excludeTurns:true}),ephemeral:true,threadSource:chatSource,...forkSettings,...(effort&&{config:{model_reasoning_effort:effort}})};
  params=await this.contextWindows.sessionParams(this.rpc,params);
  if(!standalone&&!await this.rpc.supportsTurnFork?.(this.toEnginePath,'ephemeral'))throw fail('当前 Codex 引擎未提供临时辅助对话，请更新引擎。','SIDE_CHAT_UNSUPPORTED');
  const {thread,model:effectiveModel}=await this.rpc.call(standalone?'thread/start':'thread/fork',params);
  if(!thread?.id||thread.id===threadId)throw fail('引擎未创建独立的辅助对话。','SIDE_CHAT_UNSUPPORTED');
  const child=thread.id;
  try{
   if(thread.ephemeral!==true)throw fail('当前 Codex 引擎未提供临时辅助对话，请更新引擎。','SIDE_CHAT_UNSUPPORTED');
   if(generation!==this.generation)throw fail('当前连接已切换，请重新打开辅助对话。','SIDE_CHAT_EXPIRED');
   if(!standalone)await this.rpc.call('thread/inject_items',{threadId:child,items:[{type:'message',role:'user',content:[{type:'input_text',text:boundary}]}]});
   if(generation!==this.generation)throw fail('当前连接已切换，请重新打开辅助对话。','SIDE_CHAT_EXPIRED');
   const chat={child,cwd:parent.cwd,settings,store:new ItemStore(),turns:new Map(),questions:new Map(),status:'idle',error:'',revision:0};
   this.chats.set(child,chat);
   Object.assign(this.sessions.entry(child),{loaded:true,keepSideChat:true,model:effectiveModel||model,contextWindow:params.config?.model_context_window});
   this.touch(chat);
   return {child};
  }catch(error){
   await this.rpc.call('thread/unsubscribe',{threadId:child});
   throw error;
  }
 }
 get(child) {
  const chat=this.chats.get(child);
  if(!chat)throw fail('这次临时辅助对话已结束。可用原选区重新提问。','SIDE_CHAT_EXPIRED');
  this.touch(chat);
  return chat;
 }
 touch(chat) {
  clearTimeout(chat.expiry);
  // A browser may be closed without delivering its final HTTP request. Release idle
  // ephemeral subscriptions even then. An in-flight answer keeps its subscription.
  chat.expiry=setTimeout(()=>{
   if(chat.status==='running'||this.sessions.queues.has(chat.child)){this.touch(chat);return;}
   this.release(chat.child).catch(()=>this.touch(chat));
  },60*60*1000);
  chat.expiry.unref?.();
 }
 async send({child,question,quotes=[],...options},{inputs=[],descriptions=[]}={}) {
  const chat=this.get(child);
  if(typeof question!=='string'||(!question.trim()&&!inputs.length)||!Array.isArray(quotes)||quotes.some(q=>typeof q!=='string'||!q.trim()))throw fail('请输入问题或添加附件，并选择有效的引用。','INVALID_SIDE_CHAT_INPUT');
  const text=[...quotes.map(q=>'引用的原文\n'+q.split('\n').map(line=>'> '+line).join('\n')),question].filter(Boolean).join('\n\n');
  const settings={...chat.settings,...turnSettings(options)};
  for(const key of ['model','effort','serviceTier']){
   if(options[key]===null)delete settings[key];
  }
  if(options.permission===null&&chat.settings.sandboxPolicy)throw fail('请重新读取默认批准策略后发送。','SIDE_CHAT_PERMISSION');
  const params=validate('turn/start',{threadId:child,cwd:chat.cwd,input:[{type:'text',text}],...settings},{hasAttachments:inputs.length>0});
  if(inputs.length)params.input=[...params.input.filter(item=>item.text.trim()),...inputs];
  const draft={question,quotes,text:itemText({type:'userMessage',content:params.input}),attachments:descriptions};
  const {turn}=await this.sessions.call('turn/start',params,{beforeSend:()=>{chat.submitting=draft;}});
  if(!turn?.id)throw Object.assign(new Error('引擎未确认辅助对话的回合。'),{outcome:'unknown'});
  chat.settings=settings;
  if(chat.turnId!==turn.id){chat.turnId=turn.id;chat.status=turn.status==='inProgress'?'running':turn.status;this.updated(chat);}
  return {turnId:turn.id};
 }
 snapshot(child) {
  const chat=this.get(child);
  return {revision:chat.revision,status:chat.status,error:chat.error,turnId:chat.turnId,trimmed:chat.store.trimmed,
   turns:[...chat.turns.values()],items:chat.store.values().map(item=>{
    const draft=chat.questions.get(item.id);
    if(item.type==='userMessage')return {id:item.id,type:item.type,_turnId:item._turnId,_complete:true,
      content:[{type:'text',text:draft?.question??itemText(item)}],_quotes:draft?.quotes,_localFiles:draft?.attachments};
    return item;
   }),
   messages:chat.store.values().filter(item=>['agentMessage','userMessage'].includes(item.type)).map(item=>{
    const draft=chat.questions.get(item.id);
    return {id:item.id,type:item.type,text:draft?.question??itemText(item),...(draft&&{quotes:draft.quotes}),...(draft?.attachments.length&&{attachments:draft.attachments})};
   })};
 }
 rememberItem(chat,item,complete,turnId=chat.turnId) {
  if(!item?.id||!['agentMessage','userMessage','reasoning','commandExecution','fileChange','webSearch','plan','contextCompaction','mcpToolCall','dynamicToolCall'].includes(item.type))return;
  // Preserve the original quote boundaries separately. A normal typed question
  // can itself contain the exact Markdown or labels that we send to the model.
  if(item.type==='userMessage'&&chat.submitting&&itemText(item)===chat.submitting.text){
   const {quotes,question,attachments}=chat.submitting;
   chat.questions.set(item.id,{quotes,question,attachments});chat.submitting=null;
  }
  const display=chat.questions.get(item.id);
  const previous=chat.store.items.get(item.id);
  chat.store.upsert({...item,...(display&&{content:[{type:'text',text:display.question}]}),
   ...(!item.summary?.length&&previous?.summary?.length&&{summary:previous.summary}),
   _turnId:turnId||previous?._turnId,_complete:complete});
  for(const id of chat.questions.keys())if(!chat.store.items.has(id))chat.questions.delete(id);
 }
 updated(chat) {chat.revision++;this.changed(chat.child,chat.revision);}
 observe(message) {
  const p=message.params||{}, child=p.threadId||p.thread?.id, chat=this.chats.get(child);
  // thread/started can precede the fork RPC response. Do not index a side thread
  // as a main chat or let another internal ephemeral consumer claim it.
  if(!chat)return p.thread?.ephemeral===true&&p.thread?.threadSource===chatSource;
  if(message.id!==undefined||message.method==='serverRequest/resolved')return false;
  const {method}=message;
  if(method==='turn/started'){chat.turnId=p.turn.id;chat.status='running';chat.error='';}
  else if(method==='turn/completed'||method==='turn/interrupted'){
   chat.turnId=p.turn?.id||p.turnId;chat.status=p.turn?.status||'interrupted';chat.error=p.turn?.error?.message||chat.error;
   for(const item of p.turn?.items||[])this.rememberItem(chat,item,true);
  }else if(method==='item/agentMessage/delta'){
   chat.store.delta(p.itemId,p.delta);
   const item=chat.store.items.get(p.itemId);if(item&&!item._turnId)item._turnId=p.turnId||chat.turnId;
  }else if(method==='item/reasoning/summaryTextDelta'){
   const item=chat.store.items.get(p.itemId),summary=[...(item?.summary||[])];
   const index=Number.isInteger(p.summaryIndex)&&p.summaryIndex>=0&&p.summaryIndex<64?p.summaryIndex:0;
   summary[index]=((summary[index]||'')+p.delta).slice(0,16000);
   this.rememberItem(chat,{id:p.itemId,type:'reasoning',summary},false,p.turnId);
  }else if(['item/started','item/completed'].includes(method)){
   this.rememberItem(chat,{...p.item,...(Number.isFinite(p.startedAtMs)&&{_startedAtMs:p.startedAtMs}),
    ...(Number.isFinite(p.completedAtMs)&&{_completedAtMs:p.completedAtMs})},method==='item/completed',p.turnId);
  }
  else if(method==='error'&&!p.willRetry)chat.error=p.error?.message||'引擎报告辅助对话出错。';
  else if(method==='thread/closed'){
   clearTimeout(chat.expiry);this.chats.delete(child);this.updated(chat);return true;
  }else return true;
  if(method.startsWith('turn/')&&chat.turnId){
   const {startedAt,completedAt,durationMs,error}=p.turn||{};
   chat.turns.set(chat.turnId,{id:chat.turnId,status:chat.status==='running'?'inProgress':chat.status,startedAt,completedAt,durationMs,error});
   if(chat.turns.size>100)chat.turns.delete(chat.turns.keys().next().value);
  }
  this.updated(chat);return true;
 }
 async release(child) {
  const chat=this.chats.get(child);
  if(!chat)return;
  const entry=this.sessions.entries.get(child);
  if(entry)entry.keepSideChat=false;
  const result=await this.sessions.call('thread/unsubscribe',{threadId:child});
  if(result?.status==='retained')return;
  clearTimeout(chat.expiry);this.chats.delete(child);
 }
 reset(){
  this.generation++;
  for(const chat of this.chats.values()){
   clearTimeout(chat.expiry);
   if(this.rpc.connected)this.release(chat.child).catch(()=>{});
  }
  this.chats.clear();
 }
}
