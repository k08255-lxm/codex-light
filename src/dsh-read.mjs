import {DshTaskStore,isDshItem,dshToolResultAgentId,dshToolResultParentThreadId,dshResultError,dshFilterListResult,dshSafeStatusResult,dshListSnapshot,dshStatusSnapshot} from '../public/dsh.js';
import {isAbsoluteWorkingDirectory} from './security.mjs';
import {DshReaderSession} from './dsh-reader-session.mjs';
import {DshChangeReader} from './dsh-changes.mjs';
import {readDshToolDetail} from './dsh-tool-detail.mjs';
import {runPayload,usableRuns,historyRuns} from './dsh-run-snapshot.mjs';
import {dshUsageReceipt,dshPendingParentMessage} from '../public/dsh.js';

const READ_TOOLS={status:'dsh_status',events:'dsh_events',history:'dsh_events',changes:'dsh_events',toolDetail:'dsh_events'};
const MAX_PENDING=16;
const MAX_ID=200;
const MAX_CWD=4096;
const STALE='DSH 查询已失效，请重新加载';
const plainObject=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
function strictKeys(input,allowed){
 if(!plainObject(input))throw new Error('DSH 查询参数无效');
 for(const key of Object.keys(input))if(!allowed.includes(key))throw new Error(`不支持参数 ${key}`);
}
function boundedString(value,max=MAX_ID){
 return typeof value==='string'&&value.length>0&&value.length<=max&&value.trim().length>0&&!/[\x00-\x1f\x7f]/.test(value);
}
function requireId(value,label){
 if(!boundedString(value))throw new Error(`${label}无效`);
 return value;
}
function validateCursor(value){
 if(typeof value==='number'){
  if(!Number.isSafeInteger(value)||value<0)throw new Error('分页游标须为非负安全整数或 digits:digits:digits');
  return value;
 }
 if(typeof value==='string'&&value.length<=100&&/^\d+:\d+:\d+$/.test(value))return value;
 throw new Error('分页游标须为非负安全整数或 digits:digits:digits');
}
/** Bound to task IDs observed in this Codex thread. This is provenance against accidental
 * cross-thread mixups, not a sandbox or proof of the external tool server's honesty. */
