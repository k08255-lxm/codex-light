// Explicit run only (not part of npm test): headless Chrome against the local DemoClient.
// No real model, no user conversations, no visible window. Screenshots go to .tmp/ui-engine-shots.
//   node test/ui-engine-queue-visual.mjs
// Exercise the production DSH routing and queue with an isolated SDK transport.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../src/server.mjs';
import { DemoClient } from '../src/demo.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
let chromium = null;
for (const base of [new URL('../scripts/companion-models/resolve.js', import.meta.url), import.meta.url]) {
  try { ({ chromium } = createRequire(base)('playwright-core')); break; } catch { /* try the next location */ }
}
if (!chromium) { console.error('playwright-core not found (scripts/companion-models/node_modules)'); process.exit(2); }
const executablePath = process.env.CHROMIUM_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const shots = path.join(root, '.tmp', 'ui-engine-shots');
await mkdir(shots, { recursive: true });
const workdir = path.join(root, '.tmp', 'test-runtime');
await mkdir(workdir, { recursive: true });
const profile = await mkdtemp(path.join(workdir, 'ui-engine-profile-'));
const client = new DemoClient();
let dshAvailable=false;
const dshMainLauncher={
  status:()=>({available:dshAvailable,reason:dshAvailable?undefined:'DSH 演示运行环境未连接'}),
  async open(thread){
    if(!dshAvailable)throw Object.assign(new Error('DSH 演示运行环境未连接'),{outcome:'notExecuted'});
    const runtime=new EventEmitter();
    runtime.request=async method=>{
      if(method==='initialize')return {};
      if(method==='session/prepare')return {session_id:thread.id,cwd:thread.cwd,permission:thread.permission,preset:'standard'};
      if(['session/prompt','session/steer'].includes(method))return {messageId:randomUUID()};
      if(method==='session/cancel')return {status:'idle'};
      throw Error('Unexpected SDK request '+method);
    };
    runtime.close=async()=>{runtime.exited=true;runtime.emit('exit');};
    return {runtime,provider:'demo',model:'fixture'};
  },
};
const app = await createServer({ client, demo: true, dshMainLauncher, cwd: root, fileAttachmentRoot: path.join(profile, 'attachments'), projectsRoot: path.join(profile, 'projects'), desktopStateRoot: path.join(profile, 'desktop') });
await app.started;

