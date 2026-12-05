import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from '../src/server.mjs';
import {DemoClient} from '../src/demo.mjs';
import {DesktopState} from '../src/desktop-state.mjs';
import {DEFAULT_PREFERENCES} from '../public/preferences.js';
import {MobileNotificationFeed} from '../src/mobile-notification-feed.mjs';
import {MobileTaskRoutes} from '../src/mobile-task-routes.mjs';

function feedWithRoots(...ids){
  const feed=new MobileNotificationFeed({readThread:async id=>({id,source:'vscode'})});
  for(const id of ids)feed.routes.remember({id,source:'vscode'});
  return feed;
}

test('companion counts confirmed root turns, lists titles, and counts a working child once across parent and child events',async()=>{
  const feed=feedWithRoots('parent','loaded');
  feed.routes.readThread=async id=>({id,source:'vscode',status:{type:'idle'}});
  feed.rememberThread({id:'parent',source:'vscode',name:'改角色'});
  feed.rememberThread({id:'loaded',source:'vscode',status:{type:'active'}});
  const snapshot=()=>feed.snapshot({connected:true,companion:true,threads:[],requests:new Map()}).running;
  const notify=(method,threadId,turnId,extra={})=>feed.observe({method,params:{threadId,turnId,...extra}});
  assert.deepEqual(snapshot(),[]);
  notify('turn/started','parent','p',{turn:{id:'p'}});
  for(const id of ['c1','c2']){
    notify('item/completed','parent','p',{item:{type:'subAgentActivity',id:'a'+id,kind:'started',agentThreadId:id}});
    notify('turn/started',id,'t'+id,{turn:{id:'t'+id}});
  }
  for(const target of ['parent','c2']){
    notify('item/completed','c1','tc1',{item:{type:'subAgentActivity',id:'message-'+target,kind:'interacted',agentThreadId:target}});
  }
  // A malformed reverse spawn, or a copied tool item from another thread,
  // must not turn the root into its own descendant.
  notify('item/completed','c2','tc2',{item:{type:'subAgentActivity',id:'cycle',kind:'started',agentThreadId:'parent'}});
  notify('item/completed','c2','tc2',{item:{type:'collabAgentToolCall',tool:'spawnAgent',senderThreadId:'parent',receiverThreadIds:['loaded']}});
  assert.equal(feed.routes.rootFor('c2'),'parent');
  assert.equal(feed.routes.rootFor('loaded'),'loaded');
  feed.routes.observe({method:'item/started',params:{threadId:'parent',item:{type:'collabAgentToolCall',tool:'spawnAgent',receiverThreadIds:['reclassified']}}});
  feed.rememberThread({id:'reclassified',threadSource:'user',source:'vscode'});
  assert.equal(feed.routes.rootFor('reclassified'),'reclassified');
  assert.deepEqual(snapshot(),[{threadId:'parent',turnId:'p',name:'改角色',phase:'work',agents:2}]);
  notify('turn/completed','c1','tc1',{turn:{id:'tc1',status:'completed'}});
  assert.equal(snapshot()[0].agents,1);
  notify('thread/status/changed','c2',null,{status:{type:'idle'}});
  await new Promise(setImmediate);
  assert.equal(snapshot()[0].agents,0);
  notify('thread/status/changed','parent',null,{status:{type:'idle'}});
  await new Promise(setImmediate);
  assert.deepEqual(snapshot(),[]);
});

test('detailed task notifications follow each conversation title through rename and completion',()=>{
 const feed=feedWithRoots('one','two');
 const emit=(method,threadId,params)=>feed.observe({method,params:{threadId,...params}});
 for(const [id,name] of [['one','设置卡片'],['two','文件改动']]){
  feed.rememberThread({id,name,source:'vscode'});
  emit('turn/started',id,{turn:{id:'turn-'+id}});
 }
 const snapshot=details=>feed.snapshot({connected:true,details,threads:[],requests:new Map()});
 assert.deepEqual(snapshot(true).running.map(row=>row.title),['设置卡片','文件改动']);
 assert.ok(snapshot(false).running.every(row=>!('title' in row)));
 emit('thread/name/updated','two',{threadName:'恢复浮窗'});
 assert.equal(snapshot(true).running[1].title,'恢复浮窗');
 emit('turn/completed','two',{turn:{id:'turn-two',status:'completed'}});
 assert.equal(snapshot(true).finished[0].title,'恢复浮窗');
 assert.ok(!('title' in snapshot(false).finished[0]));
});

