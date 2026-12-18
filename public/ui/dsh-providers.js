// DSH 供应商分页（设置 → 供应商 → DSH），与 Codex 供应商管理 1:1 对齐：
// 支持编辑供应商 API 密钥（私密保存于本机 provider.json，不写入 cordis.patch.yml）、
// 自动获取模型与 models.dev 能力识别、完整编辑单模型元数据、测试连接、查询余额、切换默认供应商与备份导入导出。
// 后端契约：POST /api/dsh/providers/{list,save,remove,models,test,balance,activate,export,import}
import { formatBalance } from '../account-quota.js';
import { icon, refreshButton } from '../icons.js';
import { confirmApp } from '../app-confirm-dialog.js';
import { el, pathNodes } from './format.js';

const ENDPOINT = '/api/dsh/providers/';
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const ENV_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,199}$/;
const MODEL_ID_MAX = 256;
const MENU_LIMIT = 500;
const AVATAR_HUES = [209, 165, 263, 25, 344, 188, 229, 102];
const PROVIDER_KEYS = new Set(['id', 'displayName', 'api', 'baseURL', 'apiKeyEnv', 'models', 'hasApiKey', 'apiKeySource']);
const capabilityKeys = ['input', 'reasoningEfforts', 'contextWindow', 'maxTokens'];
const MODEL_KEYS = new Set(['id', 'name', ...capabilityKeys]);
const EFFORT_LEVELS = [
  ['off', '关闭'],
  ['minimal', '最少'],
  ['low', '低'],
  ['medium', '中'],
  ['high', '高'],
  ['xhigh', '极高'],
  ['max', 'Max'],
];
const ORIGIN_LABELS = { upstream: 'API 声明', 'models.dev': 'models.dev 匹配', saved: '已保存配置' };
const own = (obj, key) => Object.hasOwn(obj || {}, key);
const unique = list => [...new Set(list)];
const splitIds = text => unique(String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean));
const str = (value, fallback = '') => (typeof value === 'string' ? value : fallback);
const modelCapabilities = row => Object.fromEntries(capabilityKeys.filter(key => own(row, key)).map(key => [key, row[key]]));

function slugProviderId(name, baseURL) {
  let seed = str(name).trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|[-_.]+$/g, '');
  if (!seed && baseURL) {
    try {
      const host = new URL(baseURL).hostname.replace(/^api\./, '').replace(/\.[a-z]{2,}$/i, '');
      seed = host.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|[-_.]+$/g, '');
    } catch {}
  }
  return (seed || '').slice(0, 60);
}

/** Server payload → the shape this page renders. Never carries raw secret values. */
export function normalizeSnapshot(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const targets = (Array.isArray(data.targets) ? data.targets : []).map((row, index) => {
    const target = row && typeof row === 'object' ? row : {};
    return {
      id: str(target.id, 'target-' + index),
      label: str(target.label, str(target.id, '未命名配置')),
      path: str(target.path),
      kind: str(target.kind),
      writable: target.writable !== false,
      active: target.active === true,
      note: str(target.reason ?? target.note ?? target.error?.message),
    };
  });
  const rows = Array.isArray(data.providers)
    ? data.providers
    : data.providers && typeof data.providers === 'object'
      ? Object.entries(data.providers).map(([id, row]) => ({ id, ...(row && typeof row === 'object' ? row : {}) }))
      : [];
  const providers = rows.map(row => {
    const provider = row && typeof row === 'object' ? row : {};
    const models = (Array.isArray(provider.models) ? provider.models : []).map(model => ({
      id: str(model?.id),
      name: str(model?.name),
      ...modelCapabilities(model),
    })).filter(model => model.id);
    const extra = new Set(Object.keys(provider).filter(key => !PROVIDER_KEYS.has(key)));
    for (const model of Array.isArray(provider.models) ? provider.models : []) {
      for (const key of Object.keys(model && typeof model === 'object' ? model : {})) if (!MODEL_KEYS.has(key)) extra.add('models.' + key);
    }
    return {
      id: str(provider.id),
      displayName: str(provider.displayName),
      api: str(provider.api),
      baseURL: str(provider.baseURL),
      apiKeyEnv: str(provider.apiKeyEnv),
      hasApiKey: provider.hasApiKey === true,
      apiKeySource: ['saved', 'env'].includes(provider.apiKeySource) ? provider.apiKeySource : null,
      models,
      extra: [...extra].sort(),
    };
  }).filter(provider => provider.id);
  const supportedApis = (Array.isArray(data.supportedApis) ? data.supportedApis : []).map(row => {
    if (typeof row === 'string') return { id: row, label: row };
    return { id: str(row?.id), label: str(row?.label, str(row?.id)) };
  }).filter(row => row.id);
  return {
    available: data.available !== false,
    revision: str(data.revision),
    supportedApis,
    targets,
    providers,
    activeTargetId: typeof data.activeTargetId === 'string' ? data.activeTargetId : null,
    selectedTargetId: typeof data.selectedTargetId === 'string' ? data.selectedTargetId : null,
    activeProviderId: typeof data.activeProviderId === 'string' ? data.activeProviderId : null,
    activeModelId: typeof data.activeModelId === 'string' ? data.activeModelId : null,
    bridgeFollowsDesktop: data.bridgeFollowsDesktop === true,
    error: str(data.error?.message ?? data.error),
  };
}

/**
 * Draft → save body. Every rejection names the field so the editor can move focus there.
 */
export function draftBody(draft, { targetId, revision, existing = false } = {}) {
  const id = str(draft?.id).trim();
  if (!ID_PATTERN.test(id)) return { error: '供应商 ID 须以字母或数字开头，只含字母、数字、点、下划线和连字符，最长 100 个字符。', field: 'id' };
  const apiKeyEnv = str(draft?.apiKeyEnv).trim();
  if (apiKeyEnv && !ENV_PATTERN.test(apiKeyEnv)) return { error: '环境变量名栏只接受环境变量名（如 DEEPSEEK_API_KEY）；请把实际密钥填在「API 密钥」栏。', field: 'apiKeyEnv' };
  const apiKey = str(draft?.apiKey).trim();
  if (apiKey && (apiKey.length > 4096 || /[\x00-\x1f\x7f]/.test(apiKey))) return { error: 'API 密钥过长或包含非法字符。', field: 'apiKey' };
  const clearApiKey = draft?.clearApiKey === true && !apiKey;
  const displayName = str(draft?.displayName).trim();
  if (displayName.length > 160) return { error: '显示名称最长 160 个字符。', field: 'displayName' };
  const api = str(draft?.api).trim();
  if (!api && !existing) return { error: '请选择协议。', field: 'api' };
  const baseURL = str(draft?.baseURL).trim();
  if (!baseURL && !existing) return { error: '请填写 API 基础地址。', field: 'baseURL' };
  if (baseURL) {
    let url;
    try { url = new URL(baseURL); } catch { return { error: 'API 基础地址须为完整的 http(s) 地址。', field: 'baseURL' }; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return { error: 'API 基础地址不能包含账号密码、查询参数或片段。', field: 'baseURL' };
    }
  }
  const models = [];
  const seenIds = new Set();
  for (const [index, row] of (Array.isArray(draft?.models) ? draft.models : []).entries()) {
    const modelId = str(row?.id).trim();
    if (!modelId) return { error: `第 ${index + 1} 个模型缺少模型 ID。`, field: 'models', index };
    if (modelId.length > MODEL_ID_MAX) return { error: `第 ${index + 1} 个模型的 ID 超过 ${MODEL_ID_MAX} 个字符。`, field: 'models', index };
    if (seenIds.has(modelId)) continue;
    seenIds.add(modelId);
    const name = str(row?.name).trim();
    const caps = {};
    if (own(row, 'input')) caps.input = row.input;
    if (own(row, 'reasoningEfforts')) {
      if (row.reasoningEfforts && typeof row.reasoningEfforts === 'object' && !Object.keys(row.reasoningEfforts).some(key => key !== 'off')) {
        return { error: `请为 ${modelId} 选择至少一个思考档位，或选择不支持思考。`, field: 'models', index, modelId };
      }
      caps.reasoningEfforts = row.reasoningEfforts;
    }
    for (const numKey of ['contextWindow', 'maxTokens']) {
      if (own(row, numKey)) {
        const val = row[numKey];
        if (val === null || val === '') caps[numKey] = null;
        else {
          const digits = String(val).replace(/[,，\s]/g, '');
          const n = Number(digits);
          if (!/^\d+$/.test(digits) || !Number.isSafeInteger(n) || n <= 0) {
            return { error: `${modelId} 的${numKey === 'contextWindow' ? '上下文窗口' : '最大输出 Token'}须为正整数。`, field: 'models', index, modelId, capKey: numKey };
          }
          caps[numKey] = n;
        }
      }
    }
    models.push({ id: modelId, ...(name ? { name } : {}), ...caps });
  }
  if (models.length > MENU_LIMIT) return { error: `菜单最多支持 ${MENU_LIMIT} 个模型，请缩短清单后保存。`, field: 'models' };
  if (!models.length && !existing) return { error: '请获取模型或至少添加一个模型。', field: 'models' };
  if (!targetId) return { error: '没有可写入的配置，请重新读取。' };
  if (!revision) return { error: '缺少配置版本，请重新读取后再保存。' };
  return {
    body: {
      targetId,
      expectedRevision: revision,
      id,
      displayName,
      api,
      baseURL,
      apiKeyEnv,
      ...(apiKey ? { apiKey } : {}),
      ...(clearApiKey ? { clearApiKey: true } : {}),
      models,
    },
  };
}

