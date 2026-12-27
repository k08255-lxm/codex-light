import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { HistoryPager, historyCapabilities } from '../public/state.js';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

function extractSlice(startMarker, endMarker) {
  const start = app.indexOf(startMarker);
  const end = app.indexOf(endMarker, start);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return app.slice(start, end);
}

test('makeHistoryPager allows opening a new thread while state.thread still holds the previous thread', async () => {
  const source = extractSlice('function makeHistoryPager(', 'function loadedThreadMatches(');
  const calls = [];
  const state = { openGeneration: 2, thread: { id: 'thread-a' } };
  const historyCaps = historyCapabilities();
  const api = async (path, body) => {
    calls.push({ path, body });
    return { data: [{ turnId: 'turn-b1', item: { id: 'item-b1', type: 'agentMessage', text: 'hello' } }], nextCursor: null };
  };
  const makeHistoryPager = new Function('HistoryPager', 'state', 'api', 'historyCaps', source + '\nreturn makeHistoryPager;')(HistoryPager, state, api, historyCaps);

  // Switching from thread-a to thread-b starts paging before state.thread flips to thread-b.
  const pager = makeHistoryPager('thread-b', 2, { opening: true });
  const firstPage = await pager.next({ max: 60, firstPaint: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.params.threadId, 'thread-b');
  assert.equal(firstPage.items.length, 1);
  assert.equal(firstPage.items[0].id, 'item-b1');

  // If the user switches away mid-open (openGeneration advances) before markBound, paging rejects.
  const stalePager = makeHistoryPager('thread-c', 2, { opening: true });
  state.openGeneration = 3;
  await assert.rejects(() => stalePager.next({ max: 60, firstPaint: true }), /对话已切换/);

  // Once state.thread commits and markBound() is called, a later thread mismatch also rejects.
  state.openGeneration = 4;
  state.thread = { id: 'thread-b' };
  const boundPager = makeHistoryPager('thread-b', 4, { opening: true });
  boundPager.markBound();
  state.thread = { id: 'thread-other' };
  await assert.rejects(() => boundPager.next({ max: 60 }), /对话已切换/);
});

test('openThread uses opening pager and marks it bound after committing state.thread', () => {
  const openSource = extractSlice('async function openThread(', 'function clearRunningTurn(');
  assert.match(openSource, /makeHistoryPager\(thread\.id,\s*generation,\s*\{\s*opening:\s*true\s*\}\)/);
  const boundCalls = openSource.match(/initialPager\.markBound\(\)/g) || [];
  assert.equal(boundCalls.length, 2, 'both cached and non-cached branches must mark initialPager bound after state.thread updates');
});

test('resetAccountScopedViews reloads threads when connected so startup account/updated cannot leave sidebar empty', async () => {
  const resetSource = extractSlice('function resetAccountScopedViews(', 'const configPanel=');
  const refreshSource = extractSlice('function refreshProviderViews(', 'function setConnected(');
  const noop = () => {};
  const calls = [];
  const state = { connected: true, sidebarEngine: 'codex', searchGeneration: 0, thread: null, dshReadGeneration: 0, dshReads: new Map(), dshReadErrors: new Map(), dshOpenDetails: new Set() };
  let aborted = 0;
  let threadSearchController = { abort() { aborted++; } };
  let searchStatus = { text: '', busy: true };
  let providerRefreshPending = true;
  const deps = {
    state,
    engineHistory: { clear: noop },
    projectViews: { clear: noop },
    turnIssues: { clear: noop },
    lastProgress: { clear: noop },
    browserPreview: { revoke: noop },
    clearFileEvidence: noop,
    selectionActions: { reset: noop },
    providersView: { refresh: async () => {} },
    reasoningWrites: { clear: noop },
    restoredReasoning: () => ({}),
    resetContext: noop,
    sessionControls: { reset: noop, load: async () => {} },
    threadCompletion: { reset: noop },
    taskNotifications: { reset: noop },
    questionNotifications: { reset: noop },
    threadSearchCache: { clear: noop },
    renderThreads: noop,
    accountQuota: { reset: noop, refresh: noop },
    resetUsage: noop,
    configPanel: { reset: noop },
    pluginPanel: { reset: noop },
    resetRuntimePanel: noop,
    remoteReset: noop,
    sessionDefaults: { clear: noop },
    dshTasks: { reset: noop },
    renderDshConnection: noop,
    dshLive: { reset: noop },
    syncDshLiveContext: noop,
    syncSessionDefaults: noop,
    accountIdentity: { reset: noop },
    notice: (...args) => calls.push(['notice', ...args]),
    loadThreads: async () => { calls.push(['loadThreads']); },
  };
  const { resetAccountScopedViews, refreshProviderViews } = new Function(
    ...Object.keys(deps),
    'let openingReasoning=null,threadReasoning=null,threadSearchController=arguments[arguments.length-3],searchStatus=arguments[arguments.length-2],providerRefreshPending=arguments[arguments.length-1];' +
    resetSource + '\n' + refreshSource + '\nreturn {resetAccountScopedViews,refreshProviderViews};'
  )(...Object.values(deps), threadSearchController, searchStatus, providerRefreshPending);

  resetAccountScopedViews('账户已改变');
  assert.equal(aborted, 1);
  assert.deepEqual(calls, [['loadThreads']]);

  calls.length = 0;
  refreshProviderViews();
  assert.deepEqual(calls, [], 'refreshProviderViews defers thread reload to connectionBootstrap');
});

test('setConnected clears waiting-for-Codex activity text and init checks live state.connected', () => {
  const initSource = extractSlice('async function init(', 'init();');
  assert.match(initSource, /if\s*\(!state\.connected\)\s*\{\s*if\s*\(currentEngine\(\)==='dsh'\)\s*await loadThreads\(\);\s*else activity\(WAITING_FOR_CODEX_ACTIVITY\);/);
  assert.match(initSource, /initialProjectsReady\s*=/);

  const setConnectedSource = extractSlice('function setConnected(', 'function syncSessionDefaults(');
  assert.match(setConnectedSource, /if\s*\(connected\s*&&\s*\$\('activity'\)\.textContent===WAITING_FOR_CODEX_ACTIVITY\)\s*activity\(''\)/);
  assert.ok(
    setConnectedSource.indexOf('refreshProviderViews()') < setConnectedSource.indexOf('connectionBootstrap.update('),
    'provider view reset must run before connectionBootstrap starts loading'
  );
});
