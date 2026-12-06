import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocument } from './mini-dom.mjs';
import { mountDshConnection, describeConnection, describeCallbackStatus, describePermissionScope, describeDefaultConnection, SUBAGENT_PERMISSIONS } from '../public/ui/dsh-connection-view.js';

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const status = (over = {}) => ({ bundled: { available: true, version: '0.8.0-light.1', dependenciesReady: true }, dsh: { installed: true, executablePath: 'C:/Apps/DeepSeek Harness/DeepSeek Harness.exe' }, registration: { state: 'none', serverName: 'dsh_subagent' }, runtime: { state: null }, canConnect: true, error: null, ...over });
const bundled = runtime => status({ registration: { state: 'bundled', serverName: 'dsh_subagent' }, runtime: { state: runtime }, canConnect: false });
const fail = (code, message, outcome = 'notExecuted') => Object.assign(new Error(message), { code, outcome });

function harness(responses, opts = {}) {
  const document = createDocument(); const host = document.createElement('div'); const calls = [], permissionCalls = [], reviewerCalls = []; let changes = 0;
  const permissions = [...(opts.permissions || [])];
  const reviewers = [...(opts.reviewers || [])];
  const api = async (path, body) => {
    if (path === '/api/dsh/connection/reviewerStatus' || path === '/api/dsh/connection/saveReviewer') {
      reviewerCalls.push([path, structuredClone(body)]);
      const next = reviewers.shift();
      if (next instanceof Error) throw next;
      return next ?? {available:false,error:'此环境未开放审批设置'};
    }
    // The default permission has its own endpoints; they are answered from their own queue so the
    // connection flow assertions below keep describing the connection flow only.
    if (path === '/api/dsh/connection/permissionStatus' || path === '/api/dsh/connection/savePermission') {
      permissionCalls.push([path, structuredClone(body)]);
      const next = permissions.shift();
      if (next instanceof Error) throw next;
      return next ?? { available: false, error: '当前环境没有可设置的子代理权限。' };
    }
    calls.push([path, structuredClone(body)]);
    const next = responses.shift(); if (!next) throw new Error('unexpected call ' + path); if (next instanceof Error) throw next; return next;
  };
  const view = mountDshConnection(host, { api, wait: async () => {}, followUps: 2, onChange: () => changes++, ...opts });
  const byText = text => host.querySelectorAll('button').find(b => b.textContent === text);
  return { host, view, calls, permissionCalls: () => permissionCalls, reviewerCalls, byText, changes: () => changes, paths: () => calls.map(([path]) => path) };
}

const reviewStatus=reviewer=>({available:true,reviewer});
const reviewerCard=h=>h.host.querySelector('.dsh-default-reviewer');
const choose=(select,value)=>{select.value=value;select.dispatch('change');};

test('the four approval modes round-trip independently of the running-model and permission settings',async()=>{
  const catalog=[{provider:'a',model:'same',providerName:'Shared',name:'One'},{provider:'b',model:'same',providerName:'Shared',name:'Two'}];
  const selections=[{mode:'current-model'},{mode:'guardian'},{mode:'selected-model',provider:'b',model:'same'},{mode:'human'}];
  const h=harness([status({modelDefaults:{available:true,selection:null,models:catalog}})],{reviewers:[{mode:'human'},...selections].map(reviewStatus)});
  h.view.activate();await settle();
  assert.deepEqual(h.reviewerCalls,[['/api/dsh/connection/reviewerStatus',{}]]);
  assert.deepEqual(reviewerCard(h).querySelector('select').querySelectorAll('option').map(o=>o.value),['human','current-model','guardian','selected-model']);
  assert.equal(reviewerCard(h).querySelector('select').value,'human');
  for (const [index,expected] of selections.entries()) {
    const card=reviewerCard(h),[mode,models]=card.querySelectorAll('select');
    choose(mode,expected.mode);
    if(expected.mode==='selected-model'){
      const groups=models.querySelectorAll('optgroup');assert.deepEqual(groups.map(g=>g.label),['Shared（a）','Shared（b）']);
      choose(models,groups[1].querySelector('option').value);
    }
    assert.equal(h.byText('保存审批方式').disabled,false);card.querySelector('form').dispatch('submit');await settle();
    assert.deepEqual(h.reviewerCalls[index+1],['/api/dsh/connection/saveReviewer',{reviewer:expected}]);
    assert.equal(reviewerCard(h).querySelector('select').value,expected.mode);assert.match(reviewerCard(h).textContent,/已保存/);
    assert.equal(h.byText('保存审批方式').disabled,true);
  }
  assert.deepEqual(h.paths(),['/api/dsh/connection/status']);
  assert.deepEqual(h.permissionCalls(),[['/api/dsh/connection/permissionStatus',{}]]);
});

test('saved models outside the review catalog are preserved; manual entry validates both labels before saving',async()=>{
  const old={mode:'selected-model',provider:'custom',model:'model/old'};
  const next={mode:'selected-model',provider:'next',model:'new/model'};
  const h=harness([status({modelDefaults:{available:true,models:[],selection:null}})],{reviewers:[reviewStatus(old),reviewStatus(next)]});
  h.view.activate();await settle();
  const card=reviewerCard(h),models=card.querySelectorAll('select')[1], [provider,id]=card.querySelectorAll('input');
  assert.match(models.querySelector('optgroup').textContent,/model\/old.*已保存/);
  choose(models,'');provider.value='next';provider.dispatch('input');id.value='https://key.invalid';id.dispatch('input');
  assert.equal(h.byText('保存审批方式').disabled,true);card.querySelector('form').dispatch('submit');
  assert.equal(h.reviewerCalls.length,1);
  id.value='new/model';id.dispatch('input');card.querySelector('form').dispatch('submit');await settle();
  assert.deepEqual(h.reviewerCalls[1],['/api/dsh/connection/saveReviewer',{reviewer:next}]);
});

