// DSH MCP connection entry (local only). One explicit click runs plan → connect against the
// bundled bridge. Three facts stay separate and truthful: the user-config registration, the
// queued MCP reload, and the actual runtime status reported by mcpServerStatus/list.
// An existing external dsh_subagent entry is never replaced; there is no "replace" path.
import { el } from './format.js';
import { icon, refreshButton } from '../icons.js';

const SETTLED = new Set(['connected', 'authenticationRequired', 'failed', 'cancelled', 'disabled']);
// Errors the backend reports before any write; everything else from connect may have written.
const NOT_EXECUTED = new Set(['INVALID_INPUT', 'CONFIRMATION_REQUIRED', 'PLAN_EXPIRED', 'CONNECTION_ALREADY_ATTEMPTED', 'CONNECTION_BUSY', 'MCP_ALREADY_CONFIGURED', 'REVISION_CONFLICT', 'CODEX_CONFIG_READONLY', 'DSH_COMPONENT_UNAVAILABLE', 'DSH_DEMO_DISABLED', 'TOO_MANY_PLANS', 'LOCAL_ONLY']);
const modelKey = selection => selection ? JSON.stringify([selection.provider || '', selection.model]) : '';

export function describeCallbackStatus(callback) {
  if (!callback || typeof callback !== 'object') return null;
  const error = typeof callback.error === 'string' ? callback.error : callback.error?.message;
  if (error) return `自动唤醒暂停：${String(error).slice(0,1000)}`;
  if (callback.accountVerified !== true) return '自动唤醒暂停：尚未核对当前账户。';
  if (callback.automaticWakeup !== true) return '自动唤醒未启用；可通过 dsh_wait 主动读取任务结果。';
  const count = Number.isSafeInteger(callback.pendingBindings) && callback.pendingBindings >= 0 ? callback.pendingBindings : null;
  return `自动唤醒已启用，当前账户已核对${count === null ? '' : `；待处理绑定 ${count} 个`}。`;
}

/** Status (+ optional connect result) → banner and allowed action. Pure for tests. */
export function describeConnection(status, result = null) {
  if (!status) return { tone: 'idle', label: '尚未读取', detail: '', action: null };
  if (status.selectionRequired) return { tone: 'idle', label: '选择 DSH 所在环境', detail: '选择运行 DSH 的环境。', action: null };
  const reg = status.registration?.state;
  const runtime = status.runtime || {};
  const registrationMode = ({desktop:'Windows DSH Desktop',windows:'Windows DSH（由 WSL 调用）','native-wsl':'WSL 原生 DSH'})[status.registration?.mode];
  const info = (tone, label, detail, next = '') => ({tone,label,detail,next,action:null});
  if (status.error) return info('fail','无法核对桥接', status.error.message || status.error.code, '确认 Codex 已连接，再重新检查。');
  if (reg === 'otherMode') return info('warn','已配置另一种桥接', `当前 Codex 注册的是 ${registrationMode || '另一种环境'}；所选环境没有自己的 MCP 注册。`, '切换上方的 DSH 所在环境，查看实际已注册的桥。');
  if (reg === 'bundled' || reg === 'external') {
    const source = reg === 'external' ? '使用外部 MCP 配置。' : '使用码舱随包桥。';
    const waiting = result && !result.reload?.queued ? '请重新打开会话后再检查。' : '若状态不变，重新打开会话后再检查。';
    if (runtime.state === 'connected') {
      const detail = source;
      if (runtime.toolsUnavailable || runtime.tools?.subagent === false) return info('warn','已连接 · 工具未就绪', `${detail} 未确认 dsh_start 和 dsh_wait 都可用。`, '重新打开会话后检查；若仍缺失，请核对桥接版本与配置。');
      if(reg==='bundled'&&runtime.loadedVersion&&status.bundled?.version&&runtime.loadedVersion!==status.bundled.version) return info('warn','已连接 · 运行旧版桥',detail,'待当前任务结束后重启 DSH 桥，再重新检查。');
      return info('ok',reg==='external'?'已连接 · 使用已有配置':'已连接',detail);
    }
    if (runtime.state==='disabled') return info('fail','已配置 · 已禁用',source,'在 Codex 的 MCP 设置中启用 dsh_subagent，再检查状态。');
    if (runtime.state==='failed') return info('fail','已配置 · 启动失败',source,'核对下面的 DSH 检测结果和桥版本；修复后重新打开会话检查。');
    if (runtime.state==='authenticationRequired') return info('fail','已配置 · MCP 需要认证',source,'在 Codex 的 MCP 设置完成认证，再检查。');
    if (runtime.state==='cancelled') return info('warn','已配置 · 启动已取消',source,'重新打开会话后再检查。');
    if (runtime.state==='starting') return info('warn','已配置 · 正在启动',source,waiting);
    if (runtime.state==='notStarted') return info('warn','已配置 · 尚未启动',source,waiting);
    if (runtime.observation==='listed') return info('idle','已配置 · 已列出工具目录',source);
    if (runtime.observation==='missing') return info('warn','已配置 · Codex 未报告此桥',source,'重新打开会话后检查；若仍未出现，请核对配置是否生效。');
    return info('warn','已注册，尚未确认连接',`${source}${runtime.observation==='unavailable'?'无法读取 Codex 的 MCP 运行状态。':''} ${waiting}`);
  }
  if (reg === 'unknown') return info('fail','状态未知','无法确认现有 MCP 配置，暂不提供连接。','确认 Codex 已连接，再重新检查。');
  const bundled = status.bundled || {};
  if (!bundled.available || !bundled.dependenciesReady) return { tone: 'fail', label: '随包桥不可用', detail: '请检查 DSH 桥及其依赖。', action: null };
  if (!status.canConnect) return { tone: 'fail', label: '暂不可连接', detail: 'Codex 用户配置当前不可写或不兼容。', action: null };
  return { tone: status.dsh?.diagnostic ? 'warn' : 'idle', label: status.dsh?.installed ? '未连接 · 尚未配置' : status.dsh?.diagnostic ? '未连接 · 检查 DSH 环境' : '未连接 · 未检测到 DSH', detail: status.dsh?.diagnostic?.message ? String(status.dsh.diagnostic.message).slice(0,1000) : status.dsh?.installed ? '已检测到 DSH，可一键连接。' : '如果已安装 DSH，请选择程序所在位置。', action: status.dsh?.installed ? 'connect' : 'connectWithPath' };
}

