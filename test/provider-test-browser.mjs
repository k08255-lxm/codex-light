// Run with Playwright and CHROMIUM_PATH. All provider requests are intercepted.
import assert from 'node:assert/strict';
import {mkdir, mkdtemp} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {createServer} from '../src/server.mjs';

const {chromium} = createRequire(import.meta.url)('playwright');
const output = path.resolve('.tmp/provider-test-browser');
await mkdir(output, {recursive:true});
const state = await mkdtemp(path.join(output, 'state-'));
const app = await createServer({
  demo:true, cwd:process.cwd(), projectsRoot:path.join(state,'projects'),
  statisticsRoot:path.join(state,'stats'), fileAttachmentRoot:path.join(state,'attachments'),
  desktopStateRoot:path.join(state,'desktop'),
});
await app.started;
const browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH});
const ids = ['gpt-6.1-sol','gpt-6.1-astra','gpt-6.1-terra','gpt-6.1-luna','gpt-6.2-sol'];
const profile = {id:'api-demo', kind:'api', name:'示例 API', baseUrl:'https://provider.invalid/v1', models:[ids[0]], hasApiKey:true};
const account = {id:'official-demo', kind:'official', name:'示例官方账号'};
const sample = {activeId:null, profiles:[profile,account]};

async function check(device, settings, dimensions) {
  const context = await browser.newContext(settings), page = await context.newPage();
  const calls = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/providers/**', async route => {
    const action = new URL(route.request().url()).pathname.split('/').at(-1);
    const input = route.request().postDataJSON();
    calls.push({action,input});
    let json;
    if (action === 'list' || action === 'save') json = sample;
    else if(action === 'quota') json = {windows:[{minutes:10080,remaining:input.fresh?64:78}],checkedAt:Date.now(),resetCredits:null};
    else if (action === 'models') json = {models:ids};
    else if (action === 'test') json = input.mode === 'models' ? {models:ids,count:ids.length} : {model:input.model};
    else throw new Error('Unexpected provider action '+action);
    await route.fulfill({json});
  });
  const click = locator => settings.hasTouch ? locator.tap() : locator.click();
  const select = page.getByRole('combobox', {name:'测试模型',exact:true});
  const mode = page.locator('#provider-test-mode'), run = page.locator('#provider-test-run');
  const result = page.locator('#provider-test-result');
  const last = action => calls.filter(call => call.action === action).at(-1)?.input;
  const closeTest = () => click(page.getByRole('button',{name:'关闭测试'}));
  try {
    await page.goto(app.url);
    await click(page.locator('#first-theme-form button[type=submit]'));
    await click(page.locator('#rail-providers'));
    const accountRow=page.locator('.provider-row').filter({hasText:account.name});
    await accountRow.getByText('78%',{exact:true}).waitFor();
    await click(accountRow.getByRole('button',{name:'刷新示例官方账号的额度'}));
    await accountRow.getByText('64%',{exact:true}).waitFor();
    assert.deepEqual(last('quota'),{id:account.id,fresh:true});
    assert.equal(last('test'),undefined);
    assert.equal(await page.locator('#provider-test-dialog').isVisible(),false);
    const edit = page.getByRole('button',{name:'编辑示例 API'});
    await click(edit);
    assert.equal(await page.locator('input[name=clearKey]').count(),0);
    await click(page.locator('#provider-model-tab'));
    await click(page.locator('#provider-read-models'));
    await page.getByText('已获取 5 个模型。',{exact:true}).waitFor();
    assert.equal(await page.locator('#provider-selected-model option').count(),1);
    await click(page.locator('#provider-connection-tab'));
    await click(page.locator('#provider-editor-test'));
    await mode.selectOption('response');
    assert.equal(await select.inputValue(),ids[0]);
    assert.deepEqual(await select.locator('option').evaluateAll(nodes=>nodes.map(n=>n.value)),[...ids,'']);
    await click(select);
    const other = page.getByRole('option',{name:ids[3],exact:true});
    await other.waitFor();
    const screenshot = await page.screenshot({path:path.join(output,device+'.png'), animations:'disabled'});
    assert.deepEqual([screenshot.readUInt32BE(16),screenshot.readUInt32BE(20)],dimensions);
    if (settings.hasTouch) await other.tap();
    else {
      await page.keyboard.press('Home');
      for (let i=0;i<3;i++) await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
    }
    assert.equal(await select.inputValue(),ids[3]);
    await click(run);
    await result.getByText(ids[3]+' 已返回文本回复。').waitFor();
    assert.deepEqual(last('test'),{id:profile.id,baseUrl:profile.baseUrl,mode:'response',model:ids[3]});
    assert.equal(last('save'),undefined);

    const manual = page.locator('#provider-test-model-id');
    await select.selectOption('');
    await manual.fill(' custom-model ');
    await click(run);
    await result.getByText('custom-model 已返回文本回复。').waitFor();
    assert.equal(last('test').model,'custom-model');
    await closeTest();
    const save = page.getByRole('button',{name:'保存',exact:true});
    await click(save);
    await edit.waitFor();
    assert.equal(Object.hasOwn(last('save'),'apiKey'),false);
    assert.deepEqual(last('save').models,[ids[0]]);

    await click(edit);
    await page.locator('input[name=apiKey]').fill('fixture-replacement');
    await click(save);
    await edit.waitFor();
    assert.equal(last('save').apiKey,'fixture-replacement');
    await click(page.getByRole('button',{name:'测试示例 API的连接'}));
    await click(run);
    await result.getByText('已连接，读取到 5 个模型。').waitFor();
    await mode.selectOption('response');
    assert.deepEqual(await select.locator('option').evaluateAll(nodes=>nodes.map(n=>n.value)),[...ids,'']);
    await closeTest();

    await click(page.locator('#provider-add-api'));
    await page.locator('[name=baseUrl]').fill(profile.baseUrl);
    await click(page.locator('#provider-editor-test'));
    await mode.selectOption('response');
    assert.equal(await select.isVisible(),false);
    await manual.fill('draft-model');
    await click(run);
    await result.getByText('draft-model 已返回文本回复。').waitFor();
    assert.deepEqual(last('test'),{baseUrl:profile.baseUrl,mode:'response',model:'draft-model'});
    assert.deepEqual(errors,[]);
    console.log(device+' '+dimensions.join(' × ')+' passed');
  } finally { await context.close(); }
}
try {
  await check('desktop',{viewport:{width:1440,height:900}},[1440,900]);
  await check('mobile',{viewport:{width:407,height:886},deviceScaleFactor:2.998,isMobile:true,hasTouch:true},[1220,2656]);
} finally { await browser.close(); await app.close(); }