test('companion separates DSH and native children and stops tracking their actual interruptions',()=>{
  const feed=feedWithRoots('parent');
  const emit=(method,threadId,params)=>feed.observe({method,params:{threadId,...params}});
  const snapshot=()=>feed.snapshot({connected:true,companion:true,threads:[]});
  emit('turn/started','parent',{turn:{id:'parent-turn'}});
  emit('item/completed','parent',{turnId:'parent-turn',item:{id:'spawn',type:'subAgentActivity',kind:'started',agentThreadId:'child'}});
  emit('turn/started','child',{turn:{id:'child-turn'}});
  const dsh=(id,tool,status)=>emit('item/completed','parent',{turnId:'parent-turn',item:{id,type:'mcpToolCall',server:'dsh_subagent',tool,
    status:'completed',arguments:{agent_id:'child'},result:{structuredContent:{agent_id:'child',status}}}});
  dsh('start-dsh','dsh_start','running');
  assert.equal(snapshot().running[0].agents,2);
  emit('turn/interrupted','child',{turnId:'child-turn'});
  assert.equal(snapshot().running[0].agents,1);
  dsh('stop-dsh','dsh_interrupt','interrupted');
  assert.equal(snapshot().running[0].agents,0);
});

test('a delayed active reply and session hint cannot revive an interrupted or replaced turn',async()=>{
  const feed=feedWithRoots('root');
  const thread={id:'root',source:'vscode',status:{type:'active'}};
  const turn={id:'stopped',status:'inProgress'};
  let resolve;
  const check=feed.reconcileThread('root',()=>new Promise(done=>{resolve=done;}),()=>true);
  await Promise.resolve();
  feed.observe({method:'turn/interrupted',params:{threadId:'root',turnId:'stopped'}});
  resolve({thread,turn});
  await check;
  const snapshot=activeTurnId=>feed.snapshot({connected:true,companion:true,threads:[{threadId:'root',state:'active',activeTurnId}]}).running;
  assert.deepEqual(snapshot('stopped'),[]);
  feed.rememberThread({id:'root',source:'vscode',turns:[{id:'history',status:'inProgress'}]});
  assert.deepEqual(snapshot('stopped'),[]);
  feed.observe({method:'turn/started',params:{threadId:'root',turn:{id:'fresh'}}});
  feed.observe({method:'item/agentMessage/delta',params:{threadId:'root',turnId:'stopped',itemId:'late'}});
  assert.deepEqual(snapshot('stopped').map(row=>row.turnId),['fresh']);
});

test('an unscoped idle notice respects a live turn and only a verified read can restore scoped activity',async()=>{
  const id='root',turnId='current';
  const live={id,source:'vscode',status:{type:'active'}};
  let thread=live;
  const feed=new MobileNotificationFeed({readThread:async()=>thread});
  const hint=[{threadId:id,activeTurnId:turnId,state:'active'}];
  const turn={id:turnId,status:'inProgress'};
  const readLive=()=>feed.reconcileThread(id,async()=>({thread:live,turn}),()=>true);
  const running=()=>feed.snapshot({connected:true,companion:true,threads:hint}).running.map(row=>row.turnId);
  const event=(method,params)=>feed.observe({method,params:{threadId:id,...params}});
  const idle=()=>event('thread/status/changed',{status:{type:'idle'}});
  feed.rememberThread(live);
  event('turn/started',{turn});
  idle();
  assert.deepEqual(running(),[turnId]);
  await new Promise(setImmediate);
  assert.deepEqual(running(),[turnId]);
  thread={...live,status:{type:'idle'}};
  idle();
  await new Promise(setImmediate);
  assert.deepEqual(running(),[],'the cached session hint cannot undo verified inactivity');
  await readLive();
  assert.deepEqual(running(),[turnId]);
  event('turn/completed',{turn:{...turn,status:'completed'}});
  await readLive();
  assert.deepEqual(running(),[],'a verified terminal turn cannot be revived');
});

