import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDocument } from './mini-dom.mjs';
import { mountDshProviders, normalizeSnapshot, draftBody } from '../public/ui/dsh-providers.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const desktop = { id: 'host:desktop', active: true, label: '桌面共享配置', path: 'C:/Users/demo/.dsh/profiles/desktop/cordis.patch.yml', writable: true };
const work = { id: 'host:cd88b800700c497bd71e133a', active: false, label: '工作配置', path: 'C:/Users/demo/.dsh/profiles/work/cordis.patch.yml', writable: false, reason: '由外部工具托管' };
const revision = digit => digit.repeat(64);
const provider = (over = {}) => ({
  id: 'deepseek-official', displayName: 'DeepSeek 官方', api: 'openai-completions', baseURL: 'https://api.deepseek.com/v1',
  apiKeyEnv: 'DEEPSEEK_API_KEY', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }, { id: 'deepseek-reasoner' }], compat: { stream: true }, ...over,
});
const snapshot = (over = {}) => ({
  available: true, revision: revision('1'),
  supportedApis: ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'],
  targets: [desktop, work], activeTargetId: desktop.id, selectedTargetId: desktop.id,
  bridgeFollowsDesktop: true, providers: [provider()], ...over,
});

function harness(responses, { confirm = async () => true } = {}) {
  const document = createDocument();
  const root = document.createElement('section');
  root.id = 'settings-providers';
  const heading = document.createElement('h1');
  heading.textContent = '供应商';
  const codex = document.createElement('div');
  codex.id = 'providers-local';
  root.append(heading, codex);
  document.body.append(root);
  const calls = [];
  const api = async (path, body) => {
    calls.push([path, structuredClone(body)]);
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  const view = mountDshProviders(root, { api, confirm });
  const panel = () => root.querySelector('#providers-dsh');
  const dialog = () => root.querySelector('.dshp-dialog');
  const tabs = () => root.querySelectorAll('[role="tab"]');
  const byText = (scope, selector, text) => [...scope.querySelectorAll(selector)].find(node => node.textContent === text);
  const openDsh = async () => { view.activate(); tabs()[1].click(); await settle(); };
  return { document, root, view, calls, codex, panel, dialog, tabs, byText, openDsh };
}

test('normalizeSnapshot keeps editable fields, records unknown field names only, and never carries a key value', () => {
  const data = normalizeSnapshot({ available: true, revision: 'r', supportedApis: ['a', { id: 'b', label: 'B 协议' }], targets: [desktop], activeTargetId: desktop.id, selectedTargetId: desktop.id, providers: [provider({ apiKey: 'sk-live-secret', models: [{ id: 'm', name: 'M', contextWindow: 1000 }] })] });
  assert.deepEqual(data.supportedApis, [{ id: 'a', label: 'a' }, { id: 'b', label: 'B 协议' }]);
  assert.deepEqual(data.providers[0].models, [{ id: 'm', name: 'M', contextWindow:1000 }]);
  assert.deepEqual(data.providers[0].extra, ['apiKey', 'compat']);
  assert.equal(JSON.stringify(data).includes('sk-live-secret'), false);
  const mapped = normalizeSnapshot({ providers: { p1: { api: 'openai-responses', models: [] } } });
  assert.deepEqual(mapped.providers.map(row => row.id), ['p1']);
  assert.equal(normalizeSnapshot({ available: false, error: { message: '未安装 DSH 桥' } }).error, '未安装 DSH 桥');
});

test('draftBody validates every field and sends only the contract body', () => {
  const base = { id: 'my-provider', displayName: '我的供应商', api: 'openai-responses', baseURL: 'https://api.example.com/v1', apiKeyEnv: 'MY_KEY', models: [{ id: 'm1', name: 'M1' }, { id: 'm2', name: '  ' }] };
  const plan = draftBody(base, { targetId: desktop.id, revision: revision('1') });
  assert.deepEqual(plan.body, { targetId: desktop.id, expectedRevision: revision('1'), id: 'my-provider', displayName: '我的供应商', api: 'openai-responses', baseURL: 'https://api.example.com/v1', apiKeyEnv: 'MY_KEY', models: [{ id: 'm1', name: 'M1' }, { id: 'm2' }] });
  assert.equal(draftBody({ ...base, id: '-bad' }, { targetId: 't', revision: 'r' }).field, 'id');
  assert.equal(draftBody({ ...base, api: '' }, { targetId: 't', revision: 'r' }).field, 'api');
  assert.equal(draftBody({ ...base, baseURL: 'https://u:p@host/v1' }, { targetId: 't', revision: 'r' }).field, 'baseURL');
  assert.equal(draftBody({ ...base, baseURL: 'https://host/v1?key=1' }, { targetId: 't', revision: 'r' }).field, 'baseURL');
  assert.match(draftBody({ ...base, apiKeyEnv: 'sk-live-123' }, { targetId: 't', revision: 'r' }).error, /只接受环境变量名/);
  assert.equal(draftBody({ ...base, models: [{ id: '' }] }, { targetId: 't', revision: 'r' }).index, 0);
  assert.match(draftBody(base, { targetId: '', revision: 'r' }).error, /没有可写入的配置/);
  assert.match(draftBody(base, { targetId: 't', revision: '' }).error, /缺少配置版本/);
});

test('tabs keep the Codex panel intact and load DSH only when its tab is chosen', async () => {
  const h = harness([snapshot()]);
  h.view.activate();
  assert.equal(h.codex.hidden, false);
  assert.equal(h.panel().hidden, true);
  assert.deepEqual(h.tabs().map(tab => tab.getAttribute('aria-selected')), ['true', 'false']);
  assert.equal(h.calls.length, 0, 'the Codex tab never reads DSH state');
  h.tabs()[1].click();
  await settle();
  assert.deepEqual(h.calls, [['/api/dsh/providers/list', {}]]);
  assert.equal(h.codex.hidden, true);
  assert.equal(h.panel().hidden, false);
  const text = h.panel().textContent;
  assert.match(text, /桌面共享配置/);
  assert.match(text, /当前使用/);
  assert.match(text, /可编辑/);
  assert.match(text, /cordis\.patch\.yml/);
  assert.match(text, /DSH 桥跟随桌面共享配置/);
  assert.match(text, /密钥环境变量：DEEPSEEK_API_KEY/);
  assert.match(text, /本页不编辑的字段：compat/);
  assert.doesNotMatch(text, /apiKey|sk-live/);
  h.tabs()[0].click();
  assert.equal(h.codex.hidden, false);
  assert.equal(h.panel().hidden, true);
});

test('arrow keys move between tabs and keep focus on the selected tab', async () => {
  const h = harness([snapshot()]);
  h.view.activate();
  h.tabs()[0].focus();
  h.tabs()[0].dispatch('keydown', { key: 'ArrowRight' });
  await settle();
  assert.equal(h.document.activeElement, h.tabs()[1]);
  assert.deepEqual(h.tabs().map(tab => tab.getAttribute('aria-selected')), ['false', 'true']);
  assert.deepEqual(h.tabs().map(tab => tab.getAttribute('tabindex')), ['-1', '0']);
  h.tabs()[1].dispatch('keydown', { key: 'Home' });
  assert.equal(h.document.activeElement, h.tabs()[0]);
  assert.equal(h.panel().hidden, true);
});

test('the rewritten target select lists real sources with state, and a keyboard pick reloads that target', async () => {
  const h = harness([snapshot(), snapshot({ selectedTargetId: work.id, revision: revision('2'), providers: [] })]);
  await h.openDsh();
  const picker = h.root.querySelector('#dshp-target-picker');
  assert.equal(picker.getAttribute('aria-haspopup'), 'listbox');
  assert.equal(picker.getAttribute('aria-expanded'), 'false');
  assert.match(picker.textContent, /桌面共享配置/);
  picker.dispatch('keydown', { key: 'ArrowDown' });
  const list = h.document.body.querySelector('#dshp-target-picker-list');
  assert.equal(list.getAttribute('role'), 'listbox');
  const options = list.querySelectorAll('[role="option"]');
  assert.equal(options.length, 2);
  assert.match(options[0].textContent, /桌面共享配置/);
  assert.match(options[0].textContent, /当前使用/);
  assert.match(options[1].textContent, /工作配置/);
  assert.match(options[1].textContent, /只读/);
  assert.match(options[1].textContent, /cordis\.patch\.yml/);
  assert.equal(picker.getAttribute('aria-activedescendant'), options[0].id);
  picker.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(picker.getAttribute('aria-activedescendant'), options[1].id);
  picker.dispatch('keydown', { key: 'Enter' });
  await settle();
  assert.deepEqual(h.calls[1], ['/api/dsh/providers/list', { targetId: work.id }]);
  assert.equal(h.document.body.querySelector('#dshp-target-picker-list'), null);
  assert.match(h.panel().textContent, /由外部工具托管/);
  assert.match(h.panel().textContent, /正在修改的不是当前使用的配置/);
  assert.equal(h.byText(h.panel(), 'button', '添加供应商'), undefined, 'a read-only target offers no write entry');
  assert.equal([...h.panel().querySelectorAll('button')].filter(node => String(node.dataset.dshpFocus || '').startsWith('edit:')).length, 0);
});

test('editing saves into the selected target with its revision and sends no key value', async () => {
  const h = harness([snapshot(), snapshot({ revision: revision('2'), providers: [provider({ baseURL: 'https://api.deepseek.com/v2' })] })]);
  await h.openDsh();
  h.panel().querySelector('[data-dshp-focus="edit:deepseek-official"]').click();
  const dialog = h.dialog();
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector('#dshp-field-id').readOnly, true);
  assert.equal(dialog.querySelector('#dshp-field-id').value, 'deepseek-official');
  assert.equal(dialog.querySelector('#dshp-field-apiKeyEnv').value, 'DEEPSEEK_API_KEY');
  assert.equal(dialog.querySelector('#dshp-field-apiKeyEnv').type, 'text', 'the key field is a plain environment-variable name, never a password');
  assert.match(dialog.textContent, /保存到：桌面共享配置/);
  const url = dialog.querySelector('#dshp-field-baseURL');
  url.value = 'https://api.deepseek.com/v2';
  url.dispatch('input');
  dialog.querySelector('form').dispatch('submit');
  await settle();
  assert.deepEqual(h.calls[1], ['/api/dsh/providers/save', {
    targetId: desktop.id, expectedRevision: revision('1'), id: 'deepseek-official', displayName: 'DeepSeek 官方',
    api: 'openai-completions', baseURL: 'https://api.deepseek.com/v2', apiKeyEnv: 'DEEPSEEK_API_KEY',
    models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }, { id: 'deepseek-reasoner' }],
  }]);
  assert.equal(JSON.stringify(h.calls[1][1]).includes('sk-'), false);
  assert.equal(dialog.open, false);
  assert.match(h.panel().textContent, /已保存到「桌面共享配置」。/);
  assert.equal(h.document.activeElement?.dataset?.dshpFocus, 'edit:deepseek-official', 'focus returns to the edited row');
});

