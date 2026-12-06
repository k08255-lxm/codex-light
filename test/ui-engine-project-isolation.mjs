// Run explicitly with headless Chrome. All projects, threads and SDK calls are local fixtures.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {createServer} from '../src/server.mjs';
import {DemoClient} from '../src/demo.mjs';

const {chromium}=createRequire(import.meta.url)('playwright-core');
const work=path.resolve('.tmp');await mkdir(work,{recursive:true});
const root=await mkdtemp(path.join(work,'engine-project-isolation-'));
assert.equal(path.dirname(path.resolve(root)),work);
const projects=path.join(root,'projects'),legacy=path.join(root,'legacy-codex-project'),dsh=path.join(root,'dsh-saved-project'),shared=path.join(root,'both-engines');
const codexEmpty=path.join(root,'codex-empty'),dshEmpty=path.join(root,'dsh-empty');
await Promise.all([projects,legacy,dsh,shared,codexEmpty,dshEmpty].map(dir=>mkdir(dir)));
const oldId='a'.repeat(32),sharedId='b'.repeat(32);
await writeFile(path.join(projects,'projects.json'),JSON.stringify({version:1,selectedId:oldId,
  projects:[{id:oldId,path:legacy,name:'Legacy Codex folder'},{id:sharedId,path:shared,name:'both-engines'},{id:'c'.repeat(32),path:codexEmpty,name:'Saved-only legacy project'}]}),'utf8');
const client=new DemoClient(),sdkPrompts=[],sdkCancels=[];
const demoCall=client.call.bind(client);
client.call=async(method,params,...args)=>{
  const result=await demoCall(method,params,...args);
  // Keep the Codex fixture working while its conversation is in the background.
  if(method==='turn/start')for(const timer of client.timers.get(result.turn.id)??[])clearTimeout(timer);
  return result;
};
const dshMainLauncher={status:()=>({available:true}),async open(t){
  const runtime=new EventEmitter();
  runtime.request=async(method,p)=>{
    if(method==='initialize')return {};
    if(method==='session/prepare')return {session_id:t.id,cwd:t.cwd,permission:t.permission,preset:'standard'};
    if(method==='session/rename')return {title:p.title};
    if(method==='session/prompt'){sdkPrompts.push({id:t.id,input:p});return {messageId:randomUUID()};}
    if(method==='session/cancel'){sdkCancels.push(t.id);return {status:'idle'};}
    throw Error('Unexpected SDK method '+method);
  };
  runtime.close=async()=>{runtime.exited=true;runtime.emit('exit');};return {runtime,provider:'fixture',model:'fixture'};
}};
const app=await createServer({client,demo:true,cwd:root,projectsRoot:projects,desktopStateRoot:path.join(root,'desktop'),
  statisticsRoot:path.join(root,'stats'),fileAttachmentRoot:path.join(root,'attachments'),dshMainLauncher});
