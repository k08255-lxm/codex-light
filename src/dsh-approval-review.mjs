/** Return null for the interactive card. An automated decision authorizes one
 * pending DSH request only. The caller owns its generation and cancellation.
 */
export async function reviewDshApproval({rpc,bundle,reviewer,request}){
  if(!reviewer||reviewer.mode==='human')return null;
  request.signal?.throwIfAborted();
  if(typeof request.rootEvidence==='string'){
    request={...request,rootEvidence:{messages:[{role:'user',text:request.rootEvidence}],missingUserInstructions:false,missingAssistantContext:true}};
  }
  let result;
  if(reviewer.mode==='guardian'){
    const {reviewWithCodexGuardian}=await import('./dsh-guardian-review.mjs');
    result=await reviewWithCodexGuardian(rpc,request);
  }else{
    const choice=reviewer.mode==='selected-model'?reviewer:request;
    if(!['selected-model','current-model'].includes(reviewer.mode)||!choice.provider||!choice.model)throw Error('无法确认 DSH 审批模型，请人工审批。');
    const {reviewDshModel}=await import('./dsh-model-review.mjs');
    result=await reviewDshModel(bundle,{...request,provider:choice.provider,model:choice.model});
  }
  request.signal?.throwIfAborted();
  if(!['allow','deny'].includes(result?.outcome))throw Error(result?.rationale||'审批模型没有给出可确认的结论，请人工审批。');
  return {outcome:result.outcome==='allow'?'allowed-once':'rejected',reviewer:reviewer.mode,
    ...(result.rationale&&{rationale:result.rationale}),...(result.provider&&{provider:result.provider}),
    ...(result.model&&{model:result.model}),...(result.reviewId||result.requestId||result.callId?{reviewId:result.reviewId??result.requestId??result.callId}:{})};
}
