// Statistics dashboard: app/provider/model filters, headline metrics, log columns and paging races.
// Uses the mini DOM; no browser layout is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocument } from './mini-dom.mjs';
import { mountStatistics, statisticsQuery, realTokens, freshInput } from '../public/ui/stats-view.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const filterOptions={
  requestCount:7,
  models:[{model:'gpt-5-codex',requestCount:3},{model:'shared',requestCount:3},{model:'route-only',requestCount:1}],
  providers:[
    {provider:'openai',requestCount:5,models:[{model:'gpt-5-codex',requestCount:3},{model:'shared',requestCount:2}]},
    {provider:'codecang_abc',requestCount:2,models:[{model:'shared',requestCount:1},{model:'route-only',requestCount:1}]},
  ],
};
const totals = (overrides = {}) => ({
  rowCount: 5, turnCount: 3, submissionCount: 4, requestCount: 7,
  inputTokens: 1000, cachedInputTokens: 400, cacheWriteInputTokens: 100, outputTokens: 200, reasoningOutputTokens: 0, totalTokens: 1200,
  cacheHitRate: 0.4, completedCount: 3, failedCount: 0, interruptedCount: 0, successRate: 1,
  estimatedCost: { usd: 1.5, complete: true, pricedRows: 5, partialRows: 0, unpricedRows: 0, totalRows: 5 },
  performance: { firstTextLatencyMs: { count: 1, p50: 900, p95: 900 }, durationMs: { count: 1, p50: 2000, p95: 2000 }, replyTokensPerSecond: { count: 1, weighted: 20, p50: 20, p95: 20 } },
  ...overrides,
});
const response = (overrides = {}) => ({
  scope: 'light', appType: 'all', generatedAt: '2026-12-06T00:00:00Z',
  totals: totals(), trend: [{ start: '2026-12-06T00:00:00Z', ...totals() }],
  models: [{ model: 'gpt-5-codex', ...totals() }],
  providers: [{ provider: 'openai', ...totals() }, { provider: 'codecang_abc', ...totals() }],
  filterOptions,
  accountOptions: [{ id: 'provider:codecang_abc', label: '我的供应商' }, { id: 'dsh:openai', label: 'DSH · openai' }],
  details: { data: [], nextCursor: null, total: 0 },
  coverage: { notes: [] }, pricing: { available: false }, dsh: { available: true },
  ...overrides,
});
function harness(responder) {
  const document = createDocument(), host = document.createElement('div'); document.body.append(host);
  const calls = [], pending = [];
  const api = async (path, body) => {
    if (path === '/api/pricing/ensure') return { available: false };
    calls.push(structuredClone(body));
    return responder(calls.length - 1, body);
  };
  const view = mountStatistics(host, { api });
  return { document, host, view, calls, pending };
}
const name = node => node.getAttribute('aria-label') || node.textContent.trim();
const named = (root,selector,label) => {
  const node=root.querySelectorAll(selector).find(n=>name(n)===label);
  assert.ok(node,label+' should be available');return node;
};
const appButton=(host,label)=>named(host,'[role="radio"]',label);
const menu=(document,label)=>named(document,'[role="menu"]',label);
const item=(menu,label)=>named(menu,'[role="menuitemradio"]',label);
const graphic=node=>node.querySelector('svg')||node.querySelector('img');
const cells = host => host.querySelector('.kpi-row').querySelectorAll('.kpi').map(cell => [cell.querySelector('.kpi-label').textContent, cell.querySelector('.kpi-value').textContent]);
const tableText = host => host.querySelector('.data-table')?.textContent || '';

test('token helpers keep cache read and write inside input and never invent fresh input', () => {
  assert.equal(realTokens({ inputTokens: 1000, outputTokens: 200 }), 1200);
  assert.equal(realTokens({ tokens: { inputTokens: 10, outputTokens: 5 } }), 15);
  assert.equal(realTokens({ inputTokens: 10, outputTokens: null }), null);
  assert.equal(freshInput({ inputTokens: 1000, cachedInputTokens: 400, cacheWriteInputTokens: 100 }), 500);
  assert.equal(freshInput({ inputTokens: 1000, cachedInputTokens: 400 }), null, 'a missing cache-write count is unknown, not zero');
  assert.equal(freshInput({ inputTokens: 100, cachedInputTokens: 400, cacheWriteInputTokens: 0 }), null, 'cache read above input stays unknown');
});