function avatar(doc, seed) {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
  const mark = el(doc, 'span', 'provider-mark');
  mark.setAttribute('aria-hidden', 'true');
  mark.style.setProperty('--avatar-hue', String(AVATAR_HUES[hash % AVATAR_HUES.length]));
  const initial = seed.normalize('NFC').match(/[\p{L}\p{N}]\p{M}*/u)?.[0];
  if (initial) mark.textContent = initial.toUpperCase();
  else mark.append(icon(doc, 'terminal', { size: 16 }));
  return mark;
}

function badge(doc, text, tone) {
  const node = el(doc, 'span', 'agent-state', text);
  if (tone) node.dataset.tone = tone;
  return node;
}

function createListbox(doc, { id, label, onPick, onOpenChange = () => {} }) {
  const win = doc.defaultView;
  const root = el(doc, 'div', 'dshp-picker');
  const labelNode = el(doc, 'span', 'dshp-picker-label', label);
  labelNode.id = id + '-label';
  const button = el(doc, 'button', 'dshp-picker-btn');
  button.type = 'button';
  button.id = id;
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  const valueNode = el(doc, 'span', 'dshp-picker-value');
  valueNode.id = id + '-value';
  const badges = el(doc, 'span', 'dshp-picker-badges');
  badges.id = id + '-badges';
  const chevron = icon(doc, 'down', { size: 14 });
  chevron.classList.add('dshp-picker-chevron');
  button.append(valueNode, badges, chevron);
  root.append(labelNode, button);
  button.setAttribute('aria-labelledby', labelNode.id + ' ' + valueNode.id + ' ' + badges.id);

  let options = [], value = null, list = null, rows = [], activeIndex = -1, prefix = '', typedAt = 0, suppressUntil = 0;

  const optionNode = (option, index) => {
    const node = el(doc, 'div', 'dshp-picker-option');
    node.id = id + '-option-' + index;
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', String(option.id === value));
    if (option.disabled) node.setAttribute('aria-disabled', 'true');
    const main = el(doc, 'div', 'dshp-picker-option-main');
    main.append(el(doc, 'span', 'dshp-picker-option-label', option.label));
    for (const row of option.badges || []) main.append(badge(doc, row.text, row.tone));
    node.append(main);
    if (option.id === value) node.append(icon(doc, 'check', { size: 14 }));
    if (option.description) node.append(el(doc, 'div', 'dshp-picker-option-desc mono', option.description));
    return node;
  };
  function highlight(index, scroll = true) {
    const next = rows[index];
    if (!next || next.disabled) return;
    rows[activeIndex]?.node.removeAttribute('data-active');
    activeIndex = index;
    next.node.setAttribute('data-active', '');
    button.setAttribute('aria-activedescendant', next.node.id);
    if (scroll) next.node.scrollIntoView({ block: 'nearest' });
  }
  function place() {
    if (!list) return;
    const rect = button.getBoundingClientRect();
    const viewport = win?.visualViewport;
    const x = viewport?.offsetLeft || 0, y = viewport?.offsetTop || 0;
    const width = viewport?.width || doc.documentElement.clientWidth || 1024;
    const height = viewport?.height || doc.documentElement.clientHeight || 768;
    const margin = 6;
    if (rect.bottom <= y || rect.top >= y + height) { close(); return; }
    const listWidth = list.offsetWidth || rect.width;
    list.style.setProperty('--dshp-anchor-width', rect.width + 'px');
    list.style.setProperty('--dshp-viewport-width', (width - margin * 2) + 'px');
    const below = y + height - rect.bottom - margin, above = rect.top - y - margin;
    const up = below < Math.min(list.scrollHeight || 0, 240) && above > below;
    list.style.maxHeight = Math.max(0, Math.min(height * 0.48, 360, up ? above : below)) + 'px';
    list.style.left = Math.max(x + margin, Math.min(rect.left, x + width - listWidth - margin)) + 'px';
    list.style.top = (up ? rect.top - (list.offsetHeight || 0) - 3 : rect.bottom + 3) + 'px';
  }
  function draw() {
    if (!list) return;
    const nodes = options.map((option, index) => {
      const node = optionNode(option, index);
      node.addEventListener('mousedown', event => event.preventDefault());
      node.addEventListener('click', () => { if (!option.disabled) commit(index); });
      node.addEventListener('pointermove', event => {
        if (event.pointerType !== 'mouse' || option.disabled || index === activeIndex) return;
        list.removeAttribute('data-keyboard');
        highlight(index, false);
      });
      return node;
    });
    list.replaceChildren(...nodes);
    rows = options.map((option, index) => ({ index, node: nodes[index], disabled: !!option.disabled }));
    place();
    const selected = rows.findIndex(row => options[row.index].id === value && !row.disabled);
    const fallback = rows.findIndex(row => !row.disabled);
    activeIndex = -1;
    button.removeAttribute('aria-activedescendant');
    if (selected >= 0) highlight(selected, false);
    else if (fallback >= 0) highlight(fallback, false);
  }
  function close() {
    if (!list) return;
    list.remove();
    list = null; rows = []; activeIndex = -1; prefix = '';
    button.setAttribute('aria-expanded', 'false');
    button.removeAttribute('aria-activedescendant');
    button.removeAttribute('aria-controls');
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('keydown', onDocumentKey, true);
    doc.removeEventListener('scroll', place, true);
    win?.removeEventListener?.('resize', place);
    win?.visualViewport?.removeEventListener?.('resize', place);
    win?.visualViewport?.removeEventListener?.('scroll', place);
    onOpenChange(null);
  }
  function open(keyboard = false) {
    if (list || button.disabled) return;
    list = el(doc, 'div', 'dshp-picker-list');
    list.id = id + '-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-labelledby', labelNode.id);
    if (keyboard) list.setAttribute('data-keyboard', '');
    list.addEventListener('mousedown', event => event.preventDefault());
    (button.closest('dialog[open]') || doc.body).append(list);
    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-controls', list.id);
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onDocumentKey, true);
    doc.addEventListener('scroll', place, true);
    win?.addEventListener?.('resize', place);
    win?.visualViewport?.addEventListener?.('resize', place);
    win?.visualViewport?.addEventListener?.('scroll', place);
    draw();
    onOpenChange(api);
  }
  function commit(index) {
    const option = options[index];
    close();
    if (!option || option.disabled || option.id === value) return;
    onPick(option.id);
  }
  function move(step) {
    const enabled = rows.filter(row => !row.disabled);
    if (!enabled.length) return;
    const position = enabled.findIndex(row => row.index === activeIndex);
    const next = { Home: 0, End: enabled.length - 1, ArrowDown: position + 1, ArrowUp: position - 1, PageDown: position + 6, PageUp: position - 6 }[step];
    highlight(enabled[Math.max(0, Math.min(enabled.length - 1, next))].index);
  }
  function onPointerDown(event) {
    if (event.button !== 0) return;
    if (list.contains(event.target) || button.contains(event.target)) return;
    close();
  }
  function onDocumentKey(event) {
    if (!list) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'Tab') close();
  }
  function onButtonKey(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!list) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' ', 'F4'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        suppressUntil = Date.now() + 250;
        open(true);
      }
      return;
    }
    list.setAttribute('data-keyboard', '');
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault(); event.stopPropagation();
      suppressUntil = Date.now() + 250;
      if (activeIndex >= 0) commit(activeIndex);
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); move(event.key); return; }
    if (event.key.length === 1) {
      event.preventDefault();
      const now = Date.now();
      prefix = (now - typedAt < 700 ? prefix : '') + event.key.toLocaleLowerCase();
      typedAt = now;
      const enabled = rows.filter(row => !row.disabled);
      const position = enabled.findIndex(row => row.index === activeIndex);
      const match = enabled.slice(position + 1).concat(enabled.slice(0, position + 1)).find(row => options[row.index].label.toLocaleLowerCase().startsWith(prefix));
      if (match) highlight(match.index);
    }
  }
  button.addEventListener('click', () => {
    if (Date.now() < suppressUntil) return;
    if (list) close(); else open(false);
  });
  button.addEventListener('keydown', onButtonKey);

  const api = {
    root,
    button,
    close,
    isOpen: () => !!list,
    setOptions(next, nextValue) {
      options = next; value = nextValue ?? null;
      const current = options.find(option => option.id === value);
      valueNode.textContent = current ? current.label : options.length ? '请选择' : '没有可用项';
      badges.replaceChildren(...(current?.badges || []).map(row => badge(doc, row.text, row.tone)));
      button.disabled = !options.length;
      if (list) draw();
    },
    setDisabled(disabled) {
      button.disabled = disabled || !options.length;
      if (disabled) close();
    },
    setValue(nextValue) { value = nextValue ?? null; },
  };
  return api;
}

