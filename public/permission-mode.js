// Projection for display only. Never turn a native receipt into writable permission parameters.
export function approvalMode(policy,reviewer,unrestricted=false){
 if(policy==='never'&&unrestricted)return 'full';
 if(policy==='on-request'||policy==='untrusted'){
  if(reviewer==='auto_review'||reviewer==='guardian_subagent')return 'auto';
  if(reviewer==='user')return 'request';
 }
 return policy!=null&&reviewer!=null?'custom':null;
}
