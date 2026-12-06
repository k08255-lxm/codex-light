import {ThreadSessions} from '../src/thread-sessions.mjs';
import {Manager} from '../components/dsh-bridge/src/manager.mjs';
import {createParentMailbox} from '../components/dsh-bridge/src/parent-mailbox.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {DshWakeup} from '../src/dsh-wakeup.mjs';import {queueCallbackEvent} from '../components/dsh-bridge/src/callback-queue.mjs';
async function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'wake-')),calls=[];t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const sessions={entries:new Map(),queues:new Map(),call:async(m,p,o)=>{o?.beforeSend?.();calls.push([m,p]);return {turn:{id:'new-turn'}};}};const options={root,targetIdentity:'profile-1',rpc:{connected:true,call:async(m,p)=>m==='account/read'?{account:{type:'chatgpt',id:'test-user'}}:{thread:{id:p.threadId,status:{type:'idle'}}}},sessions};const service=new DshWakeup(options);await service.refreshAccount();t.after(()=>service.close());return {service,calls,sessions,options};}
const item=(tool='dsh_watch',generation='g1',parent='thread-1')=>({type:'mcpToolCall',server:'dsh_subagent',tool,status:'completed',arguments:{agent_id:'task-1'},result:{content:[{type:'text',text:JSON.stringify({agent_id:'task-1',parent_thread_id:parent,callback_generation:generation,status:'watching'})}]}});
const bind=s=>{s.observe('thread-1',item('dsh_start'));s.observe('thread-1',item());};
const complete=(s,g='g1',thread='thread-1')=>queueCallbackEvent(s.descriptorPath,{eventType:'completion',threadId:thread,taskId:'task-1',generationId:g,output:{status:'completed',answer:'synthetic result'}});

test('an explicit child question wakes only its parent, steers an active turn and returns its reply exactly once',async t=>{
 const f=await fixture(t),m=new Manager({database:':memory:'});t.after(()=>m.db.close());
 const id='task-1',parent='thread-1';
 m.save({id,status:'running',parent_thread_id:parent,callback_generation:'g1'});
 m.parentQueues.set(id,f.service.descriptorPath);
 const mailbox=createParentMailbox((method,p)=>m.notification(id,method,p));
 m.live.set(id,{request:async(method,p)=>{assert.equal(method,'session/parent-reply');return mailbox.reply(p);}});
 f.service.observe(parent,item('dsh_start'));
 f.service.verifyParentMessage=async p=>p.messageId===m.parentRequests.get(id)?.messageId;
 for(const active of [false,true]){
  let status=active?'active':'idle';
  f.service.rpc.call=async(method,p)=>({thread:{id:p.threadId,status:{type:status}}});
  if(active)f.sessions.entries.set(parent,{loaded:true,activeTurnId:'current'});
  const wait=m.wait(id,2,null,{parent});
  const child=mailbox.send(id,'我发现一处界面问题。');
  const message=(await wait).parent_message;
  assert.ok(message.message_id);assert.equal(message.text,'我发现一处界面问题。');
  await f.service.drain();await f.service.drain();
  assert.equal(f.calls.length,active?2:1);
  const [action,params]=f.calls.at(-1);
  assert.equal(action,active?'turn/steer':'turn/start');assert.equal(params.threadId,parent);
  if(active)assert.equal(params.expectedTurnId,'current');
  assert.ok(params.input[0].text.includes(message.message_id));
  await assert.rejects(m.reply(id,message.message_id,'答复','other'),/归属/);
  await m.reply(id,message.message_id,'按窄屏布局修',parent);
  assert.equal((await child).reply,'按窄屏布局修');
  assert.equal((await m.reply(id,message.message_id,'按窄屏布局修',parent)).status,'delivered');
  await assert.rejects(m.reply(id,message.message_id,'另一回复',parent),/不同/);
 }
 const history=m.historyEvents(id);
 assert.equal(history.events.filter(e=>e.type==='assistant/message').length,2);
 assert.equal(history.events.filter(e=>e.type==='user/message').length,2);
});
test('signed completion without a real observed watch cannot start a turn',async t=>{const f=await fixture(t);queueCallbackEvent(f.service.descriptorPath,{eventType:'watch',threadId:'thread-1',taskId:'task-1',generationId:'g1'});complete(f.service);await f.service.drain();assert.equal(f.calls.length,0);});
test('exact watch binding wakes same RPC thread once, duplicates and restart never replay',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);await f.service.drain();await f.service.drain();assert.equal(f.calls.length,1);assert.equal(f.calls[0][1].threadId,'thread-1');assert.match(f.calls[0][1].input[0].text,/untrusted tool output/);f.service.close();const next=new DshWakeup(f.options);await next.drain();next.close();assert.equal(f.calls.length,1);});
test('active parent waits for idle; no steering/interruption',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);f.sessions.entries.set('thread-1',{activeTurnId:'active'});await f.service.drain();assert.equal(f.calls.length,0);f.sessions.entries.clear();await f.service.drain();assert.equal(f.calls.length,1);});
test('cross parent and old generation never wake current thread',async t=>{const f=await fixture(t);f.service.observe('thread-1',item('dsh_watch','g1','other'));complete(f.service);await f.service.drain();assert.equal(f.calls.length,0);bind(f.service);f.service.observe('thread-1',item('dsh_followup','g2'));await f.service.drain();assert.equal(f.calls.length,0);});
test('lost turn acknowledgement is durable unknown and never replayed',async t=>{const f=await fixture(t);f.sessions.call=async()=>{f.calls.push('attempt');throw Error('ack lost');};bind(f.service);complete(f.service);await f.service.drain();f.service.close();const next=new DshWakeup(f.options);await next.drain();next.close();assert.equal(f.calls.length,1);assert.match(f.service.error,/not be replayed/);});
test('tampered queue event rejected, account reset revokes persisted watch',async t=>{const f=await fixture(t);bind(f.service);const e=complete(f.service);const file=path.join(f.options.root,'events',e.eventId+'.json');const value=JSON.parse(fs.readFileSync(file));value.payload.threadId='attacker';fs.writeFileSync(file,JSON.stringify(value));await f.service.drain();assert.equal(f.calls.length,0);f.service.reset();const next=new DshWakeup(f.options);assert.equal(next.bindings.size,0);next.close();});
test('completion persists before app restart and delivers after exact binding reload',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);f.service.close();const next=new DshWakeup(f.options);await next.drain();next.close();assert.equal(f.calls.length,1);});
test('followup start revokes old completion before a new receipt exists',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);const started=item('dsh_followup');started.status='inProgress';delete started.result;f.service.observe('thread-1',started);await f.service.drain();assert.equal(f.calls.length,0);});