test('an older idle read cannot clear a progressing turn or a quiet turn whose identity is still live',async()=>{
  const threadId='root',turnId='working';
  const idle={id:threadId,source:'vscode',status:{type:'idle'}};
  let read,latest={id:turnId,status:'inProgress'};
  const feed=new MobileNotificationFeed({readThread:()=>read.promise,readLatestTurn:async()=>latest});
  feed.rememberThread(idle);
  const emit=(method,params)=>feed.observe({method,params:{threadId,...params}});
  const running=()=>feed.snapshot({connected:true,companion:true,threads:[{threadId,state:'active',activeTurnId:turnId}]}).running;
  emit('turn/started',{turn:{id:turnId}});
  for(const event of ['thread/status/changed','item/commandExecution/outputDelta',null]){
    latest={id:turnId,status:event?'completed':'inProgress'};
    read=Promise.withResolvers();
    emit('thread/status/changed',{status:{type:'idle'}});
    await Promise.resolve();
    if(event==='thread/status/changed')emit(event,{status:{type:'active'}});
    if(event==='item/commandExecution/outputDelta')emit(event,{turnId,itemId:'cmd',delta:'progress'});
    read.resolve(idle);
    await new Promise(setImmediate);
    assert.equal(running()[0]?.turnId,turnId,event||'quiet turn');
  }
  latest={id:turnId,status:'completed'};
  emit('thread/status/changed',{status:{type:'idle'}});
  await new Promise(setImmediate);
  assert.deepEqual(running(),[]);
});