const checks = []; const results = [];
const ok = text => { checks.push(text); console.log('✔', text); };
const record = (name, value) => { results.push({ name, ...value }); };
const shot = async (page, name, options = {}) => { const file = path.join(shots, name + '.png'); await page.screenshot({ path: file, ...options }); return file; };
const setLook = (page, theme, style) => page.evaluate(([t, s]) => { document.documentElement.dataset.theme = t; document.documentElement.dataset.visualStyle = s; }, [theme, style]);
const pngSize = async file => { const head = (await readFile(file)).subarray(16, 24); return { width: head.readUInt32BE(0), height: head.readUInt32BE(4) }; };
// WCAG ratios read from the rendered colours, compositing translucent fills over their ancestors.
const contrast = (page, selector, pseudo) => page.evaluate(([sel, property]) => {
  const parse = value => {
    const numbers = (value.match(/-?\d*\.?\d+(e-?\d+)?/g) || []).map(Number);
    if (/^rgba?\(/.test(value)) return { rgb: numbers.slice(0, 3), a: numbers.length > 3 ? numbers[3] : 1 };
    if (/^color\(srgb/.test(value)) return { rgb: numbers.slice(0, 3).map(n => Math.round(n * 255)), a: numbers.length > 3 ? numbers[3] : 1 };
    if (/^transparent$/.test(value)) return { rgb: [0, 0, 0], a: 0 };
    return null;
  };
  const over = (top, bottom) => top.rgb.map((channel, index) => channel * top.a + bottom[index] * (1 - top.a));
  const luminance = rgb => { const [r, g, b] = rgb.map(channel => { const c = channel / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const node = document.querySelector(sel); if (!node) return null;
  const style = getComputedStyle(node);
  let background = [255, 255, 255];
  for (let current = node; current; current = current.parentElement) {
    const fill = parse(getComputedStyle(current).backgroundColor);
    if (fill && fill.a > 0) { background = over(fill, background); if (fill.a >= 1) break; }
  }
  const foreground = parse(style[property]); if (!foreground) return null;
  const a = luminance(over(foreground, background)), b = luminance(background);
  return Number(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2));
}, [selector, pseudo || 'color']);

const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-first-run', '--no-default-browser-check'] });
const errors = [];
const rpcFailures=[];
const open = async options => {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.addLocatorHandler(page.locator('#first-theme[open]'),()=>page.locator('#first-theme button[type=submit]').click());
  page.on('pageerror', error => errors.push('pageerror: ' + error.message));
  page.on('console', message => {
    if(message.type()!=='error')return;
    if(message.location().url===app.origin+'/api/rpc'&&message.text().startsWith('Failed to load resource:'))return;
    errors.push('console: '+message.text());
  });
  page.on('response',response=>{
    if(response.url()===app.origin+'/api/rpc'&&response.status()>=400)rpcFailures.push(response.request().postDataJSON().method);
  });
  const rpc = [];
  page.on('request', request => { if (request.url().endsWith('/api/rpc') && request.method() === 'POST') { try { rpc.push(request.postDataJSON()); } catch { /* not JSON */ } } });
  await page.goto(app.url);
  await page.locator('#connection-text').filter({ hasText: '演示模式' }).waitFor({state:'attached'});
  await page.waitForFunction(() => document.getElementById('cwd-label').textContent !== '设置工作目录');
  // A fresh profile offers the first-run theme dialog; it is modal and would cover every screenshot.
  const firstTheme = page.locator('#first-theme');
  if (await firstTheme.isVisible().catch(() => false)) {
    await firstTheme.locator('button[type="submit"]').evaluate(button=>button.click());
    await firstTheme.waitFor({ state: 'hidden' });
  }
  return { context, page, rpc };
};
// Keeps the next demo turn running so the queue and steer paths are reachable.
const original = client.call.bind(client);
let holdNext = false;
client.call = async (method, params) => {
  const result = await original(method, params);
  if (method === 'turn/start' && holdNext) { holdNext = false; for (const timer of client.timers.get(result.turn.id) || []) clearTimeout(timer); client.timers.delete(result.turn.id); }
  return result;
};

try {
  // ---------- Desktop: the home engine choice ----------
  const { context, page, rpc } = await open({ viewport: { width: 1440, height: 920 } });
  const engine = page.locator('#engine-choice');
  await engine.waitFor();
  assert.equal(await page.locator('#engine-choice input[name="engine-choice"]').count(), 2);
  assert.equal(await page.locator('#engine-choice input[value="codex"]').isChecked(), true);
  for (const card of await page.locator('#engine-choice .engine-option').all()) {
    const spansBoth = await card.evaluate(label => {
      const box = selector => label.querySelector(selector).getBoundingClientRect();
      const logo = box('svg'), name = box('.engine-option-name'), note = box('.engine-option-note'), radio = box('input');
      return logo.right <= name.left && name.left === note.left && radio.left >= name.right &&
        logo.height >= .88 * (note.bottom-name.top) && logo.height <= note.bottom-name.top + 1 &&
        Math.abs((logo.top+logo.bottom-name.top-note.bottom)/2) < 1;
    });
    assert.ok(spansBoth,'home engine mark spans both lines to the left of the label');
  }
  assert.deepEqual(await page.locator('#engine-choice .engine-option-name').allTextContents(), ['Codex', 'DSH']);
  assert.deepEqual(await page.locator('#engine-choice .engine-option-note').allTextContents(), ['可派 DSH 子代理', '可派 Codex 子代理']);
  assert.equal(await page.locator('#engine-choice .engine-option').first().evaluate(node => node.getBoundingClientRect().height >= 56), true);
  await setLook(page, 'dark', 'codex');
  await shot(page, '01-welcome-engine-dark-codex');
  ok('Home shows a two-option Codex / DSH engine choice with Codex selected by default');

  await page.getByRole('group',{name:'选择对话引擎'}).waitFor();
  for (const [theme, style] of [['dark', 'codex'], ['light', 'codex'], ['dark', 'claude'], ['light', 'claude'], ['dark', 'dsh'], ['light', 'dsh']]) {
    await setLook(page, theme, style);
    const name = await contrast(page, '#engine-choice .engine-option-name');
    const note = await contrast(page, '#engine-choice .engine-option-note');
    const border = await contrast(page, '#engine-choice .engine-option:has(input:checked)', 'borderTopColor');
    record(`engine-choice:${theme}:${style}`, { name, note, border });
    assert.ok(name >= 4.5 && note >= 4.5, `${theme}/${style} text contrast ${name}/${note}`);
    assert.ok(border >= 3, `${theme}/${style} selected border contrast ${border}`);
    await engine.screenshot({ path: path.join(shots, `02-engine-${theme}-${style}.png`) });
  }
  await setLook(page, 'dark', 'codex');
  ok('Engine choice text clears 4.5:1 and the selected border 3:1 in all six theme combinations');

  // The real appearance settings still drive the theme.
  await page.locator('#rail-settings').click();
  await page.locator('#settings-nav [data-settings-section="appearance"]').click();
  await page.locator('[data-theme-choice="light"]').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.locator('#rail-home').click();
  await engine.waitFor();
  assert.equal(await engine.evaluate(node => getComputedStyle(node.querySelector('.engine-option')).backgroundColor !== ''), true);
  await shot(page, '03-welcome-engine-light-via-settings');
  await page.locator('#rail-settings').click();
  await page.locator('#settings-nav [data-settings-section="appearance"]').click();
  await page.locator('[data-theme-choice="dark"]').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.locator('#rail-home').click();
  ok('Theme settings still switch light/dark and the engine choice follows the tokens');

  // Keyboard: arrow keys move within the native radio group.
  await page.locator('#engine-choice input[value="codex"]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#engine-choice input[value="dsh"]').isChecked(), true);
  assert.equal(await page.locator('#model-trigger').isDisabled(), true);
  assert.equal(await page.locator('#model-trigger-name').textContent(), 'DSH 配置模型');
  assert.match(await page.locator('#permissions-info .label').textContent(), /^DSH/);
  assert.equal(await page.locator('#permissions-info').isDisabled(), true);
  await shot(page, '04-draft-dsh-dark-codex');
  ok('Keyboard selects DSH; the Codex model, speed and approval controls report that DSH configuration applies');

  await page.reload();
  await page.locator('#connection-text').filter({ hasText: '演示模式' }).waitFor();
  assert.equal(await page.locator('#engine-choice input[value="dsh"]').isChecked(), true, 'the choice survives a reload');
  ok('The engine choice is remembered across reloads');

  // A known outage is reported before dispatch. Also exercise losing the runtime
  // between a successful availability check and the actual send.
  await page.locator('#prompt').fill('用 DSH 主引擎运行');
  await page.locator('#send-state-text').filter({hasText:'DSH 演示运行环境未连接'}).waitFor();
  assert.equal(await page.locator('#send').isDisabled(),true);
  await page.keyboard.press('Enter');
  assert.equal(rpc.some(body=>body.method==='thread/start'),false);
  assert.equal(await page.locator('#prompt').inputValue(),'用 DSH 主引擎运行');
  dshAvailable=true;
  await page.locator('#send-state-action').click();
  await page.locator('#send:enabled').waitFor();
  dshAvailable=false;
  await page.locator('#prompt').focus();
  await page.keyboard.press('Enter');
  await page.locator('#notice.error').waitFor();
  const refusal = await page.locator('#notice').innerText();
  assert.match(refusal, /没有自动重发/, 'the service reason is shown without inventing one');
  assert.equal(client.threads.size, 0, 'no conversation was created');
  assert.equal(await page.locator('#prompt').inputValue(), '用 DSH 主引擎运行', 'the draft is preserved');
  const refused = rpc.filter(body => body.method === 'thread/start').at(-1);
  assert.equal(refused.engine, 'dsh');
  assert.deepEqual(refused.params, {}, 'a new DSH profile has no selected folder and never inherits a Codex cwd');
  assert.equal(refused.permissionMode, undefined);
  await shot(page, '05-dsh-refused-by-current-service');
  ok(`A service that cannot start DSH refuses accurately (${refusal.replace(/\s+/g, ' ').slice(0, 60)}…): no conversation, draft kept, engine sent at the top level`);

  dshAvailable=true;
  holdNext = true;
  await page.locator('#prompt').fill('用 DSH 主引擎运行');
  await page.keyboard.press('Enter');
  await page.locator('#stop').waitFor({ state: 'visible' });
  const started = rpc.filter(body => body.method === 'turn/start').at(-1);
  assert.deepEqual(Object.keys(started.params).sort(), ['input', 'threadId'], 'no Codex model, effort, speed, approval or workspace field reaches a DSH turn');
  assert.equal(started.engine, undefined);
  assert.equal(await page.locator('#model-trigger').isDisabled(), true);
  assert.equal(await page.locator('#model-trigger-name').textContent(), 'DSH 配置模型');
  assert.equal(await page.locator('#engine-choice').isVisible(), false, 'an open conversation offers no engine switch');
  await shot(page, '06-dsh-conversation-dark-codex');
  ok('A DSH conversation sends only threadId/cwd/input and keeps the Codex controls inert');

  // ---------- Queue: send now ----------
  await page.locator('#prompt').fill('排队一：稍后执行');
  await page.keyboard.press('Tab');
  await page.locator('#prompt').fill('排队二：立即执行');
  await page.keyboard.press('Tab');
  await page.locator('#queue .queue-item').nth(1).waitFor();
  assert.equal(await page.locator('#queue .queue-action-now').count(), 2);
  await shot(page, '07-queue-send-now-dark-codex');
  await page.locator('#queue .queue-item').nth(1).locator('.queue-action-now').click();
  await page.waitForFunction(() => document.querySelectorAll('#queue .queue-item').length === 1);
  const steered = rpc.filter(body => body.method === 'turn/steer');
  assert.equal(steered.length, 1);
  const snapshot=await (await fetch(app.origin+'/api/status',{headers:{Authorization:'Bearer '+app.token}})).json();
  const running={id:snapshot.threadSessions.threads.find(t=>t.threadId===started.params.threadId).activeTurnId};
  assert.equal(steered[0].params.expectedTurnId, running.id);
  assert.deepEqual(Object.keys(steered[0].params).sort(), ['expectedTurnId', 'input', 'threadId']);
  assert.equal(steered[0].params.input[0].text, '排队二：立即执行');
  assert.match(await page.locator('#queue .queue-text').first().innerText(), /排队一/);
  ok('Send now steers the running turn with its expectedTurnId and leaves the other rows queued');

  // A failed immediate send keeps the row.
  await page.locator('#prompt').fill('排队三：会被拒绝');
  await page.keyboard.press('Tab');
  await page.locator('#queue .queue-item').nth(1).waitFor();
  await page.unroute('**/api/rpc');
  await page.route('**/api/rpc', async route => {
    const request = route.request();
    let body = null; try { body = request.postDataJSON(); } catch { /* not JSON */ }
    if (body?.method === 'turn/steer') { const response=await route.fetch({postData:JSON.stringify({...body,params:{...body.params,expectedTurnId:'stale-turn'}})}); await route.fulfill({response}); return; }
    await route.continue();
  });
  const steersBefore = rpc.filter(body => body.method === 'turn/steer').length;
  await page.locator('#queue .queue-item').nth(1).locator('.queue-action-now').click();
  await page.locator('#queue .queue-item[data-status="failed"]').waitFor();
  assert.equal(rpc.filter(body => body.method === 'turn/steer').length, steersBefore + 1, 'exactly one attempt');
  assert.equal(await page.locator('#queue .queue-item').count(), 2, 'the failed row stays in the queue');
  assert.match(await page.locator('#queue .queue-item[data-status="failed"] .queue-text').innerText(), /排队三/);
  await page.waitForTimeout(300);
  assert.equal(rpc.filter(body => body.method === 'turn/steer').length, steersBefore + 1, 'no automatic retry');
  await shot(page, '08-queue-send-now-failed');
  ok('A failed immediate send keeps its original row and is never retried automatically');
  await context.close();

  // ---------- Phone: 1220 × 2656 physical (simulated) ----------
  const phone = await open({ viewport: { width: 412, height: 897 }, deviceScaleFactor: 1220/412, isMobile: true, hasTouch: true });
  await phone.page.locator('#engine-choice').waitFor();
  const phoneWelcome = await shot(phone.page, '09-phone-welcome-engine');
  const welcomeSize = await pngSize(phoneWelcome);
  assert.equal(await phone.page.locator('#engine-choice .engine-option').first().evaluate(node => node.getBoundingClientRect().width >= 150), true);
  await phone.page.locator('#engine-choice .engine-option').nth(1).tap();
  assert.equal(await phone.page.locator('#engine-choice input[value="dsh"]').isChecked(), true);
  await phone.page.locator('#engine-choice .engine-option').first().tap();
  holdNext = true;
  await phone.page.locator('#prompt').fill('手机端首轮');
  await phone.page.locator('#send').tap();
  await phone.page.locator('#stop').waitFor({ state: 'visible' });
  await phone.page.locator('#prompt').fill('手机端排队消息');
  await phone.page.locator('#queue-send').tap();
  await phone.page.locator('#queue .queue-item').waitFor();
  const now = phone.page.locator('#queue .queue-action-now');
  assert.equal(await now.isVisible(), true);
  const box = await now.boundingBox();
  assert.ok(box && box.height >= 44, `touch target ${box?.height}`);
  assert.ok(box && box.x >= 0 && box.x + box.width <= 412, 'the action is inside the viewport');
  const phoneQueue = await shot(phone.page, '10-phone-queue-send-now');
  const queueSize = await pngSize(phoneQueue);
  assert.deepEqual(queueSize,{width:1220,height:2656});
  await now.tap();
  await phone.page.waitForFunction(() => document.querySelectorAll('#queue .queue-item').length === 0);
  assert.equal(phone.rpc.filter(body => body.method === 'turn/steer').length, 1);
  ok(`Phone: engine choice and send now are visible and tappable (welcome ${welcomeSize.width}×${welcomeSize.height}, queue ${queueSize.width}×${queueSize.height} px, simulated)`);
  await phone.context.close();

  assert.deepEqual(rpcFailures,['thread/start','turn/steer'],'only the two deliberately refused RPCs failed');
  assert.deepEqual(errors, [], 'no page errors');
  ok('No page errors');
} finally {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(shots, 'checks.json'), JSON.stringify({ checks, results, errors }, null, 2));
  await browser.close(); await app.close?.(); client.close(); await rm(profile, { recursive: true, force: true }).catch(() => {});
}
console.log(`${checks.length} checks passed; screenshots in ${shots}`);
process.exit(0);
