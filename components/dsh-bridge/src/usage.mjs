// DSH stores one usage receipt per assistant response. Cached input is separate in
// its SDK, while the Codex counter for input includes cache reads and writes.
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const label=(s,max)=>typeof s==='string'&&s.length>0&&s.length<=max&&!/[\x00-\x1f\x7f]/.test(s)?s:null;
export function dshRequestMetadata(data,started,ended,route){
  const source=data?.message?.source;
  const model=label(source?.model,200)??label(route?.model,200),provider=label(source?.provider,100)??label(route?.provider,100);
  let first=null,visible=null;
  if(natural(started)&&natural(ended)&&ended>=started&&Array.isArray(data?.stream)){
    for(const frame of data.stream){
      const packed=['reasoning-chunks','text-chunks','tool-call-chunks'].includes(frame?.type);
      const type=frame?.chunk?.type;
      if(!packed&&!['text-delta','reasoning-delta','tool-call-delta'].includes(type))continue;
      const time=packed?frame.time0:frame.time;
      if(!natural(time)||time<started||time>ended)continue;
      first=first===null?time:Math.min(first,time);
      if(frame.type==='text-chunks'||type==='text-delta')visible=visible===null?time:Math.min(visible,time);
    }
  }
  const output=data?.usage?.outputTokens;
  const performance={};
  if(first!=null){
    performance.requestFirstTokenMs=first-started;
    if(ended>first&&natural(output)&&output>0)performance.requestTokensPerSecond=1000*output/(ended-first);
  }
  if(visible!=null)performance.firstTextLatencyMs=visible-started;
  return {model,provider,performance};
}
export function dshUsageCounters(usage){
  if(!natural(usage?.totalTokens))return null;
  const {cacheReadTokens:cached,cacheWriteTokens:write,outputTokens:output}=usage;
  const split=natural(usage.inputTokens)&&natural(output)&&natural(cached??0)&&natural(write??0)&&usage.totalTokens===usage.inputTokens+(cached??0)+(write??0)+output;
  return {totalTokens:usage.totalTokens,outputTokens:natural(output)?output:null,inputTokens:split?usage.totalTokens-output:null,
    cachedInputTokens:split?(cached??0):null,cacheWriteInputTokens:split?(write??0):null,reasoningOutputTokens:null};
}
export function readAgentUsage(db,id,parent,checkpoints){
  const agent=db.prepare("SELECT json_extract(data,'$.parent_thread_id') AS parent,json_extract(data,'$.model') AS model,json_extract(data,'$.provider') AS provider FROM agents WHERE id=?").get(id);
  if(!agent||!agent.parent||parent&&agent.parent!==parent)return null;
  // Bridge events are append-only. The database reader scopes checkpoints to
  // one verified database and transaction. Agent ownership is checked on every read.
  const end=checkpoints?(db.prepare('SELECT max(seq) AS seq FROM events WHERE agent=?').get(id).seq??0):Number.MAX_SAFE_INTEGER;
  const prior=checkpoints?.get(id);
  checkpoints?.delete(id);
  const state=prior&&prior.end<=end?prior:{end:0,requests:0,receipts:0,seen:new Set(),
    total:{inputTokens:0,cachedInputTokens:0,cacheWriteInputTokens:0,outputTokens:0,reasoningOutputTokens:null,totalTokens:0}};
  const {total,seen}=state;
  const rows=db.prepare("SELECT type,json_extract(data,'$.seq') AS message,json_extract(data,'$.usage') AS usage FROM events WHERE agent=? AND seq>? AND seq<=? AND type IN ('turn/start','assistant/message') ORDER BY seq").iterate(id,state.end,end);
  for(const row of rows){
    if(row.type==='turn/start'){seen.clear();continue;}
    if(row.message!=null&&seen.has(row.message))continue;
    if(row.message!=null)seen.add(row.message);
    state.requests++;
    const counts=dshUsageCounters(row.usage&&JSON.parse(row.usage));
    if(!counts)continue;
    state.receipts++;
    for(const key of Object.keys(total))total[key]=natural(total[key])&&natural(counts[key])&&natural(total[key]+counts[key])?total[key]+counts[key]:null;
  }
  state.end=end;
  if(checkpoints){
    checkpoints.set(id,state);
    if(checkpoints.size>256)checkpoints.delete(checkpoints.keys().next().value);
  }
  return {parent:agent.parent,model:agent.model,provider:agent.provider,total:state.receipts?{...total}:null,
    requests:state.requests,receipts:state.receipts,tokenPartial:state.receipts!==state.requests};
}
