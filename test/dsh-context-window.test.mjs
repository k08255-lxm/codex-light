import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';

import {DshMain} from '../src/dsh-main.mjs';
import {Manager} from '../components/dsh-bridge/src/manager.mjs';
import {status, list, receipt} from '../components/dsh-bridge/src/projection.mjs';

class Sdk extends EventEmitter {
  calls=[];
  async request(method,params){
    this.calls.push({method,params});
    if(method==='session/prepare')return {session_id:params.sessionId,cwd:this.cwd,permission:'workspace-write',preset:'standard'};
    if(method==='session/prompt')return {messageId:'message-1'};
    return {};
  }
  async close(){this.emit('exit');}
  send(method,params){this.emit('notification',method,params);}
}
function launcher(){
  const launched=[];
  return {launched,status:()=>({available:true}),open:async t=>{const runtime=new Sdk();runtime.cwd=t.cwd;launched.push(runtime);return {runtime,provider:t.modelProvider??'deepseek-official',model:t.model??'deepseek-v4'};}};
}

test('DSH main reports the window from request/context in the usage event, the live read, and restored history',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-main-window-')),events=[],runtime=launcher();
  const dsh=new DshMain({root,launcher:runtime,onEvent:event=>events.push(event)});
  t.after(async()=>{await dsh.close();fs.rmSync(root,{recursive:true,force:true});});
  const {thread}=await dsh.start({cwd:root});
  assert.equal(dsh.context(thread.id),null);
  await dsh.call('turn/start',{threadId:thread.id,input:[{type:'text',text:'measure the window'}]});
  const sdk=runtime.launched.at(-1);
  let seq=0;
  const event=(type,data)=>sdk.send('session.event',{sessionId:thread.id,event:{type,data,seq:++seq}});
  const usage=()=>events.filter(e=>e.method==='thread/tokenUsage/updated').at(-1)?.params;
  // The window can arrive before any usage exists; it must be persisted by itself.
  event('request/context',{provider:'deepseek-official',model:'deepseek-v4',contextWindow:1000000});
  assert.equal(usage(),undefined);
  const pre=JSON.parse(fs.readFileSync(path.join(root,thread.id,'thread.json'),'utf8'));
  assert.equal(pre.contextWindow,1000000);
  event('assistant/message',{message:{content:[{type:'text',text:'done'}]},usage:{totalTokens:1020,inputTokens:1000,outputTokens:20}});
  assert.equal(usage().tokenUsage.modelContextWindow,1000000);
  assert.equal(usage().engine,'dsh');
  assert.equal(usage().tokenUsage.last.totalTokens,1020);
  const live=dsh.context(thread.id);
  assert.deepEqual({used:live.used,window:live.window,source:live.source},{used:1020,window:1000000,source:'dsh'});
  // A later window update re-emits usage with the same counters and the new window.
  event('request/context',{provider:'deepseek-official',model:'deepseek-v4',contextWindow:500000});
  assert.equal(usage().tokenUsage.modelContextWindow,500000);
  assert.equal(usage().tokenUsage.last.totalTokens,1020);
  assert.equal(dsh.context(thread.id).window,500000);
  // An absent window clears the stored value instead of keeping a stale one.
  event('request/context',{provider:'deepseek-official',model:'deepseek-v4'});
  assert.equal(dsh.context(thread.id).window,null);
  assert.equal(usage().tokenUsage.modelContextWindow,null);
  event('request/context',{provider:'deepseek-official',model:'deepseek-v4',contextWindow:1000000});
  event('turn/end',{reason:{kind:'completed'}});
  sdk.send('session.status',{sessionId:thread.id,status:'idle'});
  await dsh.close();
  const restored=new DshMain({root,launcher:runtime});
  t.after(async()=>{await restored.close();});
  const read=restored.context(thread.id);
  assert.equal(read.window,1000000);
  assert.equal(read.used,1020);
  assert.equal(read.source,'dsh');
  assert.equal(read.last.totalTokens,1020);
});