test('WSL review setting discards a late read from another environment and saves only to the visible one',async()=>{
  let release;const pending=new Promise(resolve=>{release=resolve;});
  const h=harness([{selectionRequired:true},status(),status()],{runtimeTarget:()=> 'wsl',reviewers:[pending,reviewStatus({mode:'current-model'}),reviewStatus({mode:'guardian'})]});
  const environment=()=>h.host.querySelector('[aria-label="DSH 所在环境"]');
  h.view.activate();await settle();assert.deepEqual(h.reviewerCalls,[]);
  choose(environment(),'windows');await settle();choose(environment(),'native-wsl');await settle();
  release(reviewStatus({mode:'human'}));await settle();
  assert.deepEqual(h.reviewerCalls,[['/api/dsh/connection/reviewerStatus',{mode:'windows'}],['/api/dsh/connection/reviewerStatus',{mode:'native-wsl'}]]);
  const card=reviewerCard(h);assert.equal(card.querySelector('select').value,'current-model');
  choose(card.querySelector('select'),'guardian');card.querySelector('form').dispatch('submit');await settle();
  assert.deepEqual(h.reviewerCalls[2],['/api/dsh/connection/saveReviewer',{mode:'native-wsl',reviewer:{mode:'guardian'}}]);
});

test('a reviewer save that finishes after reopening cannot replace the newly read setting',async()=>{
  let complete;const saving=new Promise(resolve=>{complete=resolve;});
  const h=harness([status(),status()],{reviewers:[reviewStatus({mode:'human'}),saving,reviewStatus({mode:'current-model'})]});
  h.view.activate();await settle();
  const card=reviewerCard(h);choose(card.querySelector('select'),'guardian');card.querySelector('form').dispatch('submit');
  h.view.deactivate();h.view.activate();await settle();
  assert.equal(reviewerCard(h).querySelector('select').value,'current-model');
  complete(reviewStatus({mode:'guardian'}));await settle();
  assert.equal(reviewerCard(h).querySelector('select').value,'current-model');assert.doesNotMatch(reviewerCard(h).textContent,/已保存，下次审批/);
  assert.deepEqual(h.reviewerCalls.map(c=>c[0]),['/api/dsh/connection/reviewerStatus','/api/dsh/connection/saveReviewer','/api/dsh/connection/reviewerStatus']);
});

test('late model catalog populates the reviewer picker while preserving a pending manually entered model',async()=>{
  let finish;const delayed=new Promise(resolve=>{finish=resolve;});
  const h=harness([status({modelStatusAvailable:true}),delayed],{reviewers:[reviewStatus({mode:'human'})]});
  h.view.activate();await settle();
  const card=reviewerCard(h);choose(card.querySelector('select'),'selected-model');
  const [provider,model]=card.querySelectorAll('input');
  provider.value='custom';provider.dispatch('input');model.value='unlisted';model.dispatch('input');
  finish({available:true,selection:null,models:[{provider:'p',model:'from-catalog',name:'Loaded asynchronously'}]});await settle();
  const updated=reviewerCard(h),[mode,picker]=updated.querySelectorAll('select');
  assert.match(picker.textContent,/Loaded asynchronously/);assert.equal(mode.value,'selected-model');
  assert.deepEqual(updated.querySelectorAll('input').map(i=>i.value),['custom','unlisted']);
  assert.equal(h.byText('保存审批方式').disabled,false);assert.equal(h.reviewerCalls.length,1);
});

test('the optional default model editor saves, confirms, clears and stays available without an installed DSH',async()=>{
  const selected={model:'vendor/fast',provider:'custom'};
  const models=[
    {...selected,name:'Fast',providerName:'Shared'},
    {model:'vendor/fast',provider:'other',name:'Fast',providerName:'Shared'},
    {model:'vendor/alpha',provider:'custom',name:'Alpha',providerName:'Shared'},
  ];
  let saves=0;
  const h=harness([
    status({dsh:{installed:false},modelDefaults:{available:true,selection:null,models}}),
    {available:true,selection:selected},{available:true,selection:null}
  ],{onModelSaved:()=>saves++});
  h.view.activate();await settle();
  const panel=h.host.querySelector('.dsh-default-model'),form=panel.querySelector('form');
  const model=form.querySelector('select');
  assert.equal(form.querySelectorAll('input').length,0);
  assert.equal(h.byText('保存默认模型').disabled,true);
  const groups=model.querySelectorAll('optgroup');
  assert.deepEqual(groups.map(group=>group.label),['Shared（custom）','Shared（other）']);
  assert.deepEqual(groups.map(group=>group.querySelectorAll('option').map(option=>option.textContent)),[['Fast','Alpha'],['Fast']]);
  model.value=groups[0].querySelector('option').value;model.dispatch('change');
  assert.equal(h.byText('保存默认模型').disabled,false);
  form.dispatch('submit');await settle();
  assert.deepEqual(h.calls[1],['/api/dsh/connection/saveModel',{selection:selected}]);
  assert.match(panel.textContent,/已保存/);assert.equal(saves,1);
  assert.equal(h.byText('保存默认模型').disabled,true);
  h.byText('恢复 DSH 默认值').click();await settle();
  assert.equal(model.value,'');assert.equal(model.querySelectorAll('option').length,4);
  assert.deepEqual(h.calls[2],['/api/dsh/connection/saveModel',{selection:null}]);
  assert.equal(h.byText('恢复 DSH 默认值').disabled,true);
});

