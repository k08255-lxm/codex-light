import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDocument, visibleText } from './mini-dom.mjs';
import { createDshView } from '../public/ui/dsh-view.js';

// Behaviour of the real DSH view module over a minimal DOM. The monitor/task store are fakes that
// record calls; polling/cursor semantics of DshLiveMonitor itself are covered by dsh-live.test.mjs.
const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../public/style.css', import.meta.url), 'utf8');

function liveSnapshot(overrides = {}) {
  return { context: { threadId: 't', connected: true, visible: true }, list: { matched: 1, count: 1, total: 1, checkedAt: null }, actionable: true, selectedAgentId: null, selected: null, ...overrides };
}

function harness({ tasks = [], snapshot = liveSnapshot(), state: extra = {}, api } = {}) {
  const document = createDocument(); document.visibilityState = 'visible';
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) { const node = document.createElement('div'); node.id = id; nodes.set(id, node); } return nodes.get(id); };
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const calls = { api: [], contexts: [], selected: [], ingested: [] };
  const details=$('details');details.className='inspector';
  const head=el('div','inspector-head');const panel=$('dsh-panel');panel.className='inspector-body';
  head.append($('dsh-live-refresh'),$('close-details'));
  const section=el('section','agent-inspector');section.append($('dsh-live-warning'),$('dsh-tasks'));panel.append(section);details.append(head,panel);document.body.append(details);
  const state = { thread: { id: 't' },store:{values:()=>[]}, connected: true, serverInstance: 'i', openGeneration: 1, dshReadGeneration: 1, dshReads: new Map(), dshReadErrors: new Map(), dshOpenDetails: new Set(), dshReadSequence: 0, ...extra };
  const dshLive = { snapshot: () => snapshot, setContext: context => calls.contexts.push(context), selectAgent: id => calls.selected.push(id) };
  const record = kind => (threadId, ...rest) => { calls.ingested.push([kind, threadId]); return false; };
  const dshTasks = { values: () => tasks, ingest: record('ingest'), ingestLiveEvents: record('events'), ingestLiveStatus: record('status') };
  const view = createDshView({ document, state, $, dshLive, dshTasks, el, rpc: async () => ({ data: [] }),
    api: api || (async (path, body) => { calls.api.push([path, body]); return { threadId: 't', agentId: body.agentId, tool: 'dsh_status', result: {} }; }) });
  return { view, $, state, calls, document };
}

const task = (overrides = {}) => ({ threadId: 't', agentId: 'agent-1', name: 'Worker', status: 'running', ...overrides });
const buttons = h => h.$('dsh-tasks').querySelectorAll('button');

test('running native and DSH rows open on first view and respect manual collapse across updates',()=>{
  const tasks=[task(),task({agentId:'done',status:'completed'}),task({agentId:'err',status:'error'})];
  const native={id:'start',type:'subAgentActivity',kind:'started',agentThreadId:'native-agent'};
  const h=harness({tasks,state:{connected:false,store:{values:()=>[native]}}});
  const host=h.$('dsh-tasks'),group=key=>host.querySelector('[data-group="'+key+'"]');
  h.view.renderDshTasks();
  assert.equal(group('run').open,true);
  assert.equal(group('run').querySelectorAll('.agent-row').length,2);
  assert.equal(group('ok').open,false);
  assert.equal(group('fail').open,false);
  group('run').firstElementChild.click();group('run').open=false;
  tasks[0].status='completed';h.view.renderDshTasks();
  assert.equal(group('run').open,false);
  assert.equal(group('run').querySelectorAll('.agent-row').length,1);
  assert.equal(h.view.openAgent('native-agent','native'),true);
  assert.equal(h.view.backToAgentList(),true);
  assert.equal(group('run').open,false);
  assert.equal(h.document.activeElement,group('run').firstElementChild);
  h.state.thread={id:'other'};for(const row of tasks)row.threadId='other';
  h.view.renderDshTasks();assert.equal(group('run').open,true);
});