export function describeConnectionTest(test) {
  if(test.outcome==='passed')return {title:'连接测试通过',detail:test.reason==='toolReply'?'DSH 已响应只读查询。':'Codex 已确认 MCP 连接和工具目录。'};
  const reasons={
    invalidReply:'DSH 返回了错误或无法识别的列表。',
    timeout:'DSH 查询超时。',
    readerStartTimeout:'测试会话启动超时，请重新连接 Codex 后再试。',
    unsupported:'当前 Codex 引擎不支持直接测试 MCP 工具。',
    callFailed:'Codex 调用 DSH 查询工具失败。',
    demo:'演示模式不能测试真实桥接。',
    codexDisconnected:'Codex 尚未连接；连接后再试。',
    configUnavailable:'无法读取 Codex MCP 配置；重新连接 Codex 后再试。',
    notConfigured:'当前 Codex 没有 dsh_subagent 注册，请先配置连接。',
    disabled:'DSH MCP 已禁用，请在 Codex 的 MCP 设置启用后再试。',
    otherMode:'已注册另一种 DSH 桥接，请切换到已配置的环境后再试。',
    missingTools:'MCP 已连接，但 Codex 未列出两个必需工具，或报告工具目录读取失败。请重新打开会话后再试。',
    toolsUnreported:'MCP 已连接，但 Codex 没有提供工具清单，无法确认启动和等待工具。',
    failed:'Codex 报告 MCP 启动失败；检查程序位置和桥版本，再重新打开会话。',
    cancelled:'Codex 报告 MCP 启动已取消；重新打开会话后再试。',
    authenticationRequired:'Codex 报告 MCP 需要身份验证；完成 MCP 认证后再试。',
    starting:'MCP 正在启动，稍后重试。',
    notStarted:'Codex 尚未启动 MCP；重新打开会话后再试。',
    listed:'只发现了工具目录，Codex 没有确认连接。',
    missing:'Codex 没有报告此桥的运行状态；重新打开会话后再试。',
    unavailable:'无法读取 Codex 的 MCP 运行状态；重新连接 Codex 后再试。',
    requestFailed:'无法取得本次连接测试结果，请重新检查连接。',
  };
  return {title:test.outcome==='failed'?'连接测试未通过':'连接测试未能确认',detail:reasons[test.reason]||reasons.unavailable};
}

// Subagent default permission. The three levels keep the Codex sandbox names the backend
// reports; an unknown stored value stays visible instead of being silently mapped.
export const SUBAGENT_PERMISSIONS = Object.freeze([
  { id: 'read-only', label: '只读', detail: '只能读取，不能修改工作区。' },
  { id: 'workspace-write', label: '工作区可写', detail: '可读写工作区内的文件。' },
  { id: 'danger-full-access', label: '完全访问', detail: '无需批准，可访问沙箱外文件和网络。' },
]);

// Who decides a subagent approval request. The four modes are exactly the ones the backend stores.
export const SUBAGENT_REVIEWERS = Object.freeze([
  { id: 'human', label: '每次询问我（默认）', detail: '每次审批都等你决定。' },
  { id: 'current-model', label: '当前 DSH 模型', detail: '由正在运行该任务的 DSH 模型评估。' },
  { id: 'guardian', label: 'Codex 配置的审批模型', detail: '由 Codex 配置的审批模型评估。' },
  { id: 'selected-model', label: '指定模型', detail: '由下方选择的 DSH 模型评估。' },
]);

/** Which bridge the setting actually affects. Pure for tests. */
export function describePermissionScope({ scope = null, registration = null } = {}) {
  const actual = typeof scope === 'string' && scope ? scope : typeof registration?.scope === 'string' && registration.scope ? registration.scope : null;
  if (actual === 'bundled-only') return '此设置仅用于码舱随包桥。';
  if (actual === 'external') return '此设置对该外部桥生效。';
  if (registration?.state === 'external') return '此设置对该外部桥生效。';
  if (registration?.state === 'bundled') return '此设置仅用于码舱随包桥。';
  return '此设置用于当前 DSH 桥。';
}

// Automatic default-connection states that mean the bridge is waiting on old work, held back by
// a history or settings conflict, or could not be verified. A connected, disabled, external or
// normally starting bridge already reads correctly in the card and adds nothing here.
const BLOCKED_DEFAULT_CONNECTION = new Set(['activeTasks', 'sourceBusy', 'sourceChanged', 'migrationUnavailable', 'historyConflict', 'settingsConflict', 'unsupportedHistory', 'unavailable', 'overridden']);

/** The backend's own explanation for a blocked default connection. Pure for tests. */
export function describeDefaultConnection(status) {
  const info = status?.defaultConnection;
  if (!info || typeof info !== 'object' || !BLOCKED_DEFAULT_CONNECTION.has(info.state)) return '';
  return typeof info.message === 'string' && info.message.trim() ? info.message : '';
}