test('a saved model outside the catalog stays visible and can be reset when loading the catalog fails',async()=>{
  const selection={model:'prior/model'};
  const h=harness([status({modelDefaults:{available:true,selection,models:[],catalogError:'无法读取目录'}}),{available:true,selection:null}]);
  h.view.activate();await settle();
  const panel=h.host.querySelector('.dsh-default-model'),model=panel.querySelector('select');
  assert.match(panel.textContent,/无法读取目录/);
  const groups=model.querySelectorAll('optgroup');
  assert.deepEqual(groups.map(group=>group.label),['当前目录外']);
  assert.match(groups[0].querySelector('option').textContent,/prior\/model · 默认提供商（已保存）/);
  assert.equal(groups[0].querySelector('option').value,model.value);
  assert.equal(h.byText('保存默认模型').disabled,true);
  h.byText('恢复 DSH 默认值').click();await settle();
  assert.deepEqual(h.calls[1],['/api/dsh/connection/saveModel',{selection:null}]);
});

test('refreshing enabled sources replaces the model options from the refreshed setting status', async()=>{
  const row={model:'added/model',provider:'custom',name:'Added',providerName:'Custom'};
  const h=harness([status({modelDefaults:{available:true,selection:null,models:[]}}),{available:true,selection:null,models:[row]}]);
  h.view.activate();await settle();
  assert.equal(h.host.querySelector('.dsh-default-model').querySelector('select').disabled,true);
  h.view.refreshModels();await settle();
  assert.deepEqual(h.calls[1],['/api/dsh/connection/modelStatus',{}]);
  const select=h.host.querySelector('.dsh-default-model').querySelector('select');
  assert.equal(select.disabled,false);
  const group=select.querySelector('optgroup');
  assert.equal(group.label,'Custom');
  assert.equal(group.querySelector('option').textContent,'Added');
});

test('source refresh waits for an in-flight default model save and preserves the saved selection',async()=>{
  const selected={model:'first',provider:'custom'};
  let finishSave;
  const pending=new Promise(resolve=>{finishSave=resolve;});
  const h=harness([
    status({modelDefaults:{available:true,selection:null,models:[{...selected,name:'First',providerName:'Custom'}]}}),
    pending,
    {available:true,selection:null,models:[{model:'new',provider:'other',name:'New',providerName:'Other'}]},
  ]);
  h.view.activate();await settle();
  const form=h.host.querySelector('.dsh-default-model').querySelector('form');
  const select=form.querySelector('select');
  select.value=select.querySelector('optgroup').querySelector('option').value;form.dispatch('submit');
  h.view.refreshModels();
  assert.equal(h.paths().length,2);
  finishSave({available:true,selection:selected});await settle();
  assert.equal(h.paths().at(-1),'/api/dsh/connection/modelStatus');
  const refreshed=h.host.querySelector('.dsh-default-model').querySelector('select');
  assert.equal(refreshed.value,select.value);
  const groups=refreshed.querySelectorAll('optgroup');
  assert.deepEqual(groups.map(group=>group.label),['Other','当前目录外']);
  assert.equal(groups[0].querySelector('option').textContent,'New');
  assert.match(groups[1].querySelector('option').textContent,/first · custom（已保存）/);
});

test('one click runs plan then connect once; registered and queued are not shown as connected', async () => {
  const h = harness([status(), { planId: 'p1', serverName: 'dsh_subagent', scope: 'user', preservesExisting: true, dsh: { executablePath: 'x' } },
    { registered: true, registration: { state: 'bundled', serverName: 'dsh_subagent' }, reload: { queued: true, error: null }, runtime: { state: null }, warning: null },
    bundled(null), bundled('starting'), bundled('starting')]);
  h.view.activate(); await settle();
  assert.match(h.host.textContent, /未连接/); assert.match(h.host.textContent, /mcp_servers\.dsh_subagent/);
  h.byText('连接 DSH').click(); h.byText('正在连接…')?.click(); await settle();
  assert.deepEqual(h.paths().slice(0, 3), ['/api/dsh/connection/status', '/api/dsh/connection/plan', '/api/dsh/connection/connect']);
  assert.equal(h.paths().filter(p => p.endsWith('/connect')).length, 1, 'a double click never connects twice');
  assert.deepEqual(h.calls[2][1], { planId: 'p1', confirmed: true });
  const text = h.host.textContent;
  assert.match(text, /已配置 · 正在启动/); assert.match(text, /已排队/); assert.match(text, /正在启动/);
  assert.doesNotMatch(text, /随包桥已在 Codex 中注册并连接/);
  assert.equal(h.paths().filter(p => p.endsWith('/status')).length, 4, 'runtime status is re-read a bounded number of times');
  assert.equal(h.changes(), 1);
});

test('the runtime connected state comes only from status', () => {
  assert.equal(describeConnection(bundled('connected')).label, '已连接');
  assert.equal(describeConnection(bundled(null), { reload: { queued: true } }).label, '已注册，尚未确认连接');
  assert.match(describeConnection(bundled(null), { reload: { queued: false, error: { message: 'old' } } }).detail, /重新打开会话/);
  assert.equal(describeConnection(bundled('failed')).tone, 'fail');
});

