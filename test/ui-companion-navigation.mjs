// Isolated desktop demo with two live, identically named conversations.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {createServer} from '../src/server.mjs';
import {DemoClient} from '../src/demo.mjs';
import {DesktopState} from '../src/desktop-state.mjs';
import {DEFAULT_PREFERENCES} from '../public/preferences.js';
const {chromium}=createRequire(import.meta.url)('playwright');
const root=await mkdtemp(path.resolve('.tmp/companion-navigation-')),file=name=>path.join(root,name);
const client=new DemoClient(),ids=[];
for(const marker of ['first','second']){
  const {thread}=await client.call('thread/start',{cwd:root});
  Object.assign(thread,{name:'同名对话',source:'vscode',status:{type:'active'}});
  const turnId='turn-'+marker,item={id:'item-'+marker,type:'agentMessage',text:'目标正文 '+marker};
  client.turns.set(thread.id,[{id:turnId,status:'inProgress',items:[item]}]);client.items.set(thread.id,[{turnId,item}]);ids.push(thread.id);
}
await new DesktopState({root:file('preferences')}).preferences({...DEFAULT_PREFERENCES,desktopCompanion:'nailong'});
const app=await createServer({client,demo:true,desktop:true,onDesktopTheme(){},cwd:root,desktopStateRoot:file('preferences'),projectsRoot:file('projects'),statisticsRoot:file('statistics'),fileAttachmentRoot:file('files')});
await app.started;let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
  const page=await browser.newPage();
  await page.addInitScript(()=>{
    window.chrome||={};
    const bridge=new EventTarget();window.chrome.webview=bridge;
    bridge.postMessage=message=>{if(message.type==='desktopCompanion')window.companionState=message;};
  });
  await page.goto(app.url);
  if(await page.locator('#first-theme').evaluate(node=>node.open))await page.locator('#first-theme button[type=submit]').click();
  await page.waitForFunction(()=>window.companionState?.tasks?.length===2);
  const tasks=await page.evaluate(()=>window.companionState.tasks);
  assert.deepEqual(tasks.map(row=>row.threadId).sort(),[...ids].sort());assert.ok(tasks.every(row=>row.title==='同名对话'));
  for(const [index,threadId] of ids.entries()){
    await page.locator('#rail-settings').click();
    const read=page.waitForRequest(request=>{
      if(!request.url().endsWith('/api/rpc')||request.method()!=='POST')return false;
      const body=request.postDataJSON();return body.method==='thread/read'&&body.params.threadId===threadId;
    });
    await page.evaluate(id=>chrome.webview.dispatchEvent(new MessageEvent('message',{data:{type:'companionOpen',target:'thread',threadId:id}})),threadId);
    await read;
    await page.locator('#messages').getByText('目标正文 '+['first','second'][index],{exact:true}).waitFor();
    assert.equal(await page.locator('#thread-title').textContent(),'同名对话');
    await page.waitForFunction(()=>document.activeElement?.id==='conversation');
  }
  console.log('PASS both same-title companion rows open their exact running thread from settings and focus its transcript');
}finally{await browser?.close();await app.close();await rm(root,{recursive:true,force:true});}