test('a new provider supports direct API key entry, protocol selection, model discovery, and per-model metadata editing', async () => {
  const configured = {
    id: 'my-provider', displayName: 'My Provider', api: 'openai-responses', baseURL: 'https://gateway.invalid/v1',
    apiKeyEnv: 'MY_API_KEY', apiKey: 'sk-live-abcdef',
    models: [{ id: 'new-model', name: 'New Model', input: ['text', 'image'], reasoningEfforts: { high: 'high' }, contextWindow: 128000, maxTokens: 8192 }],
  };
  const h = harness([
    snapshot(),
    { models: ['new-model'], modelMetadata: { 'new-model': { name: 'New Model', input: ['text', 'image'], contextWindow: 128000, maxTokens: 8192 } }, modelMetadataSources: { 'new-model': { name: 'models.dev', input: 'models.dev', contextWindow: 'models.dev', maxTokens: 'models.dev' } } },
    snapshot({ revision: revision('2'), providers: [provider(), { ...configured, apiKey: undefined, hasApiKey: true, apiKeySource: 'saved' }] }),
  ]);
  await h.openDsh();
  h.byText(h.panel(), 'button', '添加供应商').click();
  const dialog = h.dialog();
  const form = dialog.querySelector('form');
  dialog.querySelector('#dshp-field-displayName').value = 'My Provider';
  dialog.querySelector('#dshp-field-id').value = 'my-provider';
  // Invalid env var name in apiKeyEnv is still refused
  dialog.querySelector('#dshp-field-apiKeyEnv').value = 'sk-live-abcdef';
  form.dispatch('submit');
  await settle();
  assert.equal(h.calls.length, 1, 'nothing is sent while apiKeyEnv is invalid');
  assert.match(dialog.textContent, /只接受环境变量名/);
  assert.equal(dialog.querySelector('#dshp-field-apiKeyEnv').getAttribute('aria-invalid'), 'true');
  const env = dialog.querySelector('#dshp-field-apiKeyEnv');
  env.value = 'MY_API_KEY';
  env.dispatch('input');
  const key = dialog.querySelector('#dshp-field-apiKey');
  assert.equal(key.type, 'password');
  key.value = 'sk-live-abcdef';
  key.dispatch('input');
  const protocol = dialog.querySelector('#dshp-protocol-picker');
  protocol.dispatch('keydown', { key: 'ArrowDown' });
  const list = h.document.body.querySelector('#dshp-protocol-picker-list');
  list.querySelectorAll('[role="option"]')[1].dispatch('click');
  const url = dialog.querySelector('#dshp-field-baseURL');
  url.value = configured.baseURL;
  url.dispatch('input');
  // Discover models via the 1:1 model menu tab
  dialog.querySelector('#dshp-model-tab').click();
  await settle();
  assert.equal(h.calls[1][0], '/api/dsh/providers/models');
  assert.equal(h.calls[1][1].apiKey, 'sk-live-abcdef');
  assert.equal(dialog.querySelector('#dshp-model-name').value, 'New Model');
  assert.equal(dialog.querySelector('#dshp-model-window').value, '128000');
  assert.equal(dialog.querySelector('#dshp-model-max-tokens').value, '8192');
  // Enable high reasoning effort via pill checkbox
  const highBox = [...dialog.querySelector('#dshp-efforts').querySelectorAll('input')].find(x => x.value === 'high');
  highBox.checked = true;
  dialog.querySelector('#dshp-efforts').dispatch('change', { target: highBox });
  form.dispatch('submit');
  await settle();
  assert.deepEqual(h.calls[2], ['/api/dsh/providers/save', {
    targetId: desktop.id, expectedRevision: revision('1'), ...configured,
  }]);
});

