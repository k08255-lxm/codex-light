// Chrome's native drag pipeline supplies real files and browser-selected MIME types.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp, rm, writeFile, truncate, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer} from '../src/server.mjs';
import {DemoClient} from '../src/demo.mjs';
import {FILE_ATTACHMENT_REFERENCE_PREFIX} from '../public/file-reference.js';

const {chromium} = createRequire(import.meta.url)('playwright');
const root = await mkdtemp(path.join(os.tmpdir(), 'codecang-drop-'));
const jsonl = path.join(root, 'posts-48h (2).jsonl'), png = path.join(root, 'image.png'), zip = path.join(root, 'archive.zip');
await Promise.all([
  writeFile(jsonl, '{"fixture":"仅本地的正文"}\n{"line":2}\n'),
  writeFile(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF1sAAAAASUVORK5CYII=', 'base64')),
  writeFile(zip, 'fixture'),
]);
await truncate(zip,24 * 1024 * 1024); // Opaque test bytes, never parsed or unpacked.
const client=new DemoClient(),call=client.call.bind(client);
client.call=async(method,params)=>{
  const result=await call(method,params);
  if(method==='turn/start')for(const timer of client.timers.get(result.turn.id)||[])clearTimeout(timer);
  return result;
};
const app = await createServer({client,demo:true, cwd:root, fileAttachmentRoot:path.join(root,'attachments'), projectsRoot:path.join(root,'projects')});
let browser;
try {
  await app.started;
  browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH});
  const page = await browser.newPage(), session = await page.context().newCDPSession(page);
  page.setDefaultTimeout(8000);
  const errors = [], uploads = [], discards = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {if (/\/api\/(file-)?uploads$/.test(request.url())) uploads.push(request.url());});
  page.on('request', request => {if(request.url().endsWith('/api/uploads/discard'))discards.push(request.postDataJSON());});
  await page.goto(app.url);
  await page.waitForFunction(() => !document.querySelector('#add-file').disabled && document.querySelector('#connection-text').textContent.includes('演示'));
  if (await page.locator('#first-theme').evaluate(el=>el.open)) await page.locator('#first-theme button[type=submit]').click();
  async function drag(files, accepts) {
    const params = {x:350,y:280,data:{items:[],files,dragOperationsMask:1}};
    for(const type of ['dragEnter','dragOver']) await session.send('Input.dispatchDragEvent',{...params,type});
    assert.equal(await page.locator('.attachment-drop-hint').isVisible(), accepts);
    await session.send('Input.dispatchDragEvent',{...params,type:'drop'});
  }
  const chips = page.locator('#attachment-tray .attachment-chip');
  await page.locator('#rail-settings').click();
  await drag([jsonl], false);
  assert.equal(uploads.length, 0);
  assert.equal(new URL(page.url()).origin, app.origin);
  await page.locator('#navigate-back').click();

  let releaseUpload;
  const held = new Promise(resolve => {releaseUpload = resolve;});
  await page.route('**/api/file-uploads', async route => {await held;await route.continue();}, {times:1});
  await drag([jsonl,png], true);
  await page.locator('.attachment-uploading').waitFor();
  await drag([zip], false);
  releaseUpload();
  await chips.nth(1).waitFor();
  assert.equal(uploads.length, 2);
  assert.equal(await chips.filter({hasText:'posts-48h (2).jsonl'}).count(), 1);
  assert.match(await chips.filter({hasText:'posts-48h (2).jsonl'}).innerText(), /文本文件引用/);
  assert.equal(await chips.filter({hasText:'发送前需确认风险'}).count(), 0);
  assert.equal(await page.getByRole('button',{name:'预览 image.png'}).count(), 1);
  for(const width of [407,1280]){
    await page.setViewportSize({width,height:886});
    const tray=await page.locator('#attachment-tray').boundingBox(), conversation=await page.locator('#conversation').boundingBox();
    const prompt=await page.locator('#prompt').boundingBox();
    assert.ok(tray.y >= conversation.y+conversation.height-1 && tray.y+tray.height <= prompt.y+1,'attachment space sits between conversation and input at width '+width);
  }
  await drag([jsonl,jsonl,jsonl,jsonl], true);
  await page.locator('#notice').filter({hasText:'合计最多 5 个'}).waitFor();
  assert.equal(uploads.length, 2);
  const removeImage=page.getByRole('button',{name:'取消附带 image.png'});
  await page.route('**/api/uploads/discard',route=>route.fulfill({status:503,json:{error:'连接中断'}}),{times:1});
  await removeImage.click();
  await page.locator('#notice').filter({hasText:'可再次点击取消附带'}).waitFor();
  await removeImage.click();await removeImage.waitFor({state:'detached'});
  assert.equal(discards.length,2);assert.equal(discards[0].ids.length,1);assert.deepEqual(discards[0],discards[1]);
  await drag([png],true);await removeImage.waitFor();
  await drag([zip], true);
  await chips.filter({hasText:'发送前需确认风险'}).waitFor();
  await page.locator('#send').click();
  const confirm = page.locator('dialog[open]').filter({hasText:'确认随本次消息发送以下文件引用'});
  await confirm.waitFor();
  assert.match(await confirm.innerText(),/archive\.zip：压缩文件/);
  assert.doesNotMatch(await confirm.innerText(),/posts-48h|Archive or unverified/);
  await confirm.getByRole('button',{name:'取消'}).click();
  assert.equal(await chips.count(),3);
  await page.getByRole('button',{name:'取消附带 archive.zip'}).click();
  const turn = page.waitForRequest(request => request.url().endsWith('/api/rpc') && request.postDataJSON()?.method === 'turn/start',{timeout:8000});
  await page.locator('#send').click();
  const sent = (await turn).postDataJSON();
  assert.deepEqual(sent.confirmedFileAttachmentIds ?? [],[]);
  assert.equal(sent.attachmentIds.length,1);assert.equal(sent.fileAttachmentIds.length,1);
  await chips.first().waitFor({state:'detached'});
  await page.locator('#messages .attachment-file').filter({hasText:'posts-48h (2).jsonl'}).waitFor();
  // A picker selection and a running-turn steer through the same normal UI.
  await page.locator('#file-attachment-input').setInputFiles([zip,jsonl]);
  await chips.filter({hasText:'24 MiB'}).waitFor();
  const handwritten='请保留我手写的路径 C:\\work\\manual.zip';
  await page.locator('#prompt').fill(handwritten);
  await page.locator('#send[data-mode="steer"]').click();
  await confirm.getByRole('button',{name:'确认',exact:true}).click();
  const cards=page.locator('#messages .userMessage.steer .attachment-file');
  await cards.nth(1).waitFor();
  const assertSteer=async()=>{
    assert.match(await cards.first().textContent(),/archive\.zip24 MiB/);
    assert.equal(await cards.nth(1).locator('strong').textContent(),'posts-48h (2).jsonl');
    assert.equal(await page.locator('#messages .userMessage.steer .message-bubble').last().innerText(),handwritten);
    assert.ok(!(await page.locator('#messages').textContent()).includes(FILE_ATTACHMENT_REFERENCE_PREFIX));
  };
  await assertSteer();
  const history=client.items.get(sent.params.threadId),steer=history.filter(entry=>entry.item.type==='userMessage').at(-1).item;
  const ref=JSON.parse(steer.content[1].text.slice(FILE_ATTACHMENT_REFERENCE_PREFIX.length));
  assert.equal(ref.name,'archive.zip');assert.equal((await stat(ref.path)).size,24*1024*1024);
  // Older history can return all text records merged into a single part.
  steer.content=[{type:'text',text:steer.content.map(part=>part.text).join('')}];
  await page.reload();
  const thread=client.threads.get(sent.params.threadId);
  if(await page.locator('#first-theme').evaluate(dialog=>dialog.open))await page.locator('#first-theme button[type=submit]').click();
  const row=page.locator('.project-group-thread').filter({hasText:thread.name}).first();
  await row.waitFor({state:'attached'});
  if(!await row.isVisible())await row.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," project-group ")]').locator('.project-group-toggle').click();
  await row.click();
  await cards.nth(1).waitFor();
  await assertSteer();
  assert.deepEqual(errors, []);
  assert.equal(discards.length,2,'normal send, steer, file removal and navigation leave submitted uploads alone');
  console.log('PASS browser drag and picker with 24 MiB ZIP, normal send, two-file steer, model reference, legacy merged history, reload and reopen.');
} finally {
  await browser?.close(); await app.close(); await rm(root,{recursive:true,force:true});
}
