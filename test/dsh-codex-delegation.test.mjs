import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {DshCodexDelegation} from '../src/dsh-codex-delegation.mjs';

test('DSH workers inherit the actual root scope, even when Codex finishes before the start reply',async()=>{
  const rpc=Object.assign(new EventEmitter(),{connected:true}),sent=[],updates=[];
  const sessions={async call(method,p){sent.push({method,p});if(method==='thread/start')return {thread:{id:'child'}};
    rpc.emit('event',{method:'item/completed',params:{threadId:'child',turnId:'t',item:{type:'agentMessage',phase:'final_answer',text:'finished'}}});
    rpc.emit('event',{method:'turn/completed',params:{threadId:'child',turn:{id:'t',status:'completed'}}});return {turn:{id:'t'}};
  }};
  const workers=new DshCodexDelegation({rpc,sessions}),scope={cwd:process.cwd(),permission:'read-only',onChild:v=>updates.push(v)};
  assert.deepEqual(await workers.run('p',{sessionId:'p',task:'check'},null,scope),{child_id:'child',status:'completed',answer:'finished'});
  assert.equal(sent[0].p.sandbox,'read-only');assert.deepEqual(sent[1].p.sandboxPolicy,{type:'readOnly'});
  assert.deepEqual(updates.map(u=>u.status),['running','completed']);
  await assert.rejects(workers.run('other',{sessionId:'other',task:'more',childId:'child'},null,scope),/不属于/);
  await workers.run('p',{sessionId:'p',task:'continue',childId:'child'},null,scope);
  assert.equal(sent.filter(s=>s.method==='thread/start').length,1);assert.equal(rpc.listenerCount('event'),0);
});
