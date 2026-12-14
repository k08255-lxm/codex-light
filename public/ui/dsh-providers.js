// DSH 供应商分页（设置 → 供应商 → DSH）。选择要修改的真实配置文件，并在所选配置内新增、编辑、移除供应商。
// 密钥只以环境变量名引用：本页不接收、不显示、不写入任何密钥内容。
// 后端契约：POST /api/dsh/providers/{list,save,remove}；协议选项与可改配置都由服务器决定。
import { icon, refreshButton } from '../icons.js';
import { confirmApp } from '../app-confirm-dialog.js';
import { el, pathNodes } from './format.js';

const ENDPOINT = '/api/dsh/providers/';
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const ENV_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,199}$/;
const MODEL_ID_MAX = 256;
const AVATAR_HUES = [209, 165, 263, 25, 344, 188, 229, 102];
const PROVIDER_KEYS = new Set(['id', 'displayName', 'api', 'baseURL', 'apiKeyEnv', 'models']);
const capabilityKeys=['input','reasoningEfforts','contextWindow','maxTokens'];
const MODEL_KEYS = new Set(['id', 'name',...capabilityKeys]);
const modelCapabilities=row=>Object.fromEntries(capabilityKeys.filter(key=>Object.hasOwn(row||{},key)).map(key=>[key,row[key]]));
function modelOptions(doc,model){
  const box=el(doc,'details','dshp-capabilities');
  const summary=el(doc,'summary'),fields=el(doc,'div','dshp-cap-fields');
  box.append(summary,fields);
  function caption(){
    const vision=model.input?.includes('image')?'支持识图':model.input?'仅文本':'输入跟随配置';
    const effort=model.reasoningEfforts===false?'不思考':model.reasoningEfforts?Object.keys(model.reasoningEfforts).join(' / '):'思考跟随配置';
    summary.textContent='模型能力 · '+vision+' · '+effort;
  }
  function select(title,options,initial,change){
    const label=el(doc,'label','field',title),control=el(doc,'select');
    for(const [value,text] of options){const opt=el(doc,'option','',text);opt.value=value;control.append(opt);}
    control.value=initial;
    control.addEventListener('change',()=>{change(control.value);caption();});
    label.append(control);fields.append(label);
  }
  select('输入能力',[['','跟随配置'],['text','仅文本'],['text,image','文本和图片'],['image','仅图片']],model.input?.join(',')||'',value=>model.input=value?value.split(','):null);
  const levels=el(doc,'div','dshp-efforts');
  const original=model.reasoningEfforts||{},values={...original};
  select('思考强度',[['','跟随配置'],['off','不支持思考'],['custom','自定义档位']],model.reasoningEfforts===false?'off':model.reasoningEfforts?'custom':'',value=>{
    levels.hidden=value!=='custom';
    model.reasoningEfforts=value==='custom'?values:value==='off'?false:null;
  });
  levels.hidden=!model.reasoningEfforts;
  for(const [key,title] of Object.entries({off:'关闭',minimal:'最少',low:'低',medium:'中',high:'高',xhigh:'极高',max:'Max'})){
    const label=el(doc,'label'),check=el(doc,'input');
    check.type='checkbox';check.checked=Object.hasOwn(values,key);
    check.addEventListener('change',()=>{
      if(check.checked)values[key]=original[key]??(key==='off'?null:key);
      else delete values[key];
      caption();
    });
    label.append(check,doc.createTextNode(title));levels.append(label);
  }
  fields.append(levels);
  for(const [key,title] of [['contextWindow','上下文长度'],['maxTokens','最大输出 Token']]){
    const label=el(doc,'label','field',title),input=el(doc,'input');
    input.type='number';input.min='1';input.step='1';input.placeholder='跟随配置';
    input.value=String(model[key]??'');
    input.addEventListener('input',()=>model[key]=input.value?Number(input.value):null);
    label.append(input);fields.append(label);
  }
  caption();return box;
}
const str = (value, fallback = '') => (typeof value === 'string' ? value : fallback);

/** Server payload → the shape this page renders. Unknown fields are kept only as names, never as values. */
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
      // Several targets can be in use at once (for example one per bridge); every true flag is kept.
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
      name: str(model?.name),...modelCapabilities(model),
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
    bridgeFollowsDesktop: data.bridgeFollowsDesktop === true,
    error: str(data.error?.message ?? data.error),
  };
}