export function mountDshProviders(root, { api, paired = false, confirm = confirmApp, onChange = () => {} } = {}) {
  const doc = root.ownerDocument;
  const idle = { activate() {}, deactivate() {}, refresh() {}, state: () => ({}) };
  const codexPanel = root.querySelector('#providers-local');
  if (paired || !codexPanel || typeof api !== 'function') return idle;

  let active = false, tab = 'codex', snapshot = null, loading = false, busy = false, epoch = 0;
  let message = { text: '', error: false };
  let openPicker = null, editing = null, draft = null;

  // ---------- 分页 ----------
  const tabs = el(doc, 'div', 'dshp-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '供应商分页');
  const dshPanel = el(doc, 'section', 'dshp');
  dshPanel.id = 'providers-dsh';
  dshPanel.hidden = true;
  const makeTab = (key, label, panel) => {
    const button = el(doc, 'button', '', label);
    button.type = 'button';
    button.id = 'providers-tab-' + key;
    button.dataset.dshpFocus = 'tab:' + key;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', panel.id);
    return button;
  };
  const codexTab = makeTab('codex', 'Codex', codexPanel);
  const dshTab = makeTab('dsh', 'DSH', dshPanel);
  codexPanel.setAttribute('role', 'tabpanel');
  codexPanel.setAttribute('aria-labelledby', codexTab.id);
  dshPanel.setAttribute('role', 'tabpanel');
  dshPanel.setAttribute('aria-labelledby', dshTab.id);
  tabs.append(codexTab, dshTab);
  root.insertBefore(tabs, codexPanel);
  root.append(dshPanel);

  function selectTab(next, focus = false) {
    tab = next;
    const isDsh = next === 'dsh';
    codexPanel.hidden = isDsh;
    dshPanel.hidden = !isDsh;
    for (const [button, key] of [[codexTab, 'codex'], [dshTab, 'dsh']]) {
      button.setAttribute('aria-selected', String(key === next));
      button.setAttribute('tabindex', key === next ? '0' : '-1');
    }
    if (focus) (isDsh ? dshTab : codexTab).focus();
    if (!isDsh) openPicker?.close();
    else if (active && !snapshot && !loading) void load();
  }
  for (const [button, key] of [[codexTab, 'codex'], [dshTab, 'dsh']]) {
    button.addEventListener('click', () => selectTab(key));
    button.addEventListener('keydown', onTabKey);
  }
  function onTabKey(event) {
    const order = [codexTab, dshTab];
    const index = order.indexOf(event.currentTarget || event.target);
    const step = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: order.length - 1 }[event.key];
    if (index < 0 || step === undefined) return;
    event.preventDefault();
    selectTab(order[(step + order.length) % order.length] === dshTab ? 'dsh' : 'codex', true);
  }

  // ---------- 1:1 测试连接弹窗 ----------
  const testDialog = el(doc, 'dialog', 'provider-dialog dshp-test-dialog');
  testDialog.setAttribute('aria-labelledby', 'dshp-test-title');
  const testHead = el(doc, 'div', 'provider-dialog-head');
  const testTitle = el(doc, 'h2', '', '测试 DSH 连接');
  testTitle.id = 'dshp-test-title';
  const testClose = el(doc, 'button', 'btn ghost icon-only');
  testClose.type = 'button';
  testClose.setAttribute('aria-label', '关闭测试');
  testClose.append(icon(doc, 'close', { size: 16 }));
  testHead.append(testTitle, testClose);
  const testForm = el(doc, 'form');
  const testTargetLine = el(doc, 'p', 'fine');
  const testModeLabel = el(doc, 'label', 'provider-field');
  const makeOption = (text, value) => { const o = doc.createElement('option'); o.value = value; o.textContent = text; return o; };
  const testMode = el(doc, 'select');
  testMode.append(makeOption('读取模型列表', 'models'), makeOption('发送一条模型请求', 'response'));
  testModeLabel.append(el(doc, 'span', '', '测试方式'), testMode);
  const testModelWrap = el(doc, 'div', 'provider-field');
  testModelWrap.hidden = true;
  const testModelLabel = el(doc, 'label', '', '测试模型');
  const testModelSelect = el(doc, 'select');
  const testModelManual = el(doc, 'input');
  testModelManual.type = 'text';
  testModelManual.placeholder = '输入模型 ID';
  testModelManual.autocomplete = 'off';
  testModelManual.spellcheck = false;
  testModelManual.hidden = true;
  const testModelHint = el(doc, 'small', 'fine', '将发送一条简短消息，按供应商规则计费。');
  testModelWrap.append(testModelLabel, testModelSelect, testModelManual, testModelHint);
  const testResult = el(doc, 'p', 'provider-feedback');
  testResult.setAttribute('role', 'status');
  const testActions = el(doc, 'div', 'provider-dialog-actions');
  const testRun = el(doc, 'button', 'btn primary', '开始测试');
  testRun.type = 'submit';
  testActions.append(testRun);
  testForm.append(testTargetLine, testModeLabel, testModelWrap, testResult, testActions);
  testDialog.append(testHead, testForm);

  let testTarget = null, testGen = 0;
  function syncTestOptions() {
    const inference = testMode.value === 'response';
    testModelWrap.hidden = !inference;
    testModelManual.hidden = !inference || Boolean(testModelSelect.value);
    testModelManual.required = !testModelManual.hidden;
    testModelManual.disabled = testModelManual.hidden || testRun.disabled;
  }
  function setTestModels(keepSelection = false) {
    const ids = unique([...(testTarget?.menu || []), ...(testTarget?.listed || [])]);
    const prev = testModelSelect.value;
    const wasManual = !prev && (!testModelSelect.hidden || testModelManual.value);
    testModelSelect.replaceChildren(...ids.map(id => makeOption(id, id)), makeOption('手动填写模型 ID', ''));
    if (keepSelection && (wasManual || ids.includes(prev))) testModelSelect.value = prev;
    testModelSelect.hidden = !ids.length;
    syncTestOptions();
  }
  function openTest(label, connection, menu = []) {
    if (!testDialog.isConnected) dshPanel.append(testDialog);
    testGen++;
    testTarget = { connection, menu, listed: [] };
    testTargetLine.textContent = label || connection.baseURL;
    testMode.value = 'models';
    testModelManual.value = '';
    testRun.disabled = testMode.disabled = testModelSelect.disabled = false;
    testResult.textContent = '';
    testResult.classList.remove('error');
    setTestModels();
    if (typeof testDialog.showModal === 'function') testDialog.showModal(); else testDialog.open = true;
  }
  testMode.addEventListener('change', syncTestOptions);
  testModelSelect.addEventListener('change', syncTestOptions);
  testForm.addEventListener('input', () => { testResult.textContent = ''; });
  testClose.addEventListener('click', () => { if (typeof testDialog.close === 'function') testDialog.close(); else testDialog.open = false; });
  testDialog.addEventListener('close', () => { testGen++; testTarget = null; });
  testForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!testTarget || testRun.disabled) return;
    const ticket = testGen, mode = testMode.value;
    const input = {
      ...testTarget.connection,
      mode,
      ...(mode === 'response' ? { model: testModelSelect.value || testModelManual.value.trim() } : {}),
    };
    testRun.disabled = testMode.disabled = testModelSelect.disabled = testModelManual.disabled = true;
    testResult.classList.remove('error');
    testResult.textContent = '正在测试…';
    try {
      const answer = await api(ENDPOINT + 'test', input);
      if (ticket !== testGen) return;
      if (mode === 'models') {
        if (Array.isArray(answer.models)) {
          testTarget.listed = answer.models;
          setTestModels(true);
        }
        testResult.textContent = `已连接，读取到 ${answer.count} 个模型。`;
      } else {
        testResult.textContent = `${answer.model} 已返回文本回复。`;
      }
    } catch (error) {
      if (ticket === testGen) {
        testResult.textContent = error?.message || '连接测试失败';
        testResult.classList.add('error');
      }
    } finally {
      if (ticket === testGen) {
        testRun.disabled = testMode.disabled = testModelSelect.disabled = false;
        syncTestOptions();
      }
    }
  });

  // ---------- 读取与写入 ----------
  async function load(targetId) {
    if (loading || busy) return false;
    const preferActive = !targetId && !snapshot;
    const mine = ++epoch;
    loading = true;
    message = { text: targetId ? '正在读取所选配置…' : '正在读取 DSH 供应商…', error: false };
    render();
    let ok = false;
    try {
      let next = normalizeSnapshot(await api(ENDPOINT + 'list', targetId ? { targetId } : {}));
      if (preferActive && next.activeTargetId && next.selectedTargetId !== next.activeTargetId && next.targets.some(target => target.id === next.activeTargetId)) {
        next = normalizeSnapshot(await api(ENDPOINT + 'list', { targetId: next.activeTargetId }));
      }
      if (mine !== epoch || !active) return false;
      snapshot = next;
      message = { text: '', error: false };
      ok = true;
    } catch (error) {
      if (mine !== epoch || !active) return false;
      message = { text: '读取 DSH 供应商失败。' + (error?.message || '未知错误'), error: true };
    } finally {
      if (mine === epoch) { loading = false; render(); }
    }
    return ok;
  }

  async function mutate(work) {
    if (busy || loading || !snapshot || !active) return;
    busy = true;
    form.inert = true;
    render();
    try { await work(); }
    catch (error) {
      const conflict = /revision/i.test(String(error?.code || '')) || /revision/i.test(String(error?.message || ''));
      if (editing) {
        editing.error = { text: (conflict ? '配置已在别处变更，本次修改没有写入。' : '') + (error?.message || '操作失败。'), conflict };
        showMutationError();
      } else message = { text: error?.message || '操作失败。', error: true };
    } finally { busy = false; form.inert = false; render(); }
  }

  async function chooseTarget(id) {
    if (!snapshot || busy || loading || id === snapshot.selectedTargetId) return;
    if (editing) {
      if (isDirty() && !(await confirm(doc, '当前供应商有未保存的修改，切换配置会丢弃这些修改。', { titleText: '切换配置', acceptText: '放弃修改并切换', danger: true }))) return;
      closeEditor();
    }
    await load(id);
  }

  // ---------- 面板 ----------
  const currentTarget = () => snapshot?.targets.find(target => target.id === snapshot.selectedTargetId) || null;

  function targetOptions() {
    const rows = snapshot.targets.map(target => ({
      id: target.id,
      label: target.label,
      description: target.path,
      badges: [
        target.active || target.id === snapshot.activeTargetId ? { text: '当前使用', tone: 'ok' } : null,
        target.writable ? { text: '可编辑' } : { text: '只读', tone: 'stop' },
      ].filter(Boolean),
    }));
    if (snapshot.selectedTargetId && !rows.some(row => row.id === snapshot.selectedTargetId)) {
      rows.push({ id: snapshot.selectedTargetId, label: snapshot.selectedTargetId, description: '', badges: [] });
    }
    return rows;
  }

  function targetBlock() {
    const block = el(doc, 'div', 'panel dshp-target');
    const picker = createListbox(doc, {
      id: 'dshp-target-picker',
      label: '修改的配置',
      onPick: id => { void chooseTarget(id); },
      onOpenChange: next => { openPicker = next; },
    });
    picker.button.dataset.dshpFocus = 'picker';
    picker.setOptions(targetOptions(), snapshot.selectedTargetId);
    picker.setDisabled(loading || busy);
    block.append(picker.root);

    const target = currentTarget();
    const facts = el(doc, 'dl', 'dshp-facts');
    const fact = (name, ...values) => {
      const group = el(doc, 'div', 'dshp-fact');
      group.append(el(doc, 'dt', '', name));
      const value = el(doc, 'dd');
      value.append(...values);
      group.append(value);
      facts.append(group);
    };
    const source = el(doc, 'span', 'dshp-source-name', target?.label || snapshot.selectedTargetId || '未选择配置');
    const marks = el(doc, 'span', 'dshp-badges');
    const isActive = target && (target.active || target.id === snapshot.activeTargetId);
    if (isActive) marks.append(badge(doc, '当前使用', 'ok'));
    marks.append(badge(doc, target && !target.writable ? '只读' : '可编辑', target && !target.writable ? 'stop' : undefined));
    fact('来源', source, marks);
    if (target?.path) {
      const p = el(doc, 'span', 'mono dshp-path');
      p.append(pathNodes(doc, target.path));
      p.title = target.path;
      fact('路径', p);
    }
    block.append(facts);

    const notes = [];
    if (target && !target.writable) notes.push(target.note || '此配置只读，不能在此新增或修改供应商。');
    if (target && snapshot.activeTargetId && !isActive) notes.push('正在修改的不是当前使用的配置；保存只写入所选文件。');
    if (snapshot.bridgeFollowsDesktop) notes.push('DSH 桥跟随桌面共享配置。');
    for (const note of notes) block.append(el(doc, 'p', 'fine dshp-note', note));
    return block;
  }

  function providerRow(provider, writable) {
    const isCurrent = snapshot.activeProviderId === provider.id;
    const item = el(doc, 'div', 'provider-row');
    item.dataset.kind = 'dsh';
    item.dataset.current = String(isCurrent);
    const copy = el(doc, 'div', 'provider-copy');
    const title = provider.displayName || provider.id;
    copy.append(el(doc, 'strong', '', title));
    if (provider.displayName && provider.displayName !== provider.id) copy.append(el(doc, 'small', 'fine mono', provider.id));
    const endpoint = [provider.api, provider.baseURL].filter(Boolean).join(' · ');
    if (endpoint) copy.append(el(doc, 'small', 'fine', endpoint));
    const keyStatus = provider.apiKeySource === 'saved'
      ? '已保存 API 密钥' + (provider.apiKeyEnv ? ` · ${provider.apiKeyEnv}` : '')
      : provider.apiKeySource === 'env'
        ? `密钥环境变量：${provider.apiKeyEnv}（已生效）`
        : provider.apiKeyEnv
          ? `密钥环境变量：${provider.apiKeyEnv}`
          : '未配置 API 密钥';
    copy.append(el(doc, 'small', 'fine', keyStatus));
    const count = provider.models.length;
    const defaultModel = provider.models[0];
    copy.append(el(doc, 'small', 'provider-menu-summary', count
      ? `${count} 个模型 · 默认模型：${defaultModel.name || defaultModel.id}`
      : '未声明模型（继承内置目录）'));
    if (provider.extra.length) copy.append(el(doc, 'small', 'fine', '本页不编辑的字段：' + provider.extra.join('、')));
    const balanceLine = el(doc, 'small', 'provider-menu-summary');
    balanceLine.setAttribute('role', 'status');
    copy.append(balanceLine);

    const actions = el(doc, 'div', 'provider-actions');
    if (isCurrent) {
      const flag = el(doc, 'span', 'provider-current');
      flag.append(icon(doc, 'check', { size: 15 }), doc.createTextNode('使用中'));
      actions.append(flag);
    } else if (provider.models.length) {
      const use = el(doc, 'button', 'btn small provider-switch', '切换');
      use.type = 'button';
      use.setAttribute('aria-label', '切换到' + title);
      use.addEventListener('click', () => void mutate(async () => {
        const next = normalizeSnapshot(await api(ENDPOINT + 'activate', { targetId: snapshot.selectedTargetId, id: provider.id }));
        snapshot = next;
        message = { text: `DSH 默认供应商已切换到「${title}」。`, error: false };
        onChange();
      }));
      actions.append(use);
    }

    if (provider.baseURL && provider.hasApiKey) {
      const readBalance = el(doc, 'button', 'btn small ghost', '查询余额');
      readBalance.type = 'button';
      readBalance.addEventListener('click', async () => {
        if (readBalance.disabled) return;
        readBalance.disabled = true;
        balanceLine.textContent = '正在读取余额…';
        try {
          const data = await api(ENDPOINT + 'balance', { targetId: snapshot.selectedTargetId, id: provider.id });
          balanceLine.textContent = data.balances?.length ? '余额 ' + formatBalance(data.balances) : data.reason || '无法读取余额。';
          readBalance.textContent = '刷新余额';
        } catch (error) {
          balanceLine.textContent = error?.message || '余额查询失败';
        } finally {
          readBalance.disabled = false;
        }
      });
      actions.append(readBalance);
    }

    if (provider.baseURL) {
      const testBtn = el(doc, 'button', 'btn small ghost');
      testBtn.type = 'button';
      testBtn.append(icon(doc, 'activity', { size: 15 }), doc.createTextNode('测试连接'));
      testBtn.setAttribute('aria-label', '测试' + title + '的连接');
      testBtn.addEventListener('click', () => openTest(
        title,
        { targetId: snapshot.selectedTargetId, id: provider.id, api: provider.api || 'openai-completions', baseURL: provider.baseURL, apiKeyEnv: provider.apiKeyEnv },
        provider.models.map(m => m.id),
      ));
      actions.append(testBtn);
    }

    if (writable) {
      const edit = el(doc, 'button', 'btn small ghost icon-only');
      edit.type = 'button';
      edit.dataset.dshpFocus = 'edit:' + provider.id;
      edit.title = '编辑' + title;
      edit.setAttribute('aria-label', '编辑' + title);
      edit.append(icon(doc, 'edit', { size: 15 }));
      edit.addEventListener('click', () => openEditor(provider, 'edit:' + provider.id));
      actions.append(edit);
    }
    item.append(avatar(doc, title), copy, actions);
    return item;
  }

  function backupBlock(writable) {
    const title = el(doc, 'h2', 'section-title', 'DSH 供应商备份');
    const card = el(doc, 'div', 'panel provider-backup');
    card.append(el(doc, 'p', 'fine', '备份包含当前目标配置中的供应商定义与本机已保存的 DSH API 密钥，请妥善保存。'));
    const bar = el(doc, 'div', 'provider-actions');
    const fileInput = el(doc, 'input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.hidden = true;
    const importBtn = el(doc, 'button', 'btn small');
    importBtn.type = 'button';
    importBtn.disabled = !writable || loading || busy;
    importBtn.append(icon(doc, 'folder', { size: 15 }), doc.createTextNode('导入 DSH 备份'));
    importBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      let parsed;
      try { parsed = JSON.parse((await file.text()).trim()); }
      catch { message = { text: '请选择有效的 DSH 供应商备份 JSON。', error: true }; render(); return; }
      if (parsed?.format !== 'codecang-dsh-providers') { message = { text: '请选择码舱导出的 DSH 供应商备份 JSON。', error: true }; render(); return; }
      if (!(await confirm(doc, '将合并备份中的 DSH 供应商及已保存密钥，同名供应商会被更新。', { titleText: '导入 DSH 备份', acceptText: '导入' }))) return;
      void mutate(async () => {
        const next = normalizeSnapshot(await api(ENDPOINT + 'import', { targetId: snapshot.selectedTargetId, expectedRevision: snapshot.revision, data: parsed }));
        snapshot = next;
        message = { text: '已导入 DSH 供应商备份。', error: false };
        onChange();
      });
    });
    const exportBtn = el(doc, 'button', 'btn small');
    exportBtn.type = 'button';
    exportBtn.disabled = loading || busy;
    exportBtn.append(icon(doc, 'download', { size: 15 }), doc.createTextNode('导出 DSH 备份'));
    exportBtn.addEventListener('click', async () => {
      if (busy || !(await confirm(doc, '此 JSON 文件包含当前 DSH 供应商配置及本机已保存的 API 密钥。请保存到仅自己可访问的位置。', { titleText: '导出 DSH 备份', acceptText: '导出' }))) return;
      void mutate(async () => {
        const data = await api(ENDPOINT + 'export', { targetId: snapshot.selectedTargetId, confirmed: true });
        const link = doc.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        link.download = 'codecang-dsh-providers.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
        message = { text: '已发起 DSH 供应商备份下载。', error: false };
      });
    });
    bar.append(importBtn, exportBtn);
    card.append(bar, fileInput);
    return [title, card];
  }

  function providersBlock() {
    const target = currentTarget();
    const writable = !!target?.writable && !!snapshot.selectedTargetId;
    const head = el(doc, 'div', 'provider-heading');
    head.append(el(doc, 'h2', 'section-title', '自定义供应商'));
    if (writable) {
      const add = el(doc, 'button', 'btn small');
      add.type = 'button';
      add.dataset.dshpFocus = 'add';
      add.append(icon(doc, 'plus', { size: 15 }), doc.createTextNode('添加供应商'));
      add.disabled = loading || busy;
      add.addEventListener('click', () => openEditor(null, 'add'));
      head.append(add);
    }
    const list = el(doc, 'div', 'panel provider-list dshp-list');
    if (!snapshot.providers.length) list.append(el(doc, 'p', 'provider-empty', snapshot.selectedTargetId ? '此配置尚未声明供应商。' : '尚未发现可查看的 DSH 配置。'));
    else list.append(...snapshot.providers.map(provider => providerRow(provider, writable)));
    return [head, list, ...backupBlock(writable)];
  }

  const focusTarget = key => [...dshPanel.querySelectorAll('[data-dshp-focus]'), ...tabs.querySelectorAll('[data-dshp-focus]')]
    .find(node => node.dataset.dshpFocus === key) || null;

  function render() {
    const previous = doc.activeElement;
    const key = previous && (dshPanel.contains(previous) || tabs.contains(previous)) ? previous.dataset?.dshpFocus : null;
    openPicker?.close();
    const nodes = [];
    const head = el(doc, 'div', 'dshp-head');
    const activeProv = snapshot?.providers.find(p => p.id === snapshot?.activeProviderId);
    const subtitle = el(doc, 'span', 'fine', activeProv ? `当前默认 · ${activeProv.displayName || activeProv.id}${snapshot.activeModelId ? ' / ' + snapshot.activeModelId : ''}` : 'DSH 供应商');
    const refresh = refreshButton(doc, '重新读取 DSH 供应商');
    refresh.dataset.dshpFocus = 'refresh';
    refresh.disabled = loading || busy;
    refresh.addEventListener('click', () => { void load(snapshot?.selectedTargetId); });
    head.append(subtitle, refresh);
    nodes.push(head);
    const status = el(doc, 'p', 'provider-feedback' + (message.error ? ' error' : ''), message.text);
    status.setAttribute('role', 'status');
    nodes.push(status);
    if (!snapshot) {
      if (!loading && message.error) {
        const retry = el(doc, 'button', 'btn small', '重试读取');
        retry.type = 'button';
        retry.dataset.dshpFocus = 'retry';
        retry.addEventListener('click', () => { void load(); });
        nodes.push(retry);
      }
    } else if (!snapshot.available) {
      nodes.push(el(doc, 'p', 'empty-line', snapshot.error || '当前 DSH 桥不支持供应商管理。'));
    } else {
      nodes.push(targetBlock(), ...providersBlock());
    }
    dshPanel.replaceChildren(...nodes);
    dshPanel.setAttribute('aria-busy', String(loading || busy));
    if (key) {
      const next = focusTarget(key) || focusTarget('add') || focusTarget('picker');
      next?.focus({ preventScroll: true });
    }
  }

  // ---------- 1:1 Codex 两页签编辑弹窗（连接 / 模型菜单） ----------
  const dialog = el(doc, 'dialog', 'provider-dialog dshp-dialog');
  dialog.setAttribute('aria-labelledby', 'dshp-editor-title');
  const dialogHead = el(doc, 'div', 'provider-dialog-head');
  const dialogTitle = el(doc, 'h2');
  dialogTitle.id = 'dshp-editor-title';
  const dialogClose = el(doc, 'button', 'btn ghost icon-only');
  dialogClose.type = 'button';
  dialogClose.setAttribute('aria-label', '关闭编辑');
  dialogClose.append(icon(doc, 'close', { size: 16 }));
  dialogHead.append(dialogTitle, dialogClose);

  const form = el(doc, 'form', 'dshp-form');
  form.noValidate = true;

  // Inner 2-tab bar matching Codex's #provider-connection-tab / #provider-model-tab
  const editorTabs = el(doc, 'div', 'provider-tabs');
  editorTabs.setAttribute('aria-label', '供应商配置');
  const connTabBtn = el(doc, 'button', '', '连接');
  connTabBtn.type = 'button';
  connTabBtn.id = 'dshp-connection-tab';
  connTabBtn.setAttribute('aria-pressed', 'true');
  const modelTabBtn = el(doc, 'button', '', '模型菜单');
  modelTabBtn.type = 'button';
  modelTabBtn.id = 'dshp-model-tab';
  modelTabBtn.setAttribute('aria-pressed', 'false');
  editorTabs.append(connTabBtn, modelTabBtn);

  const body = el(doc, 'div', 'provider-editor-body');
  const connPanel = el(doc, 'div');
  connPanel.id = 'dshp-connection-panel';
  const modelPanel = el(doc, 'div');
  modelPanel.id = 'dshp-model-panel';
  modelPanel.hidden = true;

  const writeTo = el(doc, 'p', 'fine dshp-write-to');
  const field = (name, labelText, input, hintText) => {
    input.id = 'dshp-field-' + name;
    input.name = name;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'none');
    const label = el(doc, 'label', 'provider-field');
    label.append(el(doc, 'span', '', labelText));
    let hint = null;
    if (hintText !== undefined) {
      hint = el(doc, 'small', 'fine', hintText);
      hint.id = input.id + '-hint';
      input.setAttribute('aria-describedby', hint.id);
      label.append(hint);
    }
    label.append(input);
    return { label, hint };
  };

  const nameInput = el(doc, 'input'); nameInput.type = 'text';
  const idInput = el(doc, 'input'); idInput.type = 'text';
  const urlInput = el(doc, 'input'); urlInput.type = 'url'; urlInput.inputMode = 'url'; urlInput.placeholder = 'https://api.example.com/v1';
  const apiKeyInput = el(doc, 'input'); apiKeyInput.type = 'password';
  const envInput = el(doc, 'input'); envInput.type = 'text'; envInput.placeholder = '留空时自动生成（如 CODECANG_DSH_..._API_KEY）';
  const clearKeyLabel = el(doc, 'label', 'dshp-clear-key');
  const clearKeyInput = el(doc, 'input'); clearKeyInput.type = 'checkbox'; clearKeyInput.id = 'dshp-clear-apiKey';
  clearKeyLabel.append(clearKeyInput, doc.createTextNode('清除已保存的 API 密钥'));
  clearKeyLabel.hidden = true;

  const protocolPicker = createListbox(doc, {
    id: 'dshp-protocol-picker',
    label: '协议',
    onPick: value => {
      if (draft) {
        draft.api = value;
        modelEditor.connectionChanged();
      }
    },
    onOpenChange: next => { openPicker = next; },
  });

  const nameField = field('displayName', '显示名称', nameInput, '留空时显示供应商 ID。');
  const idField = field('id', '供应商 ID', idInput, '保存后不可修改，用于配置路由标识（如 deepseek-custom）。');
  const urlField = field('baseURL', 'API 基础地址', urlInput, '例如 https://api.example.com/v1。填好地址和密钥后可直接获取模型。');
  const keyField = field('apiKey', 'API 密钥', apiKeyInput, '密钥将私密保存在本机 DSH 配置中，不会明文写入 cordis.patch.yml。');
  const envDetails = el(doc, 'details', 'dshp-env-details');
  envDetails.append(el(doc, 'summary', '', '高级：自定义密钥环境变量名（可选）'));
  const envField = field('apiKeyEnv', '密钥环境变量名', envInput, '用于 cordis.patch.yml 中的凭据引用名（如 DEEPSEEK_API_KEY）；直接填 API 密钥时可留空自动生成。');
  envDetails.append(envField.label);

  const editorTestBtn = el(doc, 'button', 'btn ghost small');
  editorTestBtn.type = 'button';
  editorTestBtn.id = 'dshp-editor-test';
  editorTestBtn.append(icon(doc, 'activity', { size: 15 }), doc.createTextNode('测试连接'));

  connPanel.append(writeTo, nameField.label, idField.label, protocolPicker.root, urlField.label, keyField.label, clearKeyLabel, envDetails, editorTestBtn);

  // ---------- Tab 2: 1:1 Codex Model Menu Editor ----------
  const modelBar = el(doc, 'div', 'provider-model-bar');
  const readModelsBtn = el(doc, 'button', 'btn small');
  readModelsBtn.type = 'button';
  readModelsBtn.id = 'dshp-read-models';
  readModelsBtn.append(icon(doc, 'refresh', { size: 15 }), doc.createTextNode('获取模型'));
  modelBar.append(el(doc, 'h3', '', '当前模型'), readModelsBtn);

  const modelPickerRow = el(doc, 'div', 'dshp-model-picker-bar');
  modelPickerRow.id = 'dshp-model-picker';
  const modelSelect = el(doc, 'select'); modelSelect.id = 'dshp-selected-model'; modelSelect.setAttribute('aria-label', '编辑模型');
  const modelUpBtn = el(doc, 'button', 'btn small'); modelUpBtn.type = 'button'; modelUpBtn.id = 'dshp-model-up'; modelUpBtn.title = '上移模型'; modelUpBtn.setAttribute('aria-label', '上移模型'); modelUpBtn.append(icon(doc, 'up', { size: 14 }));
  const modelDownBtn = el(doc, 'button', 'btn small'); modelDownBtn.type = 'button'; modelDownBtn.id = 'dshp-model-down'; modelDownBtn.title = '下移模型'; modelDownBtn.setAttribute('aria-label', '下移模型'); modelDownBtn.append(icon(doc, 'down', { size: 14 }));
  const modelRemoveBtn = el(doc, 'button', 'btn small', '移除模型'); modelRemoveBtn.type = 'button'; modelRemoveBtn.id = 'dshp-model-remove';
  modelPickerRow.append(modelSelect, modelUpBtn, modelDownBtn, modelRemoveBtn);

  const discoveredRow = el(doc, 'div', 'provider-discover');
  discoveredRow.id = 'dshp-discovered';
  discoveredRow.hidden = true;
  const availableSelect = el(doc, 'select'); availableSelect.id = 'dshp-available-models'; availableSelect.setAttribute('aria-label', '可加入的模型');
  const appendModelBtn = el(doc, 'button', 'btn small', '加入'); appendModelBtn.type = 'button';
  const appendAllBtn = el(doc, 'button', 'btn small', '全部加入'); appendAllBtn.type = 'button';
  discoveredRow.append(availableSelect, appendModelBtn, appendAllBtn);

  const manualDetails = el(doc, 'details');
  manualDetails.id = 'dshp-manual-ids';
  manualDetails.append(el(doc, 'summary', '', '手动填写模型 ID'));
  const manualLabel = el(doc, 'label', 'provider-field');
  const manualTextarea = el(doc, 'textarea');
  manualTextarea.name = 'models';
  manualTextarea.rows = 3;
  manualTextarea.spellcheck = false;
  manualTextarea.setAttribute('autocapitalize', 'none');
  manualTextarea.placeholder = '每行一个模型 ID，排在最前的是默认模型';
  manualLabel.append(el(doc, 'span', '', '模型清单'), el(doc, 'small', 'fine', '每行一个模型 ID，排在最前的是默认模型。'), manualTextarea);
  manualDetails.append(manualLabel);

  // Per-model capability editor (1:1 with Codex provider-model-editor.js + maxTokens)
  const modelSettings = el(doc, 'div', 'dshp-model-settings');
  modelSettings.id = 'dshp-model-settings';
  modelSettings.hidden = true;

  function settingRow(key, labelText, control) {
    const wrap = el(doc, 'div', 'provider-setting');
    const lbl = el(doc, 'label', '', labelText);
    if (control.id) lbl.htmlFor = control.id;
    const src = el(doc, 'small'); src.dataset.source = key;
    const autoBtn = el(doc, 'button', '', '恢复自动'); autoBtn.type = 'button'; autoBtn.dataset.auto = key; autoBtn.hidden = true;
    wrap.append(lbl, src, autoBtn, control);
    return wrap;
  }

  const mNameInput = el(doc, 'input'); mNameInput.id = 'dshp-model-name'; mNameInput.type = 'text'; mNameInput.autocomplete = 'off';
  const mEffortSet = el(doc, 'fieldset', 'provider-setting');
  const mEffortMeta = el(doc, 'div', 'provider-setting-meta');
  const mEffortSrc = el(doc, 'small'); mEffortSrc.dataset.source = 'reasoningEfforts';
  const mEffortAuto = el(doc, 'button', '', '恢复自动'); mEffortAuto.type = 'button'; mEffortAuto.dataset.auto = 'reasoningEfforts'; mEffortAuto.hidden = true;
  mEffortMeta.append(mEffortSrc, mEffortAuto);
  const mEffortsBox = el(doc, 'div', 'dshp-effort-pills'); mEffortsBox.id = 'dshp-efforts';
  mEffortSet.append(el(doc, 'legend', '', '思考强度'), mEffortMeta, mEffortsBox);

  const mInputSelect = el(doc, 'select'); mInputSelect.id = 'dshp-model-input';
  for (const [val, text] of [['', '跟随配置'], ['text', '仅文本'], ['text,image', '支持识图（文本+图片）'], ['image', '仅图片']]) {
    mInputSelect.append(makeOption(text, val));
  }
  const mWindowWrap = el(doc, 'div', 'provider-window-field');
  const mWindowInput = el(doc, 'input'); mWindowInput.id = 'dshp-model-window'; mWindowInput.type = 'text'; mWindowInput.inputMode = 'numeric'; mWindowInput.autocomplete = 'off'; mWindowInput.placeholder = '跟随配置';
  mWindowWrap.append(mWindowInput, el(doc, 'span', '', 'tokens'));
  const mMaxTokWrap = el(doc, 'div', 'provider-window-field');
  const mMaxTokInput = el(doc, 'input'); mMaxTokInput.id = 'dshp-model-max-tokens'; mMaxTokInput.type = 'text'; mMaxTokInput.inputMode = 'numeric'; mMaxTokInput.autocomplete = 'off'; mMaxTokInput.placeholder = '跟随配置';
  mMaxTokWrap.append(mMaxTokInput, el(doc, 'span', '', 'tokens'));

  const capGrid = el(doc, 'div', 'provider-capability-grid');
  capGrid.append(
    settingRow('contextWindow', '上下文窗口', mWindowWrap),
    settingRow('maxTokens', '最大输出', mMaxTokWrap),
  );
  modelSettings.append(
    settingRow('name', '模型显示名称', mNameInput),
    mEffortSet,
    settingRow('input', '输入能力', mInputSelect),
    capGrid,
  );

  modelPanel.append(modelBar, modelPickerRow, discoveredRow, manualDetails, modelSettings);
  body.append(connPanel, modelPanel);

  const discoveryStatus = el(doc, 'p', 'provider-feedback');
  discoveryStatus.id = 'dshp-discovery-status';
  discoveryStatus.setAttribute('role', 'status');
  const errorLine = el(doc, 'p', 'provider-feedback');
  errorLine.setAttribute('role', 'alert');
  const conflictButton = el(doc, 'button', 'btn small', '重新读取并放弃本次修改');
  conflictButton.type = 'button';
  conflictButton.hidden = true;
  const actions = el(doc, 'div', 'provider-dialog-actions');
  const removeButton = el(doc, 'button', 'btn ghost danger', '移除'); removeButton.type = 'button';
  const cancelButton = el(doc, 'button', 'btn', '取消'); cancelButton.type = 'button';
  const saveButton = el(doc, 'button', 'btn primary', '保存'); saveButton.type = 'submit';
  actions.append(removeButton, cancelButton, saveButton);

  form.append(editorTabs, body, discoveryStatus, errorLine, conflictButton, actions);
  dialog.append(dialogHead, form);
  root.append(dialog);

  function showEditorPanel(models) {
    connPanel.hidden = models;
    modelPanel.hidden = !models;
    connTabBtn.setAttribute('aria-pressed', String(!models));
    modelTabBtn.setAttribute('aria-pressed', String(models));
    body.scrollTop = 0;
  }
  connTabBtn.addEventListener('click', () => showEditorPanel(false));
  modelTabBtn.addEventListener('click', () => { showEditorPanel(true); modelEditor.auto(); });

  // ---------- Embedded Model Editor Controller ----------
  const modelEditor = (() => {
    let menu = [], selected = '', remote = [], entries = new Map(), version = 0, pending = null, replaceMenu = false, dirtyAddress = false;
    const keys = ['name', 'input', 'reasoningEfforts', 'contextWindow', 'maxTokens'];
    const entry = id => {
      if (!entries.has(id)) entries.set(id, { auto: {}, custom: {}, sources: {}, cleared: new Set() });
      return entries.get(id);
    };
    const effective = d => {
      const out = { ...d.auto, ...d.custom };
      for (const k of d.cleared) delete out[k];
      return out;
    };
    const setFeedback = (text, err = false) => {
      discoveryStatus.textContent = text;
      discoveryStatus.classList.toggle('error', err);
    };
    function syncOrigins() {
      if (!selected) return;
      const d = entry(selected), info = effective(d);
      for (const k of keys) {
        const changed = own(d.custom, k) || d.cleared.has(k);
        const text = changed ? '手动设置' : own(info, k) ? (ORIGIN_LABELS[d.sources[k]] || '自动识别') : '跟随配置';
        const src = modelSettings.querySelector(`[data-source="${k}"]`);
        const btn = modelSettings.querySelector(`[data-auto="${k}"]`);
        if (src) src.textContent = text;
        if (btn) btn.hidden = !changed;
      }
    }
    function renderFields() {
      modelSettings.hidden = !selected;
      if (!selected) return;
      const info = effective(entry(selected));
      mNameInput.value = info.name || '';
      mNameInput.placeholder = selected;
      mInputSelect.value = Array.isArray(info.input) ? info.input.join(',') : '';
      mWindowInput.value = info.contextWindow ?? '';
      mMaxTokInput.value = info.maxTokens ?? '';

      const efforts = info.reasoningEfforts;
      const checks = EFFORT_LEVELS.map(([val, title]) => {
        const lbl = doc.createElement('label'), inp = doc.createElement('input');
        inp.type = 'checkbox'; inp.value = val;
        inp.checked = Boolean(efforts && typeof efforts === 'object' && own(efforts, val));
        lbl.append(inp, el(doc, 'span', '', title));
        return lbl;
      });
      const noneLbl = doc.createElement('label'), noneInp = doc.createElement('input');
      noneInp.type = 'checkbox'; noneInp.value = '__off__';
      noneInp.checked = efforts === false;
      noneLbl.append(noneInp, el(doc, 'span', '', '不支持思考'));
      mEffortsBox.replaceChildren(...checks, noneLbl);
      syncOrigins();
    }
    function draw(keepText = false) {
      if (!menu.includes(selected)) selected = menu[0] || '';
      if (!keepText) manualTextarea.value = menu.join('\n');
      modelTabBtn.textContent = '模型菜单' + (menu.length ? ' · ' + menu.length : '');
      modelPickerRow.hidden = !menu.length;
      modelSelect.replaceChildren(...menu.map((id, i) => makeOption((i === 0 ? '默认 · ' : '') + id, id)));
      modelSelect.value = selected;
      modelUpBtn.disabled = menu.indexOf(selected) <= 0;
      modelDownBtn.disabled = menu.indexOf(selected) >= menu.length - 1;
      const members = new Set(menu), remaining = remote.filter(id => !members.has(id));
      discoveredRow.hidden = !remaining.length;
      availableSelect.replaceChildren(...remaining.map(id => makeOption(id, id)));
      const room = Math.max(0, MENU_LIMIT - menu.length);
      appendModelBtn.disabled = appendAllBtn.disabled = !room;
      appendAllBtn.textContent = remaining.length > room ? (room ? `加入前 ${room} 个` : '菜单已满') : '全部加入';
      renderFields();
    }
    function edit(key, value, refresh = false) {
      if (!selected) return;
      const d = entry(selected);
      if (value === '__auto__') {
        delete d.custom[key];
        d.cleared.delete(key);
      } else if (value === null) {
        delete d.custom[key];
        d.cleared.add(key);
      } else {
        d.cleared.delete(key);
        d.custom[key] = value;
      }
      if (refresh) renderFields(); else syncOrigins();
    }
    modelSelect.addEventListener('change', () => {
      selected = modelSelect.value;
      renderFields();
      modelUpBtn.disabled = menu.indexOf(selected) <= 0;
      modelDownBtn.disabled = menu.indexOf(selected) >= menu.length - 1;
    });
    const move = step => {
      const i = menu.indexOf(selected), j = i + step;
      if (i < 0 || j < 0 || j >= menu.length) return;
      [menu[i], menu[j]] = [menu[j], menu[i]]; replaceMenu = false; draw();
    };
    modelUpBtn.addEventListener('click', () => move(-1));
    modelDownBtn.addEventListener('click', () => move(1));
    modelRemoveBtn.addEventListener('click', () => { menu = menu.filter(id => id !== selected); replaceMenu = false; draw(); });
    manualTextarea.addEventListener('input', () => { menu = splitIds(manualTextarea.value); replaceMenu = false; draw(true); });
    appendModelBtn.addEventListener('click', () => { if (availableSelect.value && menu.length < MENU_LIMIT) { selected = availableSelect.value; menu.push(selected); replaceMenu = false; draw(); } });
    appendAllBtn.addEventListener('click', () => { menu = unique([...menu, ...remote]).slice(0, MENU_LIMIT); replaceMenu = false; draw(); });
    mNameInput.addEventListener('input', () => edit('name', mNameInput.value.trim() || null));
    mInputSelect.addEventListener('change', () => edit('input', mInputSelect.value ? mInputSelect.value.split(',') : null));
    mWindowInput.addEventListener('input', () => edit('contextWindow', mWindowInput.value.trim() || null));
    mMaxTokInput.addEventListener('input', () => edit('maxTokens', mMaxTokInput.value.trim() || null));
    mEffortsBox.addEventListener('change', e => {
      const val = e.target.value;
      if (val === '__off__') {
        edit('reasoningEfforts', e.target.checked ? false : null, true);
      } else {
        const checked = [...mEffortsBox.querySelectorAll('input')].filter(x => x.checked).map(x => x.value).filter(v => v && v !== '__off__');
        if (!checked.length) edit('reasoningEfforts', null, true);
        else {
          const prev = effective(entry(selected)).reasoningEfforts;
          const map = {};
          for (const lvl of checked) map[lvl] = (prev && typeof prev === 'object' && own(prev, lvl)) ? prev[lvl] : (lvl === 'off' ? null : lvl);
          edit('reasoningEfforts', map, true);
        }
      }
      [...mEffortsBox.querySelectorAll('input')].find(inp => inp.value === val)?.focus({ preventScroll: true });
    });
    for (const btn of modelSettings.querySelectorAll('[data-auto]')) {
      btn.addEventListener('click', () => edit(btn.dataset.auto, '__auto__', true));
    }

    function draftConnection() {
      const key = apiKeyInput.value.trim();
      const env = envInput.value.trim();
      return {
        targetId: editing?.targetId,
        ...(editing?.id ? { id: editing.id } : {}),
        api: draft?.api || 'openai-completions',
        baseURL: urlInput.value.trim(),
        ...(key ? { apiKey: key } : {}),
        ...(env ? { apiKeyEnv: env } : {}),
      };
    }

    function discover() {
      if (pending) return pending;
      const conn = draftConnection();
      if (!conn.baseURL) return Promise.reject(new Error('请先在「连接」中填写 API 基础地址。'));
      const ticket = ++version;
      dirtyAddress = false;
      setFeedback('正在获取模型及能力信息…');
      const work = (async () => {
        const response = await api(ENDPOINT + 'models', conn);
        if (version !== ticket) return false;
        if (!Array.isArray(response.models) || !response.models.length) throw new Error('接口未返回模型，可手动填写模型 ID。');
        remote = unique(response.models);
        for (const id of remote) {
          const d = entry(id);
          d.auto = { ...d.auto, ...(response.modelMetadata?.[id] || {}) };
          d.sources = { ...d.sources, ...(response.modelMetadataSources?.[id] || {}) };
        }
        if ((!menu.length || replaceMenu) && remote.length <= MENU_LIMIT) { menu = [...remote]; replaceMenu = true; }
        draw();
        setFeedback([`已获取 ${remote.length} 个模型。`, ...(remote.length > MENU_LIMIT ? [`菜单最多 ${MENU_LIMIT} 个，请选择要加入的模型。`] : []), ...(response.warnings || [])].join(' '));
        return true;
      })().catch(error => {
        if (version !== ticket) return false;
        manualDetails.open = true;
        setFeedback('未能获取模型：' + (error?.message || '请求失败'), true);
        throw error;
      }).finally(() => { if (version === ticket) pending = null; });
      pending = work;
      return work;
    }

    readModelsBtn.addEventListener('click', () => { discover().catch(() => {}); });

    return {
      reset(provider) {
        version++; pending = null; dirtyAddress = false; remote = [];
        const list = provider?.models || [];
        menu = list.map(m => m.id);
        selected = menu[0] || '';
        replaceMenu = !menu.length;
        entries = new Map();
        for (const m of list) {
          const d = entry(m.id);
          for (const k of keys) {
            if (own(m, k) && m[k] !== undefined && m[k] !== '') {
              d.auto[k] = m[k];
              d.sources[k] = 'saved';
            }
          }
        }
        manualDetails.open = !menu.length;
        setFeedback('');
        draw();
      },
      connectionChanged() { version++; pending = null; dirtyAddress = true; remote = []; setFeedback(''); draw(true); },
      discover,
      auto() { if (dirtyAddress && urlInput.value.trim()) discover().catch(() => {}); },
      selectModel(id) { if (menu.includes(id)) { selected = id; draw(); } },
      close() { version++; pending = null; dirtyAddress = false; },
      draftConnection,
      get length() { return menu.length; },
      get discovered() { return remote.length; },
      get pending() { return pending; },
      get testModelIds() { return unique([...menu, ...remote]); },
      models() {
        return menu.map(id => {
          const d = entry(id), info = effective(d);
          const out = { id };
          if (info.name) out.name = info.name;
          for (const k of capabilityKeys) {
            if (d.cleared.has(k)) out[k] = null;
            else if (own(info, k)) out[k] = info[k];
          }
          return out;
        });
      },
    };
  })();

  editorTestBtn.addEventListener('click', () => {
    const conn = modelEditor.draftConnection();
    if (!conn.baseURL) { showError({ error: '请先填写 API 基础地址再测试连接。', field: 'baseURL' }); return; }
    openTest(nameInput.value.trim() || idInput.value.trim() || conn.baseURL, conn, modelEditor.testModelIds);
  });

  const showDialog = () => { if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.open = true; };
  const hideDialog = () => { if (typeof dialog.close === 'function') dialog.close(); else dialog.open = false; };
  const readDraft = () => ({
    id: idInput.value,
    displayName: nameInput.value,
    api: draft?.api || '',
    baseURL: urlInput.value,
    apiKey: apiKeyInput.value,
    clearApiKey: clearKeyInput.checked,
    apiKeyEnv: envInput.value,
    models: modelEditor.models(),
  });
  const isDirty = () => !!editing && JSON.stringify(readDraft()) !== editing.initial;

  function protocolOptions(current) {
    const rows = snapshot.supportedApis.map(row => ({ id: row.id, label: row.label, badges: [] }));
    if (current && !rows.some(row => row.id === current)) rows.push({ id: current, label: current + '（服务器未列出）', badges: [] });
    return rows;
  }

  function clearError() {
    errorLine.textContent = '';
    errorLine.classList.remove('error');
    conflictButton.hidden = true;
    for (const node of [idInput, nameInput, urlInput, apiKeyInput, envInput]) node.removeAttribute('aria-invalid');
  }
  function showError(plan) {
    errorLine.textContent = plan.error;
    errorLine.classList.add('error');
    if (plan.field === 'models') {
      showEditorPanel(true);
      if (plan.modelId) modelEditor.selectModel(plan.modelId);
      if (!modelEditor.length) manualDetails.open = true;
      (plan.capKey === 'contextWindow' ? mWindowInput : plan.capKey === 'maxTokens' ? mMaxTokInput : manualTextarea)?.focus({ preventScroll: true });
      return;
    }
    showEditorPanel(false);
    if (plan.field === 'apiKeyEnv') envDetails.open = true;
    const node = plan.field === 'api' ? protocolPicker.button : { id: idInput, displayName: nameInput, baseURL: urlInput, apiKey: apiKeyInput, apiKeyEnv: envInput }[plan.field];
    if (node && plan.field !== 'api') node.setAttribute('aria-invalid', 'true');
    node?.focus({ preventScroll: true });
  }
  function showNote(text) {
    errorLine.textContent = text;
    errorLine.classList.add('error');
  }
  function showMutationError() {
    if (!editing?.error) return;
    errorLine.textContent = editing.error.text;
    errorLine.classList.add('error');
    conflictButton.hidden = !editing.error.conflict;
  }

  let idAutoTouched = false;
  idInput.addEventListener('input', () => { idAutoTouched = true; idInput.removeAttribute('aria-invalid'); });
  nameInput.addEventListener('input', () => {
    nameInput.removeAttribute('aria-invalid');
    if (!editing?.id && !idAutoTouched) {
      const slug = slugProviderId(nameInput.value, urlInput.value);
      if (slug) idInput.value = slug;
    }
  });
  for (const node of [urlInput, apiKeyInput, envInput]) {
    node.addEventListener('input', () => {
      node.removeAttribute('aria-invalid');
      if (node === urlInput && !editing?.id && !idAutoTouched && !idInput.value.trim()) {
        const slug = slugProviderId(nameInput.value, urlInput.value);
        if (slug) idInput.value = slug;
      }
      if (node === apiKeyInput && apiKeyInput.value.trim()) clearKeyInput.checked = false;
      modelEditor.connectionChanged();
    });
  }

  function openEditor(provider, openerKey) {
    const target = currentTarget();
    if (!snapshot || !target || !target.writable || busy || loading) return;
    editing = {
      id: provider?.id || null,
      targetId: target.id,
      revision: snapshot.revision,
      targetLabel: target.label,
      openerKey,
      error: null,
    };
    idAutoTouched = !!provider;
    draft = { api: provider?.api || (provider ? '' : snapshot.supportedApis[0]?.id || 'openai-completions') };
    idInput.value = provider?.id || '';
    idInput.readOnly = !!provider;
    nameInput.value = provider?.displayName || '';
    urlInput.value = provider?.baseURL || '';
    apiKeyInput.value = '';
    clearKeyInput.checked = false;
    clearKeyLabel.hidden = provider?.apiKeySource !== 'saved';
    keyField.hint.textContent = provider?.apiKeySource === 'saved'
      ? '已保存密钥。留空沿用，输入新密钥即可替换。'
      : provider?.apiKeySource === 'env'
        ? `当前正从环境变量 ${provider.apiKeyEnv} 读取密钥；在此输入新密钥将保存到本机私密配置并优先使用。`
        : '密钥将私密保存在本机 DSH 配置中，不会明文写入 cordis.patch.yml。';
    envInput.value = provider?.apiKeyEnv || '';
    envDetails.open = Boolean(provider?.apiKeyEnv && provider?.apiKeySource !== 'saved');
    dialogTitle.textContent = provider ? '编辑 ' + (provider.displayName || provider.id) : '添加 DSH 供应商';
    writeTo.replaceChildren(doc.createTextNode('保存到：' + target.label));
    if (target.path) {
      const p = el(doc, 'span', 'mono dshp-path');
      p.append(pathNodes(doc, target.path));
      writeTo.append(doc.createTextNode(' '), p);
    }
    protocolPicker.setOptions(protocolOptions(draft.api), draft.api);
    modelEditor.reset(provider);
    showEditorPanel(false);
    removeButton.hidden = !provider;
    clearError();
    editing.initial = JSON.stringify(readDraft());
    showDialog();
    (provider ? nameInput : nameInput).focus({ preventScroll: true });
  }

  function closeEditor() {
    if (!editing) return;
    const openerKey = editing.openerKey;
    editing = null;
    draft = null;
    modelEditor.close();
    protocolPicker.close();
    if (dialog.open) hideDialog();
    const next = focusTarget(openerKey) || focusTarget('add') || focusTarget('picker');
    next?.focus({ preventScroll: true });
  }

  async function requestClose() {
    if (!editing || busy) return;
    if (isDirty() && !(await confirm(doc, '放弃未保存的修改？', { titleText: '关闭编辑', acceptText: '放弃修改', danger: true }))) return;
    closeEditor();
  }

  dialogClose.addEventListener('click', () => { void requestClose(); });
  cancelButton.addEventListener('click', () => { void requestClose(); });
  dialog.addEventListener('cancel', event => {
    if (busy) { event.preventDefault(); return; }
    if (isDirty()) { event.preventDefault(); void requestClose(); }
  });
  dialog.addEventListener('close', () => { if (editing) closeEditor(); });

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!editing || busy) return;
    clearError();
    if (loading) { showNote('配置正在重新读取，请稍后再保存。'); return; }
    const { targetId, targetLabel } = editing;
    void mutate(async () => {
      if (!editing.id && (modelEditor.pending || (!modelEditor.length && !modelEditor.discovered && urlInput.value.trim()))) {
        try { await (modelEditor.pending || modelEditor.discover()); }
        catch (err) {
          showEditorPanel(true);
          if (!modelEditor.length) manualDetails.open = true;
          throw err;
        }
      }
      const plan = draftBody(readDraft(), { targetId, revision: editing.revision, existing: !!editing.id });
      if (plan.error) { showError(plan); return; }
      const next = normalizeSnapshot(await api(ENDPOINT + 'save', plan.body));
      snapshot = next;
      closeEditor();
      const mismatch = next.selectedTargetId && next.selectedTargetId !== targetId;
      message = { text: `已保存到「${targetLabel}」。` + (mismatch ? '服务器返回的配置与所选不同，请重新读取确认。' : ''), error: false };
      onChange();
    });
  });

  removeButton.addEventListener('click', async () => {
    if (!editing?.id || busy) return;
    const { id, targetId, revision, targetLabel } = editing;
    const name = nameInput.value.trim() || id;
    if (!(await confirm(doc, `从「${targetLabel}」移除供应商「${name}」？`, { titleText: '移除供应商', acceptText: '移除', danger: true }))) return;
    if (!editing || editing.id !== id) return;
    if (loading) { showNote('配置正在重新读取，请稍后再移除。'); return; }
    void mutate(async () => {
      const next = normalizeSnapshot(await api(ENDPOINT + 'remove', { targetId, expectedRevision: revision, id }));
      snapshot = next;
      closeEditor();
      message = { text: `已从「${targetLabel}」移除「${name}」。`, error: false };
      onChange();
    });
  });

  conflictButton.addEventListener('click', async () => {
    const targetId = editing?.targetId;
    closeEditor();
    if (await load(targetId)) {
      message = { text: '已重新读取配置，请检查后再修改。', error: false };
      render();
    }
  });

  selectTab('codex');

  return {
    activate() {
      active = true;
      if (tab === 'dsh' && !snapshot && !loading) void load();
    },
    deactivate() {
      if (!active) return;
      active = false;
      ++epoch;
      loading = false;
      openPicker?.close();
      if (testDialog.open) { if (typeof testDialog.close === 'function') testDialog.close(); else testDialog.open = false; }
      if (editing) closeEditor();
    },
    refresh() {
      if (active && tab === 'dsh' && !busy && !loading) void load(snapshot?.selectedTargetId);
    },
    state: () => ({ tab, snapshot, loading, busy, message, editing: editing && { ...editing }, draft: draft && { ...draft } }),
  };
}
