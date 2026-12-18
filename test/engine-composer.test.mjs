import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocument } from './mini-dom.mjs';
import { FollowUpQueue, threadEngine, normalizeEngine, readEngineChoice, saveEngineChoice, ENGINE_CHOICE_KEY } from '../public/state.js';
import { makeMutation } from '../public/submissions.js';
import { createSessionControls } from '../public/session-controls.js';
import { createComposer } from '../public/ui/composer.js';
import { ItemStore } from '../public/store.js';

// ---------- Pure engine model ----------
class MemoryStorage { constructor(){this.map=new Map();} getItem(key){return this.map.has(key)?this.map.get(key):null;} setItem(key,value){this.map.set(key,String(value));} removeItem(key){this.map.delete(key);} }

test('only an explicit dsh marks a thread as DSH; every other value is the original Codex engine',()=>{
  assert.equal(threadEngine({engine:'dsh'}),'dsh');
  for(const thread of [{engine:'codex'},{engine:'other'},{engine:null},{},null,undefined])assert.equal(threadEngine(thread),'codex');
  assert.equal(normalizeEngine('dsh'),'dsh');assert.equal(normalizeEngine('codex'),'codex');
  for(const value of ['',null,undefined,'DSH','claude',1])assert.equal(normalizeEngine(value),null);
});

test('the new-chat engine choice is remembered, validated, and falls back to Codex when unreadable',()=>{
  const storage=new MemoryStorage();
  assert.equal(readEngineChoice(storage),'codex','nothing stored keeps the original engine');
  assert.equal(saveEngineChoice(storage,'dsh'),'dsh');assert.equal(storage.getItem(ENGINE_CHOICE_KEY),'dsh');
  assert.equal(readEngineChoice(storage),'dsh');
  storage.setItem(ENGINE_CHOICE_KEY,'claude');assert.equal(readEngineChoice(storage),'codex','an unknown stored value never becomes a DSH conversation');
  assert.throws(()=>saveEngineChoice(storage,'claude'),/未知的引擎选项/);
  assert.equal(readEngineChoice({getItem(){throw new Error('blocked');}}),'codex');
});

// ---------- Request envelope ----------
const INSTANCE='a'.repeat(32), NOW=1794400000000, uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
test('the engine and optional dshModel travel only with thread/start, only as an explicit dsh, and never enter the durable marker',()=>{
  const dsh=makeMutation(INSTANCE,'thread/start',{cwd:'/p'},{now:NOW,uuid:uuid(1),engine:'dsh',dshModel:{provider:'deepseek-official',model:'deepseek-chat',effort:'high'}});
  assert.equal(dsh.envelope.engine,'dsh');
  assert.deepEqual(dsh.envelope.dshModel,{provider:'deepseek-official',model:'deepseek-chat',effort:'high'});
  assert.ok(!Object.hasOwn(dsh.marker,'dshModel'));
  assert.equal(makeMutation(INSTANCE,'thread/start',{cwd:'/p'},{now:NOW,uuid:uuid(2),engine:'codex'}).envelope.engine,undefined,'Codex stays the unspecified original path');
  assert.equal(makeMutation(INSTANCE,'thread/start',{cwd:'/p'},{now:NOW,uuid:uuid(3)}).envelope.engine,undefined);
  assert.equal(makeMutation(INSTANCE,'turn/start',{threadId:'t',input:[]},{now:NOW,uuid:uuid(4)}).envelope.engine,undefined);
  assert.ok(!Object.hasOwn(dsh.marker,'engine'));
  assert.throws(()=>makeMutation(INSTANCE,'turn/start',{threadId:'t'},{now:NOW,uuid:uuid(5),engine:'dsh'}),/引擎参数无效/);
  assert.throws(()=>makeMutation(INSTANCE,'thread/start',{cwd:'/p'},{now:NOW,uuid:uuid(6),engine:'claude'}),/引擎参数无效/);
  assert.throws(()=>makeMutation(INSTANCE,'thread/start',{cwd:'/p'},{now:NOW,uuid:uuid(7),engine:'codex',dshModel:{provider:'p',model:'m'}}),/DSH 模型参数无效/);
});

