// Real-browser scenario for the DSH subagent detail: reopening an agent must show what was already
// read, keep its reading position, expansion and focus, and refresh incrementally.
// Run with NODE_PATH pointing at a playwright install and CHROMIUM_PATH at a Chrome binary:
//   NODE_PATH=.tmp/frontend-acceptance/node_modules CHROMIUM_PATH="C:\Program Files\Google\Chrome\Application\chrome.exe" node test/ui-dsh-detail-cache.mjs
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
   const [{createAgentInspector},{mergeDshEvents}]=await Promise.all([import('/ui/agent-inspector.js'),import('/dsh.js')]);
   const el=(tag,cls,text)=>{const node=document.createElement(tag);node.className=cls||'';if(text!=null)node.textContent=text;return node;};
   const container=el('aside','inspector-body');container.id='fixture-scroller';
   Object.assign(container.style,{position:'fixed',top:'24px',left:'24px',width:'620px',height:'260px',overflow:'auto',background:'white',zIndex:'5000'});
   const host=el('div','agent-inspector-content');container.append(host);document.body.append(container);
   const call=(id,summary,turn=1)=>({event_id:id,seq:id,taskTurn:turn,type:'tool/call',summary});
   const result=(id,callId,status='completed',turn=1)=>({event_id:id,seq:id,taskTurn:turn,type:'tool/result',summary:{callId,status}});
   const reads=Array.from({length:24},(_,n)=>call(n+1,{name:'read',path:`src/file-${n}.js`,callId:`r${n}`}));
   const agents={
    a:mergeDshEvents([],[
      {event_id:98,seq:98,taskTurn:1,type:'assistant/message',scope:'root',text:'第一段公开进度。\n\n第二段公开进度。'},
      ...reads,
      call(100,{name:'todo_write',callId:'p1',todoPlan:{total:3,completed:1,truncated:false,steps:[{step:'一',status:'completed'},{step:'二',status:'in_progress'},{step:'三',status:'pending'}]}}),
      result(101,'p1'),
      call(102,{name:'read_image',path:'C:/proj/docs/shot.png',callId:'i1'}),result(103,'i1'),
      call(104,{name:'todo_write',callId:'p2',todoPlan:{total:2,completed:2,steps:[{step:'甲',status:'completed'},{step:'乙',status:'completed'}]}}),result(105,'p2','failed'),
      {event_id:106,seq:106,taskTurn:1,type:'assistant/message',scope:'root',text:'第三段公开进度。'},
    ],{limit:Infinity}),
    b:mergeDshEvents([],[call(1,{name:'pwsh',command:'npm test',callId:'b1'}),result(2,'b1')],{limit:Infinity}),
   };
   const state={connected:true,serverInstance:'fixture',thread:{id:'parent'},dshReadErrors:new Map(),store:{values:()=>[]}};
   const tasks=['a','b'].map(agentId=>({threadId:'parent',agentId,name:agentId,status:'completed'}));
   const dshLive={selectedAgentId:null,selectAgent(id){this.selectedAgentId=id;},pinVisibleHistory(){},
    snapshot(){const events=this.selectedAgentId?agents[this.selectedAgentId]:null;
     return {selectedAgentId:this.selectedAgentId,actionable:true,selected:events?{events:events.map(event=>({...event})),has_more:false,syncing_history:false,event_loading:false,status_loading:false}:null};}};
   const inspector=createAgentInspector({document,state,host,el,dshTasks:{values:()=>tasks,editChangesByCall:()=>new Map()},dshLive,
    readDshTask:async()=>{},
    readToolDetail:async(owner,agent,eventId,resultIds)=>{
     const event=agents[agent].find(row=>String(row.event_id)===String(eventId));
     if(event?.todoPlan)return {name:'todo_write',todoPlan:event.todoPlan,arguments:{},status:'completed',resultId:resultIds[0]};
     return {name:'read',arguments:{file_path:`src/file-${eventId-1}.js`},status:'completed',output:'file body',resultId:resultIds[0]};
    },
    rpc:async()=>({})});
   window.fixture={inspector,agents,state,dshLive,mergeDshEvents};
   inspector.render();
  });
  const panel=page.locator('#fixture-scroller');
  const records=panel.locator('.agent-tool-record');

  // --- A: open, expand, scroll, focus, leave, return ---
  await panel.locator('[data-agent-id="a"]').click();
  await panel.locator('.agent-operation-summary').first().click();
  await records.first().locator('summary').click();
  await records.first().locator('.step-detail').waitFor();
  const itemId=await records.first().getAttribute('data-item-id');
  const before=await panel.evaluate(node=>{node.scrollTop=120;return node.scrollTop;});
  await records.first().locator('summary').focus();
  await panel.getByRole('button',{name:'返回子代理列表'}).click();
  await panel.locator('[data-agent-id="a"]').click();
  const text=await panel.textContent();
  assert.doesNotMatch(text,/正在读取…|尚无内容/,'the cached detail is drawn at once');
  assert.equal(await records.first().evaluate(node=>node.open),true,'expansion survives leaving and returning');
  assert.equal(await panel.evaluate(node=>node.scrollTop),before,'the reading position is kept');
  assert.equal(await records.first().getAttribute('data-item-id'),itemId);
  assert.equal(await records.first().evaluate(node=>document.activeElement===node.querySelector('summary')),true,'focus returns to the same record');
  console.log('PASS: reopening an agent restores its cached detail, position, expansion and focus');

  // --- B keeps its own view, A comes back unchanged ---
  await panel.getByRole('button',{name:'返回子代理列表'}).click();
  await panel.locator('[data-agent-id="b"]').click();
  assert.match(await panel.textContent(),/npm test/);
  assert.equal(await records.first().evaluate(node=>node.open),false,'the other agent starts from its own state');
  await panel.getByRole('button',{name:'返回子代理列表'}).click();
  await panel.locator('[data-agent-id="a"]').click();
  assert.equal(await records.first().evaluate(node=>node.open),true);
  assert.equal(await panel.evaluate(node=>node.scrollTop),before);
  console.log('PASS: each agent keeps its own view');

  // --- an incremental refresh adds content without moving the reader ---
  await page.evaluate(()=>{const {agents,mergeDshEvents}=window.fixture;
   agents.a=mergeDshEvents(agents.a,[{event_id:200,seq:200,taskTurn:1,type:'tool/call',summary:{name:'read',path:'src/new.js',callId:'n1'}},{event_id:201,seq:201,taskTurn:1,type:'tool/result',summary:{callId:'n1',status:'completed'}}],{limit:Infinity});
   window.fixture.inspector.render();});
  assert.match(await panel.textContent(),/src\/new\.js/);
  assert.equal(await records.first().evaluate(node=>node.open),true);
  assert.equal(await panel.evaluate(node=>node.scrollTop),before);
  console.log('PASS: a refresh adds content without moving the reader');

  // --- a background refresh must not empty a selection that crosses a collapsed group ---
  for(const summary of await panel.locator('details.agent-operation-group[open] > summary').all())await summary.click();
  const selected=await page.evaluate(()=>{
   const paragraphs=document.querySelectorAll('#fixture-scroller .agent-markdown p');
   const range=document.createRange();range.setStart(paragraphs[0].firstChild,0);range.setEnd(paragraphs[paragraphs.length-1].firstChild,paragraphs[paragraphs.length-1].firstChild.length);
   const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
   const before=getSelection().toString();
   window.fixture.inspector.render();
   return {before,after:getSelection().toString(),select:getComputedStyle(document.querySelector('#fixture-scroller .agent-operation-summary')).userSelect};
  });
  assert.equal(selected.select,'none');
  assert.match(selected.before,/第一段公开进度/);
  assert.doesNotMatch(selected.before,/项操作|file-0\.js/,'disclosure captions stay out of the selected text');
  assert.match(selected.after,/第一段公开进度/,'a re-render keeps the reader selection');
  assert.match(selected.after,/第三段公开进度/);
  const copied=page.evaluate(()=>new Promise(resolve=>{
   document.addEventListener('copy',event=>Object.defineProperty(event,'clipboardData',{value:new DataTransfer()}),{capture:true,once:true});
   window.addEventListener('copy',event=>{resolve(event.clipboardData.getData('text/plain'));event.preventDefault();},{once:true});
  }));
  await page.keyboard.press('Control+c');
  const plain=await copied;
  assert.match(plain,/第一段公开进度/,'the copy still carries the selected text');
  assert.match(plain,/第三段公开进度/);
  console.log('PASS: a background re-render keeps the selection and the copy');

  // --- todo plans and image views ---
  const plan=panel.locator('.agent-tool-record',{hasText:'已完成 1/3'});
  assert.equal(await plan.count(),1);
  const planGroup=plan.locator('xpath=ancestor::details[contains(@class,"agent-operation-group")]').first();
  if(await planGroup.count()&&!await planGroup.evaluate(node=>node.open))await planGroup.locator(':scope > summary').click();
  assert.match(await plan.textContent(),/已更新计划/);
  await plan.locator('summary').click();
  assert.match(await plan.textContent(),/✓ 一/);
  assert.match(await plan.textContent(),/› 二/);
  const failed=panel.locator('.agent-tool-record',{hasText:'更新计划失败'});
  assert.equal(await failed.count(),1,'a failed plan write is never presented as an update');
  assert.doesNotMatch(await failed.textContent(),/已更新计划/);
  const image=panel.locator('.agent-tool-record',{hasText:'shot.png'});
  assert.equal(await image.count(),1);
  assert.match(await image.textContent(),/已查看图像/);
  assert.doesNotMatch(await image.textContent(),/已调用/);
  console.log('PASS: todo plans reuse the plan presentation and image views keep their file name');

  // --- a server switch drops every remembered view ---
  await page.evaluate(()=>{window.fixture.state.serverInstance='other';window.fixture.inspector.render();});
  await panel.locator('[data-agent-id="a"]').click();
  assert.equal(await records.first().evaluate(node=>node.open),false,'expansion does not leak across a server switch');
  assert.deepEqual(errors,[]);
  console.log('PASS: a server switch drops remembered views and no page errors occurred');
}finally{await browser?.close();await app.close();}