test('version facts distinguish bundled, loaded, legacy and external bridges',async()=>{
  const available={available:true,version:'0.8.0-light.3',dependenciesReady:true};
  for(const [registration,runtime,expected] of [
    ['bundled',{loadedVersion:'0.8.0-light.2'},/已加载的桥版本0\.8\.0-light\.2.*待当前任务结束后重启/],
    ['bundled',{reportedVersion:available.version},/已加载的桥版本未确认/],
    ['bundled',{},/已加载的桥版本当前 Codex 未提供版本/],
    ['external',{reportedVersion:'custom.1'},/外部桥报告的版本custom\.1/],
  ]){
    const h=harness([status({bundled:available,registration:{state:registration},runtime:{state:'connected',...runtime}})]);
    h.view.activate();await settle();
    assert.match(h.host.textContent,expected);
    assert.match(h.host.textContent,/随包桥0\.8\.0-light\.3/);
    h.view.deactivate();
  }
});

test('an existing external MCP is kept; no connect or replace action is offered', async () => {
  const h = harness([status({ registration: { state: 'external', serverName: 'dsh_subagent' }, runtime: { state: 'connected' }, canConnect: false })]);
  h.view.activate(); await settle();
  assert.match(h.host.textContent, /使用已有配置/); assert.match(h.host.textContent, /已保留/);
  assert.equal(h.byText('连接 DSH'), undefined);
  assert.doesNotMatch(h.host.textContent, /替换|覆盖已有/);
});

test('missing DSH is optional: path input is required and sent only when DSH was not detected', async () => {
  const h = harness([status({ dsh: { installed: false, executablePath: null } }), fail('INVALID_EXECUTABLE', '不是 DSH 本体', 'notExecuted'), status({ dsh: { installed: false, executablePath: null } })]);
  h.view.activate(); await settle();
  assert.match(h.host.textContent, /选择程序所在位置/);
  assert.equal(h.byText('连接 DSH').disabled, true);
  const input = h.host.querySelectorAll('input')[0]; input.value = 'D:/DSH/DeepSeek Harness.exe'; input.dispatch('input');
  assert.equal(h.byText('连接 DSH').disabled, false);
  h.byText('连接 DSH').click(); await settle();
  assert.deepEqual(h.calls[1], ['/api/dsh/connection/plan', { executablePath: 'D:/DSH/DeepSeek Harness.exe' }]);
  assert.equal(h.paths().includes('/api/dsh/connection/connect'), false, 'a failed plan never continues to connect or retries');
  assert.match(h.host.textContent, /不是 DSH 本体/);
});

test('plan conflict for an existing config is stated without retry', async () => {
  const h = harness([status(), fail('MCP_ALREADY_CONFIGURED', '已存在 DSH MCP 配置，已保留，不会覆盖'), status({ registration: { state: 'external', serverName: 'dsh_subagent' }, canConnect: false }),{outcome:'passed',reason:'toolReply'}]);
  h.view.activate(); await settle(); h.byText('连接 DSH').click(); await settle();
  assert.deepEqual(h.paths(), ['/api/dsh/connection/status', '/api/dsh/connection/plan', '/api/dsh/connection/status','/api/dsh/connection/testConnection']);
  assert.match(h.host.textContent, /现有配置可继续使用/);
});

test('an unknown connect outcome is reported as unknown and never resent', async () => {
  const h = harness([status(), { planId: 'p2' }, fail('CONNECTION_OUTCOME_UNKNOWN', '未收到配置写入结果', 'unknown'), status()]);
  h.view.activate(); await settle(); h.byText('连接 DSH').click(); await settle();
  assert.equal(h.paths().filter(p => p.endsWith('/connect')).length, 1);
  assert.match(h.host.textContent, /未收到连接结果/); assert.match(h.host.textContent, /已重新读取连接状态/);
});

test('unavailable bundle or config limits only this feature', () => {
  assert.equal(describeConnection(status({ bundled: { available: false, dependenciesReady: false } })).action, null);
  assert.match(describeConnection(status({ error: { code: 'CODEX_CONFIG_UNAVAILABLE', message: '无法读取 Codex MCP 配置' } })).detail, /无法读取 Codex MCP 配置/);
  assert.equal(describeConnection(status({ canConnect: false })).action, null);
});

test('the entry is local-only markup next to config sources', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<div id="dsh-connection-root" class="local-only"><\/div>\s*<div id="dsh-config-root"/);
});

test('WSL requires an explicit mode, status and plan bind it, connect carries only the confirmed plan',async()=>{
 const h=harness([{selectionRequired:true,canConnect:false},status(),{planId:'wsl-plan'}, {registered:true,reload:{queued:true}},bundled('connected')],{runtimeTarget:()=> 'wsl'});
 h.view.activate();await settle();assert.equal(h.byText('连接 DSH'),undefined);
 const picker=h.host.querySelectorAll('select')[0];picker.value='windows';picker.dispatch('change');await settle();
 assert.deepEqual(h.calls[1],['/api/dsh/connection/status',{mode:'windows'}]);
 assert.match(h.host.textContent,/Linux \/home.*不可用/);assert.match(h.host.textContent,/Windows 盘项目/);
 h.byText('连接 DSH').click();await settle();
 assert.deepEqual(h.calls[2],['/api/dsh/connection/plan',{mode:'windows'}]);
 assert.deepEqual(h.calls[3],['/api/dsh/connection/connect',{planId:'wsl-plan',confirmed:true}]);
});

test('native WSL mode uses Linux path and resets stale path and status on mode change',async()=>{
 const missing=status({dsh:{installed:false}});
 const h=harness([{selectionRequired:true},missing,missing],{runtimeTarget:()=> 'wsl'});
 h.view.activate();await settle();let picker=h.host.querySelectorAll('select')[0];picker.value='native-wsl';picker.dispatch('change');await settle();
 const input=h.host.querySelectorAll('input')[0];assert.match(input.placeholder,/^\/home/);input.value='/home/lee/dsh';input.dispatch('input');
 picker=h.host.querySelectorAll('select')[0];picker.value='windows';picker.dispatch('change');await settle();
 assert.equal(h.host.querySelectorAll('input')[0].value,'');assert.equal(h.byText('连接 DSH').disabled,true);
});