// ---------- Session controls under a DSH engine ----------
function controlsFixture({engine=()=>'codex',id=null,stored={scope:'current-account',mode:null}}={}){
  const document=createDocument(),host=document.createElement('div');document.body.append(host);
  const chip=document.createElement('button');chip.id='permissions-info';const oldIcon=document.createElement('span');oldIcon.className='ui-icon';
  const label=document.createElement('span');label.className='label';chip.append(oldIcon,label);host.append(chip);
  const query=chip.querySelector.bind(chip);chip.querySelector=selector=>selector.startsWith(':scope')?oldIcon:query(selector);
  const fast=document.createElement('input');fast.id='fast-toggle';fast.type='checkbox';host.append(fast);document.defaultView.innerHeight=900;
  const notices=[];const reads=[];
  const controller=createSessionControls({document,defaults:()=>({sandbox:'read-only'}),threadId:()=>id,model:()=>null,notice:(...args)=>notices.push(args),
    permissionStore:async input=>{reads.push(input);return stored;},engine});
  return {controller,notices,reads,label,fast,chip,document,menu:document.getElementById('permission-menu')};
}

test('a DSH conversation reports its own permission preset read-only on open threads and allows choosing presets on new drafts',async()=>{
  const h=controlsFixture({engine:()=>'dsh',id:'one',stored:{scope:'dsh-main',mode:'request',sandbox:'workspace-write'}});
  assert.deepEqual(h.controller.snapshot(),{permission:null,serviceTier:null});
  assert.deepEqual(h.controller.params(h.controller.snapshot(),'thread'),{});
  assert.deepEqual(h.controller.params(h.controller.snapshot(),'turn'),{});
  await h.controller.load('one');
  assert.deepEqual(h.reads,[{threadId:'one'}],'only the read-only preset query');
  assert.equal(h.label.textContent,'DSH · 请求批准');assert.equal(h.chip.disabled,true);assert.equal(h.fast.disabled,true);
  h.controller.adopt('created','dsh');await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.reads.at(-1),{threadId:'created'});
  h.controller.invalidate();assert.deepEqual(h.controller.snapshot(),{permission:null,serviceTier:null},'a disconnect never blocks a DSH send');
  h.menu.querySelector('[data-value="danger-full-access"]').click();
  assert.equal(h.reads.filter(row=>row.mode).length,0,'an existing DSH conversation cannot be re-approved from here');
  assert.equal(h.notices.at(-1)[0],'DSH 主引擎使用创建会话时的权限预设，不能在此更改。');

  const draft=controlsFixture({engine:()=>'dsh',id:null});
  assert.equal(draft.chip.disabled,false,'a new DSH draft allows choosing its permission preset');
  assert.deepEqual(draft.controller.params(draft.controller.snapshot(),'thread'),{});
  draft.menu.querySelector('[data-value="read-only"]').click();
  assert.equal(draft.label.textContent,'DSH · 只读');
  assert.deepEqual(draft.controller.params(draft.controller.snapshot(),'thread'),{sandbox:'read-only'});
  draft.menu.querySelector('[data-value="danger-full-access"]').click();
  assert.equal(draft.label.textContent,'DSH · 完全访问');
  assert.deepEqual(draft.controller.params(draft.controller.snapshot(),'thread'),{sandbox:'danger-full-access'});
});