function managerFixture(t,{provider='deepseek-official'}={}){
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-window-manager-'));
  const sent=[];
  class Runtime extends EventEmitter{
    async request(method,p){
      if(method==='session/prepare')return {session_id:p.sessionId,cwd,permission:'workspace-write',preset:'standard'};
      if(method==='session/prompt'){
        sent.push(p.sessionId);
        const frame=(seq,type,data)=>this.emit('notification','session.event',{sessionId:p.sessionId,event:{type,data,seq}});
        frame(1,'request/context',{provider,model:'deepseek-v4',contextWindow:1000000});
        frame(2,'assistant/message',{message:{content:[{type:'text',text:'done'}]},usage:{totalTokens:1020,inputTokens:1000,outputTokens:20}});
        frame(3,'turn/end',{reason:{kind:'completed'}});
        this.emit('notification','session.status',{sessionId:p.sessionId,status:'idle'});
        return {messageId:'message-1'};
      }
      return {};
    }
    async close(){this.emit('exit');}
  }
  const manager=new Manager({database:':memory:',workspaceIsolation:'shared'},Runtime);
  t.after(async()=>{await manager.shutdown();fs.rmSync(cwd,{recursive:true,force:true});});
  return {manager,cwd};
}

test('bridge agent records request/context and projects the real window instead of the provider default',async t=>{
  const {manager,cwd}=managerFixture(t);
  const agent=await manager.start({task:'measure',cwd,provider:'deepseek-official'});
  await manager.serial(agent.id,()=>{});
  const stored=manager.get(agent.id);
  assert.equal(stored.context_window,1000000);
  assert.equal(stored.context_tokens,1020);
  // 1,000,000 is the real window even though the provider default is 920,576.
  const projected=status(stored);
  assert.equal(projected.context_tokens,1020);
  assert.equal(projected.context_limit_tokens,1000000);
  const row=list(manager.list()).items.find(item=>item.agent_id===agent.id);
  assert.equal(row.context_tokens,1020);
  assert.equal(row.context_limit_tokens,1000000);
  assert.equal(receipt(stored,'start').context_limit_tokens,1000000);
});

test('bridge falls back to the provider window only when request/context supplied none',async t=>{
  const {manager}=managerFixture(t,{provider:'deepseek-official'});
  const id='synthetic-without-window';
  manager.save({id,status:'completed',context_tokens:2000,provider:'deepseek-official'});
  assert.equal(status(manager.get(id)).context_limit_tokens,920576);
  manager.save({...manager.get(id),context_window:65000});
  assert.equal(status(manager.get(id)).context_limit_tokens,65000);
  const row=list([manager.get(id)]).items[0];
  assert.equal(row.context_tokens,2000);
  assert.equal(row.context_limit_tokens,65000);
});

test('external DSH Web sessions keep the window from snapshot and follow-up events',async t=>{
  const {manager}=managerFixture(t);
  const id='external-session';
  manager.save({id,external:true,status:'running',cwd:process.cwd(),answer:'',partial_text:'',created_at:new Date().toISOString()});
  const runtime={requests:new Set(),queue:[],running:true};
  const record=(seq,type,data)=>({event:{seq,type,data}});
  manager.external.snapshot(id,{
    header:{cwd:process.cwd()},
    projections:{values:{modelSelection:{lastUsed:{model:'deepseek-v4',provider:'deepseek-official',reasoningEffort:'high'}},permissions:{currentValue:'workspace-write'},title:'external'}},
    records:[
      record(1,'request/context',{contextWindow:1000000}),
      record(2,'assistant/message',{message:{content:[{type:'text',text:'one'}]},usage:{totalTokens:3000}}),
    ],
  },runtime);
  let stored=manager.get(id);
  assert.equal(stored.context_window,1000000);
  assert.equal(stored.context_tokens,3000);
  assert.equal(status(stored).context_limit_tokens,1000000);
  manager.external.history(id,runtime,{type:'event',event:{seq:3,type:'request/context',data:{contextWindow:250000}}});
  stored=manager.get(id);
  assert.equal(stored.context_window,250000);
  assert.equal(status(stored).context_limit_tokens,250000);
});