test('authenticated desktop stream recovers work already loaded or announced during its scan',async t=>{
  const root=await mkdtemp(join(tmpdir(),'codecang-companion-notifications-'));
  const state=new DesktopState({root});
  await state.preferences({...DEFAULT_PREFERENCES,desktopCompanion:'nailong'});
  const client=new DemoClient();
  const calls=[];
  const listingRead=Promise.withResolvers(), continueScan=Promise.withResolvers();
  const active={method:'thread/status/changed',params:{threadId:'late',status:{type:'active'}}};
  let blockFirstRead=true,lateReadFailure;
  client.threads.set('parent',{id:'parent',name:'Recovered conversation',source:'vscode',status:{type:'active'},preview:'PRIVATE PREVIEW'});
  client.threads.set('native',{id:'native',source:{subAgent:{thread_spawn:{parent_thread_id:'parent'}}},status:{type:'active'}});
  client.threads.set('history',{id:'history',source:'cli',status:{type:'notLoaded'}});
  for(const id of ['parent','native','history'])client.turns.set(id,[{id:`${id}-turn`,status:'inProgress',items:[{text:'PRIVATE ITEM'}]}]);
  const demoCall=client.call.bind(client);
  client.call=(method,params)=>{
    calls.push([method,params]);
    if(method==='thread/loaded/list')return params.cursor?{data:['parent','native'],nextCursor:null}:{data:['history'],nextCursor:'next'};
    if(method==='thread/read'){
      if(params.threadId==='late'&&lateReadFailure)throw lateReadFailure;
      if(params.threadId==='late')client.emit('event',active);
      const thread=client.threads.get(params.threadId);
      if(params.threadId==='history'&&blockFirstRead){
        blockFirstRead=false;listingRead.resolve();
        return continueScan.promise.then(()=>({thread}));
      }
      return {thread};
    }
    if(method==='thread/turns/list')return {data:client.turns.get(params.threadId).map(({id,status})=>({id,status}))};
    return demoCall(method,params);
  };
  const app=await createServer({demo:true,desktop:true,client,desktopStateRoot:root});
  const abort=new AbortController();
  t.after(async()=>{abort.abort();await app.close();await rm(root,{recursive:true,force:true});});
  await app.started;
  const url=app.origin+'/api/events?companion=1';
  assert.equal((await fetch(url)).status,401);
  const response=await fetch(url,{headers:{Authorization:`Bearer ${app.token}`},signal:AbortSignal.any([abort.signal,AbortSignal.timeout(5000)])});
  assert.equal(response.status,200);
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer='';
  async function nextSnapshot(match){
    for(;;){
      for(let end;(end=buffer.indexOf('\n\n'))!==-1;){
        const raw=buffer.slice(0,end);buffer=buffer.slice(end+2);
        if(!raw.startsWith('data: '))continue;
        const event=JSON.parse(raw.slice(6));
        if(event.method==='bridge/companionTasks'&&match(event.params))return event.params;
      }
      const {done,value}=await reader.read();assert.equal(done,false,'companion stream ended before the expected state');buffer+=value;
    }
  }
  await listingRead.promise;
  assert.equal((await nextSnapshot(snapshot=>snapshot.syncing)).running.length,0);
  client.threads.set('late',{id:'late',source:'vscode',status:{type:'active'}});
  client.turns.set('late',[{id:'late-turn',status:'inProgress'}]);
  client.emit('event',active);
  client.emit('event',active);
  continueScan.resolve();
  const found=await nextSnapshot(snapshot=>snapshot.running.some(row=>row.threadId==='late')&&snapshot.running.some(row=>row.agents===1));
  assert.deepEqual(found,{connected:true,running:[
    {threadId:'parent',turnId:'parent-turn',name:'Recovered conversation',phase:'work',agents:1},
    {threadId:'late',turnId:'late-turn',name:'',phase:'work',agents:0},
  ],backgroundAgents:0});
  assert.doesNotMatch(JSON.stringify(found),/PRIVATE|history-turn/);
  assert.deepEqual(calls.filter(([method])=>method==='thread/turns/list').map(([,params])=>params),['parent','native','late'].map(threadId=>({threadId,limit:1,sortDirection:'desc',itemsView:'notLoaded'})));
  assert.equal(calls.filter(([method,params])=>method==='thread/read'&&params.threadId==='late').length,1,'active echoes do not repeat the lookup');
  assert.equal(calls.filter(([method])=>method==='thread/loaded/list').length,2,'one paginated scan plus a targeted late lookup');
  assert.equal(calls.some(([method])=>['thread/resume','thread/unsubscribe'].includes(method)),false);
  lateReadFailure=Object.assign(new Error('PRIVATE PATH, MESSAGE AND CREDENTIAL'),{code:'RPC_TIMEOUT'});
  client.emit('event',active);
  const degraded=await nextSnapshot(snapshot=>snapshot.diagnostic);
  assert.deepEqual(degraded.diagnostic,{code:'COMPANION_ACTIVITY_READ_FAILED',stage:'thread/read'});
  assert.doesNotMatch(JSON.stringify(degraded),/PRIVATE/);
  assert.deepEqual(degraded.running,found.running);
  lateReadFailure=Object.assign(new Error('thread not loaded: late'),{code:-32600});
  client.emit('event',active);
  const unloaded=await nextSnapshot(snapshot=>!snapshot.diagnostic&&!snapshot.running.some(row=>row.threadId==='late'));
  assert.deepEqual(unloaded.running,found.running.slice(0,1));
  client.connected=false;
  client.emit('event',{method:'bridge/status',params:{connected:false}});
  assert.deepEqual((await nextSnapshot(snapshot=>!snapshot.connected)).running,[]);
  client.threads.get('native').status={type:'idle'};
  client.connected=true;
  client.emit('event',{method:'bridge/status',params:{connected:true}});
  const reconnected=await nextSnapshot(snapshot=>snapshot.running[0]?.turnId==='parent-turn');
  assert.equal(reconnected.running[0].agents,0);
  client.emit('event',{method:'turn/interrupted',params:{threadId:'parent',turnId:'parent-turn'}});
  assert.deepEqual((await nextSnapshot(snapshot=>snapshot.connected&&!snapshot.running.length)).running,[]);
  client.threads.set('starting',{id:'starting',source:'vscode',status:{type:'active'}});
  client.turns.set('starting',[]);
  const starting={method:'thread/status/changed',params:{threadId:'starting',status:{type:'active'}}};
  client.emit('event',starting);
  await nextSnapshot(snapshot=>snapshot.syncing&&!snapshot.running.length);
  client.turns.set('starting',[{id:'new-turn',status:'inProgress'}]);
  client.emit('event',starting);
  await nextSnapshot(snapshot=>snapshot.running.some(row=>row.turnId==='new-turn'));
});