test('an existing catalog provider keeps its inherited protocol, endpoint and models when renamed',async()=>{
  const inherited={id:'catalog-route',displayName:'',api:'',baseURL:'',apiKeyEnv:'',models:[]};
  const renamed={...inherited,displayName:'我的目录模型'};
  const h=harness([snapshot({providers:[inherited]}),snapshot({revision:revision('2'),providers:[renamed]})]);
  await h.openDsh();
  h.panel().querySelector('[data-dshp-focus="edit:catalog-route"]').click();
  const dialog=h.dialog(),name=dialog.querySelector('#dshp-field-displayName');
  name.value=renamed.displayName;name.dispatch('input');dialog.querySelector('form').dispatch('submit');await settle();
  assert.deepEqual(h.calls[1],['/api/dsh/providers/save',{...renamed,targetId:desktop.id,expectedRevision:revision('1')}]);
  assert.equal(dialog.open,false);assert.match(h.panel().textContent,/我的目录模型/);
});

test('members of the effective merged configuration stay marked active after selecting their file',async()=>{
  const merged={id:'host:effective',label:'当前合并配置',writable:false,active:true};
  const targets=[merged,{...desktop,active:true},{...work,writable:true,active:true}];
  const base=snapshot({targets,activeTargetId:merged.id,selectedTargetId:merged.id,bridgeFollowsDesktop:false});
  const h=harness([base,{...base,selectedTargetId:work.id}]);await h.openDsh();
  h.root.querySelector('#dshp-target-picker').dispatch('keydown',{key:'ArrowDown'});
  const options=h.document.body.querySelector('#dshp-target-picker-list').querySelectorAll('[role="option"]');
  for(const option of options)assert.match(option.textContent,/当前使用/);
  options[2].dispatch('click');await settle();
  assert.deepEqual(h.calls[1],['/api/dsh/providers/list',{targetId:work.id}]);
  assert.match(h.panel().textContent,/工作配置/);
  assert.doesNotMatch(h.panel().textContent,/正在修改的不是当前使用的配置/);
});