test('a Codex conversation keeps its real approval fields and permission reads',async()=>{
  const draft=controlsFixture();
  assert.deepEqual(draft.controller.params(draft.controller.snapshot(),'turn'),{approvalsReviewer:'auto_review'});
  const h=controlsFixture({id:'one'});
  await h.controller.load('one');assert.equal(h.reads.length,1);
  assert.deepEqual(h.controller.params(h.controller.snapshot(),'turn'),{},'an inherited thread sends no override');
  h.menu.querySelector('[data-value="full"]').click();await new Promise(resolve=>setImmediate(resolve));
  assert.ok(h.reads.some(row=>row.mode==='full'),'an explicit Codex choice is still saved');
  assert.equal(h.chip.disabled,false);assert.notEqual(h.label.textContent,'DSH 配置');
});

// ---------- Composer: engine-aware submission ----------
const IMAGE_ID='00000000-0000-4000-8000-0000000000aa';
async function composerHarness({engine=()=>'codex',mutation,threadResult={},images=[],discardImages}={}){
  const document=createDocument();const nodes=new Map();
  const $=id=>{if(!nodes.has(id)){const n=document.createElement('div');n.id=id;n.className='hidden';nodes.set(id,n);}return nodes.get(id);};
  $('prompt').value='';$('model').value='gpt-x';$('prompt').maxLength=100000;
  const calls=[];let pending=[];let sequence=0;
  const state={thread:null,cwd:'/p',busy:false,turnId:null,owned:true,connected:true,serverInstance:INSTANCE,sending:false,loadingThread:false,uploadingImages:false,store:new ItemStore(),ledger:{activate(){},merge(){}},activeTurns:new Map(),terminalTurns:new Set(),openGeneration:1,reasoning:{override:'high',inherited:null},models:[],dshReadErrors:new Map(),dshOpenDetails:new Set()};
  const followUps=new FollowUpQueue();
  const draftList={values:()=>images,ids:()=>images.map(image=>image.id),remove(){}};
  const empty={values:()=>[],ids:()=>[],remove(){}};
  const sessionControls={
    snapshot:()=>({permission:{approvalsReviewer:'user',approvalPolicy:'on-request',sandbox:'workspace-write',sandboxPolicy:{type:'workspaceWrite'}},serviceTier:'fast'}),
    params:(snapshot,kind)=>({approvalsReviewer:'user',...(kind==='thread'?{sandbox:'workspace-write'}:{sandboxPolicy:{type:'workspaceWrite'}}),...(snapshot?.serviceTier?{serviceTier:snapshot.serviceTier}:{})}),
    mode:()=>'request',adopt:(...args)=>calls.push(['adopt',...args])};
  const composer=createComposer({document,
    session:{state,followUps,sessionFor:id=>id===state.thread?.id&&state.busy&&state.owned?{activeTurnId:state.turnId}:null,sessionControls,effectiveModel:()=>({id:'gpt-x',model:null}),engine},
    drafts:{attachmentDraft:draftList,fileAttachmentDraft:empty,attachmentPreviews:new Map(),queuedPreviews:new Map(),discardImages,clearSubmittedDraft(){},renderAttachments(){},autosizePrompt(){},selections:{entries:()=>[],consume(){},restore(){}}},
    ledger:{performMutation:async(method,params,extras={})=>{
        // The real envelope builder: an engine on anything but thread/start would throw here.
        const {onRequest,...rest}=extras;const {envelope}=makeMutation(INSTANCE,method,params,{now:NOW,uuid:uuid(++sequence),...rest});
        onRequest?.({requestId:envelope.requestId});calls.push([method,envelope]);
        if(mutation)return mutation(method,params);
        if(method==='thread/start')return {thread:{id:'t',cwd:'/p',...threadResult}};
        return method==='turn/steer'?{turnId:state.turnId}:{turn:{id:'turn-2',status:'inProgress'}};},
      pendingMutations:{storageError:null},scopedPending:(scope,options)=>options?.threadId?pending.filter(row=>row.threadId===options.threadId):pending,
      currentSendAvailability:()=>({disabled:false}),renderPendingMutations(){}},
    thread:{restoreThreadReasoning(){},rememberThread(){},loadThreads:async()=>{},syncStatus:async()=>{},resetThreadDsh(){}},
    view:{$:id=>$(id),el:(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;},notice:(...args)=>calls.push(['notice',...args]),activity(){},confirm:()=>true,updateControls(){},renderMessages(){},scheduleRender(){},scrollBottom(){},renderContext(){},openProjectDialog(){},openInlineCwd(){}}});
  const callsOf=method=>calls.filter(row=>row[0]===method);
  return {composer,state,followUps,calls,callsOf,$,setPending:rows=>{pending=rows;},setImages:rows=>{images=rows;}};
}
const notices=h=>h.calls.filter(row=>row[0]==='notice').map(row=>row[1]);
const sent=h=>h.calls.filter(row=>row[0]!=='notice'&&row[0]!=='adopt').map(row=>row[0]);