test('paired HTTP notification feed includes only active, terminal and pending routes',async t=>{
  const root=await mkdtemp(join(tmpdir(),'codecang-mobile-notifications-'));
  const client=new DemoClient();
  const address='192.168.78.19';
  const app=await createServer({demo:true,client,projectsRoot:join(root,'projects'),statisticsRoot:join(root,'statistics'),lanOptions:{
    networkInterfaces:()=>({Synthetic:[{address,family:'IPv4',internal:false}]}),serverFactory:handler=>{
      const server=http.createServer(handler),listen=server.listen.bind(server);
      server.listen=options=>listen({...options,host:'127.0.0.1'});
      return server;
    },
  }});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  await app.started;
  const lan=await app.lan.enable({address});
  const route='/api/mobile/notification-state';
  const token=new URL(lan.url).hash.slice(7);
  const request=(key=token,method='GET')=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:lan.port,path:route,method,agent:false,headers:{Host:`${address}:${lan.port}`,Authorization:`Bearer ${key}`}},res=>{
      const chunks=[];
      res.on('data',chunk=>chunks.push(chunk));
      res.on('end',()=>resolve({status:res.statusCode,json:()=>JSON.parse(Buffer.concat(chunks))}));
      res.on('error',reject);
    });
    req.on('error',reject);
    req.end();
  });
  assert.equal((await request('unpaired')).status,401);
  assert.equal((await fetch(app.origin+route,{headers:{Authorization:`Bearer ${app.token}`}})).status,403);
  assert.equal((await request(token,'POST')).status,405);
  const initial=await (await request()).json();
  assert.equal(initial.connected,true);
  assert.deepEqual(initial.pending,[]);
  const emit=(method,params)=>client.emit('event',{method,params});
  const threadId='thread-1', turnId='turn-1';
  emit('thread/started',{thread:{id:threadId,source:'appServer'}});
  emit('turn/started',{threadId,turn:{id:turnId,status:'inProgress'}});
  client.requests.set(1,{id:1,method:'item/commandExecution/requestApproval',params:{threadId,turnId,command:'TOP_SECRET_COMMAND'}});
  client.requests.set(2,{id:2,method:'mcpServer/elicitation/request',params:{threadId,turnId,_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'TOP_SECRET_TOOL'}}});
  emit('item/completed',{threadId,turnId,item:{id:'async-message',type:'agentMessage',delivery:'async',questions:[{title:'TOP_SECRET_QUESTION'}]}});
  const active=await (await request()).json();
  assert.deepEqual(active.running,[{threadId,turnId,state:'waiting',phase:'approval'}]);
  assert.deepEqual(active.pending.map(({kind,id})=>[kind,id.split('-')[0]]),[['approval','request'],['approval','request'],['question','async']]);
  assert.deepEqual(Object.keys(active.pending[0]).sort(),['id','kind','threadId']);
  assert.doesNotMatch(JSON.stringify(active),/TOP_SECRET|bridgeRequestToken/);
  assert.deepEqual((await (await request()).json()).pending,active.pending);
  client.requests.clear();
  emit('turn/completed',{threadId,turn:{id:turnId,status:'completed'}});
  const finished=await (await request()).json();
  assert.deepEqual(finished.running,[{threadId,turnId,state:'waiting',phase:'question'}]);
  assert.deepEqual(finished.finished,[]);
  assert.deepEqual(finished.pending,[active.pending[2]]);
  emit('item/completed',{threadId,turnId:'turn-2',item:{id:'answer',type:'userMessage',content:[{type:'text',text:'对提问的回答\n\n1. TOP_SECRET_QUESTION\n回答：yes'}]}});
  const answered=await (await request()).json();
  assert.deepEqual(answered.pending,[]);
  assert.deepEqual(answered.running,[]);
  assert.deepEqual(answered.finished,[{threadId,turnId,state:'completed'}]);
  await app.lan.rotate();
  assert.equal((await request()).status,401);
});

test('offline snapshots report no active states or inferred completions and expire old outcomes',()=>{
  const feed=feedWithRoots('t');
  const snapshot=(connected,now)=>feed.snapshot({connected,now,serverInstance:'instance',threads:[],requests:new Map()});
  const threadId='t', turnId='round';
  feed.observe({method:'turn/started',params:{threadId,turn:{id:turnId}}},100);
  assert.deepEqual(snapshot(false,100).finished,[]);
  feed.observe({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'failed'}}},100);
  assert.deepEqual(snapshot(true,200).finished,[{threadId,turnId,state:'failed'}]);
  assert.deepEqual(snapshot(true,15*60_000+100).finished,[]);
});