test('headline metrics show cost, requests, real tokens and cache hit rate plus the breakdown', async () => {
  const { host, view } = harness(() => response());
  view.activate(); await settle();
  assert.deepEqual(cells(host), [['总成本', '$1.50'], ['总请求数', '7'], ['实际消耗 Token', '1.2k'], ['缓存命中率', '40.0%']]);
  const breakdown = host.querySelector('.card-facts');
  assert.deepEqual(breakdown.children.map(item => [item.querySelector('dt').textContent, item.querySelector('dd').textContent]), [['新增输入', '500'], ['输出', '200'], ['缓存写入', '100'], ['缓存命中', '400']]);
  view.deactivate();
});

test('a totals row without a request count keeps the request metric unknown', async () => {
  const { host, view } = harness(() => response({ totals: totals({ requestCount: null }) }));
  view.activate(); await settle();
  assert.equal(cells(host)[1][1], '—');
  view.deactivate();
});

test('app choices show only two labelled icons and reset the selected provider/model without duplicate requests', async () => {
  const { document,host,view,calls } = harness(() => response());
  view.activate(); await settle();
  assert.equal(calls[0].appType, 'all');
  const dsh=appButton(host,'DSH'),group=dsh.closest('[role="radiogroup"]');
  assert.deepEqual(group.querySelectorAll('[role="radio"]').map(name),['全部','Codex','DSH']);
  assert.equal(appButton(group,'全部').textContent,'全部');
  assert.equal(graphic(appButton(group,'全部')),null);
  for(const label of ['Codex','DSH']){
    const iconChoice=appButton(group,label);assert.ok(graphic(iconChoice));
    assert.equal(iconChoice.textContent,iconChoice.querySelectorAll('.sr-only').map(n=>n.textContent).join(''),'the accessible name is not a painted label');
    assert.equal(iconChoice.getAttribute('aria-label'),label);
  }
  const trigger=named(host,'button','供应商 / 模型');trigger.click();
  item(menu(document,'供应商'),'openai').dispatch('pointerenter',{pointerType:'mouse'});
  assert.equal(calls.length,1,'opening a submenu does not fetch new results');
  item(menu(document,'模型'),'gpt-5-codex').click();await settle();
  assert.deepEqual([calls.at(-1).provider,calls.at(-1).model],['openai','gpt-5-codex']);
  dsh.click();await settle();dsh.click();await settle();
  assert.equal(calls.length,3);assert.equal(calls.at(-1).appType,'dsh');
  assert.equal(dsh.getAttribute('aria-checked'),'true');
  for(const field of ['provider','model','cursor'])assert.equal(calls.at(-1)[field],undefined);
  view.deactivate();
});

test('the two-level menu keeps all sources after narrowing, scopes duplicate model names, and can clear filters', async () => {
  const { document,host,view,calls }=harness((_index,body)=>response(body.provider?{providers:[{provider:body.provider,...totals()}],models:[{model:'shared',...totals()}]}:{}));
  view.activate(); await settle();
  const trigger=named(host,'button','供应商 / 模型'),providers=()=>menu(document,'供应商'),models=()=>menu(document,'模型');
  const open=()=>trigger.click(),enter=label=>item(providers(),label).dispatch('pointerenter',{pointerType:'mouse'});
  open();assert.match(item(providers(),'全部供应商').getAttribute('aria-description'),/^7 次请求$/);
  item(providers(),'openai').click();await settle();
  assert.deepEqual([calls.at(-1).provider,calls.at(-1).model],['openai',undefined]);
  open();assert.deepEqual(providers().querySelectorAll('[role="menuitemradio"]').map(name).sort(),['全部供应商','openai','我的供应商'].sort());
  enter('我的供应商');
  assert.deepEqual(models().querySelectorAll('[role="menuitemradio"]').map(name).sort(),['全部模型','shared','route-only'].sort());
  assert.equal(item(models(),'shared').getAttribute('aria-description'),'1 次请求');
  item(models(),'shared').click();await settle();
  assert.deepEqual([calls.at(-1).provider,calls.at(-1).model],['codecang_abc','shared']);
  open();enter('全部供应商');
  assert.deepEqual(models().querySelectorAll('[role="menuitemradio"]').map(name).sort(),['全部模型','shared','gpt-5-codex','route-only'].sort());
  assert.equal(item(models(),'shared').getAttribute('aria-description'),'3 次请求','a shared model is offered once with both providers’ requests');
  item(models(),'shared').click();await settle();assert.deepEqual([calls.at(-1).provider,calls.at(-1).model],[undefined,'shared']);
  open();item(providers(),'全部供应商').click();await settle();
  assert.deepEqual([calls.at(-1).provider,calls.at(-1).model],[undefined,undefined]);assert.equal(calls.length,5);
  view.deactivate();
});

