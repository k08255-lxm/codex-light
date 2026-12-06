import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {ChildApprovals,shellReviewAction} from '../components/dsh-bridge/src/approval-channel.mjs';
import {DshWakeup} from '../src/dsh-wakeup.mjs';
import {DshMain} from '../src/dsh-main.mjs';
import {reviewDshApproval} from '../src/dsh-approval-review.mjs';

async function setup(t,reviewChildApproval){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-human-')),events=[],child=new ChildApprovals({interval:5,bindWait:30,timeout:2000});
  let account='user-a';
  const scope={threadId:'parent',taskId:'child',generationId:'generation-a'};
  const wake=new DshWakeup({root,targetIdentity:'desktop',rpc:{connected:true,call:async()=>({account:{type:'chatgpt',id:account}})},sessions:{entries:new Map(),queues:new Map(),call:()=>assert.fail('An approval must not prompt the parent model')},
    onEvent:e=>events.push(e),reviewChildApproval});
  await wake.refreshAccount();
  const bind=()=>wake.observe(scope.threadId,{type:'mcpToolCall',id:'dispatch',tool:'dsh_start',server:'dsh_subagent',status:'completed',arguments:{task:'inspect fixture'},
    result:{structuredContent:{agent_id:scope.taskId,parent_thread_id:scope.threadId,callback_generation:scope.generationId}}},'parent-turn');
  bind();wake.recordHumanTurn('parent','parent-turn','Only inspect the local fixture.');
  function ask(data={}){
    const replies=[],runtime={reply:(wire,result,error)=>{
      replies.push({wire,result,error});
      if(result)setTimeout(()=>child.decided(runtime,'native-audit',result.outcome),20);
    }};
    const done=child.request({file:wake.descriptorPath,scope,runtime,wire:{id:'wire',params:{toolName:'pwsh',reason:'Read fixture'}},
      auditId:'native-audit',command:'Get-Content fixture',cwd:root,permission:'read-only',model:'model-a',provider:'provider-a',...data});
    return {done,replies,runtime};
  }
  async function card(){
    for(let i=0;i<60;i++){wake.approvals.tick();const row=[...wake.approvals.requests.values()][0];if(row)return row;await wait(5);}
    throw Error('Expected a human approval card');
  }
  t.after(()=>{wake.close();fs.rmSync(root,{recursive:true,force:true});});
  return {wake,scope,root,events,child,ask,card,bind,change:async()=>{account='user-b';await wake.refreshAccount({changed:true});}};
}
test('one human decision is signed for the exact child request, acknowledged by SDK audit, and never wakes Codex',async t=>{
  const f=await setup(t);
  for(const [decision,outcome] of [['accept','allowed-once'],['decline','rejected'],['cancel','cancelled']]){
    const {replies,done}=f.ask(),card=await f.card();
    assert.equal(card.params.threadId,'parent');assert.equal(card.params.turnId,'parent-turn');assert.equal(card.params.dshChildApproval.taskId,'child');
    assert.deepEqual(card.params.availableDecisions,['accept','decline','cancel']);
    await f.wake.approvals.respond(card.id,{decision});await done;
    assert.equal(replies[0].result.outcome,outcome);assert.equal(f.wake.approvals.requests.size,0);
    assert.throws(()=>f.wake.approvals.respond(card.id,{decision:'accept'}),{code:'STALE_APPROVAL'});
  }
  assert.equal(f.events.filter(e=>e.method==='serverRequest/resolved').length,3);
});
test('SDK rejects forged answers and old-account, cross-parent, or unbound generations cannot approve',async t=>{
  const f=await setup(t);
  let a=f.ask(),card=await f.card();
  const id=card.id.slice('dsh-child:'.length);
  fs.writeFileSync(path.join(f.root,'approvals','response-'+id+'.json'),JSON.stringify({payload:{requestId:id,outcome:'allowed-once'},signature:'invalid'}));
  await a.done;assert.ok(a.replies[0].error);
  f.wake.approvals.tick();
  const b=f.ask();card=await f.card();await f.change();
  assert.throws(()=>f.wake.approvals.respond(card.id,{decision:'accept'}),{code:'STALE_APPROVAL'});await b.done;assert.ok(b.replies[0].error);
  for(const scope of [{...f.scope,threadId:'other'},{...f.scope,generationId:'new-generation'}]){
    a=f.ask({scope});await a.done;assert.ok(a.replies[0].error);assert.equal(f.wake.approvals.requests.size,0);
  }
});
test('reviewer gets the bound task, human evidence, resolved workdir and exact foreground action',async t=>{
  const seen=[];const f=await setup(t,async p=>{seen.push(p);return {outcome:'rejected',reviewer:'guardian'};});
  const tool={name:'pwsh',arguments:{command:'Get-Content fixture',workdir:'nested',description:'inspect fixture',justification:'read fixture',sandbox_permissions:'danger-full-access'}};
  const reviewAction=shellReviewAction(tool,f.root);
  assert.deepEqual(reviewAction,{tool:'pwsh',command:'Get-Content fixture',workdir:path.join(f.root,'nested'),requestedPermission:'danger-full-access'});
  const {done,replies}=f.ask({reviewAction});
  for(let i=0;i<60&&!replies.length;i++){f.wake.approvals.tick();await wait(5);}
  await done;assert.equal(replies[0].result.outcome,'rejected');
  assert.equal(seen[0].task,'inspect fixture');assert.equal(seen[0].model,'model-a');assert.equal(seen[0].provider,'provider-a');
  assert.equal(seen[0].rootEvidence,'Only inspect the local fixture.');
  assert.equal(f.wake.approvals.requests.size,0);
  for(const patch of [{run_in_background:true},{timeoutMs:20},{tty:true},{unexpected:true},{command:'set API_KEY=fixture-secret'},{command:'x'.repeat(18000)}]){
    assert.equal(shellReviewAction({...tool,arguments:{...tool.arguments,...patch}},f.root),null);
  }
  await wait(120);
});
test('main threads without an explicit sandbox read the selected DSH permission default',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-perm-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let opened;
  const dsh=new DshMain({root,launcher:{target:async()=>'native-wsl',permissionDefault:async key=>{assert.equal(key,'native-wsl');return 'read-only';},
    open:async thread=>{opened=thread;throw Error('capture runtime boundary');}}});
  await assert.rejects(dsh.start({cwd:root}),/capture runtime boundary/);assert.equal(opened.permission,'read-only');
  await assert.rejects(dsh.start({cwd:root,sandbox:'workspace-write'}),/capture runtime boundary/);assert.equal(opened.permission,'workspace-write');
});