test('background activity phases follow actual events across simultaneous tasks without exposing output',()=>{
  const feed=feedWithRoots('a','b');
  const event=(method,threadId,item)=>feed.observe({method,params:{threadId,turnId:'one',item,delta:'private',turn:method==='turn/started'?{id:'one'}:undefined}});
  const snapshot=()=>feed.snapshot({connected:true,serverInstance:'x',threads:[],requests:new Map()}).running;
  for(const id of ['a','b'])event('turn/started',id);
  event('item/started','a',{id:'thought',type:'reasoning'});
  event('item/started','b',{id:'tool',type:'commandExecution',command:'private'});
  assert.deepEqual(snapshot().map(t=>t.phase),['thinking','tool']);
  event('item/started','a',{id:'writer',type:'agentMessage'});
  event('item/completed','a',{id:'thought',type:'reasoning'});
  assert.deepEqual(snapshot().map(t=>t.phase),['responding','tool']);
  event('item/completed','b',{id:'tool',type:'commandExecution'});
  assert.deepEqual(snapshot().map(t=>t.phase),['responding','working']);
  assert.doesNotMatch(JSON.stringify(snapshot()),/private|commandExecution|writer/);
});

test('unanswered async notices survive terminal retention and engine reconnect until answer or archive',()=>{
  const feed=feedWithRoots('thread');
  const threadId='thread', turnId='round';
  const question={id:'question',type:'agentMessage',delivery:'async',questions:[{title:'Question'}]};
  const snapshot=(connected,now,activeTurnId)=>feed.snapshot({connected,now,serverInstance:'instance',threads:activeTurnId?[{threadId,activeTurnId,state:'active'}]:[],requests:new Map()});
  feed.observe({method:'item/completed',params:{threadId,turnId,item:question}},100);
  const original=snapshot(true,101,turnId);
  assert.equal(original.running[0].state,'waiting');
  const later=16*60_000;
  assert.deepEqual(snapshot(true,later,'different-round').pending,original.pending);
  assert.equal(snapshot(true,later,'different-round').running[0].state,'running');
  feed.observe({method:'bridge/status',params:{connected:false}},later+1);
  assert.deepEqual(snapshot(false,later+2).pending,[]);
  assert.deepEqual(snapshot(true,later+3).pending,original.pending);
  feed.observe({method:'thread/archived',params:{threadId}},later+4);
  assert.deepEqual(snapshot(true,later+5).pending,[]);
});

test('mid-turn recovery, plan updates and a delayed question keep the same task identity',()=>{
  const feed=feedWithRoots('root');
  const event=(method,fields)=>feed.observe({method,params:{threadId:'root',turnId:'turn',...fields}});
  const snapshot=(details=true)=>feed.snapshot({connected:true,details,serverInstance:'x',threads:[{threadId:'root',state:'idle'}],requests:new Map()});
  event('item/commandExecution/outputDelta',{itemId:'cmd',delta:'SECRET COMMAND OUTPUT'});
  event('turn/plan/updated',{plan:[{step:'private task',status:'completed'},{step:'检查附件布局',status:'inProgress'}]});
  assert.deepEqual(snapshot().running[0],{threadId:'root',turnId:'turn',state:'running',phase:'tool',details:{action:'commandExecution',done:1,total:2,step:'检查附件布局'}});
  event('item/completed',{item:{id:'cmd',type:'commandExecution'}});
  assert.equal(snapshot().running[0].details.completedTools,1);
  event('turn/completed',{turn:{id:'turn',status:'completed'}});
  event('item/commandExecution/outputDelta',{itemId:'cmd',delta:'late replay'});
  assert.deepEqual(snapshot().running,[]);
  event('item/completed',{item:{id:'ask',type:'agentMessage',delivery:'async',questions:[{title:'选哪个版本？'}]}});
  const waiting=snapshot(), card=waiting.running[0];
  assert.deepEqual([card.turnId,card.phase,card.details.preview],['turn','question','选哪个版本？']);
  assert.equal(card.details.noticeId,waiting.pending[0].id);
  assert.equal(waiting.pending[0].threadId,'root');
  assert.doesNotMatch(JSON.stringify(snapshot(false)),/选哪个版本|检查附件布局|preview|private task|SECRET/);
});

