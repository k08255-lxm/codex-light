// Original, pure parser. Reads no files, makes no requests, performs no price estimation.
import {recordedTier,requestReceipt,meteredParts} from './request-usage.mjs';
const fields = {inputTokens:'input_tokens',cachedInputTokens:'cached_input_tokens',cacheWriteInputTokens:'cache_write_input_tokens',outputTokens:'output_tokens',reasoningOutputTokens:'reasoning_output_tokens',totalTokens:'total_tokens'};
const number = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const string = s => typeof s === 'string' && s.length > 0 && s.length <= 300 ? s : null;
const counters = obj => Object.fromEntries(Object.entries(fields).map(([key, wire]) => [key, number(obj?.[wire])]));
const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s) ? s.toLowerCase() : null;
const MAX_RECORDS = 100000;
export const MAX_RECOVERY_LOG_BYTES=64*1024*1024;
export function replyTiming(event,threadId,seen){
  if(event?.type!=='item_completed'||event.thread_id!==threadId||event.item?.type!=='AgentMessage')return null;
  const turnId=string(event.turn_id),item=string(event.item.id),count=number(event.content_token_count);
  const start=number(event.started_at_ms),end=number(event.completed_at_ms),key=JSON.stringify([turnId,item]);
  if(!turnId||!item||count===null||start===null||end===null||end<=start||seen.has(key))return null;
  seen.add(key);
  return {turnId,decodeTokens:count,decodeMs:end-start};
}
// Decode a bounded native log one line at a time, so conversation text and
// attachments from earlier lines are not retained while extracting counters.
function* byteLines(bytes){
  for(let start=0;start<bytes.length;){
    const end=bytes.indexOf(10,start);
    yield {text:bytes.toString('utf8',start,end<0?bytes.length:end),last:end<0};
    if(end<0)break;
    start=end+1;
  }
}
/** sourceId identifies the supplied source, never a rate-limit bucket. No filesystem access. */
export function parseLocalCodexUsage(input, {sourceId} = {}) {
  const parser=createLocalUsageParser({sourceId});
  parser.append(input);
  return parser.result();
}
export function createLocalUsageParser({sourceId}={}){
  if (!string(sourceId)) throw new TypeError('A bounded sourceId is required');
  const diagnostics = [], counts = new Map();
  const recordIssue=(counts,diagnostics,code,record)=>{counts.set(code,(counts.get(code)??0)+1);if(diagnostics.length<100)diagnostics.push({code,record});};
  const diagnose=(code,record)=>recordIssue(counts,diagnostics,code,record);
  let declaredVersion = null;
  const usageCounters=value=>{
    const result=counters(value);
    if(declaredVersion==='0.157.1'&&value&&typeof value==='object'&&!Array.isArray(value)&&!Object.hasOwn(value,'cache_write_input_tokens'))result.cacheWriteInputTokens=0;
    return result;
  };
  let threadId = null, model = null, provider = null, turnId = null, baseline = null, snapshot = null, blocked = false, identityBlocked = false, metadataSeen = false;
  let ownSubagent=false,subagentRootTime=null,awaitingOwnerSettings=false,settingsModel=null;
  let childFile=false,guardianParent=null,accountScoped=false,invalidReceipt=false,pendingResponse=null;
  let firstResponseRecord=Infinity;
  const compactedResponses=new Set();
  const scopedReceipts=new Map();
  let settingsTier=null,turnTier=null,inFlightTier;
  const turns=new Map(),coverageStarts=new Set(),coverageGaps=new Set(),timedReplies=new Set();
  const instant=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
  const turn=id=>{if(!string(id))return null;let row=turns.get(id);if(!row){row={turnId:id,model:null,provider,startedAt:null,completedAt:null,status:'unknown'};turns.set(id,row);}return row;};
  let firstTimestamp = null, lastTimestamp = null, tokenEvents = 0, duplicateEvents = 0;
  const increments = [], requests=[], seen = new Set();
  let i=-1;
  function append(input){
  const binary=Buffer.isBuffer(input);
  if (typeof input !== 'string' && !Array.isArray(input)&&!binary) throw new TypeError('Expected JSONL or records array');
  if (binary&&input.length>MAX_RECOVERY_LOG_BYTES)throw new RangeError('Input exceeds recovery byte limit');
  if (typeof input === 'string' && input.length > 32 * 1024 * 1024) throw new RangeError('Input exceeds 32 Mi characters');
  const raw = binary?byteLines(input):typeof input === 'string' ? input.split('\n') : input;
  if(i>=MAX_RECORDS)return;
  let localIndex=-1;
  for (let row of raw) {
    localIndex++;
    if(++i>=MAX_RECORDS){diagnose('record-limit',MAX_RECORDS);blocked=true;break;}
    if (binary||typeof input === 'string') {
      const last=binary?row.last:localIndex===raw.length-1;
      if(binary){row=row.text;if(i===0&&row.charCodeAt(0)===0xfeff)row=row.slice(1);}
      if (!row.trim()) continue;
      try { row = JSON.parse(row); } catch { diagnose(last ? 'incomplete-tail' : 'invalid-json',i+1); blocked = true; continue; }
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) { diagnose('invalid-record',i+1); blocked = true; continue; }
    const payload = row.payload;
    // Newer engines record the model response and its exact owning thread.
    // Parent records copied into a child rollout retain the original owner.
    if(row.type==='compacted' && string(payload?.compaction_response_id))compactedResponses.add(payload.compaction_response_id);
    if(row.type==='token_usage_record'){
      pendingResponse=null;
      if(!payload || !threadId)continue;
      if(payload?.thread_id!==threadId || payload?.usage?.total_tokens===0)continue;
      const response=string(payload.response_id),ownerTurn=string(payload.turn_id);
      const receipt=requestReceipt({threadId,turnId:ownerTurn,responseId:response,endTokens:number(payload.thread_token_usage?.total_tokens),timestamp:row.timestamp,
        tokens:usageCounters(payload.usage),model:string(payload.model)||turns.get(ownerTurn)?.model||null,provider,
        ...(guardianParent && guardianParent===payload.session_id && {rootThreadId:guardianParent,rootTurnId:uuid(payload.root_turn_id)}),
        serviceTier:recordedTier(payload,payload.usage)??(ownerTurn===turnId?inFlightTier??turnTier:null)});
      if(!response||!ownerTurn||!receipt){invalidReceipt=true;continue;}
      if(scopedReceipts.has(response)){
        const prior=scopedReceipts.get(response);
        if(!prior||prior.turnId!==ownerTurn||prior.endTokens!==receipt.endTokens||JSON.stringify(prior.tokens)!==JSON.stringify(receipt.tokens)){
          scopedReceipts.set(response,null);invalidReceipt=true;
        }
      }else {scopedReceipts.set(response,receipt);firstResponseRecord=Math.min(firstResponseRecord,i+1);}
      pendingResponse=scopedReceipts.get(response);
      continue;
    }
    // Forks can embed a complete parent transcript (even its session_meta). Only
    // the explicit settings marker naming the new child starts its own event stream.
    if(awaitingOwnerSettings){
      if(row.type!=='event_msg'||payload?.type!=='thread_settings_applied'||payload.thread_id!==threadId)continue;
      awaitingOwnerSettings=false;
    }
    if (row.type === 'session_meta') {
      const id = uuid(payload?.id);
      if(!metadataSeen){
        childFile=Boolean(uuid(payload?.parent_thread_id)||uuid(payload?.source?.subagent?.thread_spawn?.parent_thread_id));
        accountScoped=payload?.account_scoped===true && !!string(payload.creator_account_id);
        if(payload?.source?.subagent?.other==='guardian')guardianParent=uuid(payload.parent_thread_id);
      }
      if (metadataSeen) { diagnose('repeated-session-meta',i+1); blocked = true; identityBlocked = true; }
      metadataSeen = true;declaredVersion = string(payload?.cli_version);
      provider=typeof payload?.model_provider==='string'&&/^[a-zA-Z0-9_.-]{1,100}$/.test(payload.model_provider)?payload.model_provider:null;
      if (!id) { diagnose('invalid-thread-id',i+1); blocked = true; identityBlocked = true; }
      else if (threadId && threadId !== id) { diagnose('mixed-thread-input',i+1); blocked = true; identityBlocked = true; }
      else threadId = id;
      if (payload?.parent_thread_id != null || payload?.forked_from_id != null || payload?.source?.subagent?.thread_spawn?.parent_thread_id != null) {
        subagentRootTime=instant(payload?.timestamp)||instant(row.timestamp);
        ownSubagent=!!uuid(payload?.parent_thread_id)&&payload.parent_thread_id===payload?.source?.subagent?.thread_spawn?.parent_thread_id&&payload?.forked_from_id==null&&payload?.history_base==null&&!!subagentRootTime;
        if(!ownSubagent&&id&&uuid(payload.parent_thread_id)&&payload.parent_thread_id===payload.forked_from_id&&payload.parent_thread_id===payload.source?.subagent?.thread_spawn?.parent_thread_id&&!payload.history_base&&subagentRootTime){
          ownSubagent=true;awaitingOwnerSettings=true;
        }else if(!ownSubagent){diagnose('parent-baseline-unresolved',i+1);blocked=true;}
      }
      // Pagination is a storage format, not evidence that adjacent observed cumulative counters are invalid.
      if (payload?.history_mode === 'paginated') diagnose('paginated-storage',i+1);
      if (payload?.history_base != null) { diagnose('continuation-baseline-unresolved',i+1); blocked = true; }
      const sourceName = typeof payload?.source === 'string' ? payload.source : '';
      if (/workbuddy|deepseek|(^|[^a-z])(?:wb|dsh)(?:[^a-z]|$)/i.test(sourceName)) { diagnose('excluded-non-codex-source',i+1); blocked = true; }
      // No metadata model or source-name guessing. Only documented turn context sets model.
      continue;
    }
    if (counts.has('excluded-non-codex-source')) continue;
    if (row.type === 'turn_context') {
      model = string(payload?.model) ?? string(payload?.info?.model);
      if(payload?.turn_id!==undefined && payload.turn_id!==turnId){turnId=string(payload.turn_id);turnTier=settingsTier;inFlightTier=undefined;}
      const tier=recordedTier(payload,payload?.info);if(tier!==undefined)turnTier=tier;
      const t=turn(turnId);if(t)t.model=model;continue;
    }
    if(row.type==='response_item' && turnId && (payload?.type==='reasoning' || (payload?.type==='message' && payload.role==='assistant'))){
      if(inFlightTier===undefined)inFlightTier=turnTier;
      continue;
    }
    if (row.type !== 'event_msg') continue; // Chat/tool payloads deliberately never retained.
    if(payload?.type==='item_completed'){
      const sample=replyTiming(payload,threadId,timedReplies);
      if(sample){
        const speed=turn(sample.turnId).speed??={decodeMs:0,decodeTokens:0};
        speed.decodeMs+=sample.decodeMs;speed.decodeTokens+=sample.decodeTokens;
      }
      continue;
    }
    if (payload?.type === 'thread_settings_applied') {
      if(payload.thread_id&&payload.thread_id!==threadId)continue;
      model=string(payload.thread_settings?.model);
      if(payload.thread_id===threadId)settingsModel=model;
      const tier=recordedTier(payload.thread_settings);
      settingsTier=tier??null;if(turnId)turnTier=settingsTier;
      const route=payload.thread_settings?.model_provider_id;
      if(typeof route==='string'&&/^[a-zA-Z0-9_.-]{1,100}$/.test(route))provider=route;
      continue;
    }
    if(['task_started','turn_started'].includes(payload?.type)){
      const next=string(payload.turn_id);turnTier=recordedTier(payload)??(next===turnId?turnTier:settingsTier);
      turnId=next;inFlightTier=undefined;
      const t=turn(turnId);if(t){t.model??=settingsModel;t.startedAt=instant(row.timestamp);t.status='inProgress';if(baseline&&Object.values(baseline).every(n=>n!==null))coverageStarts.add(turnId);}continue;
    }
    if(['task_complete','turn_complete','turn_aborted'].includes(payload?.type)){
      const t=turn(string(payload.turn_id)||turnId);if(t){t.completedAt=instant(row.timestamp);t.status=payload.type==='turn_aborted'?'interrupted':payload.error?'failed':'completed';}turnId=null;turnTier=null;inFlightTier=undefined;continue;
    }
    if (payload?.type === 'token_usage_record') { diagnose('usage-record-not-supported',i+1);if(turnId)coverageGaps.add(turnId);if(ownSubagent)blocked=true; continue; }
    if (payload?.type !== 'token_count') continue;
    tokenEvents++;
    if (!threadId) { diagnose('token-before-metadata',i+1); blocked = true; }
    const total = payload.info?.total_token_usage;
    // Empty native usage notifications can precede the first request. A later
    // identical last/cumulative pair still proves that request began at zero.
    if(payload.info==null&&!seen.size&&!baseline)continue;
    if (!total || typeof total !== 'object' || Array.isArray(total)) { diagnose('missing-cumulative-total',i+1);if(turnId)coverageGaps.add(turnId); baseline = null; continue; }
    const current = usageCounters(total), timestamp = string(row.timestamp);
    const limits=payload.rate_limits;
    const subscriptionPlan=accountScoped && limits?.limit_id==='codex' &&
      [limits.primary,limits.secondary].some(window=>number(window?.window_minutes)>0 && Number.isFinite(window.used_percent)) &&
      typeof limits.plan_type==='string' && /^[a-z][a-z0-9_]{0,63}$/.test(limits.plan_type) && limits.plan_type!=='unknown'
      ?limits.plan_type:null;
    // The live counter omits compaction, so its endpoint can differ from the
    // response ledger for every subsequent request. Pair only the matching
    // adjacent notification, using its own turn and all reported counters.
    if(pendingResponse && pendingResponse.turnId===turnId && current.totalTokens!==null &&
        JSON.stringify(pendingResponse.tokens)===JSON.stringify(usageCounters(payload.info?.last_token_usage))){
      pendingResponse.liveEndTokens=current.totalTokens;
      // Only the owning account-scoped response paired to its Codex quota
      // notification supplies subscription evidence for a native provider alias.
      if(subscriptionPlan && pendingResponse.model==='codex-auto-review')pendingResponse.codexPlan=subscriptionPlan;
    }
    pendingResponse=null;
    if(declaredVersion==='0.157.1'&&!Object.hasOwn(total,'cache_write_input_tokens'))diagnose('declared-version-cache-write-default',i+1);
    if (firstTimestamp === null) firstTimestamp = timestamp;
    lastTimestamp = timestamp;
    if(ownSubagent&&JSON.stringify(current)!==JSON.stringify(baseline)){const last=usageCounters(payload.info?.last_token_usage);const expected=baseline?Object.fromEntries(Object.keys(fields).map(key=>[key,current[key]===null||baseline[key]===null?null:current[key]-baseline[key]])):current;const t=turns.get(turnId);
      if(!t?.startedAt||Date.parse(t.startedAt)<Date.parse(subagentRootTime)||!instant(timestamp)||Date.parse(timestamp)<=Date.parse(subagentRootTime)||Object.keys(fields).some(key=>expected[key]===null||last[key]!==expected[key])){diagnose('parent-baseline-unresolved',i+1);blocked=true;}
    }
    snapshot = current;
    // rate_limits.limit_id does not reset session cumulative counters or form a new bill.
    const signature = JSON.stringify(current);
    if (baseline && signature === JSON.stringify(baseline)) { duplicateEvents++; continue; }
    if (seen.has(signature)) { diagnose('replayed-snapshot',i+1); blocked = true; baseline = current; continue; }
    seen.add(signature);
    if (current.totalTokens === null) { diagnose('unknown-cumulative-total',i+1);if(turnId)coverageGaps.add(turnId); baseline = null; continue; }
    const explicitTier=recordedTier(payload.info?.last_token_usage,payload.info,payload);
    const serviceTier=explicitTier!==undefined?explicitTier:inFlightTier!==undefined?inFlightTier:turnTier;
    inFlightTier=undefined;
    let confirmed=null;
    if(!blocked){
      const receipt=requestReceipt({threadId,turnId,endTokens:current.totalTokens,timestamp,
        tokens:usageCounters(payload.info?.last_token_usage),model:turns.get(turnId)?.model||model,provider,serviceTier,codexPlan:subscriptionPlan});
      if(receipt && (!baseline || receipt.tokens.totalTokens<=current.totalTokens-baseline.totalTokens)){requests.push(receipt);confirmed=receipt;}
    }
    // A fully observed first request can anchor zero only with an explicit turn start
    // and identical complete last/cumulative counters. Resumes/forks remain deferred.
    if(!baseline&&seen.size===1&&!blocked&&turnId&&turns.get(turnId)?.startedAt){
      const last=usageCounters(payload.info?.last_token_usage);
      if(instant(timestamp)&&Date.parse(timestamp)>=Date.parse(turns.get(turnId).startedAt)&&Object.keys(fields).every(key=>current[key]!==null&&last[key]===current[key])){baseline=Object.fromEntries(Object.keys(fields).map(key=>[key,0]));coverageStarts.add(turnId);}
    }
    if (!baseline) {
      diagnose('initial-baseline-unattributed',i+1);if(turnId)coverageGaps.add(turnId);
      if(confirmed)increments.push({record:i+1,timestamp,turnId,model:confirmed.model,provider,serviceTier,
        endTokens:confirmed.endTokens,tokens:confirmed.tokens,...(confirmed.codexPlan&&{codexPlan:confirmed.codexPlan}),
        modelAttribution:confirmed.model?'observed-context':'unknown',kind:'observed-last-request'});
      baseline = current; continue;
    }
    const decreasing = Object.keys(fields).some(key => current[key] !== null && baseline[key] !== null && current[key] < baseline[key]);
    if (decreasing) { diagnose('counter-reset-or-replay',i+1); blocked = true; baseline = current; continue; }
    const difference = Object.fromEntries(Object.keys(fields).map(key => [key, current[key] === null || baseline[key] === null ? null : current[key] - baseline[key]]));
    if (difference.totalTokens > 0) {
      if (blocked) diagnose('increment-deferred',i+1);
      else {
        const turnModel=turnId?turns.get(turnId)?.model||null:model;
        const parts=meteredParts(difference,confirmed,serviceTier);
        for(const part of parts)increments.push({record:i+1,timestamp,model:turnModel,provider,turnId,...part,
          ...(confirmed && part===parts.at(-1)?{endTokens:confirmed.endTokens,...(confirmed.codexPlan&&{codexPlan:confirmed.codexPlan})}:{}),
          modelAttribution:turnModel === null ? 'unknown' : 'observed-context',kind:'observed-cumulative-difference'});
        if (!turnModel) diagnose('model-unknown',i+1);
      }
    } else if (Object.values(difference).some(n => n !== null && n > 0)) { diagnose('inconsistent-counters',i+1); blocked = true; }
    baseline = current;
  }
  }
  // Final reconciliation can discard legacy observations in favour of native
  // receipts. Keep the streaming state intact for the next append.
  function finish(blocked,increments,requests,coverageStarts,coverageGaps,counts,diagnostics){
  const diagnose=(code,record)=>recordIssue(counts,diagnostics,code,record);
  if (!metadataSeen) diagnose('session-meta-missing',0);
  if(awaitingOwnerSettings){diagnose('parent-baseline-unresolved',0);blocked=true;}
  let receiptCoverage;
  if(scopedReceipts.size && !identityBlocked && !counts.has('excluded-non-codex-source')){
    // Select one metering source. A token_count next to the response record
    // describes the same model call and must never be added a second time.
    const native=[];
    let through=0;
    receiptCoverage=!invalidReceipt&&!counts.has('record-limit')&&!counts.has('invalid-json')&&!counts.has('incomplete-tail');
    for(const receipt of [...scopedReceipts.values()].filter(Boolean).sort((a,b)=>a.endTokens-b.endTokens)){
      const start=receipt.endTokens-receipt.tokens.totalTokens;
      if(start!==through)receiptCoverage=false;
      if(start<through)continue;
      through=receipt.endTokens;
      native.push(receipt);
    }
    const paired=new Set(native.map(r=>r.liveEndTokens));
    const prefix=increments.filter(r=>r.record<firstResponseRecord);
    const prefixEnds=new Set(prefix.map(r=>r.endTokens));
    if(childFile || requests.every(r=>paired.has(r.endTokens)||prefixEnds.has(r.endTokens))){
      const oldRequests=childFile?[]:requests.filter(r=>prefixEnds.has(r.endTokens)&&!paired.has(r.endTokens));
      requests.length=0;increments.length=0;
      if(!childFile&&prefix.length){requests.push(...oldRequests);for(const increment of prefix)increments.push(increment);receiptCoverage=false;}
      blocked=!native.length&&!increments.length;
    }else{
      // A rollout resumed by a newer engine can contain a legacy-only prefix.
      // Retain its observed differences and add only separately proven calls.
      receiptCoverage=false;
    }
    const keepLegacy=requests.some(r=>!prefixEnds.has(r.endTokens));
    for(const receipt of native){
      if(keepLegacy && !compactedResponses.has(receipt.responseId))continue;
      if(keepLegacy && receipt.liveEndTokens!=null && requests.some(r=>r.endTokens===receipt.liveEndTokens))continue;
      requests.push(receipt);
      increments.push({...receipt,kind:'observed-model-response',modelAttribution:receipt.model?'observed-context':'unknown'});
    }
    if(receiptCoverage){
      for(const receipt of native){coverageStarts.add(receipt.turnId);coverageGaps.delete(receipt.turnId);}
      // These diagnostics described the discarded legacy counter, not the verified receipts.
      for(const code of ['parent-baseline-unresolved','initial-baseline-unattributed','increment-deferred'])counts.delete(code);
      for(let j=diagnostics.length-1;j>=0;j--)if(!counts.has(diagnostics[j].code))diagnostics.splice(j,1);
    }
  }
  // Ambiguity discovered late invalidates attribution for the whole supplied timeline.
  if (blocked && increments.length) { diagnose('timeline-attribution-deferred',0); increments.length = 0; }
  const coveredTurns = new Set();
  for (const increment of increments) {
    const t = turns.get(increment.turnId);
    if (!t?.startedAt || !t.completedAt) continue;
    const time = Date.parse(increment.timestamp);
    if (time >= Date.parse(t.startedAt) && time <= Date.parse(t.completedAt) && Object.values(increment.tokens).every(n => n !== null)) {
      coveredTurns.add(t.turnId);
    } else {
      coverageGaps.add(t.turnId);
    }
  }
  return {source:'local-codex-jsonl',sourceId,threadId,declaredVersion,compatibilityNotice:counts.has('declared-version-cache-write-default')?'按会话声明的 0.157.1 协议，将缺失缓存写入字段按默认 0 兼容；恢复后的逐条写入版本未核实。':null,snapshot:counts.has('excluded-non-codex-source') ? null : snapshot,firstTimestamp,lastTimestamp,tokenEvents,duplicateEvents,increments,
    requests:blocked||!threadId?[]:requests,...(receiptCoverage!==undefined&&{receiptCoverage}),
    provider,turns:identityBlocked||!threadId||counts.has('excluded-non-codex-source')?[]:[...turns.values()].map(t=>({...t,coverageComplete:!blocked&&coverageStarts.has(t.turnId)&&!coverageGaps.has(t.turnId)&&coveredTurns.has(t.turnId)})),turnAttribution:identityBlocked||!threadId?'deferred':'observed-turn-records',attribution:blocked || !threadId ? 'deferred' : 'observed-differences-only',
    diagnostics,diagnosticCounts:Object.fromEntries(counts),
    notice:'仅传入本地记录的观察值；不是官方全局统计或账单，不与其他来源相加。首个累计快照不分摊到模型；缓存与推理不另加到总量。'};
  }
  return {append,result:()=>finish(blocked,[...increments],[...requests],new Set(coverageStarts),new Set(coverageGaps),new Map(counts),[...diagnostics])};
}
/** Last supplied parse replaces an earlier parse of the same thread+source; never adds snapshots. */
export function mergeLocalCodexUsage(results) {
  if (!Array.isArray(results)) throw new TypeError('Expected parse results');
  const byKey = new Map();
  for (const result of results) {
    if (result?.source !== 'local-codex-jsonl' || !string(result.sourceId) || !uuid(result.threadId)) continue;
    byKey.set(JSON.stringify([result.threadId,result.sourceId]),result);
  }
  const sessions = [...byKey.values()], sources = new Map();
  for (const session of sessions) sources.set(session.threadId,(sources.get(session.threadId) ?? 0)+1);
  return {source:'local-codex-jsonl',sessions,overlappingThreadIds:[...sources].filter(([,count])=>count>1).map(([id])=>id),
    totalTokens:null,notice:'不汇总重叠线程或不同来源快照；来源顺序由调用方提供，后传入同键结果覆盖先前结果。'};
}
