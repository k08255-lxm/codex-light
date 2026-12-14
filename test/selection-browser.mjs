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

async function fixture(name, operations = false) {
  const {thread} = await client.call('thread/start', {cwd:root, model:'demo'});
  thread.name = name;
  const items = [
    {id:'question', type:'userMessage', content:[{type:'text', text:'如何核对文件变更？'}]},
    ...(operations ? [
      {id:'first',type:'agentMessage',phase:'commentary',text:'开头。检查第一段。'},
      {id:'probe-1',type:'commandExecution',command:'echo probe-1',aggregatedOutput:'第一项工具输出',status:'completed',exitCode:0},
      {id:'middle',type:'agentMessage',phase:'commentary',text:'中间段。\n\n保留换行。'},
      {id:'probe-2',type:'commandExecution',command:'echo probe-2',aggregatedOutput:'第二项工具输出',status:'completed',exitCode:0},
      {id:'last',type:'agentMessage',phase:'commentary',text:'最后一段。结尾。'},
    ] : []),
    {id:'change',type:'fileChange',status:'completed',changes:[{path:filePath,kind:{type:'update'},
      diff:'@@ -81,1 +92,1 @@\n-return oldValue;\n+' + fileText}]},
    {id:'answer', type:'agentMessage', phase:'final_answer', text:'先检查请求顺序，再跟踪响应，同时也要保留原始行号，便于核查。\n\n最后核对文件变更。\n\n先看[发布说明](https://github.com/example/project/releases)和[本地文件](./src/reader.js)，再继续。'},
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

async function checkLinkSelection(page,mobile) {
  const paragraph=page.locator('[data-item-id="answer"] p').filter({hasText:'先看发布说明'});
  const menu=page.getByRole('group',{name:'选中文字操作'});
  const editor=page.locator('.selection-editor');
  for(const excerpt of ['发布说明','布说明和','本地文件','看发布说明和本地文件，']){
    await paragraph.scrollIntoViewIfNeeded();
    const points=await paragraph.evaluate((p,{excerpt,mobile})=>{
      const start=p.textContent.indexOf(excerpt),end=start+excerpt.length;
      const walker=document.createTreeWalker(p,NodeFilter.SHOW_TEXT),range=document.createRange();
      let offset=0;
      for(let n=walker.nextNode();n;n=walker.nextNode()){
        if(offset<=start&&start<offset+n.length)range.setStart(n,start-offset);
        if(offset<end&&end<=offset+n.length){range.setEnd(n,end-offset);break;}
        offset+=n.length;
      }
      if(mobile){getSelection().removeAllRanges();getSelection().addRange(range);}
      const rects=[...range.getClientRects()],first=rects[0],last=rects.at(-1);
      return [first.left+.25,first.top+first.height/2,last.right-.25,last.top+last.height/2];
    },{excerpt,mobile});
    if(!mobile){
      await page.mouse.move(points[0],points[1]);await page.mouse.down();
      await page.mouse.move(points[2],points[3],{steps:12});await page.mouse.up();
    }
    await menu.getByRole('button',{name:'添加到对话'}).click();
    assert.equal(await editor.locator('blockquote').textContent(),excerpt);
    await editor.getByRole('button',{name:'取消'}).click();
    await page.evaluate(()=>getSelection().removeAllRanges());
  }
  const url='https://github.com/example/project/releases';
  await page.context().route(url,route=>route.fulfill({body:'test'}));
  const [popup]=await Promise.all([page.waitForEvent('popup'),paragraph.getByRole('link',{name:'发布说明'}).click()]);
  await popup.waitForURL(url);await popup.close();
  await page.context().unroute(url);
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

async function checkCrossMessage(page, thread, other, mobile, activate) {
  const expected = '检查第一段。\n\n中间段。\n\n保留换行。\n\n最后一段。';
  async function openPassages() {
    await openThread(page, thread);
    const work = page.locator('#messages [data-turn-id="first-turn"] > .turn-work');
    if (!await work.evaluate(node => node.open)) await activate(work.locator(':scope > summary'));
    await page.locator('[data-item-id="first"] p').scrollIntoViewIfNeeded();
  }
  const menu = page.getByRole('group', {name:'选中文字操作'});
  const editor = page.locator('.selection-editor'), list = page.locator('.selection-manager');
  async function select(direction) {
    const points = await page.evaluate(({direction,mobile}) => {
      const text = id => document.querySelector('#messages [data-item-id="' + id + '"] p').firstChild;
      const start = [text('first'),3], end = [text('last'),5];
      const groups = document.querySelectorAll('[data-turn-id="first-turn"] .turn-process-summary');
      const first = direction === 'from control' ? [groups[0],0] : start;
      if (mobile || direction === 'from control') {
        const [a,b] = direction === 'backward' ? [end,first] : [first,end];
        getSelection().setBaseAndExtent(...a,...b); return;
      }
      function point([node,offset], nearStart) {
        const r = document.createRange();
        r.setStart(node,nearStart ? offset : offset-1);r.setEnd(node,nearStart ? offset+1 : offset);
        const b=r.getBoundingClientRect();return {x:nearStart?b.left+.25:b.right-.25, y:b.top+b.height/2};
      }
      const a=point(start,true),b=point(end,false);
      return direction === 'backward' ? [b,a] : [a,b];
    },{direction,mobile});
    if (points) {
      await page.mouse.move(points[0].x,points[0].y);await page.mouse.down();
      await page.mouse.move(points[1].x,points[1].y,{steps:10});await page.mouse.up();
    }
    await menu.waitFor();
    const native = await page.evaluate(() => getSelection().toString());
    assert.doesNotMatch(native,/项操作/);
    assert.match(native,/最后一段。/);
  }
  async function copy(expected) {
    // Use a trusted Ctrl+C but redirect its writable DataTransfer before any
    // application listener. Capture the exact MIME data without using the OS clipboard.
    const copied = page.evaluate(() => new Promise(resolve => {
      document.addEventListener('copy', event => {
        Object.defineProperty(event,'clipboardData',{value:new DataTransfer()});
      },{capture:true,once:true});
      window.addEventListener('copy', event => {
        const data=event.clipboardData;
        resolve({trusted:event.isTrusted,plain:data.getData('text/plain'),html:data.getData('text/html')});
        event.preventDefault();
      },{once:true});
    }));
    await page.keyboard.press('Control+c');
    const data=await copied;
    assert.ok(data.trusted);assert.equal(data.plain,expected);
    assert.doesNotMatch(data.html,/项操作|probe-|工具输出/);
  }
  await openPassages();
  const summary = page.locator('[data-turn-id="first-turn"] .turn-process-summary').first();
  assert.equal(await summary.getAttribute('aria-label'),'1 项操作');
  assert.equal(await summary.evaluate(n=>getComputedStyle(n).userSelect),'none');
  await activate(summary);
  assert.equal(await summary.evaluate(n=>n.parentElement.open),true);
  const step=page.locator('[data-item-id="probe-1"]');
  await activate(step.locator(':scope > summary'));
  const outputText=step.locator('.step-output');
  await outputText.waitFor();
  const toolCopy = await outputText.evaluate(node => {
    const range=document.createRange();range.selectNodeContents(node);
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    return selection.toString();
  });
  assert.equal(toolCopy,'第一项工具输出');
  const nativeCopy=page.evaluate(()=>new Promise(resolve=>window.addEventListener('copy',event=>{
    resolve({defaultPrevented:event.defaultPrevented,text:getSelection().toString()});event.preventDefault();
  },{once:true})));
  await page.keyboard.press('Control+c');
  assert.deepEqual(await nativeCopy,{defaultPrevented:false,text:toolCopy});
  await select('from control');await copy('中间段。\n\n保留换行。\n\n最后一段。');
  await activate(summary);
  await select('forward');await copy(expected);
  await page.screenshot({path:path.join(output,(mobile?'mobile':'desktop')+'-cross-operations.png')});
  await activate(menu.getByRole('button',{name:'在侧边聊天中提问'}));
  assert.equal(await page.locator('.side-chat-quote').textContent(),expected);
  await activate(page.locator('#side-chat-dismiss'));
  await select('backward');await copy(expected);
  await activate(menu.getByRole('button',{name:'添加到对话'}));
  assert.equal(await editor.locator('blockquote').textContent(),expected);
  await editor.getByRole('textbox').fill('检查三段');await activate(editor.getByRole('button',{name:'保存'}));
  await activate(page.locator('#selection-tray button'));
  assert.equal(await list.locator('.selection-full-text').first().textContent(),expected);
  await activate(list.getByRole('button',{name:'编辑注释 1'}));
  await editor.getByRole('textbox').fill('逐段核对');await activate(editor.getByRole('button',{name:'保存'}));
  const mark=page.locator('[data-item-id="last"] .selection-mark');
  await activate(mark);
  assert.equal(await editor.locator('blockquote').textContent(),expected);
  assert.equal(await editor.locator('.selection-detail').textContent(),'逐段核对');
  assert.deepEqual(await page.evaluate(()=>[...CSS.highlights.get('codecang-annotation')].map(range=>range.toString())),
    ['检查第一段。','中间段。保留换行。','最后一段。']);
  await activate(editor.getByRole('button',{name:'关闭'}));
  await page.locator('#prompt').fill('检查引用');await activate(page.locator('#send'));
  const receipt=page.getByRole('button',{name:'查看批注 1',exact:true}).last();await receipt.waitFor();
  const record=readAnnotationMessage(modelsSent().at(-1).params.input[0].text).records[0];
  assert.equal(record.text,expected);assert.equal(record.annotation,'逐段核对');
  assert.deepEqual(record.source,{threadId:thread.id,turnId:'first-turn',messageId:'first',endMessageId:'last',endTurnId:'first-turn',startOffset:3,endOffset:5});
  await openThread(page,other);
  assert.equal(await page.locator('[data-item-id="last"] .selection-mark').count(),0);
  await openPassages();await activate(mark);
  assert.equal(await editor.locator('blockquote').textContent(),expected);
  assert.equal(await editor.getByRole('button',{name:'编辑'}).isVisible(),false);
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
    const parent = await fixture(device + ' 选区验收'), other = await fixture(device + ' 另一个对话',true);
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
      if(await page.locator('#dismiss-notice').isVisible())await page.locator('#dismiss-notice').click();
      const prompt = page.locator('#prompt'), tray = page.locator('#selection-tray');
      await prompt.fill(original);
      await checkLinkSelection(page,mobile);
      let menu = await selectExcerpt(page, quoted, mobile);
      if (mobile) await checkTouchSelection(page, menu);
      assert.equal(await menu.getByRole('button').count(), 2);
      await screenshot(page, device + '-menu', dimensions, menu);
      const editor = page.locator('.selection-editor');
      async function checkEditor(label) {
        const layout = await editor.evaluate(form => {
          const field = form.querySelector('textarea'), buttons = form.querySelector('.selection-editor-actions');
          return {
            focused:document.activeElement === field,
            outline:getComputedStyle(field).outlineStyle,
            gap:buttons.getBoundingClientRect().top - field.getBoundingClientRect().bottom,
            height:field.clientHeight,
            buttonHeights:[...buttons.querySelectorAll('button:not([hidden])')].map(button => button.offsetHeight),
          };
        });
        assert.ok(layout.focused && layout.outline === 'none' && layout.gap >= 8, JSON.stringify(layout));
        if (mobile) assert.ok(layout.buttonHeights[0] >= 34 && layout.buttonHeights[0] === layout.buttonHeights[1]);
        await screenshot(page, device + '-editor-' + label, dimensions, editor);
        return layout.height;
      }
      async function saveExcerpt(phrase, comment = '') {
        await activate(menu.getByRole('button', {name:'添加到对话'}));
        assert.equal(await editor.locator('blockquote').textContent(), phrase);
        if (comment) await editor.getByRole('textbox').fill(comment);
        await activate(editor.getByRole('button', {name:'保存',exact:true}));
      }
      const count = n => tray.getByRole('button', {name:n + ' 条注释'});
      await activate(menu.getByRole('button', {name:'添加到对话'}));
      const emptyHeight = await checkEditor('empty');
      const draftNote = editor.getByRole('textbox', {name:'批注内容'});
      await draftNote.fill('请核对请求顺序。\n保留原始行号。\n补上对应变更。\n同时检查最后一行。');
      assert.ok(await checkEditor('multiline') > emptyHeight);
      await draftNote.press('Tab');
      const cancel = editor.getByRole('button',{name:'取消'});
      assert.ok(await cancel.evaluate(button => button.matches(':focus-visible') && getComputedStyle(button).outlineStyle !== 'none'));
      await activate(cancel);
      await tray.waitFor({state:'hidden'});
      menu = await selectExcerpt(page, quoted, mobile);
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
      assert.deepEqual(await manager.locator('.selection-index').allTextContents(), ['1','2']);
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
      const mainSettings=()=>page.evaluate(()=>['model','effort','permissions-info'].map(id=>{
        const el=document.getElementById(id);return el.value||el.textContent;
      }));
      const beforeSettings=await mainSettings();
      const readingPosition=()=>page.locator('#conversation').evaluate(el=>[el.clientWidth,el.clientHeight,el.scrollTop]);
      const beforeSide=await readingPosition();
      await page.emulateMedia({reducedMotion:'no-preference'});
      await page.evaluate(()=>{
        window.sideMotion=[];
        document.addEventListener('transitionrun',event=>{
          if(event.propertyName==='transform'&&event.target.matches('.side-chat-sheet,#selection-side-panel'))
            window.sideMotion.push(event.target.matches('[open],#selection-side-panel:not([hidden])')?'open':'close');
        });
      });
      await activate(menu.getByRole('button', {name:'在侧边聊天中提问'}));
      const side = page.locator('#selection-side-panel');
      await side.waitFor();
      await page.waitForFunction(()=>window.sideMotion.includes('open'));
      assert.equal(await page.evaluate(()=>document.activeElement.id),mobile?'side-chat-dismiss':'side-chat-question');
      assert.deepEqual(await readingPosition(),beforeSide);
      assert.equal(await page.locator('#side-chat-reopen .label').isVisible(),!mobile);
      assert.equal(await side.locator('.side-chat-quote').textContent(), quoted);
      assert.equal(modelsSent().length, initial);
      await activate(side.locator('.side-model-trigger'));
      await activate(side.locator('#side-model-list-open'));
      await activate(side.locator('#side-model-options button').filter({hasText:'演示五档模型'}));
      await side.locator('#side-reasoning-range').press('End');
      await side.locator('#side-reasoning-range').press('ArrowLeft');
      await page.keyboard.press('Escape');
      assert.equal(await side.locator('#side-chat-effort').inputValue(),'xhigh');
      await side.locator('#side-chat-permission').selectOption('request');
      await side.locator('#side-chat-image-input').setInputFiles({name:'example.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB1kAAAAASUVORK5CYII=','base64')});
      await side.getByRole('button',{name:'取消附带 example.png'}).waitFor();
      await side.locator('#side-chat-file-input').setInputFiles({name:'context.unknown',mimeType:'application/octet-stream',buffer:Buffer.from('side chat')});
      await side.getByRole('button',{name:'取消附带 context.unknown'}).waitFor();
      assert.equal(await page.locator('#attachment-tray .attachment-chip').count(),0);
      const question = '为什么要核对这一步？';
      await side.locator('#side-chat-question').fill(question);
      await activate(side.locator('#side-chat-send'));
      const confirmation=page.getByRole('dialog',{name:'请确认操作'});
      await activate(confirmation.getByRole('button',{name:'取消'}));
      assert.equal(modelsSent().length,initial);
      await activate(side.locator('#side-chat-send'));
      await activate(confirmation.getByRole('button',{name:'确认',exact:true}));
      await side.locator('.agentMessage').filter({hasText:'这里'}).waitFor();
      const echoed = side.locator('.userMessage');
      assert.equal(await echoed.locator('blockquote').textContent(), quoted);
      assert.ok((await echoed.textContent()).includes(question));
      assert.ok(!/引用的原文|> /.test(await echoed.innerText()));
      const sideTurn = modelsSent().at(-1);
      assert.equal(sideTurn.params.model,'demo-five');assert.equal(sideTurn.params.effort,'xhigh');
      assert.equal(sideTurn.params.approvalsReviewer,'user');
      assert.ok(sideTurn.params.input.some(part=>part.type==='localImage'||part.type==='image'));
      assert.deepEqual(await echoed.locator('.attachment-label strong').allTextContents(),['example.png','context.unknown']);
      assert.deepEqual(await mainSettings(),beforeSettings);
      assert.equal(modelsSent().length, initial + 1);
      assert.notEqual(sideTurn.params.threadId, parent.id);
      const fork = calls.filter(row => row.method === 'thread/fork' && row.params.threadId === parent.id).at(-1);
      assert.equal(fork?.params.ephemeral, true);
      const context = calls.filter(row => row.method === 'thread/inject_items' && row.params.threadId === sideTurn.params.threadId);
      const sideText = JSON.stringify([context,sideTurn.params.input]);
      assert.ok(sideText.includes(quoted) && sideText.includes(question));
      await screenshot(page, device + '-side', dimensions, side);
      const beforeDismiss=await readingPosition();
      await activate(side.locator('#side-chat-dismiss'));
      await side.waitFor({state:'hidden'});
      await page.waitForFunction(()=>window.sideMotion.includes('close'));
      assert.equal(await page.evaluate(()=>document.activeElement.id),'side-chat-reopen');
      assert.deepEqual(await readingPosition(),beforeDismiss);
      await page.emulateMedia({reducedMotion:'reduce'});
      const animations=await page.evaluate(()=>window.sideMotion.length);
      await activate(page.locator('#side-chat-reopen'));
      await side.locator('.agentMessage').filter({hasText:'这里'}).waitFor();
      assert.equal(await echoed.locator('blockquote').textContent(), quoted);
      assert.ok((await echoed.textContent()).includes(question));
      await activate(side.locator('#side-chat-dismiss'));
      assert.equal(await page.evaluate(()=>window.sideMotion.length),animations);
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
      await checkCrossMessage(page, other, parent, mobile, activate);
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
