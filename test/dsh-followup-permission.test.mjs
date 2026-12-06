import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Manager} from '../components/dsh-bridge/src/manager.mjs';
import {agentsCli} from '../components/dsh-bridge/src/agents-cli.mjs';

const id='child',owner='parent',permission='danger-full-access';
function fixture(t){
  const calls=[],cwd=process.cwd();
  const runtime={previousStatus:'idle',refuse:false};
  class TestRuntime extends EventEmitter{
    constructor(agent){super();assert.equal(agent.id,id);this.permission=agent.permission;}
    async request(method,input){
      calls.push([method,input]);
      if(method==='initialize'){assert.equal(input.resume,true);assert.equal(input.cwd,cwd);return {};}
      assert.equal(input.sessionId,id);
      if(method==='session/prepare')return {session_id:id,cwd,preset:'standard',permission:runtime.refuse?'read-only':this.permission};
      if(method==='session/prompt')return {messageId:'next'};
      throw Error(method);
    }
    async close(){calls.push(['close-new']);}
  }
  const manager=new Manager({database:':memory:'},TestRuntime);
  t.after(()=>manager.db.close());
  manager.save({id,cwd,source_cwd:cwd,parent_thread_id:owner,permission:'workspace-write',status:'completed',persisted:true,preset:'standard',callback_generation:'original'});
  manager.db.prepare('INSERT INTO parents VALUES (?,?,?)').run(cwd,'parent-session',1);
  manager.event(id,'bridge/prompt',{task:'original task'});
  manager.live.set(id,{
    request:async(method,input)=>{assert.equal(input.sessionId,id);calls.push(['old '+method]);return {session_id:id,status:runtime.previousStatus};},
    close:async()=>{calls.push(['close-old']);},
  });
  return {manager,calls,runtime};
}
test('the owning parent can resume the same idle session with a verified permission',async t=>{
  const {manager,calls}=fixture(t);
  const next=await manager.followup(id,'next task',{threadId:owner,permission});
  assert.equal(next.id,id);assert.equal(next.cwd,process.cwd());assert.equal(next.permission,permission);
  assert.deepEqual(calls.map(([name])=>name),['old session/prepare','old session/checkpoint','close-old','initialize','session/prepare','session/prompt']);
  assert.deepEqual(manager.events(id).events.filter(e=>e.type==='bridge/prompt').map(e=>e.data.task),['original task','next task']);
});
test('explicit permission rejects external, foreign, unowned, busy or unknown sessions without touching the live runtime',async t=>{
  const {manager,calls,runtime}=fixture(t);
  const original=manager.get(id);
  for(const [overrides,threadId] of [[{},'other'],[{},undefined],[{parent_thread_id:undefined},owner],[{external:true},owner],
    [{status:'running'},owner],[{status:'starting'},owner],[{status:'interrupting'},owner],[{status:'unexpected'},owner],[{persisted:false},owner]]){
    manager.save({...original,...overrides});
    await assert.rejects(manager.followup(id,'next task',{threadId,permission}));
    assert.equal(manager.get(id).permission,'workspace-write');
    assert.equal(manager.get(id).callback_generation,'original');
  }
  assert.deepEqual(calls,[]);
  manager.save(original);runtime.previousStatus='running';
  await assert.rejects(manager.followup(id,'next task',{threadId:owner,permission}),/confirmed it is idle/);
  assert.deepEqual(calls,[['old session/prepare']]);
});
test('a refused SDK permission keeps the stored selection and old history, without dispatching a prompt',async t=>{
  const {manager,calls,runtime}=fixture(t);runtime.refuse=true;
  await assert.rejects(manager.followup(id,'next task',{threadId:owner,permission}),/instead of requested/);
  assert.equal(manager.get(id).permission,'workspace-write');
  assert.equal(manager.get(id).callback_generation,'original');assert.equal(manager.get(id).status,'completed');
  assert.ok(!calls.some(([method])=>method==='session/prompt'));
  assert.deepEqual(manager.events(id).events.filter(e=>e.type==='bridge/prompt').map(e=>e.data.task),['original task']);
});
test('omitting permission continues to use the registered session without restarting it',async t=>{
  const {manager,calls}=fixture(t);
  await manager.followup(id,'next task',{threadId:owner});
  assert.equal(manager.get(id).permission,'workspace-write');
  assert.deepEqual(calls,[['old session/prompt']]);
});
test('a standalone CLI cannot silently discard a requested follow-up permission',async()=>{
  await assert.rejects(agentsCli(['followup',id,'--task','next','--permission','read-only']),/owning parent/);
});
