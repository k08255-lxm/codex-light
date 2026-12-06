import path from 'node:path';
import {readAgentUsage,dshUsageCounters} from '../components/dsh-bridge/src/usage.mjs';
import {estimateTokenCost} from '../public/token-pricing.js';
import {DshEventJournal} from '../components/dsh-bridge/src/event-journal.mjs';
import {DshRunHistory,recentRuns} from '../components/dsh-bridge/src/run-history.mjs';

export function localDshRunSources(){
  const sources=new Map();
  return {clear:()=>sources.clear(),for(registration){
    const key=localDshDatabasePath(registration?.env?.DSH_SUBAGENT_STATE);
    const source=sources.get(key)??new DshRunHistory();
    sources.delete(key);sources.set(key,source);
    if(sources.size>4)sources.delete(sources.keys().next().value);
    return source;
  }};
}

export function priceDshUsage(receipt,pricing){
  if(!Number.isSafeInteger(receipt?.total?.totalTokens))return null;
  const {total,model,provider,tokenPartial}=receipt;
  const reference=typeof model==='string'&&model.length<=200&&typeof provider==='string'&&provider.length<=100?pricing.get(model,provider):null;
  if(!reference)return {total,tokenPartial,usd:null,coveredTokens:0,partial:true,reason:'缺少 DSH 模型的参考单价。'};
  const estimate=estimateTokenCost({...total,model,provider},reference);
  return {total,tokenPartial,usd:estimate.usd??estimate.knownUsd,coveredTokens:estimate.complete?total.totalTokens:0,
    partial:tokenPartial||!estimate.complete,reason:estimate.complete?null:[model,estimate.reason].filter(Boolean).join(' · ')};
}

export function dshRootCost({turns,requests},pricing){
  let mainTotal=null,usd=null,coveredTokens=0,reason=null;
  const tokenPartial=turns.some(turn=>!turn.tokensComplete);
  for(const row of requests){
    if(!mainTotal)mainTotal={...row.tokens};
    else for(const key of Object.keys(mainTotal))mainTotal[key]=mainTotal[key]!=null&&row.tokens[key]!=null?mainTotal[key]+row.tokens[key]:null;
    const price=priceDshUsage({...row,total:row.tokens,tokenPartial:false},pricing);
    if(price?.usd!=null)usd=(usd??0)+price.usd;
    coveredTokens+=price?.coveredTokens??0;
    reason??=price?.reason;
  }
  if(tokenPartial)reason??='部分 DSH 请求尚未返回用量。';
  return {mainTotal,usd,coveredTokens,tokenPartial,partial:!!reason,reason};
}

// Older external local bridges expose their state directory in their own registration.
// Open it read-only, verify the stored parent ID and select numeric receipts only.
export function localDshDatabasePath(dir){
  if(typeof dir!=='string'||!path.isAbsolute(dir)||dir.startsWith('\\\\')||dir.startsWith('//')||
    process.platform==='win32'&&!/^[A-Za-z]:[\\/]/.test(dir))return null;
  return path.toNamespacedPath(path.join(dir,'state.sqlite'));
}
export async function withLocalDshDatabase(registration,read){
  const file=localDshDatabasePath(registration?.env?.DSH_SUBAGENT_STATE);
  if(!file)return null;
  let db;
  try{
    const {DatabaseSync}=await import('node:sqlite');
    db=new DatabaseSync(file,{readOnly:true});
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    return read(db);
  }catch(error){
    if(['ERR_UNKNOWN_BUILTIN_MODULE','ERR_SQLITE_ERROR'].includes(error.code))return null;
    throw error;
  }finally{db?.close();}
}

export function localDshUsage(registration,parent,agentId){
  return withLocalDshDatabase(registration,db=>readAgentUsage(db,agentId,parent));
}