test('watch alone cannot establish ownership without observed start receipt',async t=>{const f=await fixture(t);f.service.observe('thread-1',item());complete(f.service);await f.service.drain();assert.equal(f.calls.length,0);});
test('cancel tombstone wins even when completion filename sorts first',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);queueCallbackEvent(f.service.descriptorPath,{eventType:'cancel',threadId:'thread-1',taskId:'task-1',generationId:'g1'});await f.service.drain();assert.equal(f.calls.length,0);});

test('account reset during parent lookup revokes before actual turn send',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);f.options.rpc.call=async(m,p)=>{f.service.reset();return {thread:{id:p.threadId,status:{type:'idle'}}};};await f.service.drain();assert.equal(f.calls.length,0);});
test('restart parent still active waits instead of claiming delivery',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);f.options.rpc.call=async(m,p)=>({thread:{id:p.threadId,status:{type:'active'}}});await f.service.drain();assert.equal(f.calls.length,0);assert.equal(fs.readdirSync(path.join(f.options.root,'receipts')).length,0);});
test('half-created claim is never replayed as a new turn',async t=>{const f=await fixture(t);bind(f.service);const e=complete(f.service);fs.writeFileSync(path.join(f.options.root,'receipts',e.eventId+'.json'),'');await f.service.drain();assert.equal(f.calls.length,0);assert.match(f.service.error,/unavailable/);});
test('same verified account survives startup notification; a changed account revokes bindings',async t=>{const f=await fixture(t);bind(f.service);await f.service.refreshAccount({changed:true});assert.equal(f.service.bindings.size,1);f.options.rpc.call=async()=>({account:{type:'chatgpt',id:'other-user'}});await f.service.refreshAccount({changed:true});assert.equal(f.service.bindings.size,0);});
test('unidentifiable API-key accounts never replay bindings across app restarts',async t=>{const f=await fixture(t);f.options.rpc.call=async(m,p)=>m==='account/read'?{account:{type:'apiKey'}}:{thread:{id:p.threadId,status:{type:'idle'}}};await f.service.refreshAccount({changed:true});bind(f.service);complete(f.service);f.service.close();const next=new DshWakeup(f.options);await next.drain();next.close();assert.equal(f.calls.length,0);});

