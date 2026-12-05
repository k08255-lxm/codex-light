// Run with Playwright and CHROMIUM_PATH. The real HTTP bridge and DemoClient never call a model.
import assert from 'node:assert/strict';
import {mkdir, mkdtemp} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DemoClient} from '../src/demo.mjs';
import {createServer} from '../src/server.mjs';
import {readAnnotationMessage} from '../public/ui/annotation-records.js';

const {chromium} = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));
const output = path.join(root, '.tmp', 'selection-browser');
await mkdir(output, {recursive:true});
const state = await mkdtemp(path.join(output, 'state-'));
const client = new DemoClient();
const calls = [];
const call = client.call.bind(client);
client.call = async (method, params) => {
  calls.push({method, params:structuredClone(params)});
  return call(method, params);
};
const modelsSent = () => calls.filter(row => ['turn/start','turn/steer'].includes(row.method));
const quoted = '请求顺序', annotated = '原始行号';
const original = '请结合所选内容解释这个实现。';
const note = '请保留这里的行号。';
const filePath = 'src/reader.js', fileText = 'return currentValue;', fileNote = '核实返回值。';

async function checkTouchSelection(page, menu) {
  // Exercise an existing browser range while handles would move. Chrome emulation has no Android ActionMode.
  for (const enlarged of [true,false]) {
    const expected = enlarged ? quoted + '，再' : quoted;
    await page.evaluate(expected => {
      const selection = getSelection(), {anchorNode,anchorOffset} = selection;
      selection.extend(anchorNode, anchorOffset + expected.length);
    },expected);
    await page.waitForFunction(expected => getSelection().toString() === expected, expected);
    await menu.waitFor();
    const clear = await menu.evaluate(menu => {
      const panel = menu.getBoundingClientRect();
      return [...getSelection().getRangeAt(0).getClientRects()].every(range =>
        panel.top >= range.bottom || panel.bottom <= range.top || panel.left >= range.right || panel.right <= range.left);
    });
    assert.ok(clear, 'touch actions cover part of the selected text');
  }
  // Inspect the browser's copy event after application handlers without touching the user's clipboard.
  const copy = page.evaluate(() => new Promise(resolve => window.addEventListener('copy', event => {
    const result = {cancelledByApp:event.defaultPrevented, text:getSelection().toString()};
    event.preventDefault();
    resolve(result);
  }, {once:true})));
  await page.keyboard.press('Control+c');
  assert.deepEqual(await copy, {cancelledByApp:false,text:quoted});
}

async function fixture(name) {
  const {thread} = await client.call('thread/start', {cwd:root, model:'demo'});
  thread.name = name;
  const items = [
    {id:'question', type:'userMessage', content:[{type:'text', text:'如何核对文件变更？'}]},
    {id:'change',type:'fileChange',status:'completed',changes:[{path:filePath,kind:{type:'update'},
      diff:'@@ -81,1 +92,1 @@\n-return oldValue;\n+' + fileText}]},
    {id:'answer', type:'agentMessage', phase:'final_answer', text:'先检查请求顺序，再跟踪响应，同时也要保留原始行号，便于核查。\n\n最后核对文件变更。'},
  ];
  const turn = {id:'first-turn', status:'completed', items};
  client.turns.set(thread.id, [turn]);
  client.items.set(thread.id, items.map(item => ({turnId:turn.id, item})));
  return thread;
}

async function openThread(page, thread) {
  await page.waitForFunction(() => Boolean(window.CodexLightNavigation));
  const sidebar = page.locator('#rail-sidebar');
  if (await sidebar.getAttribute('aria-expanded') !== 'true') await sidebar.click();
  await page.locator('.project-group-thread').filter({hasText:thread.name}).click();
  await page.locator('#thread-title').filter({hasText:thread.name}).waitFor();
  await page.locator('[data-item-id="answer"] .message-text').waitFor();
}