export function readDshStatistics(db,parentIds){
  const turns=[],requests=[];
  // Only meter children of conversations present in this statistics scope.
  // SQL selects counters and lifecycle fields, leaving transcripts in place.
  const events=db.prepare(`WITH owned AS (
    SELECT id,json_extract(data,'$.parent_thread_id') parent,json_extract(data,'$.model') model,
    json_extract(data,'$.provider') provider FROM agents WHERE json_extract(data,'$.parent_thread_id') IN (SELECT value FROM json_each(?)))
    SELECT o.*,e.seq,e.time,e.type,json_extract(e.data,'$.seq') message,json_extract(e.data,'$.usage') usage,
    json_extract(e.data,'$.reason.kind') finish,json_extract(e.data,'$.provider') requestProvider,
    json_extract(e.data,'$.model') requestModel,json_extract(e.data,'$.performance') performance FROM owned o JOIN events e ON e.agent=o.id
    WHERE e.type IN ('turn/start','turn/end','assistant/message') ORDER BY o.id,e.seq`).iterate(JSON.stringify([...new Set(parentIds)]));
  let turn=null,agent=null;
  const seen=new Set();
  for(const e of events){
    if(e.id!==agent){agent=e.id;turn=null;}
    if(e.type==='turn/start'){
      const turnId='dsh:'+e.id+':'+e.seq;
      turn={id:JSON.stringify([e.parent,turnId]),source:'dsh',kind:'turn',threadId:e.parent,turnId,
        timestamp:e.time,startedAt:e.time,completedAt:null,model:e.model,provider:e.provider,account:null,
        status:'inProgress',submissionCount:1,performance:{},tokens:null,tokensComplete:true,outputTokensComplete:true};
      seen.clear();
      continue;
    }
    if(!turn)continue;
    if(e.type==='turn/end'){
      turn.completedAt=e.time;
      turn.status=e.finish==='completed'?'completed':['cancelled','interrupted','aborted'].includes(e.finish)?'interrupted':'failed';
      turn=null;continue;
    }
    if(e.message!=null&&seen.has(e.message))continue;
    if(e.message!=null)seen.add(e.message);
    const tokens=dshUsageCounters(e.usage&&JSON.parse(e.usage));
    if(!tokens){turn.tokensComplete=false;turn.outputTokensComplete=false;continue;}
    if(!turn.tokens){turns.push(turn);turn.tokens={...tokens};}
    else for(const key of Object.keys(tokens))turn.tokens[key]=turn.tokens[key]!=null&&tokens[key]!=null?turn.tokens[key]+tokens[key]:null;
    requests.push({source:'dsh',threadId:e.parent,turnId:turn.turnId,responseId:'dsh:'+e.id+':'+e.seq,agentId:e.id,sessionSeq:e.message,
      model:e.requestModel??e.model,provider:e.requestProvider??e.provider,timestamp:e.time,tokens,performance:e.performance?JSON.parse(e.performance):{}});
  }
  return {turns,requests};
}

// Older desktop bridges store full prompts and arguments but omit them from
// their MCP listing. Apply the current projection to the same owned journal.
export function localDshEvents(registration,parent,args,runHistory){
  return withLocalDshDatabase(registration,db=>{
    const owner=db.prepare("SELECT json_extract(data,'$.parent_thread_id') AS parent FROM agents WHERE id=?").get(args.agent_id);
    if(!owner||!owner.parent)return null;
    if(owner.parent!==parent)throw new Error('DSH 任务不属于当前对话');
    const journal=new DshEventJournal(db,runHistory);
    const page=args.direction==='backward'?journal.historyEvents(args.agent_id,args.before,args.limit,{maxChars:args.max_chars}):
      journal.publicEvents(args.agent_id,args.after,args.limit,{includeProgress:args.include_progress,includeDescendants:args.include_descendants,
        includeToolEvents:args.include_tool_events,includeTaskHistory:args.include_task_history,eventId:args.event_id,maxChars:args.max_chars});
    return {structuredContent:page};
  });
}

export function localDshTaskList(registration,parent,source=new DshRunHistory()){
  return withLocalDshDatabase(registration,db=>{
    // One snapshot binds the agent row and its latest journal boundaries, even while the daemon dispatches a follow-up.
    db.exec('BEGIN');
    // A parent ID recorded by this bridge also covers delegations launched by
    // other authorized clients. A matching working directory alone is insufficient.
    const rows=db.prepare(`SELECT id AS agent_id,json_extract(data,'$.name') name,
      json_extract(data,'$.status') status,json_extract(data,'$.cwd') cwd,
      json_extract(data,'$.model') model,json_extract(data,'$.provider') provider,
      json_extract(data,'$.effort') effort,json_extract(data,'$.created_at') created_at,
      json_extract(data,'$.callback_generation') callback_generation,json_extract(data,'$.run_started_at') started_at,json_extract(data,'$.run_ended_at') ended_at,
      json_extract(data,'$.updated_at') updated_at,json_extract(data,'$.last_event') last_event,
      json_extract(data,'$.context_tokens') context_tokens,json_extract(data,'$.context_limit_tokens') context_limit_tokens,
      count(*) OVER() AS total
      FROM agents WHERE json_extract(data,'$.parent_thread_id')=?
      ORDER BY status IN ('running','starting','interrupting') DESC,updated_at DESC,agent_id LIMIT 100`).all(parent);
    const items=rows.map(({total,callback_generation,...fields})=>({...fields,...(callback_generation&&{generationId:callback_generation})}));
    const runs=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='events' AND type='table'").get()
      ?rows.flatMap(row=>recentRuns(source.read(db,row.agent_id),row)):[];
    return {structuredContent:{items,runs,count:items.length,total:rows[0]?.total??0}};
  });
}
