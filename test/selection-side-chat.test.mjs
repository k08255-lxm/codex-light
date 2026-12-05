import assert from 'node:assert/strict';
import test from 'node:test';
import {DemoClient} from '../src/demo.mjs';
import {ModelContextWindows} from '../src/model-context-windows.mjs';
import {SelectionSideChats} from '../src/selection-side-chat.mjs';
import {ThreadSessions} from '../src/thread-sessions.mjs';
import {createServer} from '../src/server.mjs';

async function setup(t){
 const rpc=new DemoClient(),contextWindows=new ModelContextWindows(null,'demo');
 const sessions=new ThreadSessions(rpc,{contextWindows}),changes=[];
 const chats=new SelectionSideChats({rpc,sessions,contextWindows,changed:(id,revision)=>changes.push([id,revision])});
 rpc.on('event',message=>{chats.observe(message);sessions.observe(message);});
 const calls=[],call=rpc.call.bind(rpc);
 rpc.call=(method,params)=>{calls.push([method,params]);return call(method,params);};
 const {thread}=await rpc.call('thread/start',{cwd:process.cwd(),model:'demo'});
 t.after(async()=>{await sessions.close();rpc.close();});
 return {rpc,chats,sessions,calls,parent:thread.id};
}

function completed(rpc,child){
 return new Promise(resolve=>{
  const observe=message=>{
   if(message.method!=='turn/completed'||message.params.threadId!==child)return;
   rpc.off('event',observe);resolve(message.params.turn);
  };
  rpc.on('event',observe);
 });
}

test('side chat isolates running parent and retains structured selections through followups',async t=>{
 const {rpc,chats,sessions,calls,parent}=await setup(t);
 const parentTurn=await rpc.call('turn/start',{threadId:parent,input:[{type:'text',text:'main work'}]});
 const permission={approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'workspace-write',sandboxPolicy:{type:'workspaceWrite'}};
 const {child}=await chats.start({threadId:parent,model:'demo-six',effort:'high',serviceTier:'fast',permission});
 const fork=calls.find(([method])=>method==='thread/fork')[1];
 assert.equal(fork.ephemeral,true);assert.equal(fork.threadId,parent);assert.equal(fork.sandbox,'workspace-write');
 assert.equal(calls.find(([method])=>method==='thread/inject_items')[1].threadId,child);
 assert.equal(parentTurn.turn.status,'inProgress');
 const quotes=['> 原文\n\nA > B','<img src=x>\n>'],question='引用的原文\n> 这句是问题';
 const done=completed(rpc,child);
 await chats.send({child,question,quotes});await done;
 const settings=calls.filter(([method,p])=>method==='turn/start'&&p.threadId===child).at(-1)[1];
 assert.deepEqual(settings.sandboxPolicy,permission.sandboxPolicy);assert.equal(settings.effort,'high');assert.equal(settings.serviceTier,'fast');assert.equal(settings.model,'demo-six');
 assert.deepEqual(chats.snapshot(child).messages[0],{id:chats.snapshot(child).messages[0].id,type:'userMessage',text:question,quotes});
 assert.ok(chats.snapshot(child).messages.some(row=>row.type==='agentMessage'&&row.text));
 assert.equal(sessions.entries.get(child).loaded,true);
 const followup=completed(rpc,child);
 await chats.send({child,question});await followup;
 assert.deepEqual(chats.snapshot(child).messages.filter(m=>m.type==='userMessage').map(m=>m.quotes),[quotes,[]]);
 assert.equal(rpc.turns.get(parent).length,1);assert.deepEqual((await rpc.call('thread/list',{})).data.map(t=>t.id),[parent]);
 assert.equal(chats.observe({id:19,method:'item/commandExecution/requestApproval',params:{threadId:child}}),false);
 await chats.release(child);assert.throws(()=>chats.snapshot(child),{code:'SIDE_CHAT_EXPIRED'});
});

test('validation and compatibility errors do not dispatch a turn, fork, or injection on the parent',async t=>{
 const {rpc,chats,calls,parent}=await setup(t);
 rpc.supportsTurnFork=()=>false;
 await assert.rejects(chats.start({threadId:parent}),{code:'SIDE_CHAT_UNSUPPORTED',outcome:'notExecuted'});
 assert.ok(!calls.some(([method])=>method==='thread/fork'));
 rpc.supportsTurnFork=()=>true;
 const {child}=await chats.start({threadId:parent});
 await assert.rejects(chats.send({child:parent,question:'wrong target'}),{code:'SIDE_CHAT_EXPIRED'});
 await assert.rejects(chats.send({child,question:'?',quotes:['x'.repeat(100000)]}),{outcome:'notExecuted'});
 assert.ok(!calls.some(([method])=>method==='turn/start'));
});

