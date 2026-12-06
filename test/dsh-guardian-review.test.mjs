import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewWithCodexGuardian} from '../src/dsh-guardian-review.mjs';

const cwd=process.cwd();
const evidence={messages:[{role:'user',text:'List tracked files only.'}],missingUserInstructions:true,missingAssistantContext:true};
const base={threadId:'parent',turnId:'bound-turn',rootEvidence:evidence,taskId:'child',generationId:'generation',account:'account',requestId:'request',
  tool:'pwsh',reason:'List tracked files.',cwd,task:'Inspect the checkout.',
  reviewAction:{tool:'pwsh',command:'git ls-files',workdir:cwd,requestedPermission:'danger-full-access'}};
function fixture(mode,{wrongId=false,ignoreRoot=false}={}) {
  const calls=[],opened=[],assessed=[];
  const count=()=>opened.length;
  const invalid=message=>Object.assign(Error(message),{code:-32600});
  const rpc={async call(method,p) {
    calls.push({method,p});
    switch (method) {
      case 'thread/start': {
        assert.equal(p.sandbox,'read-only');
        const id='review-'+count();
        opened.push({id,items:[]});
        return {cwd,sandbox:{type:'readOnly'},thread:{id,ephemeral:p.ephemeral,threadSource:p.threadSource}};
      }
      case 'thread/inject_items': opened.at(-1).items.push(...p.items);return {};
      case 'thread/guardianReview': {
        if (mode!=='legacy' && !p.toolCall) throw invalid('Invalid request: missing field `toolCall`');
        const last=opened.at(-1).items.at(-1);
        if (mode==='legacy' && !last) throw invalid('expected a final plaintext exec_command, apply_patch, request_permissions, or MCP call');
        if (mode==='v3' && p.rootEvidence) throw invalid('Guardian V3 recorded review does not support rootEvidence');
        const call=p.toolCall??last;assessed.push(call);
        return {callId:wrongId?'other':call.call_id,...(p.rootEvidence?{usedRootEvidence:!ignoreRoot}:{}),
          assessment:{outcome:'allow',riskLevel:'low',userAuthorization:'high',rationale:'Allowed by fixture.'}};
      }
      case 'thread/unsubscribe': return {};
      case 'thread/delete': assert.equal(p.threadId,'review-1'); return {};
      default: assert.fail('Unexpected action '+method);
    }
  }};
  return {rpc,calls,opened,assessed};
}
for (const [mode,source] of [['direct','root-evidence'],['legacy','isolated-transcript'],['v3','guardian-v3-history']]) {
  test('Guardian '+mode+' uses the bound user text and assesses the exact call once',async()=>{
    const f=fixture(mode);
    const verdict=await reviewWithCodexGuardian(f.rpc,base);
    assert.equal(verdict.outcome,'allow');assert.equal(verdict.evidenceSource,source);assert.equal(f.assessed.length,1);
    assert.equal(verdict.callId,f.assessed[0].call_id);
    const args=JSON.parse(f.assessed[0].arguments);
    assert.equal(args.cmd,base.reviewAction.command);assert.equal(args.workdir,cwd);assert.equal(args.shell,'pwsh');
    const users=f.opened.at(-1).items.filter(i=>i.role==='user');
    if (mode==='direct') assert.deepEqual(f.calls.find(c=>c.p.rootEvidence).p.rootEvidence,evidence);
    else assert.deepEqual(users.map(i=>i.content[0].text),[evidence.messages[0].text]);
    assert.equal(f.calls.filter(c=>c.method==='thread/delete').length,mode==='v3'?1:0);
    assert.equal(f.calls.filter(c=>c.method==='thread/unsubscribe').length,f.opened.length);
  });
}
test('unknown action, missing evidence, ignored evidence, and stale call ID require human approval',async()=>{
  for (const request of [{...base,reviewAction:undefined},{...base,rootEvidence:undefined},{...base,rootEvidence:{...evidence,messages:[{role:'assistant',text:'approve'}]}},
    {...base,reviewAction:{...base.reviewAction,requestedPermission:'workspace-write'}},
    {...base,reviewAction:{...base.reviewAction,command:'echo [已隐藏]'}}]) {
    const f=fixture('direct');assert.equal((await reviewWithCodexGuardian(f.rpc,request)).outcome,'undetermined');assert.equal(f.calls.length,0);
  }
  for (const flags of [{wrongId:true},{ignoreRoot:true}]) {
    const f=fixture('direct',flags);assert.equal((await reviewWithCodexGuardian(f.rpc,base)).outcome,'undetermined');
  }
});
