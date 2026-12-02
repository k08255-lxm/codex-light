// Codex reports the last model request alongside a thread-wide cumulative counter.
// A repeated cumulative value (for example a rate-limit update) identifies the same receipt.
export const requestKey = row => JSON.stringify([row.threadId,row.endTokens]);
export const normalizeServiceTier=value=>value==='priority'?'fast':value==='standard'?'default':['fast','default','ultrafast'].includes(value)?value:null;
// An absent property is distinct from an explicitly cleared request setting.
export function recordedTier(...sources) {
  for(const source of sources)for(const key of ['serviceTier','service_tier']){
    if(source && Object.hasOwn(source,key))return source[key]===null?'default':normalizeServiceTier(source[key]);
  }
  return undefined;
}
export function requestReceipt({threadId,turnId,endTokens,timestamp,tokens,model,provider,serviceTier}) {
  if(typeof threadId!=='string'||!threadId||threadId.length>256||
    !Number.isSafeInteger(endTokens)||!(tokens?.totalTokens>0)||!Number.isSafeInteger(tokens.totalTokens)||
    tokens.totalTokens>endTokens||!Number.isFinite(Date.parse(timestamp)))return null;
  for(const key of ['inputTokens','outputTokens','cachedInputTokens','cacheWriteInputTokens','reasoningOutputTokens']){
    const value=tokens[key];if(value!=null&&(!Number.isSafeInteger(value)||value<0||value>tokens.totalTokens))return null;
  }
  if(tokens.inputTokens!=null&&tokens.outputTokens!=null&&tokens.inputTokens+tokens.outputTokens!==tokens.totalTokens)return null;
  return {threadId,turnId,endTokens,timestamp:new Date(timestamp).toISOString(),tokens,model,provider,serviceTier:normalizeServiceTier(serviceTier)};
}
export function subtractTokens(total, used) {
  return Object.fromEntries(Object.keys(total).map(k=>[k,
    Number.isSafeInteger(total[k])&&Number.isSafeInteger(used[k])&&total[k]>=used[k]?total[k]-used[k]:null]));
}
// A cumulative jump can include unobserved earlier requests. Only the last
// request's counters are proven to belong to its reported tier.
export function meteredParts(delta, receipt, fallbackTier) {
  if(!receipt || receipt.tokens.totalTokens===delta.totalTokens)
    return [{tokens:delta,serviceTier:receipt?.serviceTier??fallbackTier}];
  if(receipt.tokens.totalTokens<delta.totalTokens)
    return [{tokens:subtractTokens(delta,receipt.tokens),serviceTier:null},{tokens:receipt.tokens,serviceTier:receipt.serviceTier}];
  return [{tokens:delta,serviceTier:null}];
}