async function selectExcerpt(page, phrase, mobile) {
  const paragraph = page.locator('[data-item-id="answer"] p').filter({hasText:phrase});
  await paragraph.scrollIntoViewIfNeeded();
  const points = await paragraph.evaluate((p, {phrase, mobile}) => {
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const offset = node.textContent.indexOf(phrase);
      if (offset < 0) continue;
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + phrase.length);
      if (mobile) {
        const selection = document.getSelection();
        selection.removeAllRanges(); selection.addRange(range);
      }
      const bounds = range.getBoundingClientRect();
      return {start:bounds.left + 0.25, end:bounds.right - 0.25, y:bounds.top + bounds.height / 2};
    }
    throw new Error('No text node contains the requested excerpt');
  }, {phrase, mobile});
  if (!mobile) {
    await page.mouse.move(points.start, points.y);
    await page.mouse.down();
    await page.mouse.move(points.end, points.y, {steps:8});
    await page.mouse.up();
  }
  assert.equal(await page.evaluate(() => getSelection().toString()), phrase);
  const menu = page.getByRole('group', {name:'选中文字操作'});
  await menu.waitFor();
  return menu;
}

async function screenshot(page, label, dimensions, surface) {
  const box = await surface.boundingBox(), viewport = page.viewportSize();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 &&
    box.y + box.height <= viewport.height + 1, label + ' must fit the viewport');
  for (const theme of ['light','dark']) {
    await page.emulateMedia({colorScheme:theme});
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    const suffix = theme === 'dark' ? '-dark' : '';
    const png = await page.screenshot({path:path.join(output, label + suffix + '.png')});
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], dimensions);
  }
  await page.emulateMedia({colorScheme:'light'});
}

async function inlineNotes(page, activate, saved) {
  const message = page.locator('[data-item-id="answer"]');
  const editor = page.locator('.selection-editor');
  for (const [index,phrase] of [quoted,annotated].entries()) {
    const mark = message.getByRole('button',{name:'查看注释 ' + (index+1),exact:true});
    await mark.waitFor();
    const follows = await mark.evaluate((mark, phrase) => {
      const before = mark.previousSibling, p = mark.closest('p');
      if (!p || before?.nodeType !== Node.TEXT_NODE || !before.textContent.endsWith(phrase)) return false;
      const range = document.createRange();
      range.setStart(before,before.length - 1); range.setEnd(before,before.length);
      const last = range.getClientRects()[0], button = mark.getBoundingClientRect();
      const next = mark.nextSibling;
      if (next?.nodeType === Node.TEXT_NODE && next.length) {
        const suffix = document.createRange(); suffix.setStart(next,0); suffix.setEnd(next,1);
        const first = suffix.getClientRects()[0];
        if (first.top < button.bottom && first.bottom > button.top && first.left < button.right - 1) return false;
      }
      const numeral = getComputedStyle(mark,'::before').content;
      if (numeral !== '"' + mark.dataset.index + '"' || getComputedStyle(mark).color !== 'rgb(255, 255, 255)') return false;
      if (button.top < last.bottom && button.bottom > last.top) return Math.abs(button.left - last.right) < 12;
      return Math.abs(button.left - p.getBoundingClientRect().left) < 12 && button.top - last.bottom < 18;
    }, phrase);
    assert.ok(follows, 'inline marker must immediately follow ' + phrase);
    await activate(mark);
    assert.equal(await editor.locator('blockquote').textContent(), phrase);
    if (index === 1) await editor.getByText(note,{exact:true}).waitFor();
    assert.equal(await editor.getByRole('button',{name:'编辑',exact:true}).isVisible(), !saved);
    await activate(editor.getByRole('button',{name:'关闭',exact:true}));
  }
}

const app = await createServer({demo:true, client, cwd:root, fileAttachmentRoot:path.join(state,'attachments'),
  projectsRoot:path.join(state,'projects'), desktopStateRoot:path.join(state,'desktop'), statisticsRoot:path.join(state,'statistics')});
