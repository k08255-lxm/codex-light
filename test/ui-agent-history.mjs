import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from '../src/server.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const app=await createServer({demo:true});
await app.started;
let browser;
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
 const page=await browser.newPage({viewport:{width:1280,height:820}});
 await page.addLocatorHandler(page.locator('#first-theme[open]'),()=>page.locator('#first-theme button[type=submit]').click());
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(app.url);
 await page.evaluate(async()=>{
  const [{createAgentInspector},{DshLiveMonitor},{mergeDshEvents}]=await Promise.all([import('/ui/agent-inspector.js'),import('/dsh-live.js'),import('/dsh.js')]);
  const el=(tag,cls,text)=>{const node=document.createElement(tag);node.className=cls||'';if(text)node.textContent=text;return node;};
  const container=el('aside','inspector-body');container.id='fixture-scroller';
  Object.assign(container.style,{position:'fixed',top:'24px',left:'24px',width:'620px',height:'500px',overflow:'auto',background:'white',zIndex:'5000'});
  const host=el('div','agent-inspector-content');container.append(host);document.body.append(container);
  const command=(id,text)=>({id,type:'commandExecution',status:'completed',command:text,aggregatedOutput:`output ${text}`});
  const turn=(id,items)=>({id,status:'completed',items});
  const two=[turn('two-old',[{id:'before-tool',type:'agentMessage',text:'Before the tool'},command('first-command','old task command'),{id:'two-first-message',type:'agentMessage',text:'Two-task previous output'}]),turn('two-new',[{id:'two-second-message',type:'agentMessage',text:'Two-task latest output'}])];
  const long=Array.from({length:4},(_,n)=>{
   const items=Array.from({length:n===0?125:12},(_,m)=>({id:`long-${n}-text-${m}`,type:'agentMessage',text:n===0?`Historical event ${m}`:`Recent ${n} event ${m}`}));
   return turn(`long-${n}`,items);
  });
  const state={connected:true,serverInstance:'fixture',thread:{id:'parent'},dshReadErrors:new Map(),store:{values:()=>[{
   id:'spawn',type:'collabAgentToolCall',tool:'spawnAgent',receiverThreadIds:['two','long'],agentsStates:{two:{status:'completed'},long:{status:'completed'}}
  }]}};
  let retry=true,inspection;
  const originalRows=state.store.values;
  window.startChild=(id='new-child')=>{
   state.store.values=()=>[...originalRows(),{id:'child-start',type:'subAgentActivity',kind:'started',agentThreadId:id}];
   inspection.render();inspection.open(id,'native');
  };
  const calls=[];window.fixtureHistoryCalls=calls;
  const detailReads=[];
  const tasks={values:()=>[{threadId:'parent',agentId:'delegated',name:'DSH example',status:'completed'}],
   // The bridge verified this edit from the subagent's own successful result; arguments alone never count.
   editChangesByCall:()=>new Map([['edit-1',[{path:'public/example.css',kind:{type:'update'},diffFormat:'fragment',lineStats:{added:1,removed:1},
     diff:'已应用的编辑片段（无完整文件行号）\n'+Array.from({length:120},(_,n)=>' context line '+n).join('\n')+'\n-margin: 0\n+margin: 4px'}]]])};
  const dsh=new DshLiveMonitor({historyPaging:true,onChange:()=>inspection?.render(),api:async(route,input)=>{
   if(input.kind==='status')return {result:{agent_id:'delegated',status:'completed'}};
   if(input.kind==='history'){
    const items=input.before?Array.from({length:70},(_,index)=>({event_id:index+1,seq:index+1,taskTurn:1,type:'assistant/message',text:'DSH older event '+index})):
      [{event_id:91,taskTurn:2,type:'tool/call',summary:{name:'read',path:'src/example.js',callId:'r'}},
       {event_id:92,taskTurn:2,type:'tool/call',summary:{name:'pwsh',command:'git status',callId:'p'}},
       {event_id:93,taskTurn:2,type:'tool/result',summary:{callId:'p',status:'failed'}},
       {event_id:94,taskTurn:2,type:'tool/result',summary:{callId:'r',status:'completed'}},
       {event_id:95,taskTurn:2,type:'tool/result',summary:{}},
       {event_id:96,taskTurn:2,type:'tool/call',summary:{name:'edit',callId:'edit-1'}},
       {event_id:97,taskTurn:2,type:'tool/result',summary:{}},
       {event_id:101,seq:101,taskTurn:2,type:'assistant/final',text:'DSH previous task output'},...Array.from({length:70},(_,index)=>({event_id:102+index,seq:102+index,taskTurn:3,type:'assistant/message',text:'DSH latest event '+index}))];
    return {threadId:'parent',agentId:'delegated',result:{direction:'backward',agent_id:'delegated',events:items,tail_cursor:171,before_cursor:input.before?null:101,has_older:!input.before}};
   }
   if(input.kind==='events')return {result:{events:[],next_cursor:171,has_more:false}};
   return {result:{items:[]}};
  }});
  inspection=createAgentInspector({document,state,host,dshTasks:tasks,dshLive:dsh,rpc:async(method,params)=>{
   calls.push({method,params});
   if(params.threadId==='denied-child')throw new Error('无权限读取会话记录');
   if(['new-child','empty-child'].includes(params.threadId)){
    if(params.threadId==='empty-child'||!window.childRecordReady)throw new Error('failed to read thread: failed to read session metadata: rollout at C:/fixture/child.jsonl is empty');
    if(method==='thread/turns/list')return {data:[turn('new-turn',[{id:'first-entry',type:'agentMessage',text:'First child record'}])],nextCursor:null};
   }
   if(method==='thread/read')return {thread:{id:params.threadId,model:'gpt-fixture'}};
   if(method!=='thread/turns/list')throw new Error('Unexpected operation '+method);
   const source=params.threadId==='two'?two:long;
   if(params.cursor&&retry){retry=false;throw new Error('fixture retryable error');}
   const start=params.cursor?Number(params.cursor):0;
   return {data:[...source].reverse().slice(start,start+params.limit),nextCursor:start+params.limit<source.length?String(start+params.limit):null};
  },readDshTask:async()=>{},readToolDetail:async(parent,agent,event,results)=>{
    detailReads.push({parent,agent,event,results});
    if(event===96)return {name:'edit',arguments:{file_path:'public/example.css',old_string:'margin: 0',new_string:'margin: 4px'},status:'completed',output:'Edit applied',resultId:results[0]};
    if(parent!=='parent'||agent!=='delegated'||event!==91||results.join(',')!=='94')throw Error('unexpected detail query');
    return {name:'read',arguments:{file_path:'src/example.js',offset:12},status:'completed',output:'Loaded from the DSH tool result',resultId:94};
  },el});
  window.fixtureHistory=inspection;
  window.pushDshEvent=(...events)=>{const agent=dsh.agents.get('delegated');agent.events=mergeDshEvents(agent.events,events,{limit:Infinity});inspection.render();};
  window.fixtureDetailReads=()=>detailReads;
  dsh.setContext({threadId:'parent',serverInstance:'fixture',connected:true,visible:true});
  inspection.render();
 });
 const panel=page.locator('#fixture-scroller');
 await panel.locator('[data-agent-id="two"]').click();
 await panel.getByText('Two-task latest output',{exact:true}).waitFor();
 assert.equal(await panel.locator('.agent-run').count(),2);
 await panel.locator('[data-turn-id="two-old"] summary').first().click();
 await panel.locator('[data-turn-id="two-old"] details[open]').waitFor();
 await panel.getByText('Two-task previous output',{exact:true}).waitFor();
 const group=panel.locator('.agent-operation-summary').first();
 if(await group.evaluate(n=>n.parentElement.open))await group.click();
 assert.equal(await group.getAttribute('aria-label'),'1 项操作，已运行 old task command');
 assert.equal(await group.locator('.agent-operation-latest').getAttribute('data-caption'),'已运行 old task command');
 const native=await group.evaluate(summary=>{
  const [before,after]=summary.closest('.agent-run').querySelectorAll('.agent-markdown p');
  getSelection().setBaseAndExtent(before.firstChild,0,after.firstChild,after.firstChild.length);
  return {text:getSelection().toString(),select:getComputedStyle(summary).userSelect};
 });
 assert.equal(native.select,'none');assert.doesNotMatch(native.text,/项操作|old task command/);
 const copy=page.evaluate(()=>new Promise(resolve=>{
  document.addEventListener('copy',e=>Object.defineProperty(e,'clipboardData',{value:new DataTransfer()}),{capture:true,once:true});
  window.addEventListener('copy',e=>{resolve(e.clipboardData.getData('text/plain'));e.preventDefault();},{once:true});
 }));
 await page.keyboard.press('Control+c');
 assert.equal(await copy,'Before the tool\n\nTwo-task previous output');
 await group.click();assert.ok(await group.evaluate(n=>n.parentElement.open));await group.click();
 console.log('PASS: same native agent shows both tasks immediately, and the first task remains readable and expandable');
 await panel.getByRole('button',{name:'返回子代理列表'}).click();
 await panel.locator('[data-agent-id="long"]').click();
 await panel.getByText('Recent 3 event 11',{exact:true}).waitFor();
 await panel.evaluate(node=>{node.scrollTop=0;node.dispatchEvent(new WheelEvent('wheel',{deltaY:-90,bubbles:true}));});
 await panel.getByText(/fixture retryable error/).waitFor();
 const anchor=await panel.evaluate(async node=>{
  const {captureHistoryAnchor}=await import('/ui/history-auto-load.js');
  node.scrollTop=0;
  const {itemId,offset}=captureHistoryAnchor(node);
  return {itemId,offset};
 });
 await panel.getByRole('button',{name:'重试加载更早的任务'}).click();
 await panel.getByText('Historical event 124',{exact:true}).waitFor();
 assert.equal(await panel.locator('.agent-history-controls').count(),0);
 assert.equal(await panel.locator('[data-turn-id="long-0"] .agent-markdown').count(),125);
 const restored=await panel.locator(`[data-item-id="${anchor.itemId}"]`).evaluate(node=>node.getBoundingClientRect().top-node.closest('.inspector-body').getBoundingClientRect().top);
 assert.ok(Math.abs(restored-anchor.offset)<4,`scroll anchor ${anchor.offset} -> ${restored}`);
 console.log('PASS: upward history paging retries, preserves position and restores well over 100 native items');
 await panel.getByRole('button',{name:'返回子代理列表'}).click();
 await panel.locator('[data-agent-id="delegated"]').click();
 await panel.getByText('DSH previous task output',{exact:true}).waitFor();
 assert.equal(await panel.locator('.agent-run').count(),2);
 await panel.locator('.agent-operation-summary').click();
 const operations=panel.locator('.agent-tool-record');
 assert.equal(await operations.count(),3);
 assert.match(await operations.nth(0).textContent(),/已读取.*src\/example\.js/);
 assert.match(await operations.nth(1).textContent(),/git status.*失败/);
 // The bridge-verified change record is what makes an edit a file row with counts.
 assert.match(await operations.nth(2).textContent(),/已编辑.*example\.css/);
 assert.match(await operations.nth(2).locator('.step-change-stats').textContent(),/\+1-1/);
 assert.equal(await operations.nth(1).locator('.step-change-stats').count(),0,'a failed call counts no file');
 // First expansion shows what the row already knows before the detail read resolves.
 await operations.nth(0).locator('summary').click();
 assert.match(await operations.nth(0).textContent(),/src\/example\.js/);
 await operations.nth(0).getByText('Loaded from the DSH tool result',{exact:true}).waitFor();
 assert.match(await operations.nth(0).textContent(),/offset.*12/s);
 assert.doesNotMatch(await operations.nth(0).textContent(),/正在读取工具详情/);
 await operations.nth(2).locator('summary').click();
 await operations.nth(2).locator('.diff-view').waitFor();
 assert.match(await operations.nth(2).locator('.diff-view').textContent(),/-margin: 0/);
 assert.match(await operations.nth(2).locator('.diff-view').textContent(),/\+margin: 4px/);
 // A later result for the same edit and a new operation arrive while both records are expanded.
 await operations.nth(0).locator('summary').focus();
 const kept=await operations.nth(2).locator('.diff-view').evaluate(node=>{node.scrollTop=80;return node.scrollTop;});
 await page.evaluate(()=>window.pushDshEvent({event_id:174,seq:174,taskTurn:2,type:'tool/result',summary:{callId:'edit-1',status:'completed'}},{event_id:172,seq:172,taskTurn:3,type:'tool/call',summary:{name:'pwsh',command:'npm test',callId:'later'}},{event_id:173,seq:173,taskTurn:3,type:'tool/result',summary:{callId:'later',status:'completed'}}));
 assert.ok(await operations.nth(0).evaluate(n=>n.open));
 assert.ok(await operations.nth(2).evaluate(n=>n.open));
 assert.match(await operations.nth(0).textContent(),/Loaded from the DSH tool result/);
 assert.match(await operations.nth(2).textContent(),/-margin: 0/);
 assert.equal(await operations.nth(2).locator('.diff-view').evaluate(node=>node.scrollTop),kept,'the diff keeps its reading position');
 assert.equal(await operations.nth(0).evaluate(node=>document.activeElement===node.querySelector('summary')),true);
 assert.equal(await operations.count(),4);
 assert.equal(await page.evaluate(()=>window.fixtureDetailReads().filter(read=>read.event===91).length),1,'a read call is not fetched twice');
 await page.evaluate(()=>window.fixtureHistory.render());
 assert.ok(await operations.nth(0).evaluate(n=>n.open));
 assert.ok(await operations.nth(2).evaluate(n=>n.open));
 assert.equal(await panel.getByRole('button',{name:'加载更早的任务'}).count(),0);
 await panel.evaluate(node=>{node.scrollTop=0;node.dispatchEvent(new WheelEvent('wheel',{deltaY:-90,bubbles:true}));});
 await panel.getByText('DSH older event 0',{exact:true}).waitFor();
 assert.equal(await panel.locator('.agent-history-controls').count(),0);
 assert.ok(await panel.locator('.agent-run .agent-markdown').count()>100);
 assert.deepEqual(await panel.locator('.agent-run .agent-run-heading strong').allTextContents(),['任务 1','任务 2','任务 3']);
 assert.ok((await page.evaluate(()=>window.fixtureHistoryCalls)).every(call=>['thread/read','thread/turns/list'].includes(call.method)));
 assert.deepEqual(errors,[]);
 console.log('PASS: DSH old task pages retain more than 100 events in chronological task groups');
 await page.evaluate(()=>window.startChild());
 await panel.getByText('正在等待子代理写入首条记录…',{exact:true}).waitFor();
 assert.equal(await panel.locator('.inline-error').count(),0);
 await page.evaluate(()=>{window.childRecordReady=true;});
 await panel.getByText('First child record',{exact:true}).waitFor({timeout:6500});
 assert.equal(await panel.locator('.inline-error').count(),0);
 console.log('PASS: opening a just-started native child waits for its first record and retries automatically');
 await page.evaluate(()=>window.startChild('empty-child'));
 await panel.getByText('正在等待子代理写入首条记录…',{exact:true}).waitFor();
 await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+31000;window.fixtureHistory.refresh();});
 await panel.getByText('子代理的会话记录仍为空，可点刷新重试。',{exact:true}).waitFor();
 await page.evaluate(()=>window.startChild('denied-child'));
 await panel.getByText('无权限读取会话记录',{exact:true}).waitFor();
 console.log('PASS: a persistently empty rollout shows a retry action; unrelated errors remain visible immediately');
}finally{await browser?.close();await app.close();}