/**
 * Draft → save body. Every rejection names the field so the editor can move focus there.
 * A new provider must declare its protocol, address and at least one model. A provider that already
 * exists in the real native config may inherit them, so only its display name can be saved.
 */
export function draftBody(draft, { targetId, revision, existing = false } = {}) {
  const id = str(draft?.id).trim();
  if (!ID_PATTERN.test(id)) return { error: '供应商 ID 须以字母或数字开头，只含字母、数字、点、下划线和连字符，最长 100 个字符。', field: 'id' };
  // Checked before the remaining fields: a pasted key must be refused the moment it is submitted.
  const apiKeyEnv = str(draft?.apiKeyEnv).trim();
  if (apiKeyEnv && !ENV_PATTERN.test(apiKeyEnv)) return { error: '密钥栏只接受环境变量名（如 DEEPSEEK_API_KEY），请不要粘贴密钥。', field: 'apiKeyEnv' };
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
  for (const [index, row] of (Array.isArray(draft?.models) ? draft.models : []).entries()) {
    const modelId = str(row?.id).trim();
    if (!modelId) return { error: `第 ${index + 1} 个模型缺少模型 ID。`, field: 'models', index };
    if (modelId.length > MODEL_ID_MAX) return { error: `第 ${index + 1} 个模型的 ID 超过 ${MODEL_ID_MAX} 个字符。`, field: 'models', index };
    const name = str(row?.name).trim();
    if(row.reasoningEfforts&&!Object.keys(row.reasoningEfforts).some(key=>key!=='off'))
      return {error:'请为 '+modelId+' 选择至少一个思考档位，或选择不支持思考。',field:'models',index};
    models.push({id:modelId,...(name?{name}:{}),...modelCapabilities(row)});
  }
  if (!models.length && !existing) return { error: '请至少添加一个模型。', field: 'models' };
  if (!targetId) return { error: '没有可写入的配置，请重新读取。' };
  if (!revision) return { error: '缺少配置版本，请重新读取后再保存。' };
  return { body: { targetId, expectedRevision: revision, id, displayName, api, baseURL, apiKeyEnv, models } };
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

/**
 * Rewritten select for this page: a button plus a positioned listbox. Focus stays on the button
 * (aria-activedescendant), so it works the same inside a modal dialog and on the page.
 */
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
  // The state badges are part of the name, so a screen reader hears "修改的配置 桌面共享配置 当前使用".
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
    // Keep focus on the trigger: a mousedown inside the list must not blur it.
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
    // Escape must not reach an enclosing dialog; Tab only dismisses the list.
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
    // Enter and Space also synthesize a click; the key handler already acted.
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

export function mountDshProviders(root, { api, paired = false, confirm = confirmApp } = {}) {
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
  // Insert before the Codex panel so the tablist follows the page heading in every layout.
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

  // ---------- 读取与写入 ----------
  async function load(targetId) {
    if (loading || busy) return false;
    // The first read must land on the config actually in use, whatever the server's own default is.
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
    const active = target && (target.active || target.id === snapshot.activeTargetId);
    if (active) marks.append(badge(doc, '当前使用', 'ok'));
    marks.append(badge(doc, target && !target.writable ? '只读' : '可编辑', target && !target.writable ? 'stop' : undefined));
    fact('来源', source, marks);
    if (target?.path) {
      const path = el(doc, 'span', 'mono dshp-path');
      path.append(pathNodes(doc, target.path));
      path.title = target.path;
      fact('路径', path);
    }
    block.append(facts);

    const notes = [];
    if (target && !target.writable) notes.push(target.note || '此配置只读，不能在此新增或修改供应商。');
    if (target && snapshot.activeTargetId && !active) notes.push('正在修改的不是当前使用的配置；保存只写入所选文件。');
    if (snapshot.bridgeFollowsDesktop) notes.push('DSH 桥跟随桌面共享配置。');
    for (const note of notes) block.append(el(doc, 'p', 'fine dshp-note', note));
    return block;
  }

  function providerRow(provider, writable) {
    const item = el(doc, 'div', 'provider-row');
    item.dataset.kind = 'dsh';
    const copy = el(doc, 'div', 'provider-copy');
    copy.append(el(doc, 'strong', '', provider.displayName || provider.id));
    if (provider.displayName && provider.displayName !== provider.id) copy.append(el(doc, 'small', 'fine mono', provider.id));
    const endpoint = [provider.api, provider.baseURL].filter(Boolean).join(' · ');
    if (endpoint) copy.append(el(doc, 'small', 'fine', endpoint));
    copy.append(el(doc, 'small', 'fine', provider.apiKeyEnv ? '密钥环境变量：' + provider.apiKeyEnv : '未声明密钥环境变量'));
    const count = provider.models.length;
    const preview = provider.models.slice(0, 3).map(model => model.name || model.id).join('、');
    copy.append(el(doc, 'small', 'provider-menu-summary', count ? `${count} 个模型 · ${preview}${count > 3 ? ' 等' : ''}` : '未声明模型'));
    if (provider.extra.length) copy.append(el(doc, 'small', 'fine', '本页不编辑的字段：' + provider.extra.join('、')));
    item.append(avatar(doc, provider.displayName || provider.id), copy);
    if (writable) {
      const actions = el(doc, 'div', 'provider-actions');
      const edit = el(doc, 'button', 'btn small ghost icon-only');
      edit.type = 'button';
      edit.dataset.dshpFocus = 'edit:' + provider.id;
      edit.title = '编辑' + (provider.displayName || provider.id);
      edit.setAttribute('aria-label', '编辑' + (provider.displayName || provider.id));
      edit.append(icon(doc, 'edit', { size: 15 }));
      edit.addEventListener('click', () => openEditor(provider, 'edit:' + provider.id));
      actions.append(edit);
      item.append(actions);
    }
    return item;
  }

  function providersBlock() {
    const target = currentTarget();
    const writable = !!target?.writable && !!snapshot.selectedTargetId;
    const head = el(doc, 'div', 'provider-heading');
    head.append(el(doc, 'h2', 'section-title', '供应商'));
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
    return [head, list];
  }

  // Focus keys are compared as data, never interpolated into a selector.
  const focusTarget = key => [...dshPanel.querySelectorAll('[data-dshp-focus]'), ...tabs.querySelectorAll('[data-dshp-focus]')]
    .find(node => node.dataset.dshpFocus === key) || null;

  function render() {
    const previous = doc.activeElement;
    const key = previous && (dshPanel.contains(previous) || tabs.contains(previous)) ? previous.dataset?.dshpFocus : null;
    openPicker?.close();
    const nodes = [];
    const head = el(doc, 'div', 'dshp-head');
    const refresh = refreshButton(doc, '重新读取 DSH 供应商');
    refresh.dataset.dshpFocus = 'refresh';
    refresh.disabled = loading || busy;
    refresh.addEventListener('click', () => { void load(snapshot?.selectedTargetId); });
    head.append(el(doc, 'h2', 'section-title', 'DSH 供应商'), refresh);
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
      // A re-render must not move focus: the same control, or the nearest surviving one.
      const next = focusTarget(key) || focusTarget('add') || focusTarget('picker');
      next?.focus({ preventScroll: true });
    }
  }

  // ---------- 编辑弹窗 ----------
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
  const body = el(doc, 'div', 'provider-editor-body');
  const writeTo = el(doc, 'p', 'fine dshp-write-to');

  const field = (name, labelText, input, hintText) => {
    input.id = 'dshp-field-' + name;
    input.name = name;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'none');
    const label = el(doc, 'label', 'provider-field');
    label.append(el(doc, 'span', '', labelText), input);
    if (hintText) {
      const hint = el(doc, 'small', 'fine', hintText);
      hint.id = input.id + '-hint';
      input.setAttribute('aria-describedby', hint.id);
      label.append(hint);
    }
    return label;
  };
  const idInput = el(doc, 'input');
  idInput.type = 'text';
  const nameInput = el(doc, 'input');
  nameInput.type = 'text';
  const urlInput = el(doc, 'input');
  urlInput.type = 'url';
  urlInput.inputMode = 'url';
  const envInput = el(doc, 'input');
  envInput.type = 'text';
  const protocolPicker = createListbox(doc, {
    id: 'dshp-protocol-picker',
    label: '协议',
    onPick: value => { if (draft) draft.api = value; },
    onOpenChange: next => { openPicker = next; },
  });
  const modelsHint = el(doc, 'small', 'fine', '每行一个模型，显示名称可留空。顺序与写入配置的顺序一致。');
  modelsHint.id = 'dshp-models-hint';
  const modelsBox = el(doc, 'div', 'dshp-models');
  modelsBox.setAttribute('role', 'group');
  modelsBox.setAttribute('aria-labelledby', 'dshp-models-title');
  modelsBox.setAttribute('aria-describedby', modelsHint.id);
  const modelsTitle = el(doc, 'h3', 'dshp-models-title', '模型');
  const addModel = el(doc, 'button', 'btn small', '添加模型');
  addModel.type = 'button';
  const modelsHead = el(doc, 'div', 'dshp-models-head');
  modelsHead.append(modelsTitle, addModel);
  const errorLine = el(doc, 'p', 'provider-feedback');
  errorLine.setAttribute('role', 'alert');
  const conflictButton = el(doc, 'button', 'btn small', '重新读取并放弃本次修改');
  conflictButton.type = 'button';
  conflictButton.hidden = true;
  const actions = el(doc, 'div', 'provider-dialog-actions');
  const removeButton = el(doc, 'button', 'btn ghost danger', '移除');
  removeButton.type = 'button';
  const cancelButton = el(doc, 'button', 'btn', '取消');
  cancelButton.type = 'button';
  const saveButton = el(doc, 'button', 'btn primary', '保存');
  saveButton.type = 'submit';
  actions.append(removeButton, cancelButton, saveButton);

  body.append(
    writeTo,
    field('id', '供应商 ID', idInput, '保存后不可修改。需要改名时请新增一个供应商，再移除旧项。'),
    field('displayName', '显示名称', nameInput, '留空时显示供应商 ID。'),
    protocolPicker.root,
    field('baseURL', 'API 基础地址', urlInput, '不含账号密码、查询参数或片段的 http(s) 地址。新增供应商必填；已有供应商可留空，沿用原配置。'),
    field('apiKeyEnv', '密钥环境变量名', envInput, '只填环境变量名（如 DEEPSEEK_API_KEY）。密钥本身不会写入配置，也不会显示在这里。'),
    modelsHead,
    modelsHint,
    modelsBox,
  );
  // Errors stay outside the scrolling body so they are visible without scrolling, like the Codex editor.
  form.append(body, errorLine, conflictButton, actions);
  dialog.append(dialogHead, form);
  root.append(dialog);

  const showDialog = () => { if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.open = true; };
  const hideDialog = () => { if (typeof dialog.close === 'function') dialog.close(); else dialog.open = false; };
  const readDraft = () => ({
    id: idInput.value,
    displayName: nameInput.value,
    api: draft?.api || '',
    baseURL: urlInput.value,
    apiKeyEnv: envInput.value,
    models: draft?.models || [],
  });
  const isDirty = () => !!editing && JSON.stringify(readDraft()) !== editing.initial;

  function protocolOptions(current) {
    const rows = snapshot.supportedApis.map(row => ({ id: row.id, label: row.label, badges: [] }));
    if (current && !rows.some(row => row.id === current)) rows.push({ id: current, label: current + '（服务器未列出）', badges: [] });
    return rows;
  }

  function renderModels(focus) {
    const models = draft?.models || [];
    const rows = models.map((model, index) => {
      const row = el(doc, 'div', 'dshp-model-row');
      const idField = el(doc, 'input');
      idField.type = 'text';
      idField.value = model.id;
      idField.placeholder = '模型 ID';
      idField.setAttribute('aria-label', `第 ${index + 1} 个模型的 ID`);
      idField.dataset.modelIndex = String(index);
      idField.dataset.modelControl = 'id';
      idField.addEventListener('input', () => { model.id = idField.value; });
      const nameField = el(doc, 'input');
      nameField.type = 'text';
      nameField.value = model.name;
      nameField.placeholder = '显示名称（可选）';
      nameField.setAttribute('aria-label', `第 ${index + 1} 个模型的显示名称`);
      nameField.dataset.modelIndex = String(index);
      nameField.dataset.modelControl = 'name';
      nameField.addEventListener('input', () => { model.name = nameField.value; });
      const rowActions = el(doc, 'div', 'dshp-model-actions');
      for (const [control, label, glyph, disabled] of [
        ['up', '上移', 'up', index === 0],
        ['down', '下移', 'down', index === models.length - 1],
        ['remove', '移除', 'close', false],
      ]) {
        const button = el(doc, 'button', 'btn small ghost icon-only');
        button.type = 'button';
        button.disabled = disabled;
        button.dataset.modelIndex = String(index);
        button.dataset.modelControl = control;
        button.title = `${label}第 ${index + 1} 个模型`;
        button.setAttribute('aria-label', `${label}第 ${index + 1} 个模型`);
        button.append(icon(doc, glyph, { size: 14 }));
        button.addEventListener('click', () => moveModel(index, control));
        rowActions.append(button);
      }
      row.append(idField, nameField, rowActions, modelOptions(doc,model));
      return row;
    });
    modelsBox.replaceChildren(...rows);
    if (!rows.length) modelsBox.append(el(doc, 'p', 'fine', '尚未添加模型。'));
    if (focus) {
      const target = modelControl(focus.index, focus.control) || modelControl(Math.max(0, focus.index - 1), 'remove');
      (target && !target.disabled ? target : addModel).focus({ preventScroll: true });
    }
  }

  function moveModel(index, control) {
    const models = draft?.models;
    if (!models || !models[index]) return;
    if (control === 'remove') models.splice(index, 1);
    else if (control === 'up' && index > 0) models.splice(index - 1, 0, models.splice(index, 1)[0]);
    else if (control === 'down' && index < models.length - 1) models.splice(index + 1, 0, models.splice(index, 1)[0]);
    else return;
    renderModels({ index, control });
  }

  // One attribute per selector keeps this findable by the project's mini DOM as well as a browser.
  const modelControl = (index, control) => [...modelsBox.querySelectorAll('[data-model-control]')]
    .find(node => node.dataset.modelIndex === String(index) && node.dataset.modelControl === control) || null;

  addModel.addEventListener('click', () => {
    if (!draft) return;
    draft.models.push({ id: '', name: '' });
    renderModels({ index: draft.models.length - 1, control: 'id' });
  });

  function clearError() {
    errorLine.textContent = '';
    errorLine.classList.remove('error');
    conflictButton.hidden = true;
    for (const node of [idInput, nameInput, urlInput, envInput]) node.removeAttribute('aria-invalid');
  }
  function showError(plan) {
    errorLine.textContent = plan.error;
    errorLine.classList.add('error');
    const node = plan.field === 'models'
      ? modelControl(plan.index, 'id')
      : plan.field === 'api' ? protocolPicker.button : { id: idInput, displayName: nameInput, baseURL: urlInput, apiKeyEnv: envInput }[plan.field];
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
    draft = provider
      ? { api: provider.api, models: provider.models.map(model => ({...model})) }
      : { api: '', models: [] };
    idInput.value = provider?.id || '';
    idInput.readOnly = !!provider;
    nameInput.value = provider?.displayName || '';
    urlInput.value = provider?.baseURL || '';
    envInput.value = provider?.apiKeyEnv || '';
    dialogTitle.textContent = provider ? '编辑供应商' : '添加供应商';
    writeTo.replaceChildren(doc.createTextNode('保存到：' + target.label));
    if (target.path) {
      const path = el(doc, 'span', 'mono dshp-path');
      path.append(pathNodes(doc, target.path));
      writeTo.append(doc.createTextNode(' '), path);
    }
    protocolPicker.setOptions(protocolOptions(draft.api), draft.api);
    renderModels();
    removeButton.hidden = !provider;
    clearError();
    editing.initial = JSON.stringify(readDraft());
    showDialog();
    (provider ? nameInput : idInput).focus({ preventScroll: true });
  }

  function closeEditor() {
    if (!editing) return;
    const openerKey = editing.openerKey;
    editing = null;
    draft = null;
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
  for (const node of [idInput, nameInput, urlInput, envInput]) node.addEventListener('input', () => { node.removeAttribute('aria-invalid'); });

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!editing || busy) return;
    clearError();
    if (loading) { showNote('配置正在重新读取，请稍后再保存。'); return; }
    const plan = draftBody(readDraft(), { targetId: editing.targetId, revision: editing.revision, existing: !!editing.id });
    if (plan.error) { showError(plan); return; }
    const { targetId, targetLabel } = editing;
    void mutate(async () => {
      const next = normalizeSnapshot(await api(ENDPOINT + 'save', plan.body));
      snapshot = next;
      closeEditor();
      const mismatch = next.selectedTargetId && next.selectedTargetId !== targetId;
      message = { text: `已保存到「${targetLabel}」。` + (mismatch ? '服务器返回的配置与所选不同，请重新读取确认。' : ''), error: false };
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
      if (editing) closeEditor();
    },
    refresh() {
      if (active && tab === 'dsh' && !busy && !loading) void load(snapshot?.selectedTargetId);
    },
    state: () => ({ tab, snapshot, loading, busy, message, editing: editing && { ...editing }, draft: draft && { ...draft } }),
  };
}