export function mountDshConnection(host, { api, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), followUps = 5, followUpMs = 2000, onChange = () => {}, onModelSaved = () => {}, runtimeTarget = () => 'native' }) {
  const document = host.ownerDocument;
  let status = null, result = null, busy = false, connecting = false, generation = 0, pathDraft = '', message = { text: '', error: false };
  let savingModel = false, active = false, catalogGeneration = 0, catalogRefreshPending = false;
  let mode = null, context = runtimeTarget(), factsOpen = false, testing = false, testResult = null;
  // The default permission has its own state, request and feedback; it never shares the model save.
  let permission = { loading: false, available: false, value: null, scope: null, error: '', feedback: '', feedbackError: false };
  let savingPermission = false, permissionGeneration = 0, permissionControls = null;
  // The approval reviewer has its own state, request and feedback as well.
  let reviewer = { loading: false, attempted: false, available: false, value: { mode: 'human' }, error: '', feedback: '', feedbackError: false };
  let savingReviewer = false, reviewerGeneration = 0, reviewerControls = null;
  let bridgeBusy = false, bridgeFeedback = { text: '', error: false };
  const root = el(document, 'section', 'dshcfg dshconn');
  host.replaceChildren(root);

  function resetPermission(loading) {
    permissionGeneration++;
    permission = { loading, available: false, value: null, scope: null, error: '', feedback: '', feedbackError: false };
  }
  function resetReviewer(loading) {
    reviewerGeneration++;
    reviewer = { loading, attempted: false, available: false, value: { mode: 'human' }, error: '', feedback: '', feedbackError: false };
  }
  const readFailure = text => /^HTTP 404$/.test(text) ? '当前后端尚未提供子代理默认权限设置。' : text || '暂时无法读取子代理默认权限。';
  const reviewerReadFailure = text => /^HTTP 404$/.test(text) ? '当前后端尚未提供审批方式设置。' : text || '暂时无法读取审批方式。';
  /** An unknown or incomplete answer is never guessed: it falls back to asking the person. */
  function normalizeReviewer(raw) {
    const mode = SUBAGENT_REVIEWERS.some(row => row.id === raw?.mode) ? raw.mode : 'human';
    if (mode !== 'selected-model') return { mode };
    const provider = typeof raw?.provider === 'string' ? raw.provider.trim() : '';
    const model = typeof raw?.model === 'string' ? raw.model.trim() : '';
    return provider && model ? { mode, provider, model } : { mode: 'human' };
  }

  async function load(mine, reloadCatalog = false, withPermission = true) {
    busy = true;
    if (withPermission) { resetPermission(true); resetReviewer(true); }
    render();
    try { const next = await api('/api/dsh/connection/status', mode ? { mode } : {}); if (mine !== generation) return; if(next.modelStatusAvailable&&!next.modelDefaults&&status?.modelDefaults) next.modelDefaults=status.modelDefaults; status = next; if(next.modelStatusAvailable&&(!next.modelDefaults||reloadCatalog)) void refreshModels(reloadCatalog); if (withPermission) { if (next.selectionRequired) { resetPermission(false); resetReviewer(false); } else { void loadPermission(); void loadReviewer(); } } }
    catch (error) { if (mine !== generation) return; status = null; message = { text: `无法读取连接状态：${error.message}`, error: true }; if (withPermission) { resetPermission(false); resetReviewer(false); } }
    finally { if (mine === generation) { busy = false; render(); } }
  }
  async function checkConnection(reloadCatalog = false) {
    const mine = ++generation;
    testing = false; testResult = null;
    await load(mine, reloadCatalog);
    await testConnection(mine);
  }
  async function refreshModels(full = false) {
    if (!active || !status || (!status.modelDefaults&&!status.modelStatusAvailable)) return;
    if (savingModel) { catalogRefreshPending = true; return; }
    catalogRefreshPending = false;
    const target = status, mine = ++catalogGeneration;
    let catalog;
    try {
      const next = await api('/api/dsh/connection/modelStatus', mode ? { mode } : {});
      catalog = !full && target.modelDefaults ? { models: next.models, catalogError: next.catalogError } : next;
    } catch {
      catalog = { available:true, models: [], catalogError: '无法更新模型目录。请重新检查连接。' };
    }
    if (!active || target !== status || mine !== catalogGeneration) return;
    if (savingModel) { catalogRefreshPending = true; return; }
    target.modelDefaults = { ...target.modelDefaults, ...catalog };
    const editor=root.querySelector('.dsh-default-model');
    if(editor) {
      editor.replaceWith(modelSettings());
      reviewerControls?.refreshCatalog();
    } else render();
  }
  // After a registration, follow the real runtime status for a bounded time; never infer it.
  async function follow(mine) {
    for (let round = 0; round < followUps; round++) {
      if (mine !== generation || SETTLED.has(status?.runtime?.state) || status?.registration?.state !== 'bundled') return;
      await wait(followUpMs); if (mine !== generation) return;
      await load(mine, false, false);
    }
  }
  async function connect() {
    if (connecting || busy || testing || savingModel || savingPermission || savingReviewer || !describeConnection(status).action) return;
    const executablePath = pathDraft.trim();
    const mine = ++generation; connecting = true; busy = true; result = null; message = { text: '正在注册…', error: false }; render();
    let planned = false;
    try {
      const plan = await api('/api/dsh/connection/plan', { ...(mode ? { mode } : {}), ...(executablePath && !status?.dsh?.installed ? { executablePath } : {}) });
      planned = true;
      const next = await api('/api/dsh/connection/connect', { planId: plan.planId, confirmed: true });
      if (mine !== generation) return;
      result = next;
      message = { text: result.warning || (result.reload?.queued ? '已注册，MCP 刷新已排队；正在等待 Codex 报告实际连接状态。' : '已注册。'), error: !!result.warning };
      onChange();
    } catch (error) {
      if (mine !== generation) return;
      const unknown = planned && !NOT_EXECUTED.has(error.code) && error.outcome !== 'notExecuted';
      message = { text: unknown ? `未收到连接结果：${error.message}。已重新读取连接状态。` : error.code === 'MCP_ALREADY_CONFIGURED' ? `${error.message}。现有配置可继续使用。` : error.message, error: true };
    } finally {
      connecting = false;
      if (mine === generation) { busy = false; await load(mine); await follow(mine); await testConnection(mine); }
      else if (active) await checkConnection();
    }
  }

  async function testConnection(mine) {
    if (!active || mine !== generation || !['bundled','external'].includes(status?.registration?.state)) return;
    if (status.runtime?.state && status.runtime.state !== 'connected') return;
    testing = true;
    renderConnection();
    try {
      const next = await api('/api/dsh/connection/testConnection', mode ? {mode} : {});
      if (mine !== generation || !active) return;
      testResult = next;
    } catch {
      if (mine === generation && active) testResult = {outcome:'inconclusive',reason:'requestFailed'};
    } finally {
      if (mine === generation && active) {
        testing = false;
        renderConnection();
      }
    }
  }

  function header() {
    const head = el(document, 'div', 'dshcfg-head');
    const titles = el(document, 'div');
    const heading=el(document,'h2','section-title card-title');
    heading.append(icon(document,'plug'),document.createTextNode('DSH MCP 连接'));
    titles.append(heading);
    const reload = refreshButton(document,'重新检查连接'); reload.disabled = busy || testing || connecting || savingModel || savingPermission || savingReviewer;
    reload.addEventListener('click', () => {
      if (savingModel || savingPermission || savingReviewer || busy || testing || connecting) return;
      message = {text:'',error:false};
      void checkConnection(true);
    });
    head.append(titles, reload);
    return head;
  }
  function modePicker() {
    const field = el(document, 'label', 'field', 'DSH 所在环境');
    const picker = el(document, 'select');picker.setAttribute('aria-label', 'DSH 所在环境');picker.disabled = connecting || savingModel || savingPermission || savingReviewer;
    for(const [value,label] of [['','请选择'],['native-wsl','WSL 原生 DSH'],['windows','Windows DSH']]){const option=el(document,'option','',label);option.value=value;picker.append(option);}
    picker.value=mode||'';
    picker.addEventListener('change',()=>{if(connecting||savingModel||savingPermission||savingReviewer){picker.value=mode||'';return;}mode=picker.value||null;status=null;result=null;pathDraft='';message={text:'',error:false};resetPermission(true);resetReviewer(true);void checkConnection();});
    field.append(picker);
    return field;
  }
  function facts() {
    const list = el(document, 'dl', 'kv dshcfg-effective');
    const fact = (k, v) => list.append(el(document, 'dt', '', k), el(document, 'dd', '', v));
    const bundled = status.bundled || {};
    fact('DSH 本体', status.dsh?.installed ? status.dsh.executablePath : status.dsh?.diagnostic?.message ? '自动检测未就绪，可填写路径重试' : '未检测到（可选）');
    if(status.dsh?.diagnostic?.message)fact('检测说明',String(status.dsh.diagnostic.message).slice(0,1000));
    if(status.dsh?.workspaceSupport==='windows-drives-only')fact('工作目录','仅 Windows 盘项目（/mnt/c/... 等）；不支持 Linux /home 等目录。');
    if(status.dsh?.completionMode==='dsh_wait'||status.capabilities?.completionMode==='dsh_wait')fact('任务结果','通过 dsh_wait 等待并读取结果。');
    const callbackLabel=describeCallbackStatus(status.callbackStatus);
    if(callbackLabel)fact('自动唤醒',callbackLabel);
    else if(status.dsh?.automaticWakeup===false||status.capabilities?.automaticWakeup===false)fact('自动唤醒','此连接模式不支持完成后自动唤醒；请等待或主动读取任务结果。');
    else if(status.capabilities?.automaticWakeup===true)fact('自动唤醒','支持此能力，但尚未读取实际回调状态，不能确认可以投递。');
    fact('随包桥', bundled.available ? `${bundled.version || '版本未知'} · ${bundled.source === 'standalone' ? '独立组件更新' : '内置基线'} · ${bundled.dependenciesReady ? '依赖就绪' : '依赖缺失'}` : '不可用');
    if (status.runtime?.state === 'connected') {
      const {loadedVersion, reportedVersion} = status.runtime;
      if (status.registration?.state === 'bundled') {
        let label = loadedVersion || (reportedVersion ? `未确认（MCP 报告 ${reportedVersion}）` : '当前 Codex 未提供版本');
        if (loadedVersion && bundled.version && loadedVersion !== bundled.version)
          label += ' · 与随包版本不同。待当前任务结束后重启 DSH 桥，再重新连接。';
        fact('已加载的桥版本', label);
      } else if (status.registration?.state === 'external') {
        fact('外部桥报告的版本', reportedVersion || '当前 Codex 未提供版本');
      }
    }
    fact('注册', ({ none: '未注册', bundled: `已注册（随包桥 · ${status.registration?.serverName}）`, external: `已有外部配置（${status.registration?.serverName}，已保留）`, otherMode:'已配置另一种环境', unknown: '未知' })[status.registration?.state] || '未知');
    if (result) fact('MCP 刷新', result.reload?.queued ? '已排队' : `未完成：${result.reload?.error?.message || '客户端不支持'}`);
    if (status.registration?.state === 'bundled' || status.registration?.state === 'external') {
      fact('Codex 报告',describeConnection(status,result).label);
      if(status.runtime?.tools?.subagent===false)fact('缺少工具','启动和等待工具未齐备');
    }
    return list;
  }
  function actions(view) {
    const panel = el(document, 'div', 'dshconn-action');
    panel.append(el(document, 'p', 'fine', `将在 Codex 用户配置中添加 mcp_servers.${status.registration?.serverName || 'dsh_subagent'}。`));
    const row = el(document, 'div', 'dshcfg-register');
    let input = null;
    if (view.action === 'connectWithPath') {
      input = el(document, 'input'); input.placeholder = mode === 'native-wsl' ? '/home/user/应用/DeepSeek Harness 的绝对路径' : 'DeepSeek Harness.exe 的绝对路径'; input.setAttribute('aria-label', 'DSH 程序路径'); input.autocomplete = 'off'; input.spellcheck = false; input.value = pathDraft; input.disabled = busy;
      input.addEventListener('input', () => { pathDraft = input.value; button.disabled = busy || connecting || !pathDraft.trim(); });
      row.append(icon(document, 'file', { size: 16 }), input);
    }
    const button = el(document, 'button', 'btn primary', connecting ? '正在连接…' : '连接 DSH'); button.type = 'button';
    button.disabled = busy || connecting || savingPermission || (view.action === 'connectWithPath' && !pathDraft.trim());
    button.addEventListener('click', connect);
    row.append(button); panel.append(row);
    return panel;
  }
  function modelSettings() {
    const panel = el(document, 'section', 'settings-card dsh-default-model');
    const heading=el(document,'h2','section-title card-title');
    heading.append(icon(document,'branch'),document.createTextNode('子代理默认模型'));
    panel.append(heading);
    const defaults = status.modelDefaults;
    if (!defaults) {
      const note=el(document,'p','fine loading-label','正在读取可用模型…');
      note.setAttribute('role','status');panel.append(note);return panel;
    }
    if (!defaults.available) {
      panel.append(el(document, 'p', 'inline-error', defaults.error || '暂时无法读取模型设置。'));
      return panel;
    }
    if (status.registration?.state === 'external') {
      panel.append(el(document, 'p', 'fine', '此设置用于码舱随包桥，外部桥的模型需在对应配置中修改。'));
    } else {
      panel.append(el(document, 'p', 'fine', '新建子代理时使用，可在单次任务中更改。'));
    }
    const form = el(document, 'form', 'dsh-default-fields');
    const field = el(document, 'label', 'field', '模型');
    const model = el(document, 'select');
    field.append(model); form.append(field);
    const choices = new Map((defaults.models || []).map(row => [modelKey(row), row]));
    const groups = new Map();
    const labelCounts = new Map();
    for (const [key, choice] of choices) {
      let group = groups.get(choice.provider);
      if (!group) {
        const label = choice.providerName || choice.provider;
        group = { label, entries: [] };
        groups.set(choice.provider, group);
        labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
      }
      group.entries.push([key, choice]);
    }
    if (defaults.catalogError) panel.append(el(document, 'p', 'inline-error', defaults.catalogError));
    else if (!choices.size) panel.append(el(document, 'p', 'fine', '当前 DSH 配置没有可选模型。'));
    const row = el(document, 'div', 'actions');
    const submit = el(document, 'button', 'btn primary', '保存默认模型'); submit.type = 'submit';
    const reset = el(document, 'button', 'btn ghost', '恢复 DSH 默认值'); reset.type = 'button';
    const feedback = el(document, 'p', 'fine'); feedback.setAttribute('role', 'status');
    let saved = defaults.selection;
    const effortField=el(document,'label','field','默认思考强度'),effort=el(document,'select');
    effortField.append(effort);form.append(effortField);
    const sameChoice=()=>model.value===modelKey(saved)&&(effort.value||'')===(saved?.effort||'');
    function fillEfforts(){
      const choice=choices.get(model.value),levels=choice?.efforts??['off','minimal','low','medium','high','xhigh','max'];
      const auto=el(document,'option','',levels.length?'跟随引擎':'不支持思考');auto.value='';
      effort.replaceChildren(auto);
      for(const value of levels){
        const option=el(document,'option','',({off:'关闭',minimal:'最少',low:'低',medium:'中',high:'高',xhigh:'极高',max:'Max'})[value]);
        option.value=value;effort.append(option);
      }
      effort.value=model.value===modelKey(saved)&&levels.includes(saved?.effort)?saved.effort:'';
      effortField.hidden=!choice;
    }
    function updateButtons() {
      submit.disabled = busy || savingModel || !choices.has(model.value) || sameChoice();
      effort.disabled=busy||savingModel||!choices.has(model.value)||choices.get(model.value)?.efforts?.length===0;
      reset.disabled = busy || savingModel || !saved;
      model.disabled = busy || savingModel || !choices.size;
    }
    function fillOptions() {
      const empty = el(document, 'option', '', '使用 DSH 默认值');
      empty.value = ''; empty.disabled = true; model.replaceChildren(empty);
      for (const [provider, { label, entries }] of groups) {
        const group = el(document, 'optgroup');
        group.label = labelCounts.get(label) > 1 ? `${label}（${provider}）` : label;
        for (const [key, choice] of entries) {
          const option = el(document, 'option', '', choice.name);
          option.value = key;
          option.title = `${choice.model} · ${provider}`;
          group.append(option);
        }
        model.append(group);
      }
      const savedKey = modelKey(saved);
      if (saved && !choices.has(savedKey)) {
        const provider = saved.provider || '默认提供商';
        const legacy = el(document, 'option', '', `${saved.model} · ${provider}（已保存）`);
        legacy.value = savedKey;
        const group = el(document, 'optgroup');
        group.label = '当前目录外';
        group.append(legacy);
        model.append(group);
      }
      model.value = savedKey;
      fillEfforts();updateButtons();
    }
    async function save(selection) {
      if (busy || savingModel) return;
      savingModel = true; updateButtons(); renderConnection();
      const target = status, currentMode = mode, mine = generation;
      try {
        const next = await api('/api/dsh/connection/saveModel', {...(currentMode ? {mode:currentMode} : {}), selection});
        target.modelDefaults = {...defaults,...next};
        saved = next.selection;
        fillOptions();
        feedback.className = 'fine'; feedback.textContent = next.selection ? '已保存，下次新建子代理时生效。新建 DSH 对话也会沿用。' : '已恢复 DSH 默认值。';
        onModelSaved();
        if (mine === generation && ['DSH_PROVIDER_AMBIGUOUS', 'DSH_MODEL_REQUIRED'].includes(target.dsh?.diagnostic?.code)) {
          message = { text: feedback.textContent, error: false };
          void checkConnection();
        }
      } catch (error) { feedback.className = 'inline-error'; feedback.textContent = error.message; }
      finally {
        savingModel = false; updateButtons();
        if (active && status === target) renderConnection();
        if (active && status !== target) {
          if (mine !== generation && mode === currentMode) void checkConnection();
          else render();
        }
        if (catalogRefreshPending) refreshModels();
      }
    }
    model.addEventListener('change',()=>{fillEfforts();updateButtons();});
    effort.addEventListener('change',updateButtons);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const choice = choices.get(model.value);
      if (choice && !sameChoice()) save({model:choice.model,provider:choice.provider,...(effort.value&&{effort:effort.value})});
    });
    reset.addEventListener('click', () => save(null));
    row.append(submit, reset); form.append(row); panel.append(form,feedback); fillOptions(); return panel;
  }
  // The permission read is its own request: a late answer from a previous environment or from
  // before a save never overwrites the current state.
  async function loadPermission() {
    const mine = ++permissionGeneration;
    permission = { ...permission, loading: true, available: false, error: '', feedback: '', feedbackError: false };
    renderPermission();
    let next = null, failure = '';
    try { next = await api('/api/dsh/connection/permissionStatus', mode ? { mode } : {}); }
    catch (error) { failure = error?.message || ''; }
    if (mine !== permissionGeneration || !active) return;
    permission = {
      loading: false,
      available: next?.available === true,
      value: typeof next?.permission === 'string' ? next.permission : null,
      scope: typeof next?.scope === 'string' ? next.scope : null,
      error: next?.available === true ? '' : (typeof next?.error === 'string' && next.error) || readFailure(failure),
      feedback: '', feedbackError: false,
    };
    renderPermission();
  }
  async function savePermission(value) {
    if (busy || savingPermission || savingReviewer || !SUBAGENT_PERMISSIONS.some(level => level.id === value)) return;
    savingPermission = true;
    permissionControls?.update();
    renderConnection();
    const currentMode = mode, mine = permissionGeneration;
    try {
      const next = await api('/api/dsh/connection/savePermission', { ...(currentMode ? { mode: currentMode } : {}), permission: value });
      if (next?.available !== true || typeof next?.permission !== 'string') throw new Error(typeof next?.error === 'string' ? next.error : '未取得保存结果。');
      if (!active || mine !== permissionGeneration || mode !== currentMode) return;
      permission = { ...permission, loading: false, available: true, value: next.permission, scope: typeof next.scope === 'string' ? next.scope : permission.scope, error: '', feedback: '已保存，下次新建子代理时生效。', feedbackError: false };
    } catch (error) {
      if (!active || mine !== permissionGeneration || mode !== currentMode) return;
      permission = { ...permission, feedback: error?.message || '保存失败。', feedbackError: true };
    } finally {
      savingPermission = false;
      if (active) { renderConnection(); renderPermission(); }
    }
  }
  function permissionSettings() {
    permissionControls = null;
    const panel = el(document, 'section', 'settings-card dsh-default-permission');
    // The wide layout places the connection and model cards side by side; this card takes the row below them.
    panel.style.gridColumn = '1 / -1';
    const heading = el(document, 'h2', 'section-title card-title');
    heading.append(icon(document, 'shield'), document.createTextNode('子代理默认权限'));
    panel.append(heading);
    if (permission.loading) {
      const note = el(document, 'p', 'fine loading-label', '正在读取默认权限…');
      note.setAttribute('role', 'status');
      panel.append(note);
      return panel;
    }
    if (!permission.available) {
      panel.append(el(document, 'p', 'inline-error', permission.error || '暂时无法读取默认权限。'));
      return panel;
    }
    panel.append(el(document, 'p', 'fine', describePermissionScope({ scope: permission.scope, registration: status?.registration })));
    const rules = el(document, 'p', 'fine', '新建子代理且任务未指定权限时使用；单次任务里显式选择的权限优先。保存后不会改动任何已有任务，已有任务无需重启。');
    rules.id = 'dsh-permission-rules';
    panel.append(rules);
    const levels = el(document, 'p', 'fine');
    for (const [index, level] of SUBAGENT_PERMISSIONS.entries()) {
      if (index) levels.append(document.createTextNode(' '));
      levels.append(el(document, 'strong', '', level.label + '：'), document.createTextNode(level.detail));
    }
    panel.append(levels, el(document, 'p', 'fine', '仅本机可管理。'));
    const form = el(document, 'form', 'dsh-default-fields');
    const field = el(document, 'label', 'field', '默认权限');
    const select = el(document, 'select');
    select.setAttribute('aria-describedby', 'dsh-permission-rules');
    field.append(select); form.append(field);
    const known = new Set(SUBAGENT_PERMISSIONS.map(level => level.id));
    for (const level of SUBAGENT_PERMISSIONS) { const option = el(document, 'option', '', level.label); option.value = level.id; select.append(option); }
    const current = permission.value;
    if (!current || !known.has(current)) {
      // An unknown or unset stored value stays visible; saving requires an explicit known level.
      const other = el(document, 'option', '', current ? `${current}（当前设置）` : '未设置');
      other.value = current || ''; other.disabled = true;
      select.append(other);
    }
    select.value = current || '';
    const row = el(document, 'div', 'actions');
    const submit = el(document, 'button', 'btn primary', '保存默认权限'); submit.type = 'submit';
    function update() {
      submit.disabled = busy || savingPermission || !known.has(select.value) || select.value === permission.value;
      select.disabled = busy || savingPermission;
    }
    row.append(submit); form.append(row);
    const feedback = el(document, 'p', permission.feedbackError ? 'inline-error' : 'fine', permission.feedback);
    feedback.setAttribute('role', 'status');
    feedback.hidden = !permission.feedback;
    panel.append(form, feedback);
    select.addEventListener('change', update);
    form.addEventListener('submit', event => { event.preventDefault(); if (known.has(select.value) && select.value !== permission.value) void savePermission(select.value); });
    permissionControls = { update };
    update();
    return panel;
  }
  function renderPermission() {
    permissionControls = null;
    const current = root.querySelector('.dsh-default-permission');
    if (current) current.replaceWith(permissionSettings()); else render();
  }
  // The approval reviewer read is its own request: a late answer from a previous environment or from
  // before a save never overwrites the current state.
  async function loadReviewer() {
    const mine = ++reviewerGeneration;
    reviewer = { ...reviewer, loading: true, attempted: true, available: false, error: '', feedback: '', feedbackError: false };
    renderReviewer();
    let next = null, failure = '';
    try { next = await api('/api/dsh/connection/reviewerStatus', mode ? { mode } : {}); }
    catch (error) { failure = error?.message || ''; }
    if (mine !== reviewerGeneration || !active) return;
    const available = next?.available === true;
    reviewer = {
      loading: false, attempted: true, available,
      // Anything that cannot be confirmed stays on the safe answer: ask the person.
      value: available ? normalizeReviewer(next.reviewer) : { mode: 'human' },
      error: available ? '' : (typeof next?.error === 'string' && next.error) || reviewerReadFailure(failure),
      feedback: '', feedbackError: false,
    };
    renderReviewer();
  }
  async function saveReviewer(value) {
    if (busy || savingReviewer || savingPermission || !SUBAGENT_REVIEWERS.some(row => row.id === value?.mode)) return;
    savingReviewer = true;
    reviewerControls?.update();
    renderConnection();
    const currentMode = mode, mine = reviewerGeneration;
    try {
      const next = await api('/api/dsh/connection/saveReviewer', { ...(currentMode ? { mode: currentMode } : {}), reviewer: value });
      if (next?.available !== true || !next?.reviewer) throw new Error(typeof next?.error === 'string' ? next.error : '未取得保存结果。');
      if (!active || mine !== reviewerGeneration || mode !== currentMode) return;
      reviewer = { ...reviewer, loading: false, attempted: true, available: true, value: normalizeReviewer(next.reviewer), error: '', feedback: '已保存，下次审批时生效。', feedbackError: false };
    } catch (error) {
      if (!active || mine !== reviewerGeneration || mode !== currentMode) return;
      reviewer = { ...reviewer, feedback: error?.message || '保存失败。', feedbackError: true };
    } finally {
      savingReviewer = false;
      if (active) { renderConnection(); renderReviewer(); }
    }
  }
  function reviewerSettings() {
    reviewerControls = null;
    const panel = el(document, 'section', 'settings-card dsh-default-reviewer');
    // Same row rule as the default permission card above it.
    panel.style.gridColumn = '1 / -1';
    const heading = el(document, 'h2', 'section-title card-title');
    heading.append(icon(document, 'review'), document.createTextNode('审批方式'));
    panel.append(heading);
    if (reviewer.loading) {
      const note = el(document, 'p', 'fine loading-label', '正在读取审批方式…');
      note.setAttribute('role', 'status');
      panel.append(note);
      return panel;
    }
    if (!reviewer.available) {
      panel.append(el(document, 'p', 'inline-error', (reviewer.error || '暂时无法读取审批方式。') + '审批按每次询问我处理。'));
      return panel;
    }
    const rules = el(document, 'p', 'fine', '子代理的审批请求由谁决定；单次任务里显式指定的审批方式优先。保存后不会改动已有任务。');
    rules.id = 'dsh-reviewer-rules';
    panel.append(rules);
    const modes = el(document, 'p', 'fine');
    for (const [index, row] of SUBAGENT_REVIEWERS.entries()) {
      if (index) modes.append(document.createTextNode(' '));
      modes.append(el(document, 'strong', '', row.label + '：'), document.createTextNode(row.detail));
    }
    panel.append(modes, el(document, 'p', 'fine', '仅本机可管理。'));
    const form = el(document, 'form', 'dsh-default-fields');
    const field = el(document, 'label', 'field', '审批方式');
    const select = el(document, 'select');
    select.setAttribute('aria-describedby', 'dsh-reviewer-rules');
    for (const row of SUBAGENT_REVIEWERS) { const option = el(document, 'option', '', row.label); option.value = row.id; select.append(option); }
    select.value = reviewer.value.mode;
    field.append(select); form.append(field);
    // 指定模型 reuses this page's real DSH model catalog; a model outside it is typed in.
    const savedKey = reviewer.value.mode === 'selected-model' ? modelKey(reviewer.value) : '';
    const modelField = el(document, 'label', 'field', '指定模型');
    const catalog = el(document, 'select');
    const known = new Map();
    function populateCatalog(selectedKey) {
      const selected = known.get(selectedKey);
      known.clear();
      for (const row of status?.modelDefaults?.models || []) known.set(modelKey(row), row);
      if (savedKey && !known.has(savedKey)) known.set(savedKey, { ...reviewer.value, name: `${reviewer.value.model} · ${reviewer.value.provider}（已保存）` });
      if (selected && !known.has(selectedKey)) known.set(selectedKey, selected);
      const groups = new Map(), labelCounts = new Map();
      for (const [key, choice] of known) {
        let group = groups.get(choice.provider);
        if (!group) { const label = choice.providerName || choice.provider; group = { label, entries: [] }; groups.set(choice.provider, group); labelCounts.set(label, (labelCounts.get(label) || 0) + 1); }
        group.entries.push([key, choice]);
      }
      const customOption = el(document, 'option', '', '自定义（手动填写）'); customOption.value = '';
      catalog.replaceChildren(customOption);
      for (const [provider, { label, entries }] of groups) {
        const group = el(document, 'optgroup');
        group.label = labelCounts.get(label) > 1 ? `${label}（${provider}）` : label;
        for (const [key, choice] of entries) { const option = el(document, 'option', '', choice.name); option.value = key; option.title = `${choice.model} · ${provider}`; group.append(option); }
        catalog.append(group);
      }
      catalog.value = selectedKey;
    }
    populateCatalog(savedKey);
    modelField.append(catalog);
    const customField = el(document, 'div', 'dsh-reviewer-custom');
    const providerField = el(document, 'label', 'field', '提供商 ID');
    const providerInput = el(document, 'input'); providerInput.autocomplete = 'off'; providerInput.spellcheck = false;
    providerField.append(providerInput);
    const modelIdField = el(document, 'label', 'field', '模型 ID');
    const modelIdInput = el(document, 'input'); modelIdInput.autocomplete = 'off'; modelIdInput.spellcheck = false;
    modelIdField.append(modelIdInput);
    customField.append(providerField, modelIdField);
    const hint = el(document, 'p', 'fine'); hint.setAttribute('role', 'status'); hint.hidden = true;
    form.append(modelField, customField, hint);
    const row = el(document, 'div', 'actions');
    const submit = el(document, 'button', 'btn primary', '保存审批方式'); submit.type = 'submit';
    row.append(submit); form.append(row);
    const feedback = el(document, 'p', reviewer.feedbackError ? 'inline-error' : 'fine', reviewer.feedback);
    feedback.setAttribute('role', 'status');
    feedback.hidden = !reviewer.feedback;
    panel.append(form, feedback);
    function currentValue() {
      const mode = select.value;
      if (mode !== 'selected-model') return { mode };
      if (catalog.value) { const choice = known.get(catalog.value); return choice ? { mode, provider: choice.provider, model: choice.model } : null; }
      const provider = providerInput.value.trim(), model = modelIdInput.value.trim();
      if (!/^[\w][\w.-]{0,99}$/.test(provider) || !/^[\w][\w.+:/-]{0,254}$/.test(model) || model.includes('://')) return null;
      return { mode, provider, model };
    }
    function update() {
      const value = currentValue();
      const same = !!value && JSON.stringify(value) === JSON.stringify(reviewer.value);
      submit.disabled = busy || savingReviewer || !value || same;
      select.disabled = busy || savingReviewer;
      catalog.disabled = busy || savingReviewer;
      providerInput.disabled = modelIdInput.disabled = busy || savingReviewer;
      modelField.hidden = select.value !== 'selected-model';
      customField.hidden = select.value !== 'selected-model' || catalog.value !== '';
      const invalid = select.value === 'selected-model' && !value ? '请选择模型，或填写有效的提供商 ID 和模型 ID。' : '';
      if (hint.textContent !== invalid) hint.textContent = invalid;
      hint.hidden = !invalid;
    }
    select.addEventListener('change', update);
    catalog.addEventListener('change', update);
    providerInput.addEventListener('input', update);
    modelIdInput.addEventListener('input', update);
    form.addEventListener('submit', event => { event.preventDefault(); const value = currentValue(); if (value && JSON.stringify(value) !== JSON.stringify(reviewer.value)) void saveReviewer(value); });
    reviewerControls = { update, refreshCatalog() { populateCatalog(catalog.value); update(); } };
    update();
    return panel;
  }
  function renderReviewer() {
    reviewerControls = null;
    const current = root.querySelector('.dsh-default-reviewer');
    if (current) current.replaceWith(reviewerSettings()); else render();
  }
  function connectionCard() {
    const connection=el(document,'section','settings-card dsh-connection-card');
    connection.append(header());
    if(context==='wsl'||status?.selectionRequired||mode)connection.append(modePicker());
    if(mode==='windows'&&(context==='wsl'||status?.mode==='windows'))connection.append(el(document,'p','runtime-blocked','WSL 调用 Windows DSH 仅支持 Windows 盘项目（例如 /mnt/c/...）。Linux /home 等原生目录不可用；请改用 WSL 原生 DSH，或选择 Windows 盘项目。'));
    if (!status) {
      if(busy || !message.error) {
        const note=el(document,'p',busy?'empty-line loading-label':'empty-line',busy?'正在读取连接状态…':'尚未检查');
        note.setAttribute('role','status');connection.append(note);
      }
      appendMessage(connection);return connection;
    }
    if(status.selectionRequired){connection.append(el(document,'p','fine',describeConnection(status).detail));appendDefaultNote(connection);appendMessage(connection);return connection;}
    const view = describeConnection(status, result);
    const checked=testResult&&describeConnectionTest(testResult);
    const box = el(document, 'div', 'dshcfg-activation'); box.dataset.tone = checked?({passed:'ok',failed:'fail',inconclusive:'warn'}[testResult.outcome]):view.tone; box.setAttribute('role', 'status');
    const label = busy ? '正在读取连接状态…' : testing ? '正在测试 DSH 连接…' : checked?.title || view.label;
    const line = el(document, 'div', 'dshcfg-activation-line');
    line.append(el(document,'span',busy||testing?'loading-label':'agent-state',label));
    const meta=el(document,'div','dsh-status-meta fine');
    const source={external:'外部桥',bundled:'码舱随包桥'}[status.registration?.state];
    if(source)meta.append(el(document,'span','',source));
    if(status.runtime?.tools)meta.append(el(document,'span','',status.runtime.tools.count+' 项工具'));
    const time=testResult?.checkedAt??status.checkedAt;
    const stamp = Number.isFinite(time) && Math.abs(time)<=8.64e15 ? new Date(time) : null;
    if(stamp){const checkedAt=el(document,'time','fine',busy?'正在复查…':`检查于 ${stamp.toLocaleTimeString()}`);checkedAt.dateTime=stamp.toISOString();checkedAt.title=stamp.toLocaleString();meta.append(checkedAt);}
    box.append(line);
    if(meta.childElementCount)box.append(meta);
    if(checked?.detail||view.detail)box.append(el(document,'p','',checked?.detail||view.detail));
    if(view.next && (!checked || status.runtime?.state==='connected' && view.tone==='warn'))box.append(el(document,'p','dshconn-next',view.next));
    appendDefaultNote(box);
    const details=el(document,'details','dshconn-details');
    details.open=factsOpen;
    details.addEventListener('toggle',()=>{if(details.isConnected)factsOpen=details.open;});
    details.append(el(document,'summary','','连接详情'),facts());
    box.append(details);
    connection.append(box);
    for(const limitation of status.limitations||[])connection.append(el(document,'p','runtime-blocked',String(limitation)));
    if (view.action) connection.append(actions(view));
    appendMessage(connection);
    return connection;
  }
  function formatKb(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  async function runBridgeAction(action, payload = {}, busyLabel = '正在处理 DSH 桥…') {
    if (bridgeBusy || busy || connecting) return;
    bridgeBusy = true;
    bridgeFeedback = { text: busyLabel, error: false };
    renderBridgeCard();
    try {
      const next = await api('/api/dsh/bridge/' + action, payload);
      if (status) status.bridge = next;
      if (action === 'check') {
        bridgeFeedback = next.latest?.available
          ? { text: `发现新版 DSH 桥 ${next.latest.version}（${formatKb(next.latest.downloadBytes)}）。`, error: false }
          : next.latest && !next.latest.compatible
            ? { text: next.latest.incompatibilityReason || '新版 DSH 桥要求更新码舱主程序。', error: true }
            : { text: `当前 DSH 桥 ${next.active?.version || ''} 已是最新。`, error: false };
      } else if (action === 'rollback') {
        bridgeFeedback = {
          text: `已回退到内置基线桥（${next.active?.version || ''}）。${next.registrationSync?.synced ? '已同步更新 Codex MCP 注册。' : ''}`,
          error: false,
        };
        onChange();
        void checkConnection(true);
      } else {
        bridgeFeedback = {
          text: `已切换到独立 DSH 桥 ${next.active?.version || ''}。${next.registrationSync?.synced ? '已同步更新 Codex MCP 注册并排队刷新。' : '新会话将立即使用该版本。'}`,
          error: false,
        };
        onChange();
        void checkConnection(true);
      }
    } catch (error) {
      bridgeFeedback = { text: error?.message || 'DSH 桥操作失败。', error: true };
    } finally {
      bridgeBusy = false;
      renderBridgeCard();
    }
  }
  function bridgeUpdateCard() {
    const info = status?.bridge;
    if (!info) return null;
    const panel = el(document, 'section', 'settings-card dsh-bridge-updates');
    const heading = el(document, 'h2', 'section-title card-title');
    heading.append(icon(document, 'download'), document.createTextNode('DSH 桥接组件（独立更新）'));
    panel.append(heading);
    panel.append(el(document, 'p', 'fine', 'DSH 桥可独立于码舱主程序更新，以便第一时间适配新版 DeepSeek Harness；异常时会自动或手动回退到内置基线。'));
    const list = el(document, 'dl', 'kv dshcfg-effective');
    const addRow = (k, v) => list.append(el(document, 'dt', '', k), el(document, 'dd', '', v));
    const sourceLabel = info.active?.source === 'standalone'
      ? `独立组件更新（基线 ${info.baseline?.version || '未知'}）`
      : '内置基线';
    addRow('当前桥版本', `${info.active?.version || '未知'} · ${sourceLabel}`);
    if (info.active?.dshRuntime) addRow('适配的 DSH 版本', info.active.dshRuntime);
    addRow('契约版本', `v${info.active?.contractVersion ?? info.supportedContractVersion ?? 1}`);
    if (info.repo) {
      const dd = el(document, 'dd');
      const link = el(document, 'a', '', info.repo);
      link.href = info.releasesUrl || `https://github.com/${info.repo}/releases`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      dd.append(link);
      list.append(el(document, 'dt', '', '独立更新源'), dd);
    }
    panel.append(list);
    if (info.fallbackReason) {
      panel.append(el(document, 'p', 'inline-error', `独立桥校验异常，已自动回退到内置基线：${info.fallbackReason}`));
    }
    if (info.latest?.available) {
      panel.append(el(document, 'p', 'fine', `可更新到 ${info.latest.version}（${formatKb(info.latest.downloadBytes)}）${info.latest.dshRuntime ? ' · 适配 DSH ' + info.latest.dshRuntime : ''}`));
    } else if (info.latest && !info.latest.compatible) {
      panel.append(el(document, 'p', 'inline-error', info.latest.incompatibilityReason || `最新桥 ${info.latest.version} 与当前码舱不兼容。`));
    }
    const bar = el(document, 'div', 'actions');
    const checkBtn = el(document, 'button', 'btn small', bridgeBusy ? '处理中…' : '检查桥更新');
    checkBtn.type = 'button';
    checkBtn.disabled = bridgeBusy || busy || connecting;
    checkBtn.addEventListener('click', () => { void runBridgeAction('check', {}, '正在检查独立 DSH 桥更新…'); });
    bar.append(checkBtn);
    if (info.latest?.available) {
      const installBtn = el(document, 'button', 'btn primary small', `安装 ${info.latest.version}`);
      installBtn.type = 'button';
      installBtn.disabled = bridgeBusy || busy || connecting;
      installBtn.addEventListener('click', () => { void runBridgeAction('install', { version: info.latest.version }, `正在下载并校验 ${info.latest.version}…`); });
      bar.append(installBtn);
    }
    const fileInput = el(document, 'input');
    fileInput.type = 'file';
    fileInput.accept = '.tar.gz,.tgz,application/gzip';
    fileInput.hidden = true;
    const importBtn = el(document, 'button', 'btn ghost small', '导入本地桥包');
    importBtn.type = 'button';
    importBtn.disabled = bridgeBusy || busy || connecting;
    importBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        await runBridgeAction('installLocal', { archiveBase64: btoa(binary) }, `正在校验并安装 ${file.name}…`);
      } catch (err) {
        bridgeFeedback = { text: err?.message || '读取本地桥包失败。', error: true };
        renderBridgeCard();
      }
    });
    bar.append(importBtn);
    if (info.canRollback) {
      const rollbackBtn = el(document, 'button', 'btn ghost small', '回退到内置基线');
      rollbackBtn.type = 'button';
      rollbackBtn.disabled = bridgeBusy || busy || connecting;
      rollbackBtn.addEventListener('click', () => { void runBridgeAction('rollback', {}, '正在回退到内置基线桥…'); });
      bar.append(rollbackBtn);
    }
    panel.append(bar, fileInput);
    if (bridgeFeedback.text) {
      const msg = el(document, 'p', bridgeFeedback.error ? 'inline-error' : 'fine', bridgeFeedback.text);
      msg.setAttribute('role', 'status');
      panel.append(msg);
    }
    return panel;
  }
  function renderBridgeCard() {
    const existing = root.querySelector('.dsh-bridge-updates');
    const next = bridgeUpdateCard();
    if (existing && next) existing.replaceWith(next);
    else if (next) root.append(next);
    else if (existing) existing.remove();
  }
  function render() {
    root.replaceChildren(connectionCard());
    if (status?.modelDefaults || status?.modelStatusAvailable) root.append(modelSettings());
    // No environment is chosen yet, so there is nothing this setting could apply to.
    if (!status?.selectionRequired && (status || permission.loading || permission.available || reviewer.loading || reviewer.attempted)) { root.append(permissionSettings()); root.append(reviewerSettings()); }
    const bridgeCard = bridgeUpdateCard();
    if (bridgeCard) root.append(bridgeCard);
  }
  function renderConnection() { root.firstElementChild.replaceWith(connectionCard()); }
  function appendMessage(connection) { if (!message.text) return; const p = el(document, 'p', message.error ? 'inline-error' : 'fine', message.text); p.setAttribute('role', 'status'); connection.append(p); }
  // Only a blocked default connection produces an element, so a connected or normally starting
  // bridge never reserves space.
  function appendDefaultNote(parent) { const note = describeDefaultConnection(status); if (note) parent.append(el(document, 'p', 'dshconn-default-note', note)); }
  render();
  return {
    activate() {
      const target = runtimeTarget();
      if (active && context === target) return;
      active = true;
      message = {text:'',error:false};
      if (context !== target) { context=target; mode=null; status=null; result=null; pathDraft=''; }
      return checkConnection();
    },
    refreshModels,
    // Leaving the page stops follow-ups; an in-flight connect still finishes server-side and is re-read on return.
    deactivate() { active = false; testing=false; testResult=null; generation++; catalogGeneration++; catalogRefreshPending = false; permissionGeneration++; permissionControls = null; reviewerGeneration++; reviewerControls = null; busy = connecting; },
    snapshot: () => ({ status, result, busy, connecting }),
  };
}