test('an unconfirmed steer suspends old child authorization, and missing human evidence never invokes the reviewer',async t=>{
  let finish,attempts=0;
  const f=await setup(t,()=>{attempts++;return new Promise(resolve=>{finish=resolve;});});
  const action={tool:'pwsh',command:'Get-Content fixture',workdir:f.root,requestedPermission:'danger-full-access'};
  const request={threadId:'parent',turnId:'parent-turn'};
  const first=f.ask({reviewAction:action});
  for(let i=0;i<60&&!finish;i++){f.wake.approvals.tick();await wait(5);}
  assert.equal(attempts,1);
  const accepted=f.wake.beginHumanSteer(request.threadId,request.turnId);
  assert.equal(f.wake.approvals.rootEvidence(request),undefined);
  finish({reviewer:'guardian',outcome:'allowed-once'});
  const card=await f.card();assert.equal(first.replies.length,0);
  accepted('Stop and ask before further reads.');
  assert.match(f.wake.approvals.rootEvidence(request),/Only inspect[\s\S]*Stop and ask/);
  await f.wake.approvals.respond(card.id,{decision:'decline'});await first.done;
  assert.equal(first.replies[0].result.outcome,'rejected');
  f.wake.beginHumanSteer(request.threadId,request.turnId); // An unacknowledged input cannot establish fresh authority.
  const second=f.ask({reviewAction:action});
  await f.wake.approvals.respond((await f.card()).id,{decision:'decline'});await second.done;
  assert.equal(attempts,1);assert.equal(second.replies[0].result.outcome,'rejected');
  await wait(120);
});

test('custom review modes reject a delegated task or a command summary alone before accessing the provider',async()=>{
  let lookups=0;
  const bundle=new Proxy({},{get(){lookups++;throw Error('Unexpected provider access');}});
  const request={requestId:'fixture',tool:'pwsh',command:'Get-Location',cwd:process.cwd(),task:'Requested by the worker',
    permission:'read-only',provider:'fixture',model:'fixture',reviewAction:{tool:'pwsh',command:'Get-Location',workdir:process.cwd(),requestedPermission:'danger-full-access'}};
  for(const reviewer of [{mode:'current-model'},{mode:'selected-model',provider:'other',model:'other'}]){
    for(const patch of [{},{rootEvidence:'Check the directory.',reviewAction:undefined}]){
      await assert.rejects(reviewDshApproval({reviewer,rpc:null,bundle,request:{...request,...patch}}),/手动确认/);
    }
  }
  assert.equal(lookups,0);
});