test('mode status read failure cannot retain a prior connect action',async()=>{
 const h=harness([{selectionRequired:true},status(),new Error('读取失败')],{runtimeTarget:()=> 'wsl'});
 h.view.activate();await settle();let picker=h.host.querySelectorAll('select')[0];picker.value='native-wsl';picker.dispatch('change');await settle();
 picker=h.host.querySelectorAll('select')[0];picker.value='windows';picker.dispatch('change');await settle();
 assert.equal(h.byText('连接 DSH'),undefined);assert.match(h.host.textContent,/读取失败/);
});

test('native diagnostic is text, not an installation claim; top-level completion capabilities are visible',async()=>{
 const h=harness([status({dsh:{installed:false,diagnostic:{code:'PROVIDER_REQUIRED',message:'未配置默认供应商 <script>bad</script>'}},capabilities:{completionMode:'dsh_wait',automaticWakeup:false}})],{runtimeTarget:()=> 'wsl'});
 h.view.activate();await settle();
 assert.match(h.host.textContent,/未配置默认供应商/);assert.match(h.host.textContent,/自动检测未就绪/);
 assert.doesNotMatch(h.host.textContent,/未检测到 DSH 本体/);assert.match(h.host.textContent,/dsh_wait/);assert.match(h.host.textContent,/不支持完成后自动唤醒/);
 assert.equal(h.host.querySelectorAll('script').length,0);assert.equal(h.host.querySelectorAll('input').length,1);
});

test('callback state reports account pause and error rather than treating capability as delivery',async()=>{
 const h=harness([status({capabilities:{automaticWakeup:true},callbackStatus:{automaticWakeup:true,accountVerified:false,pendingBindings:2,error:null}})]);
 h.view.activate();await settle();assert.match(h.host.textContent,/尚未核对当前账户/);assert.doesNotMatch(h.host.textContent,/当前账户已核对/);
 assert.match(describeCallbackStatus({automaticWakeup:true,accountVerified:true,error:{message:'<script>bad</script>'}}),/自动唤醒暂停/);
 assert.match(describeCallbackStatus({automaticWakeup:true,accountVerified:true,pendingBindings:2}),/待处理绑定 2 个/);
 assert.match(describeCallbackStatus({automaticWakeup:true,accountVerified:true,pendingBindings:0}),/待处理绑定 0 个/);
 assert.match(describeCallbackStatus({automaticWakeup:false,accountVerified:true}),/未启用/);
});

test('callback error is rendered as bounded text',async()=>{
 const h=harness([status({callbackStatus:{automaticWakeup:true,accountVerified:true,error:'<script>bad</script>'}})]);
 h.view.activate();await settle();assert.match(h.host.textContent,/自动唤醒暂停：<script>bad<\/script>/);assert.equal(h.host.querySelectorAll('script').length,0);
});


test('health explains observations and never treats merely listed tools or a different bridge mode as connected',()=>{
 const as = runtime => describeConnection({...bundled(null),runtime});
 assert.equal(as({state:null,observation:'listed',tools:{count:10,subagent:true}}).tone,'idle');
 assert.match(as({state:null,observation:'missing'}).label,/未报告/);
 assert.match(as({state:null,observation:'unavailable'}).detail,/无法读取/);
 assert.match(as({state:'connected',tools:{count:1,subagent:false}}).label,/工具未就绪/);
 assert.match(as({state:'connected',tools:{count:2,subagent:true}}).label,/已连接/);
 assert.match(as({state:'failed'}).next,/检查/);
 assert.match(as({state:'disabled'}).next,/启用 dsh_subagent/);
 const different = describeConnection({...bundled('connected'),registration:{state:'otherMode',mode:'native-wsl'}});
 assert.equal(different.tone,'warn');assert.match(different.detail,/WSL 原生 DSH/);
 assert.equal(different.action,null);
});

test('health is visible while the separate optional model directory request is pending',async()=>{
 let finish;
 const h=harness([{...bundled('connected'),checkedAt:Date.now(),modelStatusAvailable:true},new Promise(resolve=>{finish=resolve;}),{outcome:'passed',reason:'toolReply'}]);
 await h.view.activate();
 assert.match(h.host.textContent,/已连接/);
 assert.match(h.host.textContent,/检查于/);
 const modelPanel=h.host.querySelector('.dsh-default-model');
 assert.ok(modelPanel.querySelector('.loading-label'));assert.equal(modelPanel.querySelector('select'),null);
 assert.deepEqual(h.paths(),['/api/dsh/connection/status','/api/dsh/connection/modelStatus','/api/dsh/connection/testConnection']);
 finish({available:true,models:[]}); await settle();
 assert.ok(h.host.querySelector('.dsh-default-model'));
});

test('page entry and refresh verify a registered bridge once and show the result automatically',async()=>{
 let finish;
 const registered={...bundled(null),runtime:{observation:'listed'}};
 const h=harness([registered,new Promise(resolve=>{finish=resolve;}),registered,{outcome:'failed',reason:'timeout'}]);
 h.view.activate();await settle();
 const refresh=()=>h.host.querySelector('[aria-label="重新检查连接"]');
 assert.equal(refresh().disabled,true);
 assert.match(h.host.textContent,/正在测试 DSH 连接/);
 refresh().click();h.view.activate();
 assert.deepEqual(h.paths(),['/api/dsh/connection/status','/api/dsh/connection/testConnection']);
 finish({outcome:'passed',reason:'toolReply'});await settle();
 assert.match(h.host.textContent,/连接测试通过/);
 assert.match(h.host.textContent,/DSH 已响应只读查询/);
 assert.equal(refresh().disabled,false);
 refresh().click();await settle();
 assert.match(h.host.textContent,/连接测试未通过.*查询超时/);
 assert.doesNotMatch(h.host.textContent,/测试通过/);
 assert.equal(h.paths().filter(path=>path.endsWith('/testConnection')).length,2);
});