await app.started;let browser;
const request=async(route,body)=>{
  const res=await fetch(app.origin+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+app.token,'Content-Type':'application/json'},...(body&&{body:JSON.stringify(body)})});
  const data=await res.json();assert.equal(res.status,200,route+' '+(data.error??''));return data;
};
const rpc=(method,params,extra={})=>request('/api/rpc',{method,params,...extra});
const mutation=()=>({requestId:app.operations.serverInstance+':'+Date.now()+':engine-project-'+randomUUID()});
const names={codex:['needle race Codex shared','needle Codex history'],dsh:['needle race DSH shared','needle DSH history']};
try{
  for(const [i,cwd] of [shared,legacy].entries()){
    const {thread}=await client.call('thread/start',{cwd});thread.name=names.codex[i];
  }
  for(const cwd of [dsh,shared,dshEmpty])await request('/api/projects/add?engine=dsh',{path:cwd,select:cwd===dsh});
  for(const [i,cwd] of [shared,dsh].entries()){
    const {thread}=await rpc('thread/start',{cwd},{...mutation(),engine:'dsh'});
    await rpc('thread/name/set',{threadId:thread.id,name:names.dsh[i]},mutation());
  }
  for(const engine of ['codex','dsh']){
    const p=await request('/api/projects?engine='+engine),paths=p.projects.map(x=>x.path);
    const expected=engine==='codex'?[legacy,shared,codexEmpty]:[dsh,shared,dshEmpty];
    assert.deepEqual([...paths].sort(),expected.sort());
    assert.deepEqual((await rpc('thread/list',{limit:30,searchTerm:'needle'},{engine})).data.map(t=>t.name).sort(),[...names[engine]].sort());
  }
  console.log('PASS legacy Codex registry and same-directory histories are isolated over HTTP');
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const page=await browser.newPage({viewport:{width:1280,height:850}});page.setDefaultTimeout(10000);
  const calls=[],projectsRead=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{const u=new URL(r.url());if(u.pathname==='/api/projects')projectsRead.push(u.searchParams.get('engine'));
    if(u.pathname==='/api/rpc'&&r.method()==='POST')calls.push(r.postDataJSON());});
  await page.addLocatorHandler(page.locator('#first-theme[open]'),()=>page.locator('#first-theme button[type=submit]').click());
  await page.goto(app.url);
  const nav=page.locator('#thread-list'),search=page.locator('#search'),prompt=page.locator('#prompt');
  async function checkEngineMark(label,engine){
    assert.ok(await label.evaluate(async(node,engine)=>{
      const {icon}=await import('/icons.js');
      const svg=node.querySelector(':scope > svg');
      return svg?.isEqualNode(icon(document,'engine-'+engine))&&svg.getBoundingClientRect().width>0;
    },engine),engine+' icon on '+label);
  }
  const choose=async engine=>{
    const radio=page.locator('#engine-choice input[value="'+engine+'"]');if(!await radio.isVisible())await page.locator('#new-thread').click();
    await radio.check();assert.equal(await radio.isChecked(),true);
  };
  async function list(engine){
    await page.waitForFunction(({yes,no})=>{
      const rows=[...document.querySelectorAll('#thread-list .project-group-thread .thread-name')].map(n=>n.textContent);
      return yes.every(n=>rows.includes(n))&&no.every(n=>!rows.includes(n));
    },{yes:names[engine],no:names[engine==='codex'?'dsh':'codex']});
    assert.match(await page.locator('#project-engine-label').innerText(),new RegExp(engine+' 项目','i'));
  }
  async function openShared(engine){
    const row=nav.locator('.project-group-thread').filter({hasText:names[engine][0]});
    if(!await row.isVisible())await row.locator('xpath=ancestor::section[1]').locator('.project-group-toggle').click();
    await row.click();
    await page.waitForFunction(({name,label})=>document.querySelector('#thread-title')?.textContent.includes(name)&&
      document.querySelector('#thread-engine')?.innerText.toLowerCase().includes(label),{name:names[engine][0],label:engine});
    assert.ok(await page.locator('#thread-engine').isVisible());
    await checkEngineMark(page.locator('#thread-engine'),engine);
  }
  await list('codex');assert.ok((await nav.innerText()).includes('Legacy Codex folder'));assert.ok((await nav.innerText()).includes('Saved-only legacy project'));
  for(const engine of ['codex','dsh']){
    await checkEngineMark(page.locator('.engine-option:has(input[value="'+engine+'"])'),engine);
    await checkEngineMark(page.locator('[data-project-engine="'+engine+'"]'),engine);
  }
  assert.doesNotMatch(await nav.innerText(),/dsh-saved-project|dsh-empty/);
  await openShared('codex');
  const projectGate=Promise.withResolvers(),projectRelease=Promise.withResolvers(),projectDelivered=Promise.withResolvers();
  await page.route('**/api/projects?engine=dsh',async route=>{
    const response=await route.fetch();projectGate.resolve();await projectRelease.promise;
    try{await route.fulfill({response});}catch(e){if(!route.request().failure())throw e;}finally{projectDelivered.resolve();}
  },{times:1});
  await choose('dsh');
  await Promise.race([projectGate.promise,page.waitForTimeout(10000).then(()=>{throw Error('DSH projects query was not issued');})]);
  try{await choose('codex');await list('codex');}finally{projectRelease.resolve();}
  await projectDelivered.promise;await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  await list('codex');assert.ok(!(await nav.innerText()).includes('dsh-saved-project'));
  await page.locator('#engine-choice input[value="codex"]').focus();await page.keyboard.press('ArrowRight');await list('dsh');
  assert.ok(await page.locator('#engine-choice input[value="dsh"]').evaluate(node=>node===document.activeElement));
  assert.ok(!await page.locator('#thread-engine').isVisible());
  assert.ok((await nav.innerText()).includes('dsh-saved-project'));assert.ok((await nav.innerText()).includes('dsh-empty'));assert.doesNotMatch(await nav.innerText(),/Legacy Codex folder|Saved-only legacy project/);
  await openShared('dsh');await choose('codex');await list('codex');
  console.log('PASS sidebar, shared-directory thread titles and return to Codex');
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/rpc')&&r.request().postDataJSON()?.params?.searchTerm==='needle'&&r.request().postDataJSON().engine==='codex'),search.fill('needle')]);await list('codex');
  const blocked=Promise.withResolvers(),release=Promise.withResolvers(),delivered=Promise.withResolvers();
  await page.route('**/api/rpc',async route=>{
    const b=route.request().postDataJSON();
    if(b.method!=='thread/list'||b.engine!=='codex'||b.params?.searchTerm!=='race')return route.continue();
    const response=await route.fetch();blocked.resolve();await release.promise;
    try{await route.fulfill({response});}catch(e){if(!route.request().failure())throw e;}finally{delivered.resolve();}
  });
  await search.fill('race');
  await Promise.race([blocked.promise,page.waitForTimeout(10000).then(()=>{throw Error('Codex delayed search was not requested');})]);
  try{
    await choose('dsh');await search.fill('');await search.fill('needle');await list('dsh');
    await page.waitForFunction(()=>!document.querySelector('.project-navigation-status')?.matches('[data-busy="true"]'));
  }finally{release.resolve();}
  await delivered.promise;await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await list('dsh');
  assert.ok(calls.some(b=>b.method==='thread/list'&&b.engine==='dsh'&&b.params.searchTerm==='needle'));
  assert.ok(projectsRead.includes('dsh')&&projectsRead.includes('codex'));
  console.log('PASS scoped search and late Codex search response after DSH selection');
  await search.fill('');await prompt.fill('fixture message for selected DSH engine');
  assert.equal(await prompt.inputValue(),'fixture message for selected DSH engine');await page.locator('#send:enabled').click();
  await page.waitForFunction(()=>document.querySelector('#stop')&&!document.querySelector('#stop').classList.contains('hidden'));
  assert.equal(sdkPrompts.length,1);assert.match(JSON.stringify(sdkPrompts[0].input),/fixture message for selected DSH engine/);
  assert.ok(!client.threads.has(sdkPrompts[0].id));
  await choose('codex');await prompt.fill('fixture message for selected Codex engine');await page.locator('#send:enabled').click();
  await page.waitForFunction(()=>document.querySelector('#stop')&&!document.querySelector('#stop').classList.contains('hidden'));
  const lastTurn=calls.filter(b=>b.method==='turn/start').at(-1);
  assert.ok(client.threads.has(lastTurn.params.threadId));assert.equal(sdkPrompts.length,1);
  console.log('PASS composer dispatches only through the selected engine');

  const targets={codex:lastTurn.params.threadId,dsh:sdkPrompts[0].id};
  const sent={codex:'fixture message for selected Codex engine',dsh:'fixture message for selected DSH engine'};
  const drafts={codex:'Unsent in Codex only',dsh:'Unsent in DSH only'};
  const tab=e=>page.locator('[data-project-engine="'+e+'"]'),other=e=>e==='codex'?'dsh':'codex';
  const mutations=()=>calls.filter(b=>['thread/start','turn/start','turn/steer','turn/interrupt'].includes(b.method)).length;
  const before=mutations();
  async function activeTurns(){
    const ids={};for(const [engine,threadId] of Object.entries(targets)){
      const {data}=await rpc('thread/turns/list',{threadId,limit:10,sortDirection:'desc',itemsView:'notLoaded'});
      const running=data.filter(t=>t.status==='inProgress');
      assert.equal(running.length,1,'the same '+engine+' turn must continue working');ids[engine]=running[0].id;
    }
    return ids;
  }
  const running=await activeTurns();
  async function restore(engine){
    const expected=targets[engine];
    const read=page.waitForRequest(r=>r.url().endsWith('/api/rpc')&&r.method()==='POST'&&
      r.postDataJSON().method==='thread/read'&&r.postDataJSON().params?.threadId===expected);
    await Promise.all([read,tab(engine).click()]);
    await page.waitForFunction(({engine,body})=>{
      const pane=document.querySelector('#conversation');
      return pane.getAttribute('aria-busy')!=='true'&&document.querySelector('#thread-engine')?.innerText.toLowerCase()===engine&&
        document.querySelector('#messages')?.innerText.includes(body);
    },{engine,body:sent[engine]});
    assert.equal(await tab(engine).getAttribute('aria-pressed'),'true');
    assert.ok(!(await page.locator('#messages').innerText()).includes(sent[other(engine)]));
  }
  await prompt.fill(drafts.codex);await restore('dsh');assert.equal(await prompt.inputValue(),'');
  await prompt.fill(drafts.dsh);await restore('codex');assert.equal(await prompt.inputValue(),drafts.codex);
  await restore('dsh');assert.equal(await prompt.inputValue(),drafts.dsh);
  assert.equal(mutations(),before);assert.deepEqual(sdkCancels,[]);assert.deepEqual(await activeTurns(),running);
  console.log('PASS sidebar tabs restore both exact thread IDs, transcript bodies and independent unsent drafts without mutating either active turn');
  await page.reload();await page.locator('#connection-text').filter({hasText:'演示模式'}).waitFor();
  const selected=await page.locator('[data-project-engine][aria-pressed="true"]').getAttribute('data-project-engine');
  const openOnReload=await page.locator('#thread-engine').isVisible();
  console.log('Reload opens '+(openOnReload?'a conversation':'the welcome page')+' with '+selected+' selected');
  const first=openOnReload?other(selected):selected;
  for(const e of [first,other(first)]){
    await restore(e);assert.notEqual(await prompt.inputValue(),drafts[other(e)]);
  }
  assert.equal(mutations(),before);assert.deepEqual(sdkCancels,[]);assert.deepEqual(await activeTurns(),running);
  assert.equal(sdkPrompts.length,1);assert.deepEqual(errors,[]);
  console.log('PASS both saved IDs restore after same-window reload; no extra send, steer, interrupt, SDK cancellation or browser error');
}finally{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