test('unclassified turns stay silent until confirmed; nested agents, guardian and attached threads stay hidden',async()=>{
  const answers=new Map(), reads=[];
  const feed=new MobileNotificationFeed({readThread:id=>new Promise(resolve=>{reads.push(id);answers.set(id,resolve);})});
  const emit=(method,params)=>feed.observe({method,params});
  const snapshot=()=>feed.snapshot({connected:true,serverInstance:'instance',threads:[],requests:new Map()});
  for(const id of ['outside','user-fork','child','grandchild','guardian','attached']){
    emit('thread/started',{thread:{id}});
    emit('turn/started',{threadId:id,turn:{id:'round'}});
  }
  emit('turn/completed',{threadId:'child',turn:{id:'round',status:'completed'}});
  emit('item/started',{threadId:'outside',item:{type:'collabAgentToolCall',tool:'spawnAgent',receiverThreadIds:['child']}});
  emit('item/completed',{threadId:'child',item:{type:'subAgentActivity',kind:'started',agentThreadId:'grandchild'}});
  assert.deepEqual(snapshot().running,[]);
  assert.deepEqual(snapshot().finished,[]);
  await Promise.resolve();
  assert.equal(reads.length,6,'coalesce repeated metadata requests per candidate');
  answers.get('outside')({id:'outside',source:'vscode'});
  answers.get('user-fork')({id:'user-fork',source:'appServer',forkedFromId:'outside'});
  answers.get('child')({id:'child',source:'vscode'}); // Older reply without the spawn edge.
  answers.get('grandchild')({id:'grandchild',source:{subAgent:{thread_spawn:{parent_thread_id:'child',depth:2}}}});
  answers.get('guardian')({id:'guardian',threadSource:'guardian_review'});
  answers.get('attached')({id:'attached',attachedToThreadId:'outside',source:'appServer'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(snapshot().running.map(row=>row.threadId),['outside','user-fork']);
  assert.deepEqual(snapshot().finished,[]);
  emit('turn/completed',{threadId:'outside',turn:{id:'round',status:'completed'}});
  emit('turn/started',{threadId:'outside',turn:{id:'round'}});
  assert.deepEqual(snapshot().running.map(row=>row.threadId),['user-fork']);
  assert.deepEqual(snapshot().finished.map(row=>row.threadId),['outside']);
});

test('legacy notification opens follow confirmed parents and terminate for hidden, archived or removed roots',async()=>{
  const rows=new Map([
    ['root',{id:'root',source:'cli'}], ['child',{id:'child',parentThreadId:'root',archived:true}],
    ['leaf',{id:'leaf',source:{subAgent:{thread_spawn:{parent_thread_id:'child'}}}}],
    ['review',{id:'review',source:{subAgent:{other:'guardian'}}}],
    ['archived',{id:'archived',source:'vscode',archived:true}],
    ['archived-on-disk',{id:'archived-on-disk',source:'cli',path:'/data/.codex/archived_sessions/rollout.jsonl'}],
  ]);
  const routes=new MobileTaskRoutes(async id=>{
    if(id==='offline')throw Object.assign(new Error('disconnected'),{code:'NOT_CONNECTED'});
    if(!rows.has(id))throw Object.assign(new Error(`thread not loaded: ${id}`),{code:-32600});
    return rows.get(id);
  },()=>{});
  assert.equal(await routes.target('leaf'),'root');
  for(const id of ['review','archived','archived-on-disk','deleted'])assert.equal(await routes.target(id),null);
  rows.delete('root');
  assert.equal(await routes.target('leaf'),null,'root removed externally after the original click');
  await assert.rejects(routes.target('offline'),{code:'NOT_CONNECTED'});
});

test('a pending read from a previous connection cannot override the new route or delay its lookup',async()=>{
  const pending=[];
  const routes=new MobileTaskRoutes(id=>new Promise((resolve,reject)=>pending.push({id,resolve,reject})),()=>{});
  assert.equal(routes.isRoot('fresh'),false);
  await Promise.resolve();
  routes.reset();
  pending.shift().reject(Object.assign(new Error('old connection'),{code:'NOT_CONNECTED'}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(routes.isRoot('fresh'),false);
  await Promise.resolve();
  assert.equal(pending.length,1);
  pending.shift().resolve({id:'fresh',source:'vscode'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(routes.isRoot('fresh'),true);
});