test('automatic verification reports an inconclusive result when the tools are unreported',async()=>{
 const h=harness([bundled('connected'),{outcome:'inconclusive',reason:'toolsUnreported'}]);
 await h.view.activate();
 assert.match(h.host.textContent,/连接测试未能确认/);
 assert.doesNotMatch(h.host.textContent,/连接测试通过/);
});

test('leaving or changing WSL mode drops late probe results; disabled registrations are shown directly',async()=>{
 let finishOld,finishNext;
 const h=harness([{selectionRequired:true},bundled(null),new Promise(resolve=>{finishOld=resolve;}),
   bundled(null),new Promise(resolve=>{finishNext=resolve;}),bundled('disabled')],{runtimeTarget:()=> 'wsl'});
 await h.view.activate();
 const changeMode=value=>{const picker=h.host.querySelector('[aria-label="DSH 所在环境"]');picker.value=value;picker.dispatch('change');};
 changeMode('windows');await settle();changeMode('native-wsl');await settle();
 assert.deepEqual(h.calls.filter(([path])=>path.endsWith('/testConnection')).map(([,body])=>body),[{mode:'windows'},{mode:'native-wsl'}]);
 finishOld({outcome:'passed',reason:'toolReply'});await settle();
 assert.match(h.host.textContent,/正在测试 DSH 连接/);
 h.view.deactivate();await h.view.activate();
 finishNext({outcome:'passed',reason:'toolReply'});await settle();
 assert.match(h.host.textContent,/已配置 · 已禁用/);
 assert.doesNotMatch(h.host.textContent,/连接测试通过/);
 assert.equal(h.paths().at(-1),'/api/dsh/connection/status');
});

/* ---------- Subagent default permission ---------- */

test('the default permission states the real scope, the precedence rules and the three levels',async()=>{
  const h=harness([status({registration:{state:'bundled',serverName:'dsh_subagent'}})],{permissions:[{available:true,permission:'workspace-write',scope:'bundled-only'}]});
  h.view.activate();await settle();
  const panel=h.host.querySelector('.dsh-default-permission');
  assert.ok(panel);
  assert.deepEqual(h.permissionCalls(),[['/api/dsh/connection/permissionStatus',{}]]);
  assert.match(panel.textContent,/子代理默认权限/);
  assert.match(panel.textContent,/此设置仅用于码舱随包桥/);
  assert.match(panel.textContent,/新建子代理且任务未指定权限时使用/);
  assert.match(panel.textContent,/单次任务里显式选择的权限优先/);
  assert.match(panel.textContent,/不会改动任何已有任务/);
  assert.match(panel.textContent,/无需重启/);
  assert.match(panel.textContent,/完全访问：无需批准，可访问沙箱外文件和网络/);
  assert.match(panel.textContent,/只读：只能读取，不能修改工作区/);
  assert.match(panel.textContent,/工作区可写：可读写工作区内的文件/);
  assert.match(panel.textContent,/仅本机可管理/);
  const select=panel.querySelector('select');
  assert.equal(select.value,'workspace-write');
  assert.deepEqual(select.querySelectorAll('option').map(option=>option.textContent),['只读','工作区可写','完全访问']);
  assert.equal(h.byText('保存默认权限').disabled,true);
  assert.equal(panel.querySelectorAll('input').length,0);
});

test('an external scope states that the setting applies to that external bridge',async()=>{
  const h=harness([status({registration:{state:'external',serverName:'dsh_subagent'},runtime:{state:'connected'},canConnect:false})],{permissions:[{available:true,permission:'read-only',scope:'external'}]});
  h.view.activate();await settle();
  assert.match(h.host.querySelector('.dsh-default-permission').textContent,/此设置对该外部桥生效/);
});

test('the registration scope is used when the permission status does not report one',()=>{
  assert.equal(describePermissionScope({scope:'bundled-only'}),'此设置仅用于码舱随包桥。');
  assert.equal(describePermissionScope({scope:'external'}),'此设置对该外部桥生效。');
  assert.equal(describePermissionScope({registration:{state:'bundled',scope:'bundled-only'}}),'此设置仅用于码舱随包桥。');
  assert.equal(describePermissionScope({registration:{state:'external',scope:'external'}}),'此设置对该外部桥生效。');
  assert.equal(describePermissionScope({registration:{state:'bundled'}}),'此设置仅用于码舱随包桥。');
  assert.equal(describePermissionScope({registration:{state:'none'}}),'此设置用于当前 DSH 桥。');
  assert.equal(describePermissionScope(),'此设置用于当前 DSH 桥。');
  assert.deepEqual(SUBAGENT_PERMISSIONS.map(level=>level.id),['read-only','workspace-write','danger-full-access']);
});

test('saving sends only the chosen level and the selected environment, then reports the stored answer',async()=>{
  const h=harness([status()],{permissions:[{available:true,permission:'workspace-write'},{available:true,permission:'read-only'}]});
  h.view.activate();await settle();
  const panel=h.host.querySelector('.dsh-default-permission');
  const select=panel.querySelector('select');
  select.value='danger-full-access';select.dispatch('change');
  assert.equal(h.byText('保存默认权限').disabled,false);
  panel.querySelector('form').dispatch('submit');await settle();
  assert.deepEqual(h.permissionCalls()[1],['/api/dsh/connection/savePermission',{permission:'danger-full-access'}]);
  const saved=h.host.querySelector('.dsh-default-permission');
  assert.match(saved.textContent,/已保存，下次新建子代理时生效/);
  assert.equal(saved.querySelector('select').value,'read-only');
  assert.equal(h.byText('保存默认权限').disabled,true);
  assert.equal(h.permissionCalls().filter(([path])=>path.endsWith('/savePermission')).length,1);
});