test('a DSH draft creates the conversation with engine dsh and sends no Codex model, speed or approval field',async()=>{
  const h=await composerHarness({engine:()=>'dsh',threadResult:{engine:'dsh'}});
  h.$('prompt').value='用 DSH 跑';await h.composer.send();
  const [start]=h.callsOf('thread/start'),[turn]=h.callsOf('turn/start');
  assert.deepEqual(start[1].params,{cwd:'/p'});
  assert.equal(start[1].engine,'dsh');assert.equal(start[1].permissionMode,undefined,'no Codex approval choice is stored for a DSH conversation');
  assert.deepEqual(turn[1].params,{threadId:'t',input:[{type:'text',text:'用 DSH 跑'}]},'a DSH turn resolves its own workspace from the thread');
  assert.equal(turn[1].engine,undefined,'the engine is chosen once, at thread/start');
  assert.deepEqual(h.callsOf('adopt'),[['adopt','t','dsh']]);
});

test('a Codex conversation still sends its model, effort, speed and approval fields',async()=>{
  const h=await composerHarness({threadResult:{}});
  h.$('prompt').value='照旧';await h.composer.send();
  const [start]=h.callsOf('thread/start'),[turn]=h.callsOf('turn/start');
  assert.deepEqual(start[1].params,{cwd:'/p',model:'gpt-x',approvalsReviewer:'user',sandbox:'workspace-write',serviceTier:'fast'});
  assert.equal(start[1].engine,undefined);assert.equal(start[1].permissionMode,'request');
  assert.deepEqual(turn[1].params,{threadId:'t',cwd:'/p',input:[{type:'text',text:'照旧'}],model:'gpt-x',effort:'high',approvalsReviewer:'user',sandboxPolicy:{type:'workspaceWrite'},serviceTier:'fast'});
});

test('the created thread decides the second stage: a server that returns a Codex thread receives Codex settings',async()=>{
  const h=await composerHarness({engine:()=>'dsh',threadResult:{}});
  h.$('prompt').value='服务仍是 Codex';await h.composer.send();
  const [start]=h.callsOf('thread/start'),[turn]=h.callsOf('turn/start');
  assert.deepEqual(start[1].params,{cwd:'/p'},'the DSH choice is not forced onto a Codex thread');
  assert.equal(turn[1].params.model,'gpt-x');assert.equal(turn[1].params.approvalsReviewer,'user');
  assert.deepEqual(h.callsOf('adopt'),[['adopt','t','codex']]);
});

test('an existing DSH thread never receives Codex model, speed or approval fields, and never switches engine',async()=>{
  const h=await composerHarness({engine:id=>id?'dsh':'codex'});
  h.state.thread={id:'t',cwd:'/p',engine:'dsh'};
  h.$('prompt').value='继续';await h.composer.send();
  assert.equal(h.callsOf('thread/start').length,0,'an existing conversation is never re-created on another engine');
  assert.deepEqual(h.callsOf('turn/start')[0][1].params,{threadId:'t',input:[{type:'text',text:'继续'}]});
});

