// Real Chromium app regression: progress must preserve diff readers and delayed send acknowledgements.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from '../src/server.mjs';
import { DemoClient } from '../src/demo.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = process.cwd(), out = path.join(root, '.tmp', 'diff-reading'); await mkdir(out, { recursive: true });
const temporary = await mkdtemp(path.join(out, 'session-')), client = new DemoClient(), original = client.call.bind(client);
const thread = (await original('thread/start', { cwd: root })).thread; thread.name = 'Diff reading fixture';
const sendThread = (await original('thread/start', { cwd: root })).thread; sendThread.name = 'Delayed acknowledgement fixture';
const evidenceThread = (await original('thread/start', { cwd: root })).thread; evidenceThread.name = 'Diff evidence fixture';
const evidencePath = 'test_hxxai_worker.py', update = {path:evidencePath,kind:{type:'update'}};
const completedPatch = '@@ -0,0 +1,24 @@\n' + Array.from({length:24},(_,i)=>'+fixture '+i).join('\n');
const empty = {id:'empty-patch',type:'fileChange',status:'inProgress',changes:[{...update,diff:''}]};
const exact = {id:'exact-patch',type:'fileChange',status:'completed',changes:[{...update,diff:completedPatch}]};
const evidenceTurn = {id:'evidence-turn',status:'inProgress',items:[empty,exact]};
client.turns.get(evidenceThread.id).push(evidenceTurn);
client.items.get(evidenceThread.id).push(...evidenceTurn.items.map(item=>({turnId:evidenceTurn.id,item})));
const source = '@@ -1 +1,120 @@\n-old\n' + Array.from({ length: 120 }, (_, i) => `+line ${i} ` + 'wide source '.repeat(15)).join('\n');
const file = { id: 'live-file', type: 'fileChange', status: 'inProgress', changes: [{ path: 'src/fixture.js', kind: { type: 'update' }, diff: source }] };
const secondFile={path:'src/created.js',kind:{type:'add'},diff:'created file\n'};
file.changes.push(secondFile);
const turn = { id: 'diff-turn', status: 'inProgress', items: [file] };
client.turns.get(thread.id).push(turn); client.items.get(thread.id).push({ turnId: turn.id, item: file });
const answer = { id: 'old-answer', type: 'agentMessage', text: Array.from({ length: 35 }, (_, i) => `Reading paragraph ${i}. ` + 'Stable old text for reviewing during a delayed send. '.repeat(6)).join('\n\n') };
client.turns.get(sendThread.id).push({ id: 'old-turn', status: 'completed', items: [answer] }); client.items.get(sendThread.id).push({ turnId: 'old-turn', item: answer });
let releaseSend, sendStarted = false; const sendGate = new Promise(resolve => { releaseSend = resolve; });
client.call = async (method, params) => {
  if (method === 'turn/start' && params.threadId === sendThread.id) { sendStarted = true; await sendGate; }
  return original(method, params);
};
const app = await createServer({ client, demo: true, cwd: root, projectsRoot: path.join(temporary, 'projects'), desktopStateRoot: path.join(temporary, 'desktop'), fileAttachmentRoot: path.join(temporary, 'attachments') }); await app.started;
let browser, page; const checks = [], errors = [];
const emit = (method, data) => client.emit('event', { method, params: { threadId: thread.id, turnId: turn.id, ...data } });
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  const width = Number(process.env.SCROLL_VIEWPORT_WIDTH) || 1280, mobile = width < 760;
  page = await browser.newPage({ viewport: { width, height: mobile?849:850 }, deviceScaleFactor:mobile ? 1220/390 : 1, isMobile: mobile, hasTouch: mobile }); page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message));
  if (mobile) await page.addInitScript(() => { window.CodexLightNative = { isNativeApp: () => true, setToolbarIntegrated() {} }; });
  const openThread = async name => { const sidebar=page.locator('#rail-sidebar');if(mobile&&await sidebar.getAttribute('aria-expanded')!=='true')await sidebar.click();await page.locator('.project-group-thread').filter({hasText:name}).click(); };
  await page.goto(app.url); await page.getByRole('button',{name:'使用此主题'}).click(); await openThread(thread.name);
  const pill=page.locator('.composer-overlays #live-changes .changes-pill');
  await pill.locator('.pill-text').filter({hasText:'2 个文件正在更改'}).waitFor();
  const pillBox=await pill.boundingBox(),promptBox=await page.locator('#prompt').boundingBox();
  assert.ok(pillBox.y+pillBox.height<=promptBox.y,'full diff pill is above the prompt');
  await page.locator('.turn-process > summary').click();
  const batch=page.locator('.turn-process .file-batch');
  assert.equal(await batch.getAttribute('open'),null);
  await batch.locator('summary.file-batch-head').click();
  assert.equal(await batch.locator('.file-step').count(),2);
  assert.equal(await batch.locator('.file-step[open],.diff-view').count(),0);
  await batch.locator('.file-step > summary').first().click();
  const running = page.locator('.file-step .diff-view'); await running.waitFor();
  const mark = async locator => locator.evaluate(node => { node.scrollTop = 440; node.scrollLeft = 210; window.readingDiff = node; return { top: node.scrollTop, left: node.scrollLeft }; });
  const check = async (locator, saved, label) => {
    const value = await locator.evaluate(node => ({ same: node === window.readingDiff, top: node.scrollTop, left: node.scrollLeft }));
    assert.equal(value.same, true, label + ': same diff node'); assert.equal(value.top, saved.top, label + ': vertical position'); assert.equal(value.left, saved.left, label + ': horizontal position');
  };
  const saved = await mark(running); assert.ok(saved.top > 400 && saved.left > 200, 'fixture scrolls both axes');
  const progress = { id: 'progress', type: 'commandExecution', command: 'synthetic progress', status: 'inProgress', aggregatedOutput: 'one' };
  turn.items.push(progress); client.items.get(thread.id).push({ turnId: turn.id, item: progress }); emit('item/started', { item: progress });
  await page.waitForTimeout(220); await check(running, saved, 'unrelated progress');
  const rowStyle=node=>{
    const verb=node.querySelector('.step-verb'),symbol=node.querySelector('.step-icon');
    return [verb.getBoundingClientRect().left,symbol.getBoundingClientRect().left,node.getBoundingClientRect().height,getComputedStyle(verb).fontSize,getComputedStyle(verb).color];
  };
  const command=page.locator('.turn-process-items > .step > summary').filter({hasText:'synthetic progress'});
  assert.deepEqual(await batch.locator(':scope > summary').evaluate(rowStyle),await command.evaluate(rowStyle));
  emit('item/started', { item: file }); await page.waitForTimeout(220); await check(running, saved, 'same file status refresh');
  file.changes = [{ ...file.changes[0], diff: source + '\n+appended real diff' },secondFile]; emit('item/fileChange/patchUpdated', { itemId: file.id, changes: file.changes });
  await page.waitForTimeout(220); await check(running, saved, 'actual changed diff'); assert.ok((await running.textContent()).includes('appended real diff'), 'real patch update is rendered');
  checks.push('open operation diff retains node and both scroll axes through unrelated progress, status refresh and real diff updates');

  file.status = 'completed'; progress.status = 'completed'; turn.status = 'completed'; emit('item/completed', { item: file }); emit('item/completed', { item: progress }); emit('turn/completed', { turn });
  await page.locator('.files-card .file-batch-head').filter({hasText:'已编辑 2 个文件'}).click();
  assert.equal(await page.locator('.files-card .diff-view').count(),0);
  await page.locator('.files-card .file-row-head').first().click(); const completed = page.locator('.files-card .diff-view'); await completed.waitFor();
  const completedSaved = await mark(completed); file.changes = [{ ...file.changes[0], diff: file.changes[0].diff + '\n+corrected final diff' },secondFile]; emit('item/completed', { item: file });
  await page.waitForTimeout(220); await check(completed, completedSaved, 'corrected completed diff'); assert.ok((await completed.textContent()).includes('corrected final diff'), 'final correction is rendered');
  checks.push('completed file-summary diff retains node and both scroll axes after correction');

  emit('turn/started',{turnId:'next-turn',turn:{id:'next-turn',status:'inProgress'}});
  await pill.locator('.pill-text').filter({hasText:'2 个文件已更改'}).waitFor();
  await pill.click();
  const panelFile=page.locator('#changes-panel .changes-file').filter({hasText:'fixture.js'});
  await panelFile.click();
  const headerHits=await panelFile.evaluate(button=>{
    const panel=button.closest('.changes-panel'),head=panel.querySelector('.changes-head');
    const list=panel.querySelector('.changes-list'),diff=panel.querySelector('.diff-view');
    list.scrollTop=100;diff.scrollTop=180;diff.scrollLeft=120;
    const rect=head.getBoundingClientRect();
    const hit=[8,24,42,rect.width-20].map(x=>head.contains(document.elementFromPoint(rect.x+x,rect.y+rect.height/2)));
    return {hit,offsets:[list.scrollTop,diff.scrollTop,diff.scrollLeft]};
  });
  assert.ok(headerHits.offsets.every(n=>n>0),'the long diff and its file list have scrolled');
  assert.ok(headerHits.hit.every(Boolean),'the title and close button stay above the scrolled line-number gutter');
  checks.push('line numbers cannot cover the title or close button in a scrolled diff panel');
  const jump=page.locator('.scroll-to-bottom');
  if(await jump.isVisible()){
    await page.waitForFunction(()=>{
      const jump=document.querySelector('.scroll-to-bottom').getBoundingClientRect();
      return [...document.querySelectorAll('#live-changes > *')].every(el=>{
        const box=el.getBoundingClientRect();
        return box.right<=jump.left||box.left>=jump.right||box.bottom<=jump.top||box.top>=jump.bottom;
      });
    });
  }
  const screenshot=await page.screenshot({path:path.join(out,`composer-diff-${width}.png`)});
  if(width===390)assert.deepEqual([screenshot.readUInt32BE(16),screenshot.readUInt32BE(20)],[1220,2656]);
  await page.locator('#changes-panel button[aria-label="关闭"]').click();
  checks.push('a new turn with no edits retains the preceding diff above the prompt');
  await openThread(evidenceThread.name);
  const evidenceRow=page.locator('.changes-file').filter({hasText:evidencePath});
  const evidenceEvent=(method,params)=>client.emit('event',{method,params:{threadId:evidenceThread.id,turnId:evidenceTurn.id,...params}});
  await page.locator('.changes-pill').click();
  await evidenceRow.filter({hasText:'缺少差异数据'}).waitFor();
  await evidenceRow.click();
  await page.locator('#changes-panel .diff-view').filter({hasText:'+fixture 23'}).waitFor();
  empty.status='completed';evidenceTurn.status='completed';
  evidenceEvent('item/completed',{item:empty});evidenceEvent('turn/completed',{turn:evidenceTurn});
  await page.waitForFunction(()=>{const text=document.querySelector('.changes-file')?.textContent;return text?.includes('+24-0')&&!text.includes('未知');});
  await page.reload();await openThread(evidenceThread.name);
  await page.locator('.changes-pill').click();
  assert.match(await evidenceRow.textContent(),/\+24-0/);
  assert.doesNotMatch(await evidenceRow.textContent(),/未知/);

  const missing={id:'missing-patch',type:'fileChange',status:'completed',changes:[update]};
  evidenceEvent('item/completed',{item:missing});
  await evidenceRow.filter({hasText:'缺少差异数据'}).waitFor();
  const additional={id:'another-patch',type:'fileChange',status:'completed',changes:[{...update,diff:'@@ -0,0 +1 @@\n+another line'}]};
  evidenceEvent('item/completed',{item:additional});
  await evidenceRow.filter({hasText:'已知 +25-0'}).waitFor();
  assert.match(await evidenceRow.textContent(),/缺少差异数据/);
  checks.push('complete empty operations are zero in live and reloaded history while genuinely missing edits still qualify a live subtotal');

  await openThread(sendThread.name); await page.locator('[data-item-id="old-answer"]').waitFor();
  await page.locator('#prompt').fill('Delayed acknowledgement regression'); await page.locator('#send').click();
  for (let i = 0; i < 40 && !sendStarted; i++) await new Promise(resolve => setTimeout(resolve, 25)); assert.ok(sendStarted, 'send reaches gated RPC');
  const box = await page.locator('#conversation').boundingBox(); await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, -430); await page.waitForTimeout(180);
  const anchor = () => page.locator('#conversation').evaluate(c => {
    const top = c.getBoundingClientRect().top;
    const node = [...c.querySelectorAll('.markdown-segment p')].find(n => { const r = n.getBoundingClientRect(); return r.bottom > top && r.top < top + c.clientHeight; });
    return { text: node?.textContent, offset: node?.getBoundingClientRect().top - top };
  });
  const before = await anchor(); assert.ok(before.text?.startsWith('Reading paragraph'), 'reading existing history while send awaits'); releaseSend();
  await page.waitForTimeout(950); const after = await anchor(); assert.equal(after.text, before.text, 'delayed acknowledgement keeps reading paragraph'); assert.ok(Math.abs(after.offset - before.offset) < 3, 'delayed acknowledgement keeps reading offset');
  checks.push('delayed turn acknowledgement and subsequent output do not pull a manually scrolled reader to bottom');
  assert.deepEqual(errors, []); await page.screenshot({ path: path.join(out, `reading-${width}.png`) }); console.log(JSON.stringify({ width, checks, pageErrors: errors }, null, 2));
} catch (error) { if (page) await page.screenshot({ path: path.join(out, `failure.png`) }); console.error(JSON.stringify({ checks, errors })); throw error; }
finally { releaseSend(); await browser?.close(); await app.close(); await rm(temporary, { recursive: true, force: true }); }
