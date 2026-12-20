import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {DshMainHistory,publicTurn} from './dsh-main-history.mjs';
import {dshUsageCounters,dshRequestMetadata} from './dsh-host/usage.mjs';
import {modelSelection} from './dsh-host/model-defaults.mjs';
import {SdkApprovalEvidence,reviewerMetadata} from './dsh-host/approval-channel.mjs';

const fail=(message,code='DSH_UNSUPPORTED')=>Object.assign(new Error(message),{code,status:409,outcome:'notExecuted'});
const seconds=()=>Date.now()/1000;
function blocks(input){
  return input.map(i=>{
    if(i.type==='text')return {type:'text',text:i.text};
    const image=i.type==='image'&&/^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(i.url);
    if(image)return {type:'image',mimeType:image[1],data:image[2]};
    throw fail('DSH 无法读取此附件类型。');
  });
}
function safeMessage(value){
  return String(value??'DSH 运行出错。').split(/\r?\n/)[0]
    .replace(/(Bearer\s+|(?:api[_-]?key|token|password)\s*[:=]\s*)[^\s,}]+/ig,'$1[已隐藏]')
    .replace(/\b(?:sk-|sk_|ghp_)[\w-]+/g,'[已隐藏]').slice(0,600);
}
function terminal(reason){
  if(reason?.kind==='completed')return ['completed',null];
  if(['cancelled','interrupted','aborted'].includes(reason?.kind))return ['interrupted',null];
  return ['failed',{message:safeMessage(reason?.error?.message??reason?.message??reason?.kind??'DSH 未返回完成原因。')}];
}
export function dshStartChoice(input){
  if(input.engine!==undefined&&(!['thread/start','thread/list'].includes(input.method)||!['codex','dsh'].includes(input.engine)))throw fail('主引擎参数无效。');
  if(input.dshModel!==undefined&&(input.method!=='thread/start'||input.engine!=='dsh'||!input.dshModel?.provider||!modelSelection(input.dshModel)))throw fail('请选择 DSH 提供商和模型。');
}
export class DshMain {
  constructor({root,launcher,onEvent=()=>{},onDelegate,reviewApproval}){
    Object.assign(this,{launcher,onEvent,onDelegate,reviewApproval});
    this.history=new DshMainHistory(root);this.live=new Map();this.queues=new Map();this.requests=new Map();this.replies=new Map();this.pages=new Map();
  }
  status(){return {...this.launcher.status(),...(this.history.invalid.size?{historyWarning:'部分 DSH 对话索引损坏，无法列出。'}:{})};}
  has(id){if(typeof id!=='string'||!id)return false;this.history.refresh(id,this.live);return this.history.threads.has(id)||this.history.invalid.has(id);}
  statistics(id){this.history.refresh(id,this.live);return this.history.statistics(id);}
  snapshot(){return [...this.live].map(([threadId,r])=>({threadId,engine:'dsh',activeTurnId:r.turn?.id??null,state:r.turn?'active':'idle'}));}
  async loaded(params,readNative){
    const ids=[...this.live.keys()];
    if(readNative&&!ids.length&&!params.cursor?.startsWith('dsh-loaded:'))return readNative(params);
    const limit=params.limit??50,cursor=params.cursor;
    if(cursor&&!cursor.startsWith('dsh-loaded:')){if(readNative)return readNative(params);throw fail('已加载对话的游标已失效。');}
    const start=cursor?Number(cursor.slice('dsh-loaded:'.length)):0;
    if(!Number.isSafeInteger(start)||start<0)throw fail('已加载对话的游标无效。');
    const local=ids.slice(start,start+limit);
    if(start+limit<ids.length)return {data:local,nextCursor:'dsh-loaded:'+(start+limit)};
    if(!readNative)return {data:local,nextCursor:null};
    if(local.length===limit)return {data:local,nextCursor:'dsh-loaded:'+ids.length};
    const remote=await readNative({limit:limit-local.length});
    return {...remote,data:[...local,...remote.data]};
  }
  event(method,params,id){this.onEvent({method,params:{...params,engine:'dsh'},...(id!==undefined?{id}:{})});}
  usageEvent(t,turnId,last,window){
    const modelContextWindow=Number.isSafeInteger(window)&&window>0?window:null;
    this.event('thread/tokenUsage/updated',{threadId:t.id,turnId,tokenUsage:{total:t.usage??last,last,modelContextWindow}});
  }
  context(threadId){
    this.history.refresh(threadId,this.live);
    const t=this.history.threads.get(threadId);
    if(!t)return null;
    const last=t.lastUsage??null,window=Number.isSafeInteger(t.contextWindow)&&t.contextWindow>0?t.contextWindow:null;
    if(!last&&window===null)return null;
    return {threadId:t.id,turnId:t.lastUsageTurnId??null,used:last?.totalTokens??null,window,last,total:t.usage??null,source:'dsh'};
  }
  serial(id,run){
    const pending=(this.queues.get(id)??Promise.resolve()).catch(()=>{}).then(()=>{
      if(this.closed)throw fail('DSH 主引擎正在关闭。','CLIENT_CLOSING');
      return run();
    });
    this.queues.set(id,pending);
    pending.finally(()=>{if(this.queues.get(id)===pending)this.queues.delete(id);}).catch(()=>{});
    return pending;
  }
  describe(t,turns=false){return this.history.describe(t,!!this.live.get(t.id)?.turn,turns);}
  async list(params,readNative,engine){
    const {cursor,...filters}=params;
    const localCursor=typeof cursor==='string'&&cursor.startsWith('dsh-page:');
    if(engine==='codex'){
      if(localCursor)throw fail('对话列表游标不属于当前引擎，请刷新。','CURSOR_EXPIRED');
      const page=await readNative(params);
      if(!Array.isArray(page?.data))throw fail('Codex 对话列表返回格式无效。');
      return {...page,data:page.data.map(t=>({...t,engine:'codex'}))};
    }
    if(engine==='dsh'){
      if(cursor&&!localCursor)throw fail('对话列表游标不属于当前引擎，请刷新。','CURSOR_EXPIRED');
      readNative=null;
    }
    this.history.refresh(null,this.live);
    if(params.searchTerm!=null&&typeof params.searchTerm!=='string')throw fail('对话搜索关键词无效。');
    const matches=t=>!!t.archived===!!params.archived&&(!params.searchTerm||[t.name,t.preview].filter(Boolean).join(' ').toLowerCase().includes(params.searchTerm.toLowerCase()));
    const key=params.sortKey==='created_at'?'createdAt':'updatedAt',direction=params.sortDirection==='asc'?1:-1;
    const sorted=[...this.history.threads.values()].filter(matches).sort((a,b)=>direction*(a[key]-b[key])||a.id.localeCompare(b.id));
    if(readNative&&!localCursor&&(!sorted.length||cursor))return readNative(params);
    const signature=JSON.stringify([engine??'mixed',Object.entries(filters).sort(([a],[b])=>a.localeCompare(b))]);
    const state=localCursor?this.pages.get(cursor):{signature,roots:sorted.map(t=>t.id),native:[],next:null,more:!!readNative};
    if(!state||state.signature!==signature)throw fail('对话列表游标已过期，请刷新。','CURSOR_EXPIRED');
    const roots=[...state.roots],native=[...state.native],data=[],limit=params.limit??50;
    let {next,more}=state;
    while(data.length<limit){
      while(!native.length&&more){
        if(!readNative)throw fail('Codex 已断开，请刷新对话列表。','NOT_CONNECTED');
        const page=await readNative({...filters,...(next?{cursor:next}:{})});
        if(next&&page.nextCursor===next)throw Error('Codex 对话列表游标未前进。');
        native.push(...page.data);next=page.nextCursor;more=!!next;
      }
      const root=this.history.threads.get(roots[0]);
      if(!root&&!native.length)break;
      if(root&&(!native.length||direction*(root[key]-native[0][key])<=0)){data.push(this.describe(root));roots.shift();}
      else data.push(native.shift());
    }
    let nextCursor=null;
    if(roots.length||native.length||more){
      nextCursor='dsh-page:'+randomUUID();this.pages.set(nextCursor,{signature,roots,native,next,more});
      if(this.pages.size>256)this.pages.delete(this.pages.keys().next().value);
    }
    return {data,nextCursor};
  }
  async open(t,resume){
    const existing=this.live.get(t.id);
    if(existing)return existing;
    const unlock=this.history.lease(t.id);
    let launch;
    try{
      if(resume){Object.assign(t,this.history.reload(t.id));this.history.threads.set(t.id,t);this.history.recoverTurn(t);}
      launch=await this.launcher.open(t,resume);
    }catch(error){unlock();throw error;}
    const {runtime,provider,model,effort=t.effort,engineCwd=t.cwd}=launch;
    const r={runtime,controller:null,turn:null,verified:false,unlock};
    this.live.set(t.id,r);
    runtime.on('notification',(method,p)=>{
      if(this.live.get(t.id)!==r||p?.sessionId!==t.id)return;
      try{this.notice(t,r,method,p);}catch(error){this.failedProjection(t,r,error);}
    });
    runtime.on('request',message=>{void this.request(t,r,message).catch(error=>runtime.reply(message.id,null,{code:-32603,message:safeMessage(error.message)}));});
    runtime.once('exit',()=>{
      if(this.live.get(t.id)!==r)return;
      try{this.finish(t,r,'failed',{message:'DSH 运行进程已退出。'});}catch(error){this.failedProjection(t,r,error);}
      finally{this.live.delete(t.id);r.unlock();}
    });
    try{
      await runtime.request('initialize',{cwd:engineCwd,provider,model,reasoningEffort:effort,preset:'standard',permission:t.permission,
        resume,rootThreadId:t.id,approvalRequests:true,capabilities:{userQuestions:true}});
      const identity=await runtime.request('session/prepare',{sessionId:t.id});
      if(identity?.cwd!==engineCwd||identity.permission!==t.permission||identity.preset!=='standard')throw Error('DSH 返回的工作目录、权限或预设与请求不同。');
      if(this.closed||runtime.exited)throw Error('DSH 运行进程已关闭。');
      Object.assign(t,{model,modelProvider:provider,effort});r.verified=true;return r;
    }catch(error){await this.release(t,r);throw fail(safeMessage(error.message),'DSH_START_FAILED');}
  }
  failedProjection(t,r,error){
    if(r.failed)return;
    r.failed=true;r.controller?.abort();this.dismiss(t,r);
    const turn=r.turn;r.turn=null;
    this.event('bridge/warning',{threadId:t.id,message:'DSH 历史写入或事件处理失败：'+safeMessage(error.message)});
    if(turn)this.event('turn/completed',{threadId:t.id,turn:{id:turn.id,status:'failed',items:[],error:{message:'历史记录不完整，请检查本机存储。'}}});
    void this.release(t,r).catch(e=>this.event('bridge/warning',{threadId:t.id,message:safeMessage(e.message)}));
  }
  async release(t,r){
    if(!r||this.live.get(t.id)!==r)return;
    clearTimeout(r.idleTimer);
    r.controller?.abort();this.dismiss(t,r);
    try{await r.runtime.close();}finally{if(this.live.get(t.id)===r){this.live.delete(t.id);r.unlock();}}
  }
  async start(params,selection){
    if(params.model||params.serviceTier||params.approvalsReviewer&&params.approvalsReviewer!=='user')
      throw fail('DSH 使用独立的模型和审批设置，不支持 Codex 速度或自动审批。');
    const t={id:randomUUID(),cwd:params.cwd,name:null,preview:'',createdAt:seconds(),updatedAt:seconds(),archived:false,turnIds:[],
      model:selection?.model,modelProvider:selection?.provider,effort:selection?.effort};
    t.dshTarget=await this.launcher.target?.(t.cwd);
    t.permission=params.sandbox??await this.launcher.permissionDefault?.(t.dshTarget)??'workspace-write';
    return this.serial(t.id,async()=>{
      const r=await this.open(t,false);
      try{this.history.saveThread(t);}catch(error){await this.release(t,r);throw error;}
      const thread=this.describe(t);this.event('thread/started',{threadId:t.id,thread});
      // The normal UI sends its first prompt immediately after creation.
      r.idleTimer=setTimeout(()=>void this.serial(t.id,()=>!r.turn&&this.release(t,r)).catch(e=>this.event('bridge/warning',{message:safeMessage(e.message)})),60000).unref();
      return {thread,model:t.model,modelProvider:t.modelProvider,reasoningEffort:t.effort??null};
    });
  }
  async updateReasoning(threadId,patch){
    this.history.refresh(threadId,this.live);
    const t=this.history.threads.get(threadId);
    if(!t)throw fail('找不到 DSH 对话。','THREAD_NOT_FOUND');
    return this.serial(t.id,async()=>{
      const r=this.live.get(t.id);
      if(r?.turn)throw fail('当前 DSH 回合正在运行，请结束后再切换模型或思考强度。','TURN_ACTIVE');
      if(r)await this.release(t,r);
      const unlock=this.history.lease(t.id);
      try{
        Object.assign(t,this.history.reload(t.id));
        if(Object.hasOwn(patch,'provider'))t.modelProvider=patch.provider||undefined;
        if(Object.hasOwn(patch,'model'))t.model=patch.model||undefined;
        if(Object.hasOwn(patch,'effort'))t.effort=patch.effort||undefined;
        if(!t.model)t.modelProvider=undefined;
        t.updatedAt=seconds();
        this.history.saveThread(t);
      }finally{unlock();}
      const result={scope:'dsh-main',provider:t.modelProvider??null,model:t.model??null,effort:t.effort??null};
      this.event('bridge/threadReasoningChanged',{threadId:t.id,scope:'dsh-main',patch:{provider:result.provider,model:result.model,effort:result.effort}});
      return result;
    });
  }
  async call(method,params,{userEvidence}={}){
    this.history.refresh(params.threadId,this.live);
    const t=this.history.threads.get(params.threadId);
    if(!t)throw fail(this.history.invalid.has(params.threadId)?'此 DSH 对话索引损坏，无法打开。':'找不到 DSH 对话。','THREAD_NOT_FOUND');
    if(method==='thread/read')return {thread:this.describe(t,params.includeTurns===true),model:t.model,modelProvider:t.modelProvider,reasoningEffort:t.effort??null};
    if(method==='thread/turns/list'||method==='thread/items/list')return this.history.readPage(t,method,params);
    return this.serial(t.id,async()=>{
      const r=this.live.get(t.id);
      if(method==='thread/resume')return {thread:this.describe(t,!params.excludeTurns),model:t.model,modelProvider:t.modelProvider,reasoningEffort:t.effort??null};
      if(method==='thread/unsubscribe'){if(r?.turn)return {status:'retained',activeTurnId:r.turn.id,state:'active'};await this.release(t,r);return {status:'unsubscribed'};}
      if(method==='turn/start')return this.prompt(t,params,userEvidence);
      if(method==='turn/steer'){
        if(!r?.turn||params.expectedTurnId!==r.turn.id)throw fail('DSH 当前回合已结束或已改变。','TURN_CHANGED');
        const turn=r.turn,contentBlocks=blocks(params.input);
        const priorEvidence=r.humanEvidence;
        r.humanEvidence=null;
        const ack=await r.runtime.request('session/steer',{sessionId:t.id,contentBlocks});
        if(!ack?.messageId)throw Error('DSH 未确认立即发送的消息。');
        const latest=priorEvidence&&typeof userEvidence==='string'&&userEvidence.trim()?priorEvidence+'\n\n用户补充：'+userEvidence:null;
        r.humanEvidence=latest&&latest.length<=32000?latest:null;
        this.user(t,turn,params.input,ack.messageId);return {turnId:turn.id};
      }
      if(method==='turn/interrupt'){
        if(!r?.turn||params.turnId!==r.turn.id)throw fail('DSH 当前回合已结束或已改变。','TURN_CHANGED');
        r.controller.abort();this.dismiss(t,r);
        await r.runtime.request('session/cancel',{sessionId:t.id});
        if(r.turn)this.finish(t,r,'interrupted',null);
        await this.release(t,r);return {};
      }
      if(method==='thread/name/set'){
        const active=r??await this.open(t,true);
        try{const ack=await active.runtime.request('session/rename',{sessionId:t.id,title:params.name});t.name=ack.title;t.updatedAt=seconds();this.history.saveThread(t);}
        finally{if(!active.turn)await this.release(t,active);}
        this.event('thread/name/updated',{threadId:t.id,threadName:t.name});return {};
      }
      if(method==='thread/archive'||method==='thread/unarchive'){
        if(r?.turn)throw fail('请在 DSH 回合结束后归档对话。','TURN_ACTIVE');
        const unlock=r?()=>{}:this.history.lease(t.id);
        try{
          Object.assign(t,this.history.reload(t.id));
          t.archived=method==='thread/archive';this.history.saveThread(t);this.event(t.archived?'thread/archived':'thread/unarchived',{threadId:t.id});return {};
        }finally{unlock();}
      }
      throw fail('DSH 主引擎不支持此操作。');
    });
  }
  async prompt(t,p,userEvidence){
    if(this.live.get(t.id)?.turn)throw fail('上一轮 DSH 任务仍在运行。','TURN_ACTIVE');
    if(p.cwd!==undefined&&path.resolve(p.cwd)!==path.resolve(t.cwd))throw fail('工作目录与 DSH 对话不一致。','WORKSPACE_CHANGED');
    if(p.model&&p.model!==t.model||p.serviceTier||p.effort&&p.effort!==t.effort)throw fail('此 DSH 会话使用创建时选定的模型和思考设置。');
    if(p.approvalsReviewer&&p.approvalsReviewer!=='user')throw fail('此 DSH 会话由用户处理审批。');
    const expected={readOnly:'read-only',workspaceWrite:'workspace-write',dangerFullAccess:'danger-full-access'}[p.sandboxPolicy?.type];
    if(p.sandboxPolicy&&expected!==t.permission)throw fail('发送权限与 DSH 会话权限不一致。');
    const contentBlocks=blocks(p.input),r=await this.open(t,true);
    clearTimeout(r.idleTimer);
    const turn={id:randomUUID(),status:'inProgress',startedAt:seconds(),completedAt:null,error:null,items:[],receipts:[]};
    r.turn=turn;r.draft=null;r.controller=new AbortController();r.lastSeq=null;r.reason=null;
    r.humanEvidence=typeof userEvidence==='string'&&userEvidence.trim()&&userEvidence.length<=32000?userEvidence:null;
    r.approvalEvidence=new SdkApprovalEvidence();
    try{
      this.history.saveTurn(t,turn);t.turnIds.push(turn.id);t.activeTurnId=turn.id;t.updatedAt=seconds();
      if(!t.preview)t.preview=p.input.find(i=>i.type==='text')?.text.slice(0,160)??'图片';
      this.history.saveThread(t);
      this.event('turn/started',{threadId:t.id,turn:publicTurn(turn)});this.event('thread/status/changed',{threadId:t.id,status:{type:'active',activeFlags:[]}});
      this.user(t,turn,p.input,randomUUID());
    }catch(error){this.failedProjection(t,r,error);throw fail('无法保存 DSH 输入，消息未发送。','DSH_HISTORY_WRITE_FAILED');}
    try{
      const ack=await r.runtime.request('session/prompt',{sessionId:t.id,contentBlocks});
      if(!ack?.messageId)throw Error('DSH 未确认提交的消息。');
      return {turn:publicTurn(turn)};
    }catch(error){
      this.finish(t,r,'failed',{message:safeMessage(error.message)});
      await this.release(t,r);
      throw Object.assign(new Error(safeMessage(error.message)),{outcome:'unknown',observedWorkTurnId:turn.id});
    }
  }
  item(t,turn,item,method='item/completed'){
    const index=turn.items.findIndex(i=>i.id===item.id);
    if(index<0)turn.items.push(item);else turn.items[index]=item;
    this.history.saveTurn(t,turn);
    this.event(method,{threadId:t.id,turnId:turn.id,item});
  }
  user(t,turn,input,id){this.item(t,turn,{type:'userMessage',id,content:input});}
  notice(t,r,method,p){
    const turn=r.turn;
    if(!turn)return;
    if(method==='user-question.cancelled'){
      for(const [id,entry] of this.replies)if(entry.r===r&&entry.key===p.requestId)this.respond(id,null,{code:-32800,message:'cancelled'});
      return;
    }
    if(method==='session.status'&&p.status==='idle'){
      this.finish(t,r,...terminal(r.reason));void this.serial(t.id,()=>!r.turn&&this.release(t,r)).catch(e=>this.event('bridge/warning',{threadId:t.id,message:safeMessage(e.message)}));return;
    }
    if(method==='session.text'){
      const delta=p.chunk?.text??p.chunk?.delta;
      if(typeof delta!=='string'||!delta)return;
      if(!r.draft){r.draft={type:'agentMessage',id:randomUUID(),text:''};this.item(t,turn,{...r.draft},'item/started');}
      r.draft.text+=delta;
      this.event('item/agentMessage/delta',{threadId:t.id,turnId:turn.id,itemId:r.draft.id,delta});return;
    }
    if(method!=='session.event'||!p.event)return;
    const {type,data={},seq}=p.event;
    if(Number.isSafeInteger(seq)){if(r.lastSeq!==null&&seq<=r.lastSeq)return;r.lastSeq=seq;}
    r.approvalEvidence.observe(p.event);
    if(type==='approval/decided'){
      const entry=[...this.replies.values()].find(x=>x.r===r&&x.auditId===data.id);
      const facts=entry?.sent?.outcome===data.outcome?entry.sent.metadata:{};
      (turn.approvals??=[]).push({id:data.id,outcome:data.outcome,...(entry?.toolName&&{toolName:entry.toolName}),...facts});this.history.saveTurn(t,turn);
      if(entry){
        entry.ack?.(data.outcome);
        this.clearReply(entry.id,entry);
      }
      return;
    }
    if(type==='step/start'){r.step={turn:data.turn,step:data.step,time:p.event.time};return;}
    if(type==='turn/end'){r.reason=data.reason;return;}
    if(type==='request/context'){
      const window=Number.isSafeInteger(data.contextWindow)&&data.contextWindow>0?data.contextWindow:null;
      if(window===null)delete t.contextWindow;else t.contextWindow=window;
      this.history.saveThread(t);
      if(t.lastUsage)this.usageEvent(t,t.lastUsageTurnId??turn.id,t.lastUsage,window);
      return;
    }
    if(type==='assistant/message'){
      const text=(data.message?.content??[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
      const id=r.draft?.id??data.message?.id??randomUUID();
      const tokens=dshUsageCounters(data.usage);
      const started=r.step?.turn===data.turn&&r.step?.step===data.step?r.step?.time:null;
      const timestamp=new Date(Number.isSafeInteger(p.event.time)?p.event.time:Date.now()).toISOString();
      turn.receipts.push({id:'dsh:'+t.id+':'+(seq??id),sessionSeq:seq,timestamp,tokens,
        ...dshRequestMetadata(data,started,p.event.time,{model:t.model,provider:t.modelProvider})});
      r.step=null;
      if(text||r.draft)this.item(t,turn,{type:'agentMessage',id,text:text||r.draft?.text||''});else this.history.saveTurn(t,turn);
      r.draft=null;
      if(tokens){
        t.lastUsage={...tokens};t.lastUsageTurnId=turn.id;
        const total={...tokens};if(t.usage)for(const k of Object.keys(total))total[k]=total[k]!=null&&t.usage[k]!=null?total[k]+t.usage[k]:null;
        t.usage=total;this.history.saveThread(t);
        this.usageEvent(t,turn.id,tokens,t.contextWindow);
      }
    }
    if(type==='tool/call'||type==='tool/result'){
      const id=data.callId??data.id,tool=data.name??data.toolName;
      if(!id||tool==='delegate_codex')return;
      const prior=turn.items.find(i=>i.id===id);
      const item={...prior,id,type:'mcpToolCall',server:'dsh',tool:tool??prior?.tool??'DSH',status:type==='tool/call'?'inProgress':data.isError?'failed':'completed'};
      if(type==='tool/call')item.arguments=data.arguments??data.input??{};
      else item.result={content:[{type:'text',text:JSON.stringify(data.result??data.output??data).slice(0,64000)}]};
      this.item(t,turn,item,type==='tool/call'?'item/started':'item/completed');
    }
  }
  finish(t,r,status,error){
    if(!r.turn)return;
    const turn=r.turn;
    r.controller?.abort();this.dismiss(t,r);
    if(r.draft)this.item(t,turn,r.draft);
    r.turn=null;r.draft=null;Object.assign(turn,{status,error,completedAt:seconds()});
    this.history.saveTurn(t,turn);delete t.activeTurnId;t.updatedAt=turn.completedAt;this.history.saveThread(t);
    this.event('turn/completed',{threadId:t.id,turn:publicTurn(turn,false)});
    this.event('thread/status/changed',{threadId:t.id,status:{type:'idle'}});
  }
  child(t,turn,child){
    if(!child.childId)return;
    const id='codex:'+child.childId+':'+turn.id;
    const state=child.status==='running'?'running':child.status==='completed'?'completed':['errored','failed'].includes(child.status)?'errored':child.status==='interrupted'?'shutdown':'notFound';
    this.item(t,turn,{id,type:'collabAgentToolCall',tool:'spawnAgent',senderThreadId:t.id,receiverThreadIds:[child.childId],prompt:child.task,
      status:state==='running'?'inProgress':state==='completed'?'completed':'failed',agentsStates:{[child.childId]:{status:state,message:child.message??null}}},state==='running'?'item/started':'item/completed');
  }
  async request(t,r,msg){
    const p=msg.params??{},turn=r.turn;
    if(!r.verified||this.live.get(t.id)!==r||!turn||p.sessionId!==t.id||r.controller.signal.aborted)throw Error('DSH 请求不属于当前运行的主会话。');
    if(msg.method==='codecang/delegate'){
      const result=await this.onDelegate(t.id,p,r.controller.signal,{cwd:t.cwd,permission:t.permission,
        onChild:child=>this.child(t,turn,child),ownsChild:id=>t.turnIds.some(tid=>this.history.turn(t,tid).items.some(i=>i.type==='collabAgentToolCall'&&i.senderThreadId===t.id&&i.receiverThreadIds.includes(id)))});
      r.runtime.reply(msg.id,result);return;
    }
    const id='dsh:'+randomUUID(),common={threadId:t.id,turnId:turn.id,itemId:p.callId??id,engine:'dsh'};
    let request,convert;
    if(msg.method==='approval/request'){
      const previous=r.approvalEvidence.asks.get(p.callId??p.toolName);
      const evidence=await r.approvalEvidence.read(r.runtime,t.id,t.permission,p,t.dshTarget==='native-wsl'?'linux':process.platform);
      if(r.turn!==turn||r.controller.signal.aborted||previous&&!evidence)throw Error('此 DSH 审批已结束。');
      const controller=new AbortController();
      const entry={id,r,t,sdkId:msg.id,auditId:evidence?.auditId,toolName:p.toolName,controller,
        convert:result=>({outcome:result?.decision==='accept'?'allowed-once':result?.decision==='decline'?'rejected':'cancelled'})};
      this.replies.set(id,entry);
      let warning='';
      if(evidence?.reviewAction&&this.reviewApproval&&r.humanEvidence){
        const userInstructions=r.humanEvidence;
        try{
          const result=await this.reviewApproval({engine:'dsh',dshTarget:t.dshTarget,threadId:t.id,turnId:turn.id,taskId:t.id,generationId:turn.id,requestId:id,
            tool:p.toolName,command:evidence.command,reason:p.reason??'',cwd:evidence.cwd,permission:t.permission,
            model:t.model,provider:t.modelProvider,task:r.humanEvidence,rootEvidence:r.humanEvidence,reviewAction:evidence.reviewAction,
            signal:AbortSignal.any([r.controller.signal,controller.signal])});
          if(this.replies.get(id)!==entry||r.controller.signal.aborted)return;
          if(userInstructions!==r.humanEvidence)throw Error('等待审批期间用户更新了指令。');
          if(result){
            if(!['guardian','current-model','selected-model'].includes(result.reviewer)||!['allowed-once','rejected','cancelled'].includes(result.outcome))throw Error('审核未返回有效决定。');
            await this.decide(entry,result.outcome,reviewerMetadata(result));return;
          }
        }catch(error){
          if(entry.sent){this.event('bridge/warning',{threadId:t.id,message:safeMessage(error.message)});return;}
          if(this.replies.get(id)!==entry||r.controller.signal.aborted)return;
          warning='自动审查未确认决定，需要你处理。';
        }
      }
      const reason=[p.toolName,evidence?.details,p.reason&&safeMessage(p.reason),warning].filter(Boolean).join('\n');
      request={id,method:'item/commandExecution/requestApproval',params:{...common,command:evidence?.command||p.toolName,
        reason,cwd:evidence?.cwd??t.cwd,availableDecisions:['accept','decline','cancel']}};
      this.requests.set(id,request);this.onEvent(request);return;
    }else if(msg.method==='user-question/ask'){
      if(!Array.isArray(p.questions)||!p.questions.length)throw Error('DSH 问题格式无效。');
      const questions=p.questions.map(q=>({...q,isOther:true}));
      request={id,method:'item/tool/requestUserInput',params:{...common,questions}};
      convert=result=>result?{answers:questions.map(q=>{
        const values=result.answers[q.id].answers,choices=new Set(q.options?.map(o=>o.label));
        const selected=values.filter(s=>choices.has(s)),custom=values.filter(s=>!choices.has(s)).join('\n');
        if(!q.multi_select&&!q.multiSelect&&selected.length>1)throw fail('此问题只支持单选。');
        return {id:q.id,selected,...(custom?{custom}:{})};
      })}:{cancelled:true};
    }else{r.runtime.reply(msg.id,null,{code:-32601,message:'Unsupported DSH host request'});return;}
    this.requests.set(id,request);this.replies.set(id,{r,t,convert,sdkId:msg.id,key:p.requestId});this.onEvent(request);
  }
  respond(id,result,error){
    const entry=this.replies.get(id);
    if(!entry)throw fail('此 DSH 请求已结束。','STALE_APPROVAL');
    const value=entry.convert(error?null:result);
    if(entry.controller)return this.decide(entry,value.outcome,{reviewer:'user'});
    entry.r.runtime.reply(entry.sdkId,value);this.clearReply(id,entry);
  }
  async decide(entry,outcome,metadata){
    if(entry.sent||this.replies.get(entry.id)!==entry||entry.controller.signal.aborted)throw fail('此 DSH 审批已结束。','STALE_APPROVAL');
    entry.sent={outcome,metadata};
    if(!entry.auditId){entry.r.runtime.reply(entry.sdkId,{outcome});this.clearReply(entry.id,entry);return;}
    let timer;
    const receipt=new Promise((resolve,reject)=>{
      entry.ack=resolve;
      timer=setTimeout(()=>reject(Object.assign(Error('DSH 尚未确认此审批决定。'),{outcome:'unknown',code:'DSH_APPROVAL_UNCONFIRMED'})),6500);
    });
    try{
      entry.r.runtime.reply(entry.sdkId,{outcome});
      if(await receipt!==outcome)throw fail('DSH 审批已结束或被取消。','STALE_APPROVAL');
    }finally{clearTimeout(timer);this.clearReply(entry.id,entry);}
  }
  clearReply(id,entry){
    entry.controller?.abort();this.replies.delete(id);
    if(this.requests.delete(id))this.event('serverRequest/resolved',{threadId:entry.t.id,requestId:id});
  }
  dismiss(t,r){
    for(const [id,entry] of this.replies)if(entry.r===r){
      if(!entry.sent)r.runtime.reply(entry.sdkId,entry.convert(null));
      entry.ack?.('cancelled');this.clearReply(id,entry);
    }
  }
  async close(){
    this.closed=true;
    for(const r of this.live.values())r.controller?.abort();
    await Promise.allSettled(this.queues.values());
    await Promise.all([...this.live].map(async([id,r])=>{
      const t=this.history.threads.get(id);
      if(!t)return;
      if(r.turn){this.dismiss(t,r);try{await r.runtime.request('session/cancel',{sessionId:id},5000);}finally{this.finish(t,r,'interrupted',null);await this.release(t,r);}}
      else await this.release(t,r);
    }));
  }
}