test('an unavailable status shows the readable reason and offers no control',async()=>{
  const h=harness([status()],{permissions:[{available:false,error:'当前桥不支持设置默认权限。'}]});
  h.view.activate();await settle();
  const panel=h.host.querySelector('.dsh-default-permission');
  assert.match(panel.textContent,/当前桥不支持设置默认权限/);
  assert.equal(panel.querySelector('select'),null);
  assert.equal(h.byText('保存默认权限'),undefined);
});

test('a failed read never claims a value and a failed save never claims success',async()=>{
  const failed=harness([status()],{permissions:[new Error('读取失败')]});
  failed.view.activate();await settle();
  const readPanel=failed.host.querySelector('.dsh-default-permission');
  assert.match(readPanel.textContent,/读取失败/);
  assert.equal(readPanel.querySelector('select'),null);
  const h=harness([status()],{permissions:[{available:true,permission:'workspace-write'},Object.assign(new Error('写入失败'),{code:'DSH_PERMISSION_WRITE_FAILED'})]});
  h.view.activate();await settle();
  const panel=h.host.querySelector('.dsh-default-permission');
  panel.querySelector('select').value='read-only';panel.querySelector('select').dispatch('change');
  panel.querySelector('form').dispatch('submit');await settle();
  const after=h.host.querySelector('.dsh-default-permission');
  assert.equal(h.permissionCalls().filter(([path])=>path.endsWith('/savePermission')).length,1,'a failed save is never retried');
  assert.match(after.textContent,/写入失败/);
  assert.doesNotMatch(after.textContent,/已保存/);
  assert.equal(after.querySelector('select').value,'workspace-write');
  assert.equal(h.byText('保存默认权限').disabled,true);
});

test('an unknown stored level stays visible and cannot be saved until a known level is chosen',async()=>{
  const h=harness([status()],{permissions:[{available:true,permission:'legacy-mode'}]});
  h.view.activate();await settle();
  const panel=h.host.querySelector('.dsh-default-permission');
  const select=panel.querySelector('select');
  assert.equal(select.value,'legacy-mode');
  assert.match(select.querySelectorAll('option').at(-1).textContent,/legacy-mode（当前设置）/);
  assert.equal(h.byText('保存默认权限').disabled,true);
  select.value='read-only';select.dispatch('change');
  assert.equal(h.byText('保存默认权限').disabled,false);
});

test('switching the environment re-reads the permission for that environment and drops late answers',async()=>{
  let finishFirst;
  const h=harness([{selectionRequired:true},status(),status()],{runtimeTarget:()=> 'wsl',permissions:[new Promise(resolve=>{finishFirst=resolve;}),{available:true,permission:'read-only',scope:'external'}]});
  await h.view.activate();
  const changeMode=value=>{const picker=h.host.querySelector('[aria-label="DSH 所在环境"]');picker.value=value;picker.dispatch('change');};
  changeMode('native-wsl');await settle();
  assert.deepEqual(h.permissionCalls().at(-1),['/api/dsh/connection/permissionStatus',{mode:'native-wsl'}]);
  changeMode('windows');await settle();
  assert.deepEqual(h.permissionCalls().at(-1),['/api/dsh/connection/permissionStatus',{mode:'windows'}]);
  assert.equal(h.host.querySelector('.dsh-default-permission').querySelector('select').value,'read-only');
  finishFirst({available:true,permission:'danger-full-access'});await settle();
  const panel=h.host.querySelector('.dsh-default-permission');
  assert.equal(panel.querySelector('select').value,'read-only');
  assert.match(panel.textContent,/此设置对该外部桥生效/);
});

test('a permission save in flight keeps the recheck and the connect action disabled',async()=>{
  let finish;
  const h=harness([status()],{permissions:[{available:true,permission:'workspace-write'},new Promise(resolve=>{finish=resolve;})]});
  h.view.activate();await settle();
  const panel=h.host.querySelector('.dsh-default-permission');
  panel.querySelector('select').value='read-only';panel.querySelector('select').dispatch('change');
  panel.querySelector('form').dispatch('submit');await settle();
  assert.equal(h.host.querySelector('[aria-label="重新检查连接"]').disabled,true);
  assert.equal(h.byText('连接 DSH').disabled,true);
  finish({available:true,permission:'read-only'});await settle();
  assert.equal(h.host.querySelector('[aria-label="重新检查连接"]').disabled,false);
  assert.equal(h.byText('连接 DSH').disabled,false);
});

test('the permission save never shares state with the default model editor',async()=>{
  const models=[{model:'vendor/fast',provider:'custom',name:'Fast',providerName:'Shared'}];
  const h=harness([status({modelDefaults:{available:true,selection:null,models}})],{permissions:[{available:true,permission:'workspace-write'},{available:true,permission:'read-only'}]});
  h.view.activate();await settle();
  const modelValue=h.host.querySelector('.dsh-default-model').querySelector('select').value;
  const modelDisabled=h.byText('保存默认模型').disabled;
  const panel=h.host.querySelector('.dsh-default-permission');
  panel.querySelector('select').value='read-only';panel.querySelector('select').dispatch('change');
  panel.querySelector('form').dispatch('submit');await settle();
  assert.equal(h.paths().includes('/api/dsh/connection/saveModel'),false);
  assert.equal(h.host.querySelectorAll('.dsh-default-model').length,1);
  assert.equal(h.host.querySelectorAll('.dsh-default-permission').length,1);
  assert.equal(h.host.querySelector('.dsh-default-model').querySelector('select').value,modelValue);
  assert.equal(h.byText('保存默认模型').disabled,modelDisabled);
});

