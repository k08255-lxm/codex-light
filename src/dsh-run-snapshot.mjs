const text=(v,n)=>typeof v==='string'&&v.trim()?v.slice(0,n):null;
const id=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x1f\x7f]/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const time=v=>typeof v==='string'&&v.length<=64&&Number.isFinite(Date.parse(v));
export function runPayload(result){
  if(result?.structuredContent)return result.structuredContent;
  for(const c of result?.content??[])if(c?.type==='text'&&typeof c.text==='string'&&c.text.length<=256*1024){
    try{const row=JSON.parse(c.text);if(row&&typeof row==='object'&&!Array.isArray(row))return row;}catch{continue;}
  }
  return result??{};
}
export function usableRuns(rows,allowed){
  if(!Array.isArray(rows))return [];
  const result=new Map();
  for(const r of rows.slice(0,1600)){
    if(!r||!allowed.has(r.agentId)||!id(r.runId)||!positive(r.taskTurn)||!id(r.status))continue;
    const run={agentId:r.agentId,runId:r.runId,taskTurn:r.taskTurn,status:r.status};
    if(id(r.generationId))run.generationId=r.generationId;
    for(const k of ['startEventId','endEventId'])if(positive(r[k]))run[k]=r[k];
    for(const k of ['startedAt','endedAt'])if(time(r[k]))run[k]=r[k];
    for(const [k,n] of [['task',240],['answer',320]])if(text(r[k],n))run[k]=text(r[k],n);
    result.set(JSON.stringify([run.agentId,run.runId]),run);
  }
  return [...result.values()].sort((a,b)=>a.agentId===b.agentId?a.taskTurn-b.taskTurn:(Date.parse(a.startedAt)||0)-(Date.parse(b.startedAt)||0)||a.agentId.localeCompare(b.agentId));
}
// Older remote journals already projected taskTurn but had no run summary.
// Only include observed boundaries; a timestamp on a list row is not an end.
export function historyRuns(result,agentId){
  const p=runPayload(result),allowed=new Set([agentId]);
  if(p.agent_id&&p.agent_id!==agentId)return [];
  if(Array.isArray(p.runs))return usableRuns(p.runs,allowed);
  if(p.direction!=='backward'||!Array.isArray(p.events))return [];
  const runs=new Map(),events=[...(p.context_events??[]),...p.events].filter(e=>positive(e?.taskTurn)&&positive(e.seq??e.event_id)).sort((a,b)=>(a.seq??a.event_id)-(b.seq??b.event_id));
  for(const e of events){
    const n=e.taskTurn,seq=e.seq??e.event_id,row=runs.get(n)??{agentId,runId:'turn:'+n,taskTurn:n,status:'unknown'};
    if(e.type==='task/start'){row.startEventId=seq;if(time(e.time))row.startedAt=e.time;row.status='running';}
    else if(e.type==='user/message'&&row.startEventId&&!row.task)row.task=text(e.text,240);
    else if(e.type==='task/end'||e.type==='assistant/final'){
      row.endEventId=seq;if(time(e.time))row.endedAt=e.time;
      row.status=e.taskStatus??(e.type==='assistant/final'?'completed':'unknown');if(e.type==='assistant/final')row.answer=text(e.text,320);
    }
    runs.set(n,row);
  }
  return usableRuns([...runs.values()].filter(r=>r.startEventId||r.endEventId),allowed);
}
