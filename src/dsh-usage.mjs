import path from 'node:path';
import {readAgentUsage} from '../components/dsh-bridge/src/usage.mjs';
import {estimateTokenCost} from '../public/token-pricing.js';

export function priceDshUsage(receipt,pricing){
  if(!Number.isSafeInteger(receipt?.total?.totalTokens))return null;
  const {total,model,provider,tokenPartial}=receipt;
  const reference=typeof model==='string'&&model.length<=200&&typeof provider==='string'&&provider.length<=100?pricing.get(model,provider):null;
  if(!reference)return {total,tokenPartial,usd:null,coveredTokens:0,partial:true,reason:'缺少 DSH 模型的参考单价。'};
  const estimate=estimateTokenCost({...total,model,provider},reference);
  return {total,tokenPartial,usd:estimate.usd??estimate.knownUsd,coveredTokens:estimate.complete?total.totalTokens:0,
    partial:tokenPartial||!estimate.complete,reason:estimate.complete?null:[model,estimate.reason].filter(Boolean).join(' · ')};
}

// Older external local bridges expose their state directory in their own registration.
// Open it read-only, verify the stored parent ID and select numeric receipts only.
export async function localDshUsage(registration,parent,agentId){
  const dir=registration?.env?.DSH_SUBAGENT_STATE;
  if(typeof dir!=='string'||!path.isAbsolute(dir)||dir.startsWith('\\\\')||dir.startsWith('//')||
    process.platform==='win32'&&!/^[A-Za-z]:[\\/]/.test(dir))return null;
  let db;
  try{
    const {DatabaseSync}=await import('node:sqlite');
    db=new DatabaseSync(path.toNamespacedPath(path.join(dir,'state.sqlite')),{readOnly:true});
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    return readAgentUsage(db,agentId,parent);
  }catch(error){
    if(['ERR_UNKNOWN_BUILTIN_MODULE','ERR_SQLITE_ERROR'].includes(error.code))return null;
    throw error;
  }finally{db?.close();}
}