test('overview hydrates read-only status automatically and opens one detail surface', async () => {
  const h = harness({ tasks: [task()] });
  h.view.renderDshTasks();
  assert.equal(buttons(h).length,1,'one compact row, not a card with duplicate actions');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.calls.api, [['/api/dsh/read', { threadId: 't', agentId: 'agent-1', kind: 'status' }]]);
  buttons(h)[0].click();
  assert.deepEqual(h.calls.selected, ['agent-1'], 'live selection goes to the monitor, not a new request');
  assert.equal(h.$('details').classList.contains('agent-detail-mode'),true);
  assert.equal(h.$('dsh-tasks').querySelectorAll('.agent-detail-toolbar').length,1);
  assert.equal(h.calls.ingested.length > 0, true, 'a current read is ingested');
  await h.view.readDshTask('agent-1', 'result');
  assert.equal(h.calls.api.length, 1, 'result reads are never issued');
  buttons(h)[0].click();assert.equal(h.$('details').classList.contains('agent-detail-mode'),false,'return restores list chrome');
});

test('a DSH event appended below keeps the open detail nodes and returns focus to the selected row',()=>{
  const live=liveSnapshot({selectedAgentId:'agent-2',selected:{events:[{seq:1,taskTurn:1,type:'assistant',text:'正在阅读'}]}});
  const h=harness({tasks:[task(),task({agentId:'agent-2',name:'第二个代理'})],snapshot:live,state:{connected:false}});
  assert.equal(h.view.openAgent('agent-2','dsh'),true);
  const host=h.$('dsh-tasks'),toolbar=host.querySelector('.agent-detail-toolbar'),message=host.querySelector('.agent-markdown');
  const back=toolbar.querySelector('button');assert.equal(h.document.activeElement,back);
  live.selected.events.push({seq:2,taskTurn:1,type:'assistant',text:'下方的新事件'});
  h.view.renderDshTasks();
  assert.equal(host.querySelector('.agent-detail-toolbar'),toolbar);
  assert.equal(host.querySelector('.agent-markdown'),message);assert.equal(h.document.activeElement,back);
  assert.match(visibleText(host),/下方的新事件/);
  assert.equal(h.view.isAgentDetailOpen(),true);assert.equal(h.view.backToAgentList(),true);
  assert.equal(h.document.activeElement.dataset.agentId,'agent-2');assert.equal(h.view.isAgentDetailOpen(),false);
});

test('follow-ups retain their own assignment and render one final answer per DSH turn',()=>{
 const text='同一份总结',events=[];
 for(const turn of [1,2]){
  const base=turn*10;
  events.push({seq:base,taskTurn:turn,type:'task/start',taskStatus:'running'},
   {seq:base+1,taskTurn:turn,type:'user/message',text:'再核实一遍'},
   {seq:base+2,taskTurn:turn,type:'assistant/message',text},
   {seq:base+3,taskTurn:turn,type:'assistant/final',message_event_id:String(base+2),text,taskStatus:'completed'});
 }
 const h=harness({tasks:[task({status:'completed',answer:text})],snapshot:liveSnapshot({selectedAgentId:'agent-1',selected:{events,final_text:text}}),state:{connected:false}});
 h.view.openAgent('agent-1','dsh');
 const sections=h.$('dsh-tasks').querySelectorAll('.agent-run');
 assert.equal(sections.length,2);
 for(const [i,section] of sections.entries()){
  assert.equal(section.dataset.taskTurn,String(i+1));
  assert.ok(visibleText(section).includes('再核实一遍'));
  assert.equal(visibleText(section).split(text).length-1,1);
  assert.ok(visibleText(section).includes('子代理最终答复'));
 }
});

test('a failed status read is shown as a read error without creating tasks or using a model', async () => {
  const h = harness({ tasks: [task()], api: async () => { throw new Error('offline'); } });
  await h.view.readDshTask('agent-1', 'status');
  h.view.openAgent('agent-1','dsh');
  assert.match(visibleText(h.$('dsh-tasks')), /offline/);
  assert.equal(h.state.dshReads.size, 0, 'the in-flight marker is released');
});