test('a revision conflict keeps the draft, never retries, and offers an explicit re-read', async () => {
  const conflict = Object.assign(new Error('配置版本已变化'), { code: 'REVISION_CONFLICT', outcome: 'notExecuted' });
  const h = harness([snapshot(), conflict, snapshot({ revision: revision('9') })]);
  await h.openDsh();
  h.panel().querySelector('[data-dshp-focus="edit:deepseek-official"]').click();
  const dialog = h.dialog();
  const name = dialog.querySelector('#dshp-field-displayName');
  name.value = '改名后的供应商';
  name.dispatch('input');
  dialog.querySelector('form').dispatch('submit');
  await settle();
  assert.equal(h.calls.length, 2, 'no automatic resubmission');
  assert.equal(dialog.open, true);
  assert.equal(name.value, '改名后的供应商', 'the draft survives the conflict');
  assert.match(dialog.textContent, /配置已在别处变更，本次修改没有写入/);
  h.byText(dialog, 'button', '重新读取并放弃本次修改').click();
  await settle();
  assert.deepEqual(h.calls[2], ['/api/dsh/providers/list', { targetId: desktop.id }]);
  assert.equal(dialog.open, false);
  assert.match(h.panel().textContent, /已重新读取配置，请检查后再修改。/);
});

test('closing a dirty editor asks first; a clean editor closes immediately', async () => {
  let accepted = false;
  const asked = [];
  const h = harness([snapshot()], { confirm: async (doc, message) => { asked.push(message); return accepted; } });
  await h.openDsh();
  h.panel().querySelector('[data-dshp-focus="edit:deepseek-official"]').click();
  const dialog = h.dialog();
  h.byText(dialog, 'button', '取消').click();
  await settle();
  assert.equal(dialog.open, false, 'a clean draft closes without a question');
  assert.equal(asked.length, 0);
  h.panel().querySelector('[data-dshp-focus="edit:deepseek-official"]').click();
  dialog.querySelector('#dshp-field-displayName').value = '未保存';
  dialog.querySelector('#dshp-field-displayName').dispatch('input');
  h.byText(dialog, 'button', '取消').click();
  await settle();
  assert.equal(asked.length, 1);
  assert.match(asked[0], /放弃未保存的修改/);
  assert.equal(dialog.open, true, 'declining keeps the draft open');
  accepted = true;
  h.byText(dialog, 'button', '取消').click();
  await settle();
  assert.equal(dialog.open, false);
  assert.equal(h.calls.length, 1, 'discarding never writes');
});