test('the permission setting adds no dependency, no dialog and no extra element type',async()=>{
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../public/ui/dsh-connection-view.js', import.meta.url), 'utf8');
  assert.deepEqual([...source.matchAll(/^import .*$/gm)].map(match=>match[0]),["import { el } from './format.js';","import { icon, refreshButton } from '../icons.js';"]);
  assert.doesNotMatch(source,/\bconfirm\(|alert\(|showModal|<dialog/);
  const h=harness([status()],{permissions:[{available:true,permission:'read-only'}]});
  h.view.activate();await settle();
  assert.equal(h.host.querySelectorAll('dialog').length,0);
  assert.equal(h.host.querySelectorAll('input').length,0);
});

test('reopening the section re-reads the stored permission instead of keeping the local answer',async()=>{
  const h=harness([status(),status()],{permissions:[{available:true,permission:'workspace-write'},{available:true,permission:'read-only'},{available:true,permission:'danger-full-access'}]});
  h.view.activate();await settle();
  const panel=h.host.querySelector('.dsh-default-permission');
  panel.querySelector('select').value='read-only';panel.querySelector('select').dispatch('change');
  panel.querySelector('form').dispatch('submit');await settle();
  assert.equal(h.host.querySelector('.dsh-default-permission').querySelector('select').value,'read-only');
  h.view.deactivate();await h.view.activate();await settle();
  assert.deepEqual(h.permissionCalls().at(-1),['/api/dsh/connection/permissionStatus',{}]);
  assert.equal(h.host.querySelector('.dsh-default-permission').querySelector('select').value,'danger-full-access');
});

test('the permission select points at its own rules text',async()=>{
  const h=harness([status()],{permissions:[{available:true,permission:'read-only'}]});
  h.view.activate();await settle();
  const panel=h.host.querySelector('.dsh-default-permission');
  const described=panel.querySelector('select').getAttribute('aria-describedby');
  assert.equal(described,'dsh-permission-rules');
  assert.match(panel.querySelector('#'+described).textContent,/单次任务里显式选择的权限优先/);
});

test('a blocked default connection shows the backend message and a normal one adds no placeholder',async()=>{
  for(const [state,message] of [
    ['activeTasks','旧桥仍有任务在运行，任务结束后会自动迁移。'],
    ['sourceBusy','旧桥正在写入，稍后会重新检查。'],
    ['sourceChanged','迁移期间原配置或历史发生变化，稍后会重新检查。'],
    ['migrationUnavailable','暂时无法核实旧桥历史，稍后会重新检查。'],
    ['historyConflict','检测到独立的桥接历史，已保留两个数据库及原注册。'],
    ['settingsConflict','两套桥接设置存在冲突，已保留原注册。'],
    ['unsupportedHistory','旧桥数据库格式无法自动迁移，已保留原注册。'],
    ['unavailable','内置 DSH 桥暂未就绪，稍后会重新检查。'],
    ['overridden','写入后未能确认新注册生效，稍后会重新读取 Codex 配置。'],
  ]){
    const h=harness([status({defaultConnection:{state,message}})]);
    h.view.activate();await settle();
    const note=h.host.querySelector('.dshconn-default-note');
    assert.ok(note,state+' must be shown');
    assert.equal(note.textContent,message,'the backend message is shown verbatim');
    assert.equal(note.parentElement.className,'dshcfg-activation','the note stays inside the single status region');
  }
  for(const state of ['pending','bundled','reloadPending','disabled','external','readOnly','missingHost']){
    const h=harness([status({defaultConnection:{state,message:'不应显示的说明。'}})]);
    h.view.activate();await settle();
    assert.equal(h.host.querySelector('.dshconn-default-note'),null,state+' must not reserve space');
    assert.doesNotMatch(h.host.textContent,/不应显示的说明/);
  }
  const absent=harness([status()]);
  absent.view.activate();await settle();
  assert.equal(absent.host.querySelector('.dshconn-default-note'),null);
});

test('the default connection note also appears before an environment is chosen',async()=>{
  const h=harness([{selectionRequired:true,canConnect:false,defaultConnection:{state:'activeTasks',message:'旧桥仍有任务在运行，任务结束后会自动迁移。'}}]);
  h.view.activate();await settle();
  assert.equal(h.host.querySelector('.dshconn-default-note').textContent,'旧桥仍有任务在运行，任务结束后会自动迁移。');
});

test('an unknown, malformed or empty default connection never invents a message',()=>{
  assert.equal(describeDefaultConnection(null),'');
  assert.equal(describeDefaultConnection({}),'');
  assert.equal(describeDefaultConnection({defaultConnection:null}),'');
  assert.equal(describeDefaultConnection({defaultConnection:'activeTasks'}),'');
  assert.equal(describeDefaultConnection({defaultConnection:{state:'futureState',message:'未来状态'}}),'');
  assert.equal(describeDefaultConnection({defaultConnection:{state:'activeTasks'}}),'');
  assert.equal(describeDefaultConnection({defaultConnection:{state:'activeTasks',message:'   '}}),'');
  assert.equal(describeDefaultConnection({defaultConnection:{state:'activeTasks',message:'旧桥仍有任务在运行。',mode:'native-wsl'}}),'旧桥仍有任务在运行。');
});
