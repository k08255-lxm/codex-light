import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {Manager} from '../components/dsh-bridge/src/manager.mjs';
import {DshRunHistory,recentRuns} from '../components/dsh-bridge/src/run-history.mjs';
import {status} from '../components/dsh-bridge/src/projection.mjs';
import {localDshTaskList,localDshEvents} from '../src/dsh-usage.mjs';
import {DshReadService} from '../src/dsh-read.mjs';

test('cold monitor restores two finished dispatches on the same real bridge agent when both SDK turns beat their prompt reply',async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-runs-')),reg={env:{DSH_SUBAGENT_STATE:cwd}};
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  let n=0;
  class Runtime extends EventEmitter{
    constructor(agent){super();this.agent=agent;}
    async request(method,p){
      if(method==='session/prepare')return {session_id:p.sessionId,cwd,preset:'standard',permission:'workspace-write'};
      if(method==='session/prompt'){
        n++;
        const emit=(type,data)=>this.emit('notification','session.event',{sessionId:p.sessionId,event:{type,data,seq:n}});
        emit('turn/start',{turn:n});emit('assistant/message',{message:{content:[{type:'text',text:'answer '+n}]}});
        emit('turn/end',{turn:n,reason:{kind:'completed'}});this.emit('notification','session.status',{sessionId:p.sessionId,status:'idle'});
        return {messageId:'message-'+n};
      }
      return {};
    }
    async close(){this.emit('exit',new Error('closed'));}
  }
  const m=new Manager({database:path.join(cwd,'state.sqlite'),workspaceIsolation:'shared'},Runtime);
  const a=await m.start({cwd,task:'first'},{threadId:'parent'});await m.serial(a.id,()=>{});
  const firstResult=status(m.get(a.id));
  const b=await m.followup(a.id,'second',{threadId:'parent'});await m.serial(a.id,()=>{});
  assert.equal(firstResult.generationId,a.callback_generation);assert.notEqual(firstResult.generationId,b.callback_generation);
  await m.shutdown();
  const fresh=()=>new DshReadService({connected:true},{localList:parent=>localDshTaskList(reg,parent),localEvents:async parent=>args=>localDshEvents(reg,parent,args)});
  const api=fresh();api.bindThread({id:'parent',cwd});
  const snapshot=await api.monitor({threadId:'parent'});
  assert.deepEqual(snapshot.runs.map(r=>[r.agentId,r.runId,r.taskTurn,r.task,r.answer,r.status]),[
    [a.id,a.callback_generation,1,'first','answer 1','completed'],[a.id,b.callback_generation,2,'second','answer 2','completed']]);
  assert.ok(snapshot.runs.every(r=>r.startEventId<r.endEventId&&r.startedAt&&r.endedAt));
  const page=await api.read({threadId:'parent',agentId:a.id,kind:'history'});
  assert.deepEqual(page.runs,snapshot.runs);
  assert.deepEqual(page.result.structuredContent.events.filter(e=>e.type==='user/message').map(e=>[e.runId,e.taskTurn,e.text]),[
    [a.callback_generation,1,'first'],[b.callback_generation,2,'second']]);
  const reopened=fresh();reopened.bindThread({id:'parent',cwd});
  assert.deepEqual((await reopened.monitor({threadId:'parent'})).runs,snapshot.runs);
  reopened.bindThread({id:'other',cwd});assert.deepEqual((await reopened.monitor({threadId:'other'})).runs,[]);
});
test('legacy SQLite anchors the first receipt, tolerates a late prompt and never turns a steer or idle process exit into a new delegation',t=>{
  const m=new Manager({database:':memory:'});t.after(()=>m.db.close());
  m.save({id:'a',status:'completed',callback_generation:'latest'});
  const add=(type,body)=>m.event('a',type,body);
  add('turn/start',{turn:1});add('assistant/message',{text:'one'});add('turn/end',{turn:1,reason:{kind:'completed'}});
  add('bridge/prompt',{task:'assignment one'});
  add('bridge/prompt',{task:'assignment two'});
  const history=new DshRunHistory(),early=recentRuns(history.read(m.db,'a')).at(-1);
  add('turn/start',{turn:2});add('bridge/prompt',{mode:'steer',task:'additional instruction'});
  add('assistant/message',{text:'two'});add('turn/end',{turn:2,reason:{kind:'completed'}});add('runtime/exit',{message:'normal idle release'});
  const rows=recentRuns(history.read(m.db,'a'),m.get('a'));
  assert.deepEqual(rows.map(r=>[r.runId,r.taskTurn,r.task,r.answer]),[['event:1',1,'assignment one','one'],[early.runId,2,'assignment two','two']]);
  assert.equal(rows[1].generationId,'latest');assert.equal(rows[0].generationId,undefined);
  assert.deepEqual(recentRuns(new DshRunHistory().read(m.db,'a'),m.get('a')),rows);
});
test('a remote older bridge supplies numbered history for completed rounds even when its list only has the last status',async()=>{
  const cwd=process.cwd(),api=new DshReadService({connected:true});
  api.bindThread({id:'parent',cwd});let historyReads=0;
  const updated='2026-12-06T00:00:06.000Z';
  api.reader.call=async(_cwd,tool,params)=>{
    if(tool==='dsh_list')return {structuredContent:{items:[{agent_id:'a',status:'completed',updated_at:updated}]}};
    if(tool==='dsh_status')return {structuredContent:{agent_id:'a',status:'completed',parent_thread_id:'parent',callback_generation:'last',updated_at:updated}};
    assert.equal(tool,'dsh_events');assert.equal(params.direction,'backward');historyReads++;
    return {structuredContent:{agent_id:'a',direction:'backward',events:[1,2].flatMap(i=>[
      {seq:3*i-2,taskTurn:i,type:'task/start',time:updated},{seq:3*i-1,taskTurn:i,type:'user/message',text:'task '+i},
      {seq:3*i,taskTurn:i,type:'assistant/final',text:'answer '+i,time:updated}])}};
  };
  const snap=await api.monitor({threadId:'parent'});
  assert.deepEqual(snap.runs.map(r=>[r.runId,r.task,r.answer,r.status]),[['turn:1','task 1','answer 1','completed'],['turn:2','task 2','answer 2','completed']]);
  assert.deepEqual((await api.monitor({threadId:'parent'})).runs,snap.runs);assert.equal(historyReads,1);
});
