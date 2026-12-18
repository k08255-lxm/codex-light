import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createServer} from '../src/server.mjs';
import {DshMain} from '../src/dsh-main.mjs';
import {DshMainRuntime} from '../src/dsh-main-runtime.mjs';

class Sdk extends EventEmitter {
  calls=[];replies=[];
  async request(method,params){
    this.calls.push({method,params});
    if(method==='initialize'){this.init=params;return {};}
    if(method==='session/prepare')return {session_id:this.init.rootThreadId,cwd:this.init.cwd,permission:this.init.permission,preset:'standard'};
    if(method==='session/prompt'||method==='session/steer')return {messageId:randomUUID()};
    if(method==='session/cancel')return {status:'idle'};
    throw Error('Unexpected SDK method '+method);
  }
  reply(id,result,error){this.replies.push({id,result,error});}
  async close(){this.exited=true;this.emit('exit');}
  send(method,params){this.emit('notification',method,{sessionId:this.init.rootThreadId,...params});}
  ask(id,method,params){this.emit('request',{id,method,params:{sessionId:this.init.rootThreadId,...params}});}
}
function launchers(){
  const launched=[];
  return {launched,status:()=>({available:true}),open:async(t,resume)=>{
    const runtime=new Sdk();launched.push({runtime,resume});
    return {runtime,provider:t.modelProvider??'shared',model:t.model??'shared-model'};
  }};
}
test('DSH root HTTP stays connected independently, routes host requests, and resumes its native id after restart',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-root-')),launcher=launchers();let app;
  t.after(async()=>{await app?.close();fs.rmSync(directory,{recursive:true,force:true});});
  const open=async()=>{app=await createServer({demo:true,dshMainLauncher:launcher,projectsRoot:directory});await app.started;app.rpc.connected=false;};
  const get=async()=>fetch(app.origin+'/api/status',{headers:{Authorization:'Bearer '+app.token}}).then(r=>r.json());
  const post=async(url,body)=>{
    const res=await fetch(app.origin+url,{method:'POST',headers:{Authorization:'Bearer '+app.token,Origin:app.origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {status:res.status,body:await res.json()};
  };
  const rpc=async(method,params,extra={})=>post('/api/rpc',{method,params,requestId:app.operations.serverInstance+':'+Date.now()+':'+randomUUID(),...extra});
  await open();assert.equal((await get()).connected,false);assert.equal((await get()).dshMain.available,true);
  const start=await rpc('thread/start',{cwd:directory,sandbox:'read-only'},{engine:'dsh',dshModel:{provider:'chosen',model:'chosen-model'}});
  assert.equal(start.status,200,JSON.stringify(start.body));const {id}=start.body.thread;assert.equal(start.body.thread.engine,'dsh');
  assert.equal(launcher.launched[0].runtime.init.rootThreadId,id);assert.equal(launcher.launched[0].runtime.init.provider,'chosen');
  const input={threadId:id,cwd:directory,input:[{type:'text',text:'Test root'}]};
  const {body:{turn}}=await rpc('turn/start',input);
  assert.ok(JSON.parse(fs.readFileSync(path.join(directory,'projects-dsh.json'),'utf8')).submissions[id]>0);
  assert.equal((await app.projectStore.submitted())[id],undefined);
  const rt=launcher.launched.at(-1).runtime;
  assert.equal(rt.calls.at(-1).method,'session/prompt');
  assert.equal((await rpc('turn/start',input)).body.code,'TURN_ACTIVE');
  const state=await get();assert.equal(state.threadSessions.threads.find(i=>i.threadId===id).activeTurnId,turn.id);
  rt.ask(1,'approval/request',{toolName:'write',callId:'tool-1',reason:'Write fixture'});
  rt.ask(2,'user-question/ask',{requestId:'q1',questions:[{id:'choice',question:'Which?',options:[{label:'A'}]}]});
  rt.ask(3,'approval/request',{sessionId:'other',toolName:'unexpected'});
  const pending=(await get()).pendingRequests;assert.equal(pending.length,2);
  for(const row of pending){
    const result=row.method==='item/tool/requestUserInput'?{answers:{choice:{answers:['A','memo']}}}:{decision:'accept'};
    assert.equal((await post('/api/respond',{id:row.id,bridgeRequestToken:row.bridgeRequestToken,result})).status,200);
  }
  assert.deepEqual(rt.replies.find(i=>i.id===1).result,{outcome:'allowed-once'});
  assert.deepEqual(rt.replies.find(i=>i.id===2).result,{answers:[{id:'choice',selected:['A'],custom:'memo'}]});
  assert.ok(rt.replies.find(i=>i.id===3).error);
  assert.equal((await rpc('turn/steer',{threadId:id,expectedTurnId:turn.id,input:[{type:'text',text:'steer'}]})).body.turnId,turn.id);
  rt.send('session.text',{chunk:{type:'text-delta',delta:'answer'}});
  rt.send('session.event',{event:{seq:1,type:'assistant/message',data:{message:{content:[{type:'text',text:'answer'}]},usage:{totalTokens:6,inputTokens:4,outputTokens:2}}}});
  rt.send('session.event',{event:{seq:2,type:'turn/end',data:{reason:{kind:'completed'}}}});rt.send('session.status',{status:'idle'});
  assert.equal((await rpc('thread/items/list',{threadId:id,limit:1,sortDirection:'desc'})).body.data[0].item.text,'answer');
  await app.close();await open();
  assert.equal((await rpc('thread/list',{searchTerm:'Test root',limit:2})).body.data[0].id,id);
  assert.equal((await rpc('thread/read',{threadId:id,includeTurns:true})).body.thread.turns[0].items.length,3);
  const second=await rpc('turn/start',{threadId:id,input:input.input});assert.equal(second.status,200);assert.equal(launcher.launched.at(-1).resume,true);
  assert.equal(launcher.launched.at(-1).runtime.init.rootThreadId,id);
  assert.equal((await rpc('turn/interrupt',{threadId:id,turnId:second.body.turn.id})).status,200);
  assert.equal((await rpc('thread/compact/start',{threadId:id})).body.code,'DSH_UNSUPPORTED');
  assert.equal((await rpc('thread/start',{cwd:directory},{engine:'codex'})).body.code,'NOT_CONNECTED');
});
test('root dispatch uses real SDK image blocks and aborts child work on interrupt',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-main-owner-')),launcher=launchers();
  let signal,context;
  const dsh=new DshMain({root,launcher,onDelegate:async(id,params,s,ctx)=>{
    signal=s;context=ctx;await ctx.onChild({childId:'child',task:params.task,status:'running'});
    return new Promise(resolve=>s.addEventListener('abort',()=>resolve({status:'interrupted'}),{once:true}));
  }});
  t.after(async()=>{await dsh.close();fs.rmSync(root,{recursive:true,force:true});});
  const {thread}=await dsh.start({cwd:root,sandbox:'read-only'});
  assert.equal(thread.model,'shared-model');
  const {turn}=await dsh.call('turn/start',{threadId:thread.id,input:[{type:'image',url:'data:image/png;base64,YQ=='}]});
  const rt=launcher.launched.at(-1).runtime;
  assert.deepEqual(rt.calls.at(-1).params.contentBlocks,[{type:'image',data:'YQ==',mimeType:'image/png'}]);
  rt.ask(7,'codecang/delegate',{task:'test'});
  assert.equal(context.permission,'read-only');assert.equal(context.cwd,root);assert.equal(await context.ownsChild('child'),true);assert.equal(await context.ownsChild('unrelated'),false);
  await dsh.call('turn/interrupt',{threadId:thread.id,turnId:turn.id});
  assert.equal(signal.aborted,true);
});
test('a second host can read a running root and only acquires it after the first host releases it',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-root-lease-')),launcher=launchers(),a=new DshMain({root,launcher}),b=new DshMain({root,launcher});
  t.after(async()=>{await Promise.all([a.close(),b.close()]);fs.rmSync(root,{recursive:true,force:true});});
  const {thread}=await a.start({cwd:root}),input={threadId:thread.id,input:[{type:'text',text:'shared'}]};
  const first=await a.call('turn/start',input);
  assert.ok(b.has(thread.id));
  assert.equal((await b.call('thread/read',{threadId:thread.id})).thread.status.type,'active');
  await assert.rejects(b.call('turn/start',input),{code:'DSH_SESSION_BUSY'});
  await a.call('turn/interrupt',{threadId:thread.id,turnId:first.turn.id});
  const next=await b.call('turn/start',input);
  assert.notEqual(next.turn.id,first.turn.id);
  const times={createdAt:0,updatedAt:0},native=async()=>({data:[{...times,id:'older-codex'}],nextCursor:null});
  const page=await b.list({limit:1},native);
  assert.deepEqual(page.data.map(x=>x.id),[thread.id]);assert.ok(page.nextCursor);
  assert.deepEqual((await b.list({limit:1,cursor:page.nextCursor},native)).data.map(x=>x.id),['older-codex']);
});
test('WSL keeps a selected Linux DSH route and prevents Windows SDKs from consuming a Linux cwd',async()=>{
  const bundle={detect:()=>({installed:true})};
  const windows=new DshMainRuntime(bundle,{wsl:true,registration:async()=>({env:{CODEX_LIGHT_DSH_MODE:'windows'}})});
  const linux=new DshMainRuntime(bundle,{wsl:true,registration:async()=>({env:{CODEX_LIGHT_DSH_TARGET:'wsl'}})});
  assert.equal(await windows.target('C:/workspace'),'windows');
  assert.equal(await linux.target('C:/workspace'),'native-wsl');
  await assert.rejects(windows.open({cwd:'\\\\wsl.localhost\\Ubuntu\\home\\user',dshTarget:'windows'}),{code:'DSH_MAIN_UNAVAILABLE'});
});
test('DSH root uses the selected reviewer only for a verified action and records the native decision',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-main-review-')),launcher=launchers(),seen=[];
  const dsh=new DshMain({root,launcher,reviewApproval:async request=>{
    seen.push(request);return {outcome:'rejected',reviewer:'selected-model',provider:'fixture',model:'review-model',reviewId:'r1'};
  }});
  t.after(async()=>{await dsh.close();fs.rmSync(root,{recursive:true,force:true});});
  const {thread}=await dsh.start({cwd:root,sandbox:'read-only'}),input={threadId:thread.id,input:[{type:'text',text:'Read project'}]};
  await dsh.call('turn/start',input,{userEvidence:'Read project'});
  const rt=launcher.launched.at(-1).runtime;
  let seq=0;
  const event=(type,data)=>rt.send('session.event',{event:{type,data,seq:++seq}});
  const audit='approval-native-1',callId='call-1';
  event('tool/call',{callId,name:'pwsh',arguments:{description:'read fixture',command:'Get-Content fixture',justification:'read fixture',sandbox_permissions:'danger-full-access'}});
  event('approval/asked',{id:audit,callId,toolName:'pwsh'});
  let finish;
  const didReply=new Promise(resolve=>{finish=resolve;});
  rt.reply=(id,reply)=>{if(id===14){event('approval/decided',{id:audit,outcome:reply.outcome});finish();}};
  rt.ask(14,'approval/request',{callId,toolName:'pwsh',reason:'read fixture'});
  await didReply;
  assert.equal(seen.length,1);assert.equal(seen[0].engine,'dsh');assert.equal(seen[0].rootEvidence,'Read project');
  assert.equal(seen[0].reviewAction.workdir,root);assert.equal(dsh.requests.size,0);
  const history=await dsh.call('thread/read',{threadId:thread.id,includeTurns:true});
  assert.deepEqual(history.thread.turns[0].approvals[0],{id:audit,outcome:'rejected',toolName:'pwsh',reviewer:'selected-model',reviewProvider:'fixture',reviewModel:'review-model',reviewId:'r1'});
  event('turn/end',{reason:{kind:'completed'}});rt.send('session.status',{status:'idle'});
});
test('DSH /api/session/reasoning updates provider, model, and effort on idle threads and rejects while running',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-reasoning-')),launcher=launchers();
  const app=await createServer({demo:true,dshMainLauncher:launcher,projectsRoot:directory});
  await app.started;
  t.after(async()=>{await app.close();fs.rmSync(directory,{recursive:true,force:true});});
  const post=async(url,body)=>{
    const res=await fetch(app.origin+url,{method:'POST',headers:{Authorization:'Bearer '+app.token,Origin:app.origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {status:res.status,body:await res.json()};
  };
  const rpc=async(method,params,extra={})=>post('/api/rpc',{method,params,requestId:app.operations.serverInstance+':'+Date.now()+':'+randomUUID(),...extra});
  const started=await rpc('thread/start',{cwd:directory},{engine:'dsh',dshModel:{provider:'prov-a',model:'model-a',effort:'low'}});
  assert.equal(started.status,200);
  const {id}=started.body.thread;
  assert.equal(started.body.reasoningEffort,'low');
  // Read current reasoning via /api/session/reasoning
  const read1=await post('/api/session/reasoning',{threadId:id});
  assert.equal(read1.status,200);
  assert.deepEqual(read1.body,{scope:'dsh-main',provider:'prov-a',model:'model-a',effort:'low'});
  // Update provider, model, and effort while idle
  const updated=await post('/api/session/reasoning',{threadId:id,scope:'dsh-main',provider:'prov-b',model:'model-b',effort:'high'});
  assert.equal(updated.status,200);
  assert.deepEqual(updated.body,{scope:'dsh-main',provider:'prov-b',model:'model-b',effort:'high'});
  // Clearing effort back to null persists cleanly
  const cleared=await post('/api/session/reasoning',{threadId:id,scope:'dsh-main',effort:null});
  assert.equal(cleared.status,200);
  assert.deepEqual(cleared.body,{scope:'dsh-main',provider:'prov-b',model:'model-b',effort:null});
  // Next turn/start opens runtime with the newly selected provider/model
  const turn=await rpc('turn/start',{threadId:id,cwd:directory,input:[{type:'text',text:'hello'}]});
  assert.equal(turn.status,200);
  assert.equal(launcher.launched.at(-1).runtime.init.provider,'prov-b');
  assert.equal(launcher.launched.at(-1).runtime.init.model,'model-b');
  // Changing reasoning while a turn is active is rejected with TURN_ACTIVE
  const blocked=await post('/api/session/reasoning',{threadId:id,scope:'dsh-main',effort:'medium'});
  assert.equal(blocked.status,409);
  assert.equal(blocked.body.code,'TURN_ACTIVE');
  await rpc('turn/interrupt',{threadId:id,turnId:turn.body.turn.id});
});