await app.started;
let browser;
try {
  browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH});
  for (const mobile of [false,true]) {
    const device = mobile ? 'mobile' : 'desktop';
    const viewport = mobile ? {width:407,height:886} : {width:1360,height:860};
    const dimensions = mobile ? [1220,2656] : [viewport.width,viewport.height];
    const parent = await fixture(device + ' 选区验收'), other = await fixture(device + ' 另一个对话');
    const parentName = parent.name;
    const page = await browser.newPage({viewport, deviceScaleFactor:mobile ? 2656/886 : 1,
      isMobile:mobile, hasTouch:mobile, reducedMotion:'reduce'});
    const errors = [];
    const httpErrors = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {if (response.status() >= 400) httpErrors.push([response.status(),new URL(response.url()).pathname]);});
    page.on('requestfailed', request => httpErrors.push([request.failure()?.errorText,new URL(request.url()).pathname]));
    const activate = locator => mobile ? locator.tap() : locator.click();
    try {
      await page.goto(app.url);
      await page.locator('#first-theme button[type=submit]').click();
      await openThread(page, parent);
      const initial = modelsSent().length;
      const prompt = page.locator('#prompt'), tray = page.locator('#selection-tray');
      await prompt.fill(original);
      let menu = await selectExcerpt(page, quoted, mobile);
      if (mobile) await checkTouchSelection(page, menu);
      assert.equal(await menu.getByRole('button').count(), 2);
      await screenshot(page, device + '-menu', dimensions, menu);
      const editor = page.locator('.selection-editor');
      async function saveExcerpt(phrase, comment = '') {
        await activate(menu.getByRole('button', {name:'添加到对话'}));
        assert.equal(await editor.locator('blockquote').textContent(), phrase);
        if (comment) await editor.getByRole('textbox').fill(comment);
        await activate(editor.getByRole('button', {name:'保存',exact:true}));
      }
      const count = n => tray.getByRole('button', {name:n + ' 条注释'});
      await saveExcerpt(quoted);
      await count(1).waitFor();
      assert.equal(await prompt.inputValue(), original);
      await activate(count(1));
      await activate(page.locator('.selection-manager').getByRole('button', {name:'删除注释 1'}));
      await tray.waitFor({state:'hidden'});
      menu = await selectExcerpt(page, quoted, mobile);
      await saveExcerpt(quoted);
      menu = await selectExcerpt(page, annotated, mobile);
      await saveExcerpt(annotated, '初稿');
      await activate(count(2));
      await activate(page.locator('.selection-manager').getByRole('button', {name:'编辑注释 2'}));
      await editor.getByRole('textbox').fill(note);
      await activate(editor.getByRole('button', {name:'保存',exact:true}));
      await count(2).waitFor();
      assert.equal(await tray.getByRole('button').count(), 1);
      await inlineNotes(page, activate, false);
      assert.equal(await prompt.inputValue(), original);
      await screenshot(page, device + '-draft', dimensions, tray);
      await activate(count(2));
      const manager = page.locator('.selection-manager');
      await manager.getByText(note,{exact:true}).waitFor();
      await manager.getByText(annotated,{exact:true}).waitFor();
      await screenshot(page, device + '-manager', dimensions, manager);
      await activate(count(2));
      await openThread(page, other);
      await tray.waitFor({state:'hidden'});
      await openThread(page, parent);
      await count(2).waitFor();
      assert.equal(modelsSent().length, initial);
      await activate(page.locator('.files-card .file-row-head'));
      const diff = page.locator('.files-card .diff-view');
      await activate(diff.getByRole('button',{name:'批注第 92 行'}));
      assert.equal(await editor.locator('blockquote').textContent(), fileText);
      await editor.getByRole('textbox').fill(fileNote);
      await activate(editor.getByRole('button', {name:'保存',exact:true}));
      await count(3).waitFor();
      await activate(page.locator('.files-card .file-row-head'));
      await prompt.fill(original);
      menu = await selectExcerpt(page, quoted, mobile);
      await activate(menu.getByRole('button', {name:'在侧边聊天中提问'}));
      const side = page.locator('#selection-side-panel');
      await side.waitFor();
      assert.equal(await side.locator('.side-chat-quote').textContent(), quoted);
      assert.equal(modelsSent().length, initial);
      const question = '为什么要核对这一步？';
      await side.locator('#side-chat-question').fill(question);
      await activate(side.locator('#side-chat-send'));
      await side.locator('.side-chat-answer').filter({hasText:'这里'}).waitFor();
      const echoed = side.locator('.side-chat-question');
      assert.equal(await echoed.locator('blockquote').textContent(), quoted);
      assert.equal(await echoed.locator('.side-chat-question-text').textContent(), question);
      assert.ok(!/引用的原文|> /.test(await echoed.innerText()));
      const sideTurn = modelsSent().at(-1);
      assert.equal(modelsSent().length, initial + 1);
      assert.notEqual(sideTurn.params.threadId, parent.id);
      const fork = calls.filter(row => row.method === 'thread/fork' && row.params.threadId === parent.id).at(-1);
      assert.equal(fork?.params.ephemeral, true);
      const context = calls.filter(row => row.method === 'thread/inject_items' && row.params.threadId === sideTurn.params.threadId);
      const sideText = JSON.stringify([context,sideTurn.params.input]);
      assert.ok(sideText.includes(quoted) && sideText.includes(question));
      await screenshot(page, device + '-side', dimensions, side);
      await activate(side.locator('#side-chat-dismiss'));
      await side.waitFor({state:'hidden'});
      await activate(page.locator('#side-chat-reopen'));
      await side.locator('.side-chat-answer').filter({hasText:'这里'}).waitFor();
      assert.equal(await echoed.locator('blockquote').textContent(), quoted);
      assert.equal(await echoed.locator('.side-chat-question-text').textContent(), question);
      await activate(side.locator('#side-chat-dismiss'));
      assert.equal(await prompt.inputValue(), original);
      // Inject a pre-execution failure once. The retry still reaches the real HTTP bridge.
      let rejected;
      if (!mobile) await page.route('**/api/rpc', route => {
        const request = route.request().postDataJSON();
        if (rejected || request?.method !== 'turn/start') return route.continue();
        rejected = request;
        return route.fulfill({status:409,json:{error:'fixture rejected before execution',outcome:'notExecuted',notExecuted:true}});
      });
      await activate(page.locator('#send'));
      if (!mobile) {
        const retry = page.getByRole('button',{name:'重新发送',exact:true});
        await retry.waitFor();
        await count(3).waitFor();
        assert.equal(await prompt.inputValue(), original);
        assert.equal(modelsSent().length, initial + 1);
        await activate(retry);
      }
      await tray.waitFor({state:'hidden'});
      await page.locator('#messages .agentMessage').filter({hasText:'这里只替换界面'}).waitFor();
      assert.equal(modelsSent().length, initial + 2);
      const main = modelsSent().at(-1);
      assert.equal(main.params.threadId, parent.id);
      assert.equal(parent.name, parentName);
      const text = main.params.input.find(item => item.type === 'text').text;
      const parsed = readAnnotationMessage(text);
      assert.equal(parsed.text, original);
      assert.deepEqual(parsed.records.map(r => [r.text,r.annotation]),[[quoted,undefined],[annotated,note],[fileText,fileNote]]);
      assert.equal(parsed.records[0].source.messageId, 'answer');
      assert.equal(parsed.records[0].source.threadId, parent.id);
      assert.equal(parsed.records[2].source.path, filePath);
      assert.equal(parsed.records[2].source.startLine, 92);
      assert.equal(parsed.records[2].source.side, 'new');
      if (rejected) assert.equal(rejected.params.input[0].text, text);
      assert.ok(!text.includes('先检查') && !text.includes(question) && !text.includes('初稿'));
      assert.equal(await prompt.inputValue(), '');
      await inlineNotes(page, activate, true);
      await openThread(page, other);
      await openThread(page, parent);
      await inlineNotes(page, activate, true);
      await page.reload();
      await openThread(page, parent);
      await inlineNotes(page, activate, true);
      const receipt = page.locator('#messages .message-annotations');
      await activate(receipt.getByRole('button',{name:'查看批注 3'}));
      const preview = page.locator('#annotation-record-preview');
      await preview.getByText(fileNote,{exact:true}).waitFor();
      assert.equal(await preview.locator('blockquote').textContent(), fileText);
      assert.equal(await preview.locator('.annotation-preview-location').textContent(), filePath + ':92');
      await activate(preview.getByRole('button',{name:'关闭'}));
      assert.deepEqual(errors, []);
      console.log(device + ' passed (' + dimensions.join('×') + ')');
    } catch (error) {
      await page.screenshot({path:path.join(output, device + '-failure.png')});
      const selection = await page.evaluate(() => {
        const range = getSelection()?.rangeCount ? getSelection().getRangeAt(0) : null;
        const describe = n => [n.nodeName,n.className ?? n.parentElement?.className,n.nodeType === 3 ? n.textContent.slice(0,30) : ''];
        return range && {text:range.toString(), start:describe(range.startContainer), end:describe(range.endContainer),
          offsets:[range.startOffset,range.endOffset],active:document.activeElement?.id};
      });
      console.error({device,errors,httpErrors,selection,notice:await page.locator('#notice').textContent().catch(() => '')});
      throw error;
    } finally {
      await page.close();
      await client.call('thread/delete', {threadId:parent.id});
      await client.call('thread/delete', {threadId:other.id});
    }
  }
} finally {
  await browser?.close();
  await app.close();
}