export class DshReadService {
 constructor(rpc,{localEvents,localList,localChanges}={}){this.rpc=rpc;this.localEvents=localEvents;this.localList=localList;this.localChanges=localChanges;this.reader=new DshReaderSession(rpc);this.changes=new DshChangeReader();this.threads=new Map();this.bindings=new Map();this.observed=new Map();this.provenance=new Map();this.pending=new Map();this.generation=0;this.sequence=0;}
 get releaseError(){return this.reader.releaseError?.message||null;}
 async probeConnection(cwd){
  const reply=await this.reader.call(cwd,'dsh_list',{cwd,limit:1,max_chars:256});
  return !dshResultError(reply) && dshListSnapshot(reply).available;
 }
 isReaderThread(id){return this.reader.isReaderThread(id);}
 async historyCwd(parent){
  const generation=this.generation;
  let cwd=this.bindings.get(parent);
  if(!cwd){
   const {thread}=await this.rpc.call('thread/read',{threadId:parent,includeTurns:false});
   if(thread?.id!==parent||!boundedString(thread.cwd,MAX_CWD)||!isAbsoluteWorkingDirectory(thread.cwd))return null;
   cwd=thread.cwd;
  }
  if(generation!==this.generation)throw new Error(STALE);
  return cwd;
 }
 async usage(parent,agentId){
  const cwd=await this.historyCwd(parent);
  if(!cwd)return null;
  const result=await this.reader.call(cwd,'dsh_status',{agent_id:agentId,include_usage:true});
  const receipt=dshUsageReceipt(result);
  return !dshResultError(result)&&dshToolResultAgentId(result)===agentId&&receipt?.parent===parent?receipt:null;
 }
 async pendingParentMessage({threadId,taskId,generationId,messageId}){
  const cwd=await this.historyCwd(threadId);if(!cwd)return false;
  const reply=await this.reader.call(cwd,'dsh_status',{agent_id:taskId,legacy:true});
  if(dshResultError(reply))throw new Error('无法核实子代理待回复消息');
  const pending=dshPendingParentMessage(reply);
  return dshToolResultAgentId(reply)===taskId&&dshToolResultParentThreadId(reply)===threadId&&
    pending?.id===messageId&&pending.generation===generationId;
 }
 async historicalOwner(parent,agentId){
  const generation=this.generation,cwd=await this.historyCwd(parent);
  if(!cwd)return null;
  const cached=this.provenance.get(agentId);
  if(cached?.cwd===cwd&&cached.parent)return cached.parent;
  const reply=await this.reader.call(cwd,'dsh_status',{agent_id:agentId,legacy:true});
  if(generation!==this.generation)throw new Error(STALE);
  if(dshResultError(reply)||dshToolResultAgentId(reply)!==agentId)return null;
  return dshToolResultParentThreadId(reply);
 }
 _store(threadId){
  let store=this.threads.get(threadId);
  if(!store){store=new DshTaskStore(100);store.reset(threadId);this.threads.set(threadId,store);}
  return store;
 }
 _observed(threadId){
  let ids=this.observed.get(threadId);
  if(!ids){ids=new Set();this.observed.set(threadId,ids);}
  return ids;
 }
 _observeId(threadId,agentId){
  if(!boundedString(agentId))return;
  const ids=this._observed(threadId);ids.add(agentId);
  while(ids.size>500)ids.delete(ids.values().next().value);
 }
 _touch(threadId){
  const store=this.threads.get(threadId);
  if(store){this.threads.delete(threadId);this.threads.set(threadId,store);}
  const ids=this.observed.get(threadId);
  if(ids){this.observed.delete(threadId);this.observed.set(threadId,ids);}
  const cwd=this.bindings.get(threadId);
  if(cwd!==undefined){this.bindings.delete(threadId);this.bindings.set(threadId,cwd);}
  // Last visited 100 threads only; older tasks can be re-bound by reading history.
  while(this.threads.size>100){
   const oldest=this.threads.keys().next().value;
   this.threads.delete(oldest);this.bindings.delete(oldest);this.observed.delete(oldest);
  }
 }
 bindThread(thread){
  if(!plainObject(thread))return false;
  const {id,cwd}=thread;
  if(!boundedString(id)||typeof cwd!=='string'||cwd.length>MAX_CWD||/[\x00-\x1f\x7f]/.test(cwd)||!isAbsoluteWorkingDirectory(cwd))return false;
  // The same thread id must not retain tasks observed under a different working directory.
  if(this.bindings.has(id)&&this.bindings.get(id)!==cwd){this.threads.get(id)?.reset(id);this.observed.delete(id);}
  this._store(id);this.bindings.set(id,cwd);this._touch(id);
  return true;
 }
 observe(threadId,item,{older=false}={}){
  if(!boundedString(threadId)||!isDshItem(item))return;
  // Only a direct tool call naming an agent (or legacy parent_thread_id) is provenance.
  // A cwd listing is discovery metadata and must never expand this thread's ownership set.
  if(item.tool!=='dsh_list'){
   let input=item.arguments;
   if(typeof input==='string'){try{input=JSON.parse(input);}catch{input=null;}}
   const args=plainObject(input)?input:{};
   const fromArgs=typeof args.agent_id==='string'?args.agent_id:'';
   const returned=dshToolResultAgentId(item.result);
   const parent=dshToolResultParentThreadId(item.result);
   const usable=returned&&returned!=='conflict'?returned:'';
   if(!parent||parent===threadId){
    if(!(fromArgs&&usable&&fromArgs!==usable))this._observeId(threadId,fromArgs||usable);
   }
  }
  this._store(threadId).ingest(threadId,item,{older});this._touch(threadId);
 }
 _connected(){if(this.rpc?.connected===false)throw new Error('Codex 尚未连接');}
 _settle(threadId,generation,tool,argumentsValue,result,{expectedAgentId=null}={}){
  if(generation!==this.generation)throw new Error(STALE);
  const store=this.threads.get(threadId);
  if(!store)throw new Error(STALE);
  const toolError=dshResultError(result);if(toolError)throw new Error(toolError);
  const parentThreadId=dshToolResultParentThreadId(result);
  if(parentThreadId&&parentThreadId!==threadId)throw new Error('DSH 返回了其他父对话，已丢弃');
  const returnedAgentId=dshToolResultAgentId(result);
  if(expectedAgentId&&returnedAgentId&&returnedAgentId!==expectedAgentId)throw new Error('DSH 返回了其他任务，已丢弃');
  if(tool==='dsh_list')store.ingestLiveList(threadId,dshListSnapshot(result),{cwd:this.bindings.get(threadId)});
  else store.ingest(threadId,{id:`dsh-bridge:${++this.sequence}`,type:'mcpToolCall',server:'dsh_subagent',tool,arguments:argumentsValue,status:'completed',result});
  if(expectedAgentId)this._observeId(threadId,expectedAgentId);
 }
 async monitor(input){
  strictKeys(input,['threadId']);
  const threadId=requireId(input.threadId,'对话标识');
  const cwd=this.bindings.get(threadId);
  if(!cwd)throw new Error('此对话尚未绑定真实工作目录');
  this._connected();
  const generation=this.generation;
  const key=JSON.stringify(['monitor',threadId]);
  if(this.pending.has(key))return this.pending.get(key);
  if(this.pending.size>=MAX_PENDING)throw new Error('同时查询过多，请等待已有查询结束');
  const argumentsValue={cwd,legacy:false,limit:50,max_chars:16000};
  let local=false;
  const request=this.localList?this.localList(threadId).then(result=>{
   if(result){local=true;return result;}
   return this.reader.call(cwd,'dsh_list',argumentsValue);
  }):this.reader.call(cwd,'dsh_list',argumentsValue);
  let operation;
  operation=Promise.resolve(request).then(async result=>{
   if(generation!==this.generation||this.bindings.get(threadId)!==cwd)throw new Error(STALE);
   const toolError=dshResultError(result);if(toolError)throw new Error(toolError);
   const listing=dshListSnapshot(result);
   if(!listing.available)throw new Error('DSH 列表返回格式无法识别');
   const envelope=runPayload(result),enriched=[],runs=[];
   const rawRows=new Map((Array.isArray(envelope.items)?envelope.items:[]).map(row=>[row?.agent_id,row]));
   let runsWarning=null;
   for(const row of listing.items){
    if(generation!==this.generation||this.bindings.get(threadId)!==cwd)throw new Error(STALE);
    if(local){this._observeId(threadId,row.agent_id);enriched.push(row);continue;}
    let proof=this.provenance.get(row.agent_id);
    // Compact listings omit parent_thread_id. Resolve it once per task/update instead
    // of depending on whether its old spawn message happens to be loaded in the UI.
    if(!proof||proof.cwd!==cwd||!row.updated_at||proof.updatedAt!==row.updated_at||proof.listStatus!==row.status||
       (rawRows.get(row.agent_id)?.generationId&&proof.generationId!==rawRows.get(row.agent_id).generationId)||proof.runsRetryAt&&Date.now()>=proof.runsRetryAt){
     const newProjection=!!rawRows.get(row.agent_id)?.generationId;
     const statusResult=await this.reader.call(cwd,'dsh_status',{agent_id:row.agent_id,legacy:true,...(newProjection&&{run_parent_thread_id:threadId})});
     if(generation!==this.generation||this.bindings.get(threadId)!==cwd)throw new Error(STALE);
     const statusError=dshResultError(statusResult);if(statusError)throw new Error(statusError);
     const returned=dshToolResultAgentId(statusResult);
     if(returned&&returned!==row.agent_id)throw new Error('DSH 返回了其他任务，已丢弃');
     const raw=runPayload(statusResult),parent=dshToolResultParentThreadId(statusResult);
     const generationId=raw.generationId??raw.callback_generation;
     let known=Array.isArray(raw.runs)?usableRuns(raw.runs,new Set([row.agent_id])):proof&&proof.parent===parent?proof.runs:undefined;
     let runsRetryAt=0;
     if(parent===threadId&&!Array.isArray(raw.runs)&&(generationId||raw.created_at)&&
        (!known||proof?.runsRetryAt||proof?.generationId!==generationId||proof?.status.status!==raw.status||!generationId&&proof?.updatedAt!==row.updated_at)){
      try{
       const page=await this.reader.call(cwd,'dsh_events',{agent_id:row.agent_id,direction:'backward',limit:80,max_chars:48000});
       if(dshResultError(page))throw Error('Unsupported run history');
       const older=historyRuns(page,row.agent_id);
       known=usableRuns([...(known??[]),...older],new Set([row.agent_id])).slice(-16);
      }catch{runsWarning='部分旧桥未能返回任务轮次历史。';runsRetryAt=Date.now()+5000;}
     }
     proof={cwd,parent,updatedAt:row.updated_at,listStatus:row.status,status:dshStatusSnapshot(statusResult),generationId,runs:known??[],runsRetryAt};
     this.provenance.set(row.agent_id,proof);
     while(this.provenance.size>500)this.provenance.delete(this.provenance.keys().next().value);
    }
    if(proof.parent===threadId)this._observeId(threadId,row.agent_id);
    if(proof.parent&&proof.parent!==threadId)continue;
    if(this._observed(threadId).has(row.agent_id)){enriched.push({...row,...(proof.status.available?proof.status:{})});runs.push(...proof.runs);}
   }
   const filtered=dshFilterListResult({structuredContent:{...listing,items:enriched}},this._observed(threadId));
   if(!filtered)throw new Error('DSH 列表返回格式无法识别');
   this._settle(threadId,generation,'dsh_list',argumentsValue,filtered);
   return {threadId,cwd,tool:'dsh_list',result:filtered,runs:usableRuns(local?envelope.runs:runs,new Set(enriched.map(row=>row.agent_id))),...(runsWarning&&{runsWarning}),checkedAt:new Date().toISOString()};
  }).finally(()=>{if(this.pending.get(key)===operation)this.pending.delete(key);});
  this.pending.set(key,operation);return operation;
 }
 async read(input,{verifyCurrentTask=false}={}){
  strictKeys(input,input?.kind==='toolDetail'?['threadId','agentId','kind','eventId','resultIds']:['threadId','agentId','kind','after','before','taskHistory']);
  const threadId=requireId(input.threadId,'对话标识');
  const agentId=requireId(input.agentId,'任务标识');
  const kind=input.kind;
  const tool=typeof kind==='string'&&Object.hasOwn(READ_TOOLS,kind)?READ_TOOLS[kind]:null;
  if(!tool)throw new Error('仅允许读取 DSH 状态或事件');
  if(kind==='toolDetail'&&(!Number.isSafeInteger(input.eventId)||input.eventId<=0||!Array.isArray(input.resultIds)||input.resultIds.length>8||input.resultIds.some(id=>!Number.isSafeInteger(id)||id<=input.eventId)))throw new Error('工具详情事件标识无效');
  const hasAfter=input.after!==undefined;
  if(hasAfter&&kind!=='events')throw new Error('仅事件读取支持分页游标');
  const after=hasAfter?validateCursor(input.after):undefined;
  const before=input.before;
  if(before!==undefined&&(kind!=='history'||!Number.isSafeInteger(before)||before<=0))throw new Error('历史游标须为正整数');
  if(input.taskHistory!==undefined&&(kind!=='events'||input.taskHistory!==true))throw new Error('仅正向事件读取支持任务轮次');
  this._connected();
  if(!this.observed.get(threadId)?.has(agentId))throw new Error('此对话尚未观察到该 DSH 任务，请先加载对应任务历史');
  const bindingCwd=this.bindings.get(threadId);
  if(!bindingCwd)throw new Error('此对话尚未绑定真实工作目录');
  const generation=this.generation;
  const argumentsValue=kind==='status'
   ?{agent_id:agentId,legacy:true}
   :kind==='history'?{agent_id:agentId,direction:'backward',limit:80,max_chars:48000,...(before!==undefined?{before}:{})}
   :{agent_id:agentId,include_progress:true,include_tool_events:true,include_descendants:true,limit:100,max_chars:12000,...(hasAfter?{after}:{}),...(input.taskHistory?{include_task_history:true}:{})};
  const key=JSON.stringify(['read',threadId,agentId,kind,after??null,before??null,!!input.taskHistory,input.eventId,input.resultIds]);
  if(this.pending.has(key))return this.pending.get(key);
  if(this.pending.size>=MAX_PENDING)throw new Error('同时查询过多，请等待已有查询结束');
  const cachedProof=this.provenance.get(agentId),proof=cachedProof?.cwd===bindingCwd?cachedProof:null;
  const taskAtRead=verifyCurrentTask?this.threads.get(threadId)?.tasks.get(agentId):null;
  let local;
  const readEvents=async args=>{
    local??=this.localEvents?.(threadId);
    const read=await local;
    return (await read?.(args))??this.reader.call(bindingCwd,'dsh_events',args);
  };
  const request=kind==='toolDetail'?readDshToolDetail(async(id,cursor)=>{
    if(generation!==this.generation||this.bindings.get(threadId)!==bindingCwd)throw new Error(STALE);
    const reply=await readEvents({agent_id:agentId,event_id:id,include_descendants:true,include_tool_events:true,max_chars:65536,...(cursor?{after:cursor}:{})});
    const parent=dshToolResultParentThreadId(reply),returned=dshToolResultAgentId(reply);
    if(parent&&parent!==threadId||returned&&returned!==agentId)throw new Error('DSH 工具详情不属于当前任务');
    return reply;
  },input.eventId,input.resultIds):kind==='changes'?(async()=>{
    const key=JSON.stringify([threadId,agentId,bindingCwd]);
    if(this.localChanges){
      const pull=await this.localChanges(threadId,agentId,bindingCwd);
      const local=pull&&await this.changes.readLocal(key,pull);
      if(local)return local;
    }
    return this.changes.read(key,agentId,(name,args)=>{
     if(generation!==this.generation||this.bindings.get(threadId)!==bindingCwd)throw new Error(STALE);
     return readEvents(args);
    },{status:proof?.status?.status,updatedAt:proof?.updatedAt,cwd:bindingCwd});
   })()
   :kind==='status'||kind==='events'&&!input.taskHistory?this.reader.call(bindingCwd,tool,argumentsValue):readEvents(argumentsValue);
  let operation;
  operation=Promise.resolve(request).then(result=>{
   if(generation!==this.generation||this.bindings.get(threadId)!==bindingCwd)throw new Error(STALE);
   if(!this.observed.get(threadId)?.has(agentId))throw new Error(STALE);
   if(kind==='status'){
    // A live dispatch/termination can land during the read. Its successor owns the current state.
    if(verifyCurrentTask&&taskAtRead!==this.threads.get(threadId)?.tasks.get(agentId))throw new Error(STALE);
    const toolError=dshResultError(result);if(toolError)throw new Error(toolError);
    const parentThreadId=dshToolResultParentThreadId(result);
    if(parentThreadId&&parentThreadId!==threadId)throw new Error('DSH 返回了其他父对话，已丢弃');
    const safe=dshSafeStatusResult(result);
    if(!safe)throw new Error('DSH 状态返回格式无法识别');
    result=safe;
   }
   if(kind==='history'){
    const toolError=dshResultError(result);if(toolError)throw new Error(toolError);
    const parent=dshToolResultParentThreadId(result),returned=dshToolResultAgentId(result);
    if(parent&&parent!==threadId||returned&&returned!==agentId)throw new Error('DSH 返回了其他对话或任务的历史，已丢弃');
   }else if(kind!=='changes'&&kind!=='toolDetail')this._settle(threadId,generation,tool,argumentsValue,result,{expectedAgentId:agentId});
   return {threadId,agentId,tool,result,...(kind==='history'&&{runs:historyRuns(result,agentId)}),checkedAt:new Date().toISOString()};
  }).finally(()=>{if(this.pending.get(key)===operation)this.pending.delete(key);});
  this.pending.set(key,operation);return operation;
 }
 clear(){this.generation++;this.threads.clear();this.bindings.clear();this.observed.clear();this.provenance.clear();this.changes.clear();this.pending.clear();return this.reader.clear();}
 close(){this.generation++;this.threads.clear();this.bindings.clear();this.observed.clear();this.provenance.clear();this.changes.clear();this.pending.clear();return this.reader.close();}
}