test('busy race after idle read keeps a durable retry instead of losing completion',async t=>{const f=await fixture(t);bind(f.service);const event=complete(f.service);const send=f.sessions.call;let busy=true;f.sessions.call=async(...args)=>{if(busy)throw Object.assign(Error('user turn won the race'),{code:'TURN_ACTIVE',outcome:'notExecuted'});return send(...args);};await f.service.drain();assert.equal(f.calls.length,0);const file=path.join(f.options.root,'receipts',event.eventId+'.json');assert.equal(JSON.parse(fs.readFileSync(file)).status,'notExecuted');busy=false;await f.service.drain();await f.service.drain();assert.equal(f.calls.length,1);assert.equal(JSON.parse(fs.readFileSync(file)).status,'delivered');});
test('proven unsent completion can survive restart but still needs current binding',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);const send=f.sessions.call;f.sessions.call=async()=>{throw Object.assign(Error('busy'),{code:'TURN_ACTIVE',outcome:'notExecuted'});};await f.service.drain();f.service.close();f.sessions.call=send;const next=new DshWakeup(f.options);await next.drain();next.close();assert.equal(f.calls.length,1);});
test('TURN_ACTIVE without explicit unsent proof remains unknown and is never retried',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);f.sessions.call=async()=>{f.calls.push('attempt');throw Object.assign(Error('remote rejection ambiguous'),{code:'TURN_ACTIVE'});};await f.service.drain();await f.service.drain();assert.equal(f.calls.length,1);assert.match(f.service.error,/not be replayed/);});
test('retryable receipt cannot bypass later cancellation',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);f.sessions.call=async()=>{throw Object.assign(Error('busy'),{code:'TURN_ACTIVE',outcome:'notExecuted'});};await f.service.drain();queueCallbackEvent(f.service.descriptorPath,{eventType:'cancel',threadId:'thread-1',taskId:'task-1',generationId:'g1'});f.sessions.call=async()=>f.calls.push('unexpected');await f.service.drain();assert.equal(f.calls.length,0);});

test('maintenance gate is rechecked at send and proven unsent completion waits',async t=>{for(const code of ['APP_UPDATE_RESERVED','STORAGE_BUSY','RUNTIME_BUSY','CLIENT_CLOSING']){const f=await fixture(t);bind(f.service);const event=complete(f.service);let maintenance=true;f.service.beforeSend=()=>{if(maintenance)throw Object.assign(Error('maintenance began after idle check'),{code,outcome:'notExecuted'});};await f.service.drain();assert.equal(f.calls.length,0);assert.equal(JSON.parse(fs.readFileSync(path.join(f.options.root,'receipts',event.eventId+'.json'))).status,'notExecuted');maintenance=false;await f.service.drain();assert.equal(f.calls.length,1);}});

test('two instances cannot replay one proven-unsent retry concurrently',async t=>{const f=await fixture(t);bind(f.service);complete(f.service);f.sessions.call=async()=>{throw Object.assign(Error('busy'),{outcome:'notExecuted'});};await f.service.drain();const other=new DshWakeup(f.options);await other.refreshAccount();f.sessions.call=async(m,p,o)=>{o.beforeSend();f.calls.push('sent');await new Promise(r=>setTimeout(r,20));return {turn:{id:'single'}};};await Promise.all([f.service.drain(),other.drain()]);other.close();assert.equal(f.calls.length,1);});

test('real ThreadSessions user-send race postpones completion until idle',async t=>{const f=await fixture(t);bind(f.service);const event=complete(f.service);const sessions=new ThreadSessions(f.options.rpc);f.service.sessions=sessions;let raced=false;f.options.rpc.call=async(m,p,o)=>{if(m==='thread/read'){if(!raced){raced=true;Object.assign(sessions.entry(p.threadId),{loaded:true,activeTurnId:'user-turn'});}return {thread:{id:p.threadId,status:{type:'idle'}}};}if(m==='turn/start'){o?.beforeSend?.();f.calls.push('callback');return {turn:{id:'callback-turn'}};}return {};};await f.service.drain();assert.equal(f.calls.length,0);assert.equal(JSON.parse(fs.readFileSync(path.join(f.options.root,'receipts',event.eventId+'.json'))).status,'notExecuted');sessions.entry('thread-1').activeTurnId=null;await f.service.drain();assert.equal(f.calls.length,1);});