test('a filter change during an in-flight page discards the stale page and queries fresh', async () => {
  const resolvers = [];
  const { host, view, calls } = harness(index => {
    if (index === 0) return response({ details: { data: [{ id: 'first', kind: 'request', model: 'first-model', timestamp: '2026-12-06T01:00:00Z' }], nextCursor: 'c1', total: 2 } });
    return new Promise(resolve => { resolvers[index] = resolve; });
  });
  view.activate(); await settle();
  const next = host.querySelector('.table-pager').querySelectorAll('button')[1];
  next.click(); await settle();
  assert.equal(calls[1].cursor, 'c1');
  appButton(host, 'DSH').click(); await settle();
  assert.equal(calls[2].appType, 'dsh');
  assert.equal(calls[2].cursor, undefined);
  resolvers[1](response({ details: { data: [{ id: 'stale', kind: 'request', model: 'stale-model', timestamp: '2026-12-06T02:00:00Z' }], nextCursor: null, total: 1 } }));
  await settle();
  assert.doesNotMatch(tableText(host), /stale-model/, 'the late page of the previous filter must not replace the visible rows');
  resolvers[2](response({ appType: 'dsh', details: { data: [{ id: 'fresh', kind: 'request', source: 'dsh', model: 'fresh-model', timestamp: '2026-12-06T03:00:00Z' }], nextCursor: null, total: 1 } }));
  await settle();
  assert.match(tableText(host), /fresh-model/);
  assert.match(host.querySelector('.table-pager').textContent, /第 1 页/, 'paging history restarts with the new filter');
  view.deactivate();
});

test('log rows show the app, the real provider name and only evidenced speed and first token', async () => {
  const rows = [
    { id: 'a', kind: 'request', source: 'dsh', provider: 'openai', model: 'm1', timestamp: '2026-12-06T01:00:00Z', tokens: { inputTokens: 100, cachedInputTokens: 40, cacheWriteInputTokens: 10, outputTokens: 20 }, performance: { requestFirstTokenMs: 800, requestTokensPerSecond: 42 } },
    { id: 'b', kind: 'request', provider: 'codecang_abc', model: 'm2', timestamp: '2026-12-06T02:00:00Z', tokens: { inputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 5 }, performance: { firstVisibleMs: 1500, replyTokensPerSecond: 30 } },
    { id: 'c', kind: 'request', timestamp: '2026-12-06T03:00:00Z', tokens: {}, performance: {} },
  ];
  const { host, view } = harness(() => response({ details: { data: rows, nextCursor: null, total: rows.length } }));
  view.activate(); await settle();
  const lines = host.querySelector('.data-table').querySelectorAll('tr').slice(1).map(row => row.children.map(cell => cell.textContent));
  assert.deepEqual(lines[0].slice(1, 4), ['DSH', 'openai', 'm1'], 'the DSH marker stays in the app column, never in the provider column');
  assert.deepEqual(lines[0].slice(5, 10), ['50', '20', '40', '42.0 tok/s', '800ms']);
  assert.deepEqual(lines[1].slice(1, 4), ['Codex', '我的供应商', 'm2']);
  assert.deepEqual(lines[1].slice(8, 10), ['30.0 tok/s', '1.5s'], 'turn-level speed and first visible output fill in when the request has none');
  assert.deepEqual(lines[2].slice(1, 4), ['Codex', '—', '—']);
  assert.deepEqual(lines[2].slice(8, 10), ['—', '—'], 'no evidence stays unknown');
  const appCells=host.querySelector('.data-table').querySelectorAll('tr').slice(1).map(row=>row.children[1]);
  for(const cell of appCells)assert.ok(graphic(cell),'the log app cell includes its icon and visible name');
  view.deactivate();
});

test('provider and model tabs list their own groups', async () => {
  const { host, view } = harness(() => response());
  view.activate(); await settle();
  const tab = label => host.querySelector('.table-tabs').querySelectorAll('.tab').find(node => node.textContent.startsWith(label));
  tab('供应商').click(); await settle();
  assert.match(tableText(host), /我的供应商/);
  assert.match(tableText(host), /openai/);
  tab('模型').click(); await settle();
  assert.match(tableText(host), /gpt-5-codex/);
  view.deactivate();
});

test('the query keeps the app and provider filters on every page of one frozen window', () => {
  const ui = { scope: 'light', appType: 'dsh', range: '24h', anchor: Date.parse('2026-12-06T00:00:00Z'), provider: 'openai', model: 'm', cursor: 'c1' };
  assert.deepEqual(statisticsQuery(ui), { scope: 'light', appType: 'dsh', bucket: 'hour', limit: 30, from: '2026-12-05T00:00:00.000Z', to: '2026-12-06T00:00:00.001Z', model: 'm', provider: 'openai', cursor: 'c1' });
});
