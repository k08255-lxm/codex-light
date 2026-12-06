// DSH stores one usage receipt per assistant response. Cached input is separate in
// its SDK, while the Codex counter for input includes cache reads and writes.
export function readAgentUsage(db,id,parent){
  const agent=db.prepare("SELECT json_extract(data,'$.parent_thread_id') AS parent,json_extract(data,'$.model') AS model,json_extract(data,'$.provider') AS provider FROM agents WHERE id=?").get(id);
  if(!agent||!agent.parent||parent&&agent.parent!==parent)return null;
  const rows=db.prepare("SELECT seq,type,json_extract(data,'$.seq') AS message,json_extract(data,'$.usage') AS usage FROM events WHERE agent=? AND type IN ('turn/start','assistant/message') ORDER BY seq").all(id);
  const total={inputTokens:0,cachedInputTokens:0,cacheWriteInputTokens:0,outputTokens:0,reasoningOutputTokens:null,totalTokens:0};
  const natural=n=>Number.isSafeInteger(n)&&n>=0;
  let requests=0,receipts=0;
  const seen=new Set();
  for(const row of rows){
    if(row.type==='turn/start'){seen.clear();continue;}
    if(row.message!=null&&seen.has(row.message))continue;
    if(row.message!=null)seen.add(row.message);
    requests++;
    const usage=row.usage&&JSON.parse(row.usage);
    if(!natural(usage?.totalTokens))continue;
    receipts++;
    const cached=usage.cacheReadTokens,write=usage.cacheWriteTokens,output=usage.outputTokens;
    const counts={totalTokens:usage.totalTokens,outputTokens:output};
    if(natural(usage.inputTokens)&&natural(output)&&usage.totalTokens===usage.inputTokens+(cached??0)+(write??0)+output){
      counts.inputTokens=usage.totalTokens-output;counts.cachedInputTokens=cached??0;counts.cacheWriteInputTokens=write??0;
    }
    for(const key of Object.keys(total))total[key]=natural(total[key])&&natural(counts[key])&&natural(total[key]+counts[key])?total[key]+counts[key]:null;
  }
  return {parent:agent.parent,model:agent.model,provider:agent.provider,total:receipts?total:null,requests,receipts,tokenPartial:receipts!==requests};
}