test('a late status read for a previous thread or generation is ignored', async () => {
  let resolve; const h = harness({ tasks: [task()], api: () => new Promise(done => { resolve = done; }) });
  const pending = h.view.readDshTask('agent-1', 'status').catch(error => error);
  await new Promise(done => setImmediate(done));
  h.state.openGeneration++;
  resolve({ threadId: 't', agentId: 'agent-1', tool: 'dsh_status', result: { structuredContent: { status: 'completed' } } });
  await pending;
  assert.equal(h.state.dshReads.size, 0);
  assert.deepEqual(h.calls.ingested, [], 'a stale result never reaches the task store');
});

test('empty states never imply that a conversation will be created', () => {
  const noThread = harness({ state: { thread: null }, snapshot: liveSnapshot({ context: { threadId: null, connected: true, visible: true } }) });
  noThread.view.renderDshTasks();
  assert.equal(visibleText(noThread.$('dsh-tasks')), '当前对话暂无子代理');assert.equal(noThread.calls.api.length,0);
  assert.equal(noThread.$('dsh-live-state').textContent, '等待对话');
  const empty = harness();
  empty.view.renderDshTasks();
  assert.equal(visibleText(empty.$('dsh-tasks')), '当前对话暂无子代理');
});

test('list errors keep the old list, surface a warning and disable refresh when not actionable', () => {
  const h = harness({ snapshot: liveSnapshot({ list: { matched: 0, count: 0, total: 0, error: 'timeout', nextRetryAt: null }, actionable: false, pauseReason: '未连接' }) });
  h.view.renderDshTasks();
  assert.match(h.$('dsh-live-warning').textContent, /子代理刷新失败：timeout/);
  assert.equal(h.$('dsh-live-warning').classList.contains('hidden'), false);
  assert.equal(h.$('dsh-live-refresh').disabled, true);
});

test('context sync forwards thread, connection, visibility and instance to the monitor', () => {
  const h = harness();
  h.view.syncDshLiveContext();
  h.$('details').classList.add('hidden');
  h.view.syncDshLiveContext();
  h.$('chat-page').classList.add('hidden');
  h.state.connected = false;
  h.view.syncDshLiveContext();
  assert.deepEqual(h.calls.contexts, [
    { threadId: 't', connected: true, visible: true, serverInstance: 'i' },
    { threadId: 't', connected: true, visible: true, serverInstance: 'i' },
    { threadId: 't', connected: false, visible: false, serverInstance: 'i' },
  ]);
});

test('demo conversations do not poll the local DSH monitor', () => {
  const h = harness();
  h.state.demo = true;
  h.view.syncDshLiveContext();
  assert.equal(h.calls.contexts.at(-1).threadId, null);
  h.view.renderDshTasks();
  assert.equal(h.$('dsh-live-state').textContent, '演示模式');
});

test('static shell mounts one inspector scroll surface rather than nested event scrollers', () => {
  for (const id of ['toggle-details', 'dsh-panel', 'dsh-live-state', 'dsh-live-meta', 'dsh-live-warning', 'dsh-live-refresh', 'dsh-tasks']) {
    assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `${id} mounted once`);
  }
  assert.doesNotMatch(html, /id="open-dsh"/, 'Activity is the single conversation panel entry');
  assert.match(html,/id="dsh-panel" class="inspector-body"/);
  assert.match(html,/<div class="inspector-head">\s*<strong id="details-title">子代理<\/strong>\s*<button id="dsh-live-refresh"[^>]*aria-label="刷新子代理列表"[^>]*>.*?<\/button>\s*<button id="close-details"/);
  assert.doesNotMatch(html,/agent-list-title|agent-list-toolbar/);
  assert.match(html,/id="dsh-tasks" class="agent-inspector-content"/);
  const rule=css.match(/\.inspector-body\s*\{([^}]+)\}/)?.[1]||'';
  assert.match(rule,/overflow:\s*auto/);
});