test('removing asks for the target by name and sends targetId with the revision', async () => {
  const asked = [];
  const h = harness([snapshot(), snapshot({ revision: revision('2'), providers: [] })], { confirm: async (doc, message) => { asked.push(message); return true; } });
  await h.openDsh();
  h.panel().querySelector('[data-dshp-focus="edit:deepseek-official"]').click();
  h.byText(h.dialog(), 'button', '移除').click();
  await settle();
  assert.deepEqual(asked, ['从「桌面共享配置」移除供应商「DeepSeek 官方」？']);
  assert.deepEqual(h.calls[1], ['/api/dsh/providers/remove', { targetId: desktop.id, expectedRevision: revision('1'), id: 'deepseek-official' }]);
  assert.equal(h.dialog().open, false);
  assert.match(h.panel().textContent, /已从「桌面共享配置」移除「DeepSeek 官方」。/);
  assert.match(h.panel().textContent, /此配置尚未声明供应商。/);
});

test('an unavailable bridge shows the backend reason and no write controls', async () => {
  const h = harness([{ available: false, error: { message: '未安装 DSH 桥' }, targets: [], providers: [] }]);
  await h.openDsh();
  assert.match(h.panel().textContent, /未安装 DSH 桥/);
  assert.equal(h.byText(h.panel(), 'button', '添加供应商'), undefined);
  assert.equal(h.root.querySelector('#dshp-target-picker'), null);
});

test('a failed read keeps a retry and never invents state', async () => {
  const h = harness([new Error('HTTP 404'), snapshot()]);
  h.view.activate();
  h.tabs()[1].click();
  await settle();
  assert.match(h.panel().textContent, /读取 DSH 供应商失败。HTTP 404/);
  assert.equal(h.root.querySelector('#dshp-target-picker'), null);
  h.byText(h.panel(), 'button', '重试读取').click();
  await settle();
  assert.match(h.panel().textContent, /桌面共享配置/);
});

