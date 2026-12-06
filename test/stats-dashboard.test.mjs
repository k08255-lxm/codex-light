// Statistics dashboard: app/provider/model filters, headline metrics, log columns and paging races.
// Uses the mini DOM; no browser layout is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocument } from './mini-dom.mjs';
import { mountStatistics, statisticsQuery, realTokens, freshInput } from '../public/ui/stats-view.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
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
const button = (host, label) => host.querySelectorAll('button').find(node => node.textContent === label);
const select = (host, label) => host.querySelector(`[aria-label="${label}"]`);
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

test('app filter re-queries with appType and clears the provider and model filters', async () => {
  const { host, view, calls } = harness(() => response());
  view.activate(); await settle();
  assert.equal(calls[0].appType, 'all');
  const provider = select(host, '按供应商筛选'), model = select(host, '按模型筛选');
  provider.value = 'openai'; provider.dispatch('change'); await settle();
  assert.equal(calls[1].provider, 'openai');
  model.value = 'gpt-5-codex'; model.dispatch('change'); await settle();
  assert.equal(calls[2].model, 'gpt-5-codex');
  button(host, 'DSH').click(); await settle();
  assert.equal(calls[3].appType, 'dsh');
  assert.equal(calls[3].provider, undefined);
  assert.equal(calls[3].model, undefined);
  assert.equal(calls[3].cursor, undefined, 'a filter change starts a fresh first page');
  view.deactivate();
});

test('a chosen provider stays listed and keeps its alternatives from the unfiltered response', async () => {
  const { host, view } = harness(index => index === 0 ? response() : response({ providers: [{ provider: 'openai', ...totals() }] }));
  view.activate(); await settle();
  const provider = select(host, '按供应商筛选');
  assert.deepEqual(provider.children.map(option => option.value), ['', 'openai', 'codecang_abc']);
  provider.value = 'openai'; provider.dispatch('change'); await settle();
  assert.deepEqual(select(host, '按供应商筛选').children.map(option => option.value), ['', 'openai', 'codecang_abc'], 'the narrowed result must not hide the other providers');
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
  button(host, 'DSH').click(); await settle();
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