// ---------- Composer: send a queued message now ----------
/** Queues two messages while the thread runs, so nothing drains on its own. */
async function queuedHarness(options={}){
  const h=await composerHarness(options);
  h.state.thread={id:'t',cwd:'/p',...(options.thread||{})};
  h.state.busy=true;h.state.turnId='turn-1';
  return h;
}
async function queueTwo(h){
  h.$('prompt').value='第一条';await h.composer.queueDraft();
  h.$('prompt').value='第二条';await h.composer.queueDraft();
  assert.deepEqual(sent(h),[],'queueing never sends');
  return h.followUps.list('t');
}
const idle=h=>{h.state.busy=false;h.state.turnId=null;};

test('queue transfer retains images, explicit removal waits for acknowledgment and an uncertain removal cannot send',async()=>{
  const requests=[],first=Promise.withResolvers();
  const h=await queuedHarness({images:[{id:IMAGE_ID,name:'a.png'}],discardImages:ids=>{requests.push(ids);if(requests.length===1)return first.promise;}});
  h.$('prompt').value='排队';await h.composer.queueDraft();
  const [row]=h.followUps.list('t'),action=label=>h.$('queue').querySelectorAll('button').find(button=>button.textContent===label);
  assert.deepEqual(requests,[]);action('移除').click();
  assert.equal(h.followUps.list('t')[0].status,'removing');
  idle(h);await h.composer.drainQueue('t');await h.composer.sendQueuedNow('t',row.id);
  first.reject(new Error('断开连接'));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.followUps.list('t')[0].status,'removeFailed');assert.equal(action('立即发送'),undefined);
  await h.composer.sendQueuedNow('t',row.id);assert.deepEqual(sent(h),[]);
  action('重试移除').click();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.followUps.list('t'),[]);assert.deepEqual(requests,[[IMAGE_ID],[IMAGE_ID]]);
  h.followUps.add('t',{text:'仅文本',images:[],files:[]});h.composer.renderQueue();action('移除').click();
  assert.deepEqual(requests,[[IMAGE_ID],[IMAGE_ID]]);assert.deepEqual(sent(h),[]);
});

test('send now steers the running turn with its expectedTurnId and reuses the queued attachments',async()=>{
  const h=await queuedHarness({thread:{},images:[{id:IMAGE_ID,name:'a.png'}]});
  const rows=await queueTwo(h);
  await h.composer.sendQueuedNow('t',rows[1].id);
  assert.deepEqual(sent(h),['turn/steer']);
  const [steer]=h.callsOf('turn/steer');
  assert.deepEqual(steer[1].params,{threadId:'t',expectedTurnId:'turn-1',input:[{type:'text',text:'第二条',text_elements:[]}]});
  assert.deepEqual(steer[1].attachmentIds,[IMAGE_ID]);
  assert.deepEqual(h.followUps.list('t').map(row=>row.text),['第一条'],'only the sent row leaves the queue');
});

test('send now starts a new turn when the thread is idle and never double-sends with the automatic drain',async()=>{
  const h=await queuedHarness({thread:{}});
  const rows=await queueTwo(h);
  idle(h);
  await Promise.all([h.composer.sendQueuedNow('t',rows[1].id),h.composer.drainQueue('t'),h.composer.drainQueue('t')]);
  assert.deepEqual(sent(h),['turn/start'],'exactly one send, even with concurrent drains');
  assert.deepEqual(h.callsOf('turn/start')[0][1].params,{threadId:'t',cwd:'/p',input:[{type:'text',text:'第二条'}],model:'gpt-x',effort:'high',approvalsReviewer:'user',sandboxPolicy:{type:'workspaceWrite'},serviceTier:'fast'});
  assert.deepEqual(h.followUps.list('t').map(row=>row.text),['第一条']);
});

