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
client.turns.get(thread.id).push({id:'turn',status:'completed',items:[item]});
client.items.get(thread.id).push({turnId:'turn',item});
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
  const runs=[{agentId,runId:'g1',taskTurn:1,task:'检查桌面',startedAt:'2026-12-06T06:00:00Z',endedAt:'2026-12-06T06:05:00Z',status:'completed'}];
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
  await wait(first,'已完成');assert.equal(await cards.count(),1);
  await first.evaluate(node=>window.firstRunCard=node);
  runs.push({agentId,runId:'g2',taskTurn:2,task:'检查手机',startedAt:'2026-12-06T06:10:00Z',status:'running'});
  await wait(second,'进行中');assert.equal(await cards.count(),2);assert.equal(await first.evaluate(node=>node===window.firstRunCard),true);
  assert.match(await first.innerText(),/验收助手/);assert.match(await second.innerText(),/验收助手/);
  Object.assign(runs[1],{status:'completed',endedAt:'2026-12-06T06:15:00Z'});
  await wait(second,'已完成');assert.equal(await cards.filter({hasText:'已完成'}).count(),2);
  assert.equal(await page.locator('#details').isVisible(),false);
  await selectThread(other);await page.waitForFunction(()=>document.querySelector('#thread-title').textContent==='另一个对话');
  assert.equal(await cards.count(),0);
  const before=monitorReads.filter(id=>id===thread.id).length;
  await selectThread(thread);await wait(first,'已完成');await wait(second,'已完成');
  assert.equal(await cards.count(),2);
  assert.ok(monitorReads.filter(id=>id===thread.id).length>before);
  const picture=await page.screenshot({path:path.join(base,mobile?'reopened-2-runs-phone.png':'reopened-2-runs.png')});
  assert.deepEqual([picture.readUInt32BE(16),picture.readUInt32BE(20)],mobile?[1220,2656]:[1440,900]);
  assert.deepEqual(detailReads,[]);assert.deepEqual(errors,[]);
  console.log('PASS main conversation recovers both runs of a single agent, updates its running and completed cards, and never requests detail.');
}finally{await browser?.close();await app.close();client.close();}