test('a side turn accepts confirmed attachments without text and uses its own model and approvals',async t=>{
 const {rpc,chats,calls,parent}=await setup(t);
 const {child}=await chats.start({threadId:parent,model:'demo-six',effort:'high'});
 const attachments={inputs:[{type:'image',url:'data:image/png;base64,fixture'}],descriptions:[{type:'image',name:'example.png',size:12,mime:'image/png'}]};
 const permission={approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandbox:'workspace-write',sandboxPolicy:{type:'workspaceWrite'}};
 const finished=completed(rpc,child);
 await chats.send({child,question:'',model:'second-model',effort:'medium',permission},attachments);
 await finished;
 const params=calls.find(([method])=>method==='turn/start')[1];
 assert.deepEqual(params.input,attachments.inputs);
 assert.equal(params.threadId,child);assert.equal(params.model,'second-model');assert.equal(params.effort,'medium');
 assert.equal(params.approvalsReviewer,'auto_review');assert.deepEqual(params.sandboxPolicy,permission.sandboxPolicy);
 const message=chats.snapshot(child).messages.find(row=>row.type==='userMessage');
 assert.equal(message.text,'');assert.deepEqual(message.attachments,attachments.descriptions);
 assert.equal(rpc.turns.get(parent).length,0);
});

test('native account/read summaries preserve a running and retained child; verified account and connection changes invalidate it',async t=>{
 const client=new DemoClient(),app=await createServer({client});await app.started;t.after(()=>app.close());
 const {thread:parent}=await client.call('thread/start',{cwd:process.cwd()});
 const call=client.call.bind(client);
 let email='same@example.test',plan='plus',reads=0,sequence=0;
 const summary=()=>client.emit('event',{method:'account/updated',params:{authMode:'chatgpt',planType:plan}});
 client.call=async(method,params)=>{
  if(method==='account/logout')return {};
  if(method!=='account/read')return call(method,params);
  reads++;summary();return {account:{type:'chatgpt',email,planType:plan}};
 };
 const post=async(path,body)=>{const r=await fetch(app.origin+path,{method:'POST',headers:{Authorization:'Bearer '+app.token,'Content-Type':'application/json'},body:JSON.stringify(body)});return r.json();};
 const requestId=()=>app.operations.serverInstance+':'+Date.now()+':side-identity-'+(++sequence);
 const start=async()=>{const r=await post('/api/side-chat/start',{threadId:parent.id,requestId:requestId()});assert.ok(r.child,JSON.stringify(r));return r.child;};
 const read=child=>post('/api/side-chat/read',{child});
 const child=await start(),done=completed(client,child);
 const sent=await post('/api/side-chat/send',{child,question:'first question',requestId:requestId()});assert.ok(sent.turnId,JSON.stringify(sent));
 const before=reads;plan='pro';summary();
 assert.equal(reads,before,'summary must never recursively start an account read');
 assert.equal((await read(child)).status,'running');assert.equal(reads,before+1);
 for(let i=0;i<2;i++)await post('/api/rpc',{method:'account/read',params:{refreshToken:false}});
 await done;
 assert.equal((await read(child)).status,'completed');assert.equal(reads,before+3);
 email='other@example.test';summary();
 assert.equal((await read(child)).code,'SIDE_CHAT_EXPIRED');
 const another=await start();email='third@example.test';
 await post('/api/rpc',{method:'account/read',params:{}});
 assert.equal((await read(another)).code,'SIDE_CHAT_EXPIRED');
 for(const event of [{method:'bridge/providerChanged',params:{}},{method:'account/login/completed',params:{loginId:'test',success:true}},{method:'bridge/status',params:{connected:false}}]){
  const id=await start();client.emit('event',event);
  assert.equal((await read(id)).code,'SIDE_CHAT_EXPIRED');
 }
 const loggedOut=await start();
 assert.equal((await post('/api/account/logout',{requestId:requestId(),confirmed:true})).loggedOut,true);
 assert.equal((await read(loggedOut)).code,'SIDE_CHAT_EXPIRED');
});