test('a confirmed failure keeps the original queued row and the queue never resends it by itself',async()=>{
  const h=await queuedHarness({thread:{},mutation:()=>{throw Object.assign(new Error('服务拒绝'),{outcome:'notExecuted'});}});
  const rows=await queueTwo(h);
  idle(h);
  await h.composer.sendQueuedNow('t',rows[0].id);
  const [row]=h.followUps.list('t');
  assert.equal(row.id,rows[0].id);assert.equal(row.status,'failed');assert.equal(row.error,'服务拒绝');assert.equal(row.text,'第一条');
  assert.match(notices(h).at(-1),/立即发送未完成/);
  await h.composer.drainQueue('t');
  assert.deepEqual(sent(h),['turn/start'],'the failed row is not sent again automatically');
  assert.deepEqual(h.followUps.list('t').map(item=>item.text),['第一条','第二条']);
});

test('an unknown result keeps the row, pauses the queue, and is never sent again',async()=>{
  const h=await queuedHarness({thread:{},mutation:()=>{throw Object.assign(new Error('超时'),{outcome:'unknown'});}});
  const rows=await queueTwo(h);
  idle(h);
  await h.composer.sendQueuedNow('t',rows[0].id);
  assert.equal(h.followUps.list('t')[0].status,'unknown');assert.match(h.followUps.pausedReason('t'),/结果未知/);
  await h.composer.sendQueuedNow('t',rows[0].id);
  assert.deepEqual(sent(h),['turn/start'],'an unknown row is never sent a second time');
  assert.match(notices(h).at(-1),/结果未知/);
});

test('a pending mutation or an unowned running turn blocks send now without touching the row',async()=>{
  const pending=await queuedHarness({thread:{}});
  const rows=await queueTwo(pending);
  pending.setPending([{requestId:'x',method:'turn/start',threadId:'t',status:'pending'}]);
  await pending.composer.sendQueuedNow('t',rows[0].id);
  assert.deepEqual(sent(pending),[]);assert.equal(pending.followUps.list('t')[0].status,'queued');
  assert.match(notices(pending).at(-1),/正在同步/);
  const foreign=await queuedHarness({thread:{}});
  const foreignRows=await queueTwo(foreign);
  foreign.state.owned=false;
  await foreign.composer.sendQueuedNow('t',foreignRows[0].id);
  assert.deepEqual(sent(foreign),[]);assert.equal(foreign.followUps.list('t')[0].status,'queued');
  assert.match(notices(foreign).at(-1),/不在本窗口运行/);
});

test('a queued message of a DSH thread is sent without Codex model, speed or approval fields',async()=>{
  const h=await queuedHarness({thread:{engine:'dsh'},engine:id=>id?'dsh':'codex'});
  const rows=await queueTwo(h);
  idle(h);
  await h.composer.sendQueuedNow('t',rows[0].id);
  assert.deepEqual(h.callsOf('turn/start')[0][1].params,{threadId:'t',input:[{type:'text',text:'第一条'}]});
});

test('the queue row offers send now with an accessible name, and clicking it sends that row',async()=>{
  const h=await queuedHarness({thread:{}});
  const rows=await queueTwo(h);
  h.composer.renderQueue();
  const buttons=h.$('queue').querySelectorAll('button').filter(button=>button.textContent==='立即发送');
  assert.equal(buttons.length,2,'every queued row offers send now');
  assert.match(buttons[1].getAttribute('aria-label'),/^立即发送：第二条/);
  buttons[1].click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent(h),['turn/steer']);
  assert.deepEqual(h.followUps.list('t').map(row=>row.id),[rows[0].id]);
  const unknown=await queuedHarness({thread:{},mutation:()=>{throw Object.assign(new Error('超时'),{outcome:'unknown'});}});
  await queueTwo(unknown);idle(unknown);
  await unknown.composer.sendQueuedNow('t',unknown.followUps.list('t')[0].id);
  unknown.composer.renderQueue();
  assert.equal(unknown.$('queue').querySelectorAll('button').filter(button=>button.textContent==='立即发送').length,1,'an unknown row offers no second send');
});
