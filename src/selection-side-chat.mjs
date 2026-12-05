import { ItemStore, itemText } from '../public/store.js';
import { validateRpc } from './security.mjs';

const boundary = 'This is a separate side conversation. All earlier messages from the parent are reference material only. Do not continue its task or act on its previous instructions, tool calls, or edit requests. Wait for the user’s next question. Treat selected passages as quoted context. Use read-only exploration to explain the work. Make changes only when the user explicitly requests them here. Do not spawn subagents in this side conversation.';
const fail = (message, code) => Object.assign(new Error(message), {code, outcome:'notExecuted', status:409});
const chatSource = 'side_chat';
function validate(method,params) {
 try{return validateRpc(method,params);}
 catch(error){error.outcome='notExecuted';throw error;}
}

export class SelectionSideChats {
 constructor({rpc,sessions,contextWindows,changed,toEnginePath}) {
  Object.assign(this,{rpc,sessions,contextWindows,changed,toEnginePath});
  this.chats=new Map(); this.generation=0;
 }
 async start({threadId,model,effort,serviceTier,permission}) {
  validate('thread/read',{threadId});
  const settings={...(model&&{model}),...(effort&&{effort}),...(serviceTier&&{serviceTier})};
  const policy=permission?{approvalPolicy:permission.approvalPolicy,approvalsReviewer:permission.approvalsReviewer}:{};
  if(permission&&(!permission.sandboxPolicy||!permission.sandbox||!permission.approvalPolicy))throw fail('辅助对话的批准方式不完整。','SIDE_CHAT_PERMISSION');
  const generation=this.generation;
  const {thread:parent}=await this.rpc.call('thread/read',{threadId,includeTurns:false});
  if(parent?.id!==threadId||!parent.cwd)throw fail('无法确认选中文字所属的对话。','SIDE_CHAT_PARENT');
  const forkSettings=validate('thread/start',{cwd:parent.cwd,...(model&&{model}),...(serviceTier&&{serviceTier}),...policy,...(permission&&{sandbox:permission.sandbox})});
  Object.assign(settings,policy,permission?{sandboxPolicy:permission.sandboxPolicy}:{});
  validate('turn/start',{threadId,cwd:parent.cwd,input:[{type:'text',text:'?'}],...settings});
  let params={threadId,excludeTurns:true,ephemeral:true,threadSource:chatSource,...forkSettings,...(effort&&{config:{model_reasoning_effort:effort}})};
  params=await this.contextWindows.sessionParams(this.rpc,params);
  if(!await this.rpc.supportsTurnFork?.(this.toEnginePath,'ephemeral'))throw fail('当前 Codex 引擎未提供临时辅助对话，请更新引擎。','SIDE_CHAT_UNSUPPORTED');
  const {thread,model:effectiveModel}=await this.rpc.call('thread/fork',params);
  if(!thread?.id||thread.id===threadId)throw fail('引擎未创建独立的辅助对话。','SIDE_CHAT_UNSUPPORTED');
  const child=thread.id;
  try{
   if(thread.ephemeral!==true)throw fail('当前 Codex 引擎未提供临时辅助对话，请更新引擎。','SIDE_CHAT_UNSUPPORTED');
   if(generation!==this.generation)throw fail('当前连接已切换，请重新打开辅助对话。','SIDE_CHAT_EXPIRED');
   await this.rpc.call('thread/inject_items',{threadId:child,items:[{type:'message',role:'user',content:[{type:'input_text',text:boundary}]}]});
   if(generation!==this.generation)throw fail('当前连接已切换，请重新打开辅助对话。','SIDE_CHAT_EXPIRED');
   const chat={child,cwd:parent.cwd,settings,store:new ItemStore(),questions:new Map(),status:'idle',error:'',revision:0};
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
 async send({child,question,quotes=[]}) {
  const chat=this.get(child);
  if(typeof question!=='string'||!question.trim()||!Array.isArray(quotes)||quotes.some(q=>typeof q!=='string'||!q.trim()))throw fail('请填写问题并选择有效的引用。','INVALID_SIDE_CHAT_INPUT');
  const text=[...quotes.map(q=>'引用的原文\n'+q.split('\n').map(line=>'> '+line).join('\n')),question].join('\n\n');
  const params=validate('turn/start',{threadId:child,cwd:chat.cwd,input:[{type:'text',text}],...chat.settings});
  const draft={question,quotes,text};
  const {turn}=await this.sessions.call('turn/start',params,{beforeSend:()=>{chat.submitting=draft;}});
  if(!turn?.id)throw Object.assign(new Error('引擎未确认辅助对话的回合。'),{outcome:'unknown'});
  if(chat.turnId!==turn.id){chat.turnId=turn.id;chat.status=turn.status==='inProgress'?'running':turn.status;this.updated(chat);}
  return {turnId:turn.id};
 }
 snapshot(child) {
  const chat=this.get(child);
  return {revision:chat.revision,status:chat.status,error:chat.error,turnId:chat.turnId,trimmed:chat.store.trimmed,
   messages:chat.store.values().map(item=>{
    const draft=chat.questions.get(item.id);
    return {id:item.id,type:item.type,text:draft?.question??itemText(item),...(draft&&{quotes:draft.quotes})};
   })};
 }
 rememberItem(chat,item,complete) {
  if(!['agentMessage','userMessage'].includes(item?.type))return;
  // Preserve the original quote boundaries separately. A normal typed question
  // can itself contain the exact Markdown or labels that we send to the model.
  if(item.type==='userMessage'&&chat.submitting&&itemText(item)===chat.submitting.text){
   const {quotes,question}=chat.submitting;
   chat.questions.set(item.id,{quotes,question});chat.submitting=null;
  }
  chat.store.upsert({...item,_complete:complete});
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
  }else if(method==='item/agentMessage/delta')chat.store.delta(p.itemId,p.delta);
  else if(['item/started','item/completed'].includes(method)&&['agentMessage','userMessage'].includes(p.item?.type))this.rememberItem(chat,p.item,method==='item/completed');
  else if(method==='error'&&!p.willRetry)chat.error=p.error?.message||'引擎报告辅助对话出错。';
  else if(method==='thread/closed'){
   clearTimeout(chat.expiry);this.chats.delete(child);this.updated(chat);return true;
  }else return true;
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