test('the first read lands on the config actually in use, whatever the server default is', async () => {
  const h = harness([snapshot({ selectedTargetId: work.id, providers: [] }), snapshot()]);
  await h.openDsh();
  assert.deepEqual(h.calls, [
    ['/api/dsh/providers/list', {}],
    ['/api/dsh/providers/list', { targetId: desktop.id }],
  ]);
  assert.match(h.panel().textContent, /DeepSeek 官方/);
  assert.doesNotMatch(h.panel().textContent, /正在修改的不是当前使用的配置/);
});

test('paired (phone) mode adds no DSH tab at all', () => {
  const document = createDocument();
  const root = document.createElement('section');
  const codex = document.createElement('div');
  codex.id = 'providers-local';
  root.append(document.createElement('h1'), codex);
  document.body.append(root);
  mountDshProviders(root, { api: async () => ({}), paired: true });
  assert.equal(root.querySelectorAll('[role="tab"]').length, 0);
  assert.equal(root.querySelector('#providers-dsh'), null);
});

// The real settings markup, parsed into the project's mini DOM: the tablist must land in the right
// place and must not disturb the existing Codex panels or dialogs.
const VOID = new Set(['input', 'br', 'hr', 'img', 'meta', 'link', 'wbr', 'source']);
function parseMarkup(document, html) {
  const stack = [];
  let root = null, last = 0;
  const tag = /<\/?([a-zA-Z][\w-]*)((?:\s+[^\s/>=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/g;
  for (let match = tag.exec(html); match; match = tag.exec(html)) {
    const chunk = html.slice(last, match.index).trim();
    last = tag.lastIndex;
    if (chunk) stack.at(-1)?.append(document.createTextNode(chunk));
    if (match[0].startsWith('</')) { stack.pop(); continue; }
    const node = document.createElement(match[1]);
    for (const attribute of match[2].matchAll(/([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      const value = attribute[2] ?? attribute[3] ?? attribute[4] ?? '';
      if (attribute[1] === 'id') node.id = value;
      else if (attribute[1] === 'class') node.className = value;
      else if (attribute[1] === 'hidden') node.hidden = true;
      else node.setAttribute(attribute[1], value);
    }
    if (stack.length) stack.at(-1).append(node); else root = node;
    if (!match[3] && !VOID.has(match[1].toLowerCase())) stack.push(node);
  }
  return root;
}

test('real index.html markup: tabs sit before the Codex panel and leave its dialogs untouched', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const start = html.indexOf('<section id="settings-providers"');
  const end = html.indexOf('</section>', start);
  assert.ok(start >= 0 && end > start, '供应商设置段落存在');
  const document = createDocument();
  const section = parseMarkup(document, html.slice(start, end + '</section>'.length));
  document.body.append(section);
  const calls = [];
  const view = mountDshProviders(section, { api: async (path, body) => { calls.push([path, body]); return snapshot(); }, confirm: async () => true });
  const order = section.children.map(node => node.id || node.tag);
  assert.deepEqual(order.slice(0, 3), ['h1', 'div', 'providers-local'], '分页条紧跟标题、位于 Codex 面板之前');
  assert.ok(order.indexOf('providers-dsh') > order.indexOf('providers-local'), 'DSH 面板排在 Codex 面板之后');
  assert.equal(section.lastElementChild.className, 'provider-dialog dshp-dialog', 'DSH 编辑弹窗挂在设置段落末尾');
  assert.equal(section.querySelector('#providers-local').getAttribute('role'), 'tabpanel');
  assert.equal(section.querySelector('#providers-local').getAttribute('aria-labelledby'), 'providers-tab-codex');
  assert.equal(section.querySelector('#provider-paired').hidden, true);
  assert.deepEqual(section.querySelectorAll('dialog').map(node => node.id), ['provider-editor', 'provider-test-dialog', 'provider-login-dialog', 'provider-paste-dialog', ''], '原有弹窗全部保留，DSH 弹窗为新增');
  view.activate();
  section.querySelector('#providers-tab-dsh').click();
  await settle();
  assert.deepEqual(calls, [['/api/dsh/providers/list', {}]]);
  assert.equal(section.querySelector('#providers-local').hidden, true);
  assert.equal(section.querySelector('#providers-dsh').hidden, false);
  assert.match(section.querySelector('#providers-dsh').textContent, /桌面共享配置/);
  section.querySelector('#providers-tab-codex').click();
  assert.equal(section.querySelector('#providers-local').hidden, false);
  assert.equal(section.querySelector('#providers-dsh').hidden, true);
  view.deactivate();
});
