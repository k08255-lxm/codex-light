// Exercise the normal main-conversation monitor without an installed model or DSH backend.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {createServer} from '../src/server.mjs';
import {DemoClient} from '../src/demo.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const base=path.resolve('.tmp','dsh-lifecycle-browser');await mkdir(base,{recursive:true});
const root=await mkdtemp(path.join(base,'case-'));
const client=new DemoClient();
const {thread}=await client.call('thread/start',{cwd:root});thread.name='两轮子代理记录';
const {thread:other}=await client.call('thread/start',{cwd:root});other.name='另一个对话';
const item={id:'ask',type:'userMessage',content:[{type:'text',text:'检查桌面后再检查手机。'}]};
const time=minute=>Date.UTC(2026,11,6,6,minute);
const parentTurn={id:'turn',startedAt:time(-1)/1000,status:'inProgress',items:[]};
client.turns.get(thread.id).push(parentTurn);
function add(row,minute,live=false){
  const entry={turnId:parentTurn.id,item:row,startedAtMs:time(minute)-300,completedAtMs:time(minute)};
  parentTurn.items.push(row);client.items.get(thread.id).push(entry);
  if(live)client.emit('event',{method:'item/completed',params:{threadId:thread.id,...entry}});
}
const outputs={'output-A':'先检查桌面。','output-B':'接下来检查手机。',tail:'两项检查已汇总。'};
const output=(id,minute,live)=>add({id,type:'agentMessage',text:outputs[id],phase:id==='tail'?'final_answer':'commentary'},minute,live);
add(item,-1);output('output-A',0);
const app=await createServer({client,demo:true,cwd:root,projectsRoot:path.join(root,'projects'),desktopStateRoot:root,fileAttachmentRoot:path.join(root,'files'),storageRoot:path.join(root,'storage'),statisticsRoot:path.join(root,'statistics')});
await app.started;await app.projectStore.add(root,true,false);
let browser;
try {
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
  const mobile=process.env.LIFECYCLE_MOBILE==='1';
  const page=await browser.newPage({viewport:mobile?{width:407,height:886}:{width:1440,height:900},deviceScaleFactor:mobile?2656/886:1,isMobile:mobile,hasTouch:mobile,locale:'zh-CN'});
  if(mobile)await page.addInitScript(()=>{window.CodexLightNative={isNativeApp:()=>true,setToolbarIntegrated(){}};});
  const errors=[], detailReads=[], monitorReads=[];
  page.on('pageerror',error=>errors.push(error.message));
  // The fixture server keeps all backend reads synthetic. Enable the normal browser monitor,
  // then supply the same read-only HTTP contract as the local bridge.
  await page.route('**/api/status',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),demo:false}});
  });
  const agentId='fixture-worker';
  const runs=[{agentId,runId:'g1',taskTurn:1,task:'检查桌面',startedAt:new Date(time(1)).toISOString(),status:'running'}];
  await page.route('**/api/dsh/monitor',async route=>{
    const {threadId}=route.request().postDataJSON();monitorReads.push(threadId);
    const active=threadId===thread.id;
    const last=runs.at(-1);
    await route.fulfill({json:{threadId,result:{items:active?[{agent_id:agentId,name:'验收助手',status:last.status,updated_at:last.endedAt||last.startedAt}]:[]},runs:active?runs:[],checkedAt:new Date().toISOString()}});
  });
  await page.route('**/api/dsh/read',route=>{
    const {kind,threadId,agentId}=route.request().postDataJSON();
    if(kind==='changes')return route.fulfill({json:{threadId,agentId,result:{agent_id:agentId,events:[],next_cursor:0,has_more:false}}});
    detailReads.push(kind);return route.fulfill({status:409,json:{error:'此用例没有打开子代理详情'}});
  });
  await page.addLocatorHandler(page.locator('#first-theme[open]'),()=>page.locator('#first-theme button[type=submit]').click());
  await page.goto(app.url);
  const selectThread=async t=>{
    if(mobile)await page.locator('#rail-sidebar').click();
    await page.locator('button.project-group-thread').filter({hasText:t.name}).click();
  };
  await selectThread(thread);
  const cards=page.locator('#messages .agent-lifecycle-event');
  const first=cards.filter({hasText:'第 1 轮'}),second=cards.filter({hasText:'第 2 轮'});
  const wait=(locator,status)=>locator.filter({hasText:status}).waitFor({timeout:25000});
  async function assertLayout(expected){
    const anchors=await page.locator('#messages').evaluate((host,labels)=>{
      const rows=[];
      for(const node of host.querySelectorAll('[data-item-id],.agent-lifecycle-event')){
        const id=node.dataset.itemId;
        if(Object.hasOwn(labels,id)){
          const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);let text;
          while((text=walker.nextNode())&&!text.textContent.includes(labels[id])){}
          if(!text)throw Error('主会话输出未显示 '+id);
          const range=document.createRange();range.selectNodeContents(text);const {top,bottom}=range.getBoundingClientRect();rows.push({id,top,bottom});
        }else if(node.classList.contains('agent-lifecycle-event')){
          const {top,bottom}=node.getBoundingClientRect();
          rows.push({id:'run-'+/第 (\d+) 轮/.exec(node.innerText)?.[1],top,bottom});
        }
      }
      return rows;
    },outputs);
    assert.deepEqual(anchors.map(row=>row.id),expected);
    for(const [i,a] of anchors.entries()){
      assert.ok(a.bottom>a.top,'rendered '+a.id);
      if(i)assert.ok(a.top+1>=anchors[i-1].bottom,'visual order '+anchors[i-1].id+' before '+a.id);
    }
  }
  await wait(first,'进行中');assert.equal(await cards.count(),1);await assertLayout(['output-A','run-1']);
  await first.evaluate(node=>window.firstRunCard=node);
  output('output-B',6,true);
  Object.assign(runs[0],{status:'completed',endedAt:new Date(time(5)).toISOString()});
  runs.push({agentId,runId:'g2',taskTurn:2,task:'检查手机',startedAt:new Date(time(7)).toISOString(),status:'running'});
  await wait(first,'已完成');await wait(second,'进行中');assert.equal(await cards.count(),2);assert.equal(await first.evaluate(node=>node===window.firstRunCard),true);
  await second.evaluate(node=>window.secondRunCard=node);
  await assertLayout(['output-A','run-1','output-B','run-2']);
  assert.match(await first.innerText(),/验收助手/);assert.match(await second.innerText(),/验收助手/);
  output('tail',9,true);
  for(const [n,tool] of [[1,'dsh_wait'],[2,'dsh_status']])add({id:'late-'+n,type:'mcpToolCall',server:'dsh_subagent',tool,
    arguments:{agent_id:agentId},status:'completed',result:{structuredContent:{agent_id:agentId,generationId:'g'+n,status:'completed'}}},10+n,true);
  Object.assign(runs[1],{status:'completed',endedAt:new Date(time(8)).toISOString()});
  Object.assign(parentTurn,{status:'completed',completedAt:time(13)/1000});
  client.emit('event',{method:'turn/completed',params:{threadId:thread.id,turnId:parentTurn.id,turn:parentTurn}});
  await wait(second,'已完成');assert.equal(await cards.filter({hasText:'已完成'}).count(),2);
  const expected=['output-A','run-1','output-B','run-2','tail'];
  await assertLayout(expected);
  assert.equal(await first.evaluate(node=>node===window.firstRunCard),true);
  assert.equal(await second.evaluate(node=>node===window.secondRunCard),true);
  assert.equal(await page.locator('#details').isVisible(),false);
  await selectThread(other);await page.waitForFunction(()=>document.querySelector('#thread-title').textContent==='另一个对话');
  assert.equal(await cards.count(),0);
  const before=monitorReads.filter(id=>id===thread.id).length;
  // Rebuild the main transcript with the persisted receipts and run timestamps alone.
  await page.evaluate(()=>sessionStorage.clear());await page.goto('about:blank');await page.goto(app.url);
  await selectThread(thread);await wait(first,'已完成');await wait(second,'已完成');
  assert.equal(await cards.count(),2);await assertLayout(expected);
  assert.ok(monitorReads.filter(id=>id===thread.id).length>before);
  const picture=await page.screenshot({path:path.join(base,mobile?'reopened-2-runs-phone.png':'reopened-2-runs.png')});
  assert.deepEqual([picture.readUInt32BE(16),picture.readUInt32BE(20)],mobile?[1220,2656]:[1440,900]);
  assert.deepEqual(detailReads,[]);assert.deepEqual(errors,[]);
  console.log('PASS both runs appear under their own parent output; late receipts keep both DOM buttons in place, reopening restores the same visual order, and no detail is requested.');
}finally{await browser?.close();await app.close();client.close();}
