// DSH provider config sources (local only). Lets the user choose which profile / custom
// cordis.patch.yml files feed the DSH bridge, and whether new runtimes follow source changes.
// Truthful states: saving configures the NEXT runtime; running/reused runtimes keep their version,
// and `pendingRestart` means the running bridge has not loaded this capability yet.
import { el, switchInput } from './format.js';
import { icon, refreshButton } from '../icons.js';

const ACTIVATION = {
  active: { tone: 'ok', label: '已启用', detail: '' },
  pendingRestart: { tone: 'warn', label: '待重启生效', detail: '重启 DSH 桥后，新建任务将使用这些来源。' },
  unavailable: { tone: 'fail', label: '不可用', detail: '当前 DSH 桥不支持配置来源管理。' },
};
const MAX_SOURCES = 8;
const when = iso => { const d = new Date(iso || ''); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };

/** Selection draft → configure body. Pure, so the constraints are testable. An empty selection is valid: built-in providers only. */
export function configureBody(status, draft) {
  const ids = [...draft.selected].filter(id => status?.sources?.some(source => source.id === id));
  if (ids.length > MAX_SOURCES) return { error: `最多选择 ${MAX_SOURCES} 个来源` };
  const invalid = status.sources.filter(source => ids.includes(source.id) && !source.valid);
  if (invalid.length) return { error: `所选来源无效：${invalid.map(source => source.label || source.id).join('、')}` };
  return { body: { sourceIds: ids, autoFollow: !!draft.autoFollow, expectedRevision: status.revision } };
}
/** What the next runtime will use, from the saved effective snapshot (or the selection when none exists yet). */
export function effectiveMode(status) {
  const mode = status?.effective?.mode;
  if (mode === 'builtin' || mode === 'imports') return mode;
  if (status?.effective) return (status.effective.sourceIds || []).length ? 'imports' : 'builtin';
  return (status?.selectedSourceIds || []).length ? 'imports' : 'builtin';
}
/** Providers declared by more than one selected source (backend decides if content differs). */
export function sharedProviders(status, selected) {
  const seen = new Map();
  for (const source of status?.sources || []) if (selected.has(source.id)) for (const provider of source.providers || []) seen.set(provider.id, [...(seen.get(provider.id) || []), source.label || source.id]);
  return [...seen].filter(([, owners]) => owners.length > 1).map(([id, owners]) => ({ id, owners }));
}

export function mountDshConfig(host, { api, onSourcesChanged = () => {} }) {
  const document = host.ownerDocument;
  let status = null, draft = null, busy = false, generation = 0, message = { text: '', error: false };

  const root = el(document, 'section', 'dshcfg settings-card dsh-sources-card');
  host.replaceChildren(root);
  const say = (text, error = false) => { message = { text, error }; render(); };

  function resetDraft() { draft = { selected: new Set(status?.selectedSourceIds || []), autoFollow: !!status?.autoFollow }; }
  const dirty = () => !!status && !!draft && (draft.autoFollow !== !!status.autoFollow || draft.selected.size !== (status.selectedSourceIds || []).length || [...draft.selected].some(id => !status.selectedSourceIds.includes(id)));

  async function call(path, body, done) {
    const mine = ++generation; busy = true; render();
    try {
      const result = await api(path, body); if (mine !== generation) return;
      status = result; resetDraft(); if (done) message = { text: done, error: false };
      if (path.endsWith('/configure') || path.endsWith('/refresh')) onSourcesChanged();
    }
    catch (error) {
      if (mine !== generation) return;
      // Known not-executed errors (409 revision/provider conflict, 400, 503) are shown as-is; nothing is retried.
      const hint = error.code === 'SOURCE_CONFLICT' ? '（同一 provider 在所选来源中内容不同，请只保留其一）' : /revision/i.test(error.code || '') ? '（配置已在别处变更，已重新读取，请检查后再保存）' : '';
      message = { text: `${error.message}${hint}`, error: true };
      if (/revision/i.test(error.code || '')) { busy = false; await load(); return; }
    } finally { if (mine === generation) { busy = false; render(); } }
  }
  const load = () => call('/api/dsh/config-sources/status', {});

  function header() {
    const head = el(document, 'div', 'dshcfg-head');
    const titles = el(document, 'div');
    const heading=el(document,'h2','section-title card-title');
    heading.append(icon(document,'folder'),document.createTextNode('DSH 模型来源'));
    titles.append(heading);
    const reload=refreshButton(document,'重新读取状态');
    reload.disabled = busy; reload.addEventListener('click', () => { message = { text: '', error: false }; load(); });
    head.append(titles, reload);
    return head;
  }
  function activationBanner() {
    const state = ACTIVATION[status.activation?.state] || ACTIVATION.unavailable;
    const box = el(document, 'div', 'dshcfg-activation'); box.dataset.tone = state.tone; box.setAttribute('role', 'status');
    const line = el(document, 'div', 'dshcfg-activation-line');
    line.append(el(document, 'span', 'agent-state', state.label), el(document, 'span', 'fine', status.policy === 'new-runtime-only' ? '新任务生效' : ''));
    box.append(line);
    if(state.detail)box.append(el(document, 'p', '', state.detail));
    if (status.drift) box.append(el(document, 'p', 'dshcfg-warn', status.autoFollow ? '来源文件已更新，下次新建任务时读取。' : '来源文件有更新。自动跟随已关闭，可手动更新快照。'));
    if (status.error) box.append(el(document, 'p', 'inline-error', status.error.message || String(status.error)));
    const eff = status.effective;
    const mode = effectiveMode(status);
    const facts = el(document, 'dl', 'dsh-source-facts');
    const fact = (k, v) => {const group=el(document,'div');group.append(el(document,'dt','',k),el(document,'dd','',v));facts.append(group);};
    fact('使用的模型来源', mode === 'builtin' ? 'DSH 内置' : 'DSH 内置及所选来源');
    if (eff && mode === 'imports') fact('已导入', `${(eff.sourceIds || []).length} 个来源 · ${eff.providerCount ?? '—'} 个模型服务`);
    if(eff?.generatedAt)fact('上次更新',when(eff.generatedAt));
    box.dataset.mode = mode;
    box.append(facts);
    return box;
  }
  function builtinRow() {
    // Explicit "built-in only" choice: an empty selection, saved like any other.
    const row = el(document, 'li', 'dshcfg-source dshcfg-builtin'); row.dataset.valid = 'true';
    const label = el(document, 'label', 'dshcfg-pick');
    const box = el(document, 'input'); box.type = 'radio'; box.name = box.id = 'dshcfg-builtin'; box.checked = draft.selected.size === 0; box.disabled = busy;
    box.addEventListener('change', () => { if (box.checked) { draft.selected.clear(); message = { text: '', error: false }; render(box.id); } });
    const text = el(document, 'div', 'dshcfg-source-text');
    const name = el(document, 'div', 'dshcfg-source-name'); name.append(el(document, 'strong', '', '使用 DSH 默认服务配置'));
    text.append(name); label.append(text, box); row.append(label);
    return row;
  }
  function sourceRow(source, index) {
    const row = el(document, 'li', 'dshcfg-source'); row.dataset.valid = String(!!source.valid);
    const label = el(document, 'label', 'dshcfg-pick');
    const box = switchInput(document); box.id = 'dshcfg-source-' + index; box.checked = draft.selected.has(source.id); box.disabled = busy || (!source.valid && !box.checked);
    box.setAttribute('aria-label', source.label || source.id);
    box.setAttribute('aria-describedby',source.valid ? box.id+'-path' : box.id+'-path '+box.id+'-detail');
    box.addEventListener('change', () => { if (box.checked) draft.selected.add(source.id); else draft.selected.delete(source.id); message = { text: '', error: false }; render(source.valid ? box.id : 'dshcfg-builtin'); });
    const text = el(document, 'div', 'dshcfg-source-text');
    const name = el(document, 'div', 'dshcfg-source-name');
    name.append(el(document, 'strong', '', source.label || source.id), el(document, 'span', 'plan-badge', source.kind === 'profile' ? '配置文件' : source.kind === 'desktop' ? '桌面' : '自定义'));
    if (!source.valid) { const bad = el(document, 'span', 'agent-state', '无效'); bad.dataset.tone = 'fail'; name.append(bad); }
    const path = el(document, 'div', 'dshcfg-path mono', source.path || ''); path.title = source.path || ''; path.id = box.id + '-path';
    const meta = el(document, 'div', 'fine'); meta.id = box.id + '-detail';
    meta.textContent = source.valid ? '' : (source.error?.message || '无法读取或校验');
    text.append(name, path);
    if(!source.valid)text.append(meta);
    if (source.valid && source.providers?.length) {
      const list = el(document, 'ul', 'dshcfg-providers');
      for (const provider of source.providers.slice(0,12)) {
        const item=el(document,'li');
        item.title=[provider.api,provider.baseURL].filter(Boolean).join(' · ');
        item.append(el(document,'span','mono',provider.id),el(document,'span','fine',(provider.modelCount??'—')+' 个模型'));
        list.append(item);
      }
      text.append(list);
    }
    label.append(text, box); row.append(label);
    return row;
  }
  function sourceDetails() {
    const list=el(document,'dl','kv');
    const fact=(label,value)=>list.append(el(document,'dt','',label),el(document,'dd','',value));
    if(status.effective?.revision)fact('快照版本',status.effective.revision);
    for(const source of status.sources||[]){
      const version=[source.modifiedAt&&when(source.modifiedAt),source.hash].filter(Boolean).join(' · ');
      if(version)fact(source.label||source.id,version);
      for(const provider of source.providers||[]){
        const endpoint=[provider.api,provider.baseURL].filter(Boolean).join(' · ');
        if(endpoint)fact(provider.id,endpoint);
      }
    }
    if(!list.children.length)return null;
    const details=el(document,'details','dsh-source-details');
    details.append(el(document,'summary','','配置文件与接口详情'),list);
    return details;
  }
  function render(focusId) {
    root.replaceChildren(header());
    if (!status) { root.append(el(document, 'p', busy ? 'empty-line loading-label' : 'empty-line', busy ? '正在读取模型来源…' : '尚未读取')); appendMessage(); return; }
    if (!status.available) { root.append(el(document, 'p', 'empty-line', status.error?.message || '当前未读取到模型来源。MCP 连接状态见上方。')); appendMessage(); return; }
    root.append(activationBanner());
    const list = el(document, 'ul', 'dshcfg-sources');
    list.append(builtinRow());
    (status.sources || []).forEach((source, index) => list.append(sourceRow(source, index)));
    if (!(status.sources || []).length) list.append(el(document, 'li', 'empty-line', '尚未发现其他配置文件。'));
    root.append(list);
    const shared = sharedProviders(status, draft.selected);
    if (shared.length) root.append(el(document, 'p', 'dshcfg-warn', `多个来源声明了同一 provider：${shared.map(row => `${row.id}（${row.owners.join('、')}）`).join('；')}。内容相同会去重，不同会被拒绝保存。`));
    const follow = el(document, 'label', 'pref-row');
    const followText = el(document, 'div'); followText.append(el(document, 'strong', '', '自动跟随来源更新'), el(document, 'small', 'fine', draft.autoFollow ? '新建任务前读取所选文件。' : '使用上次保存的快照，可手动更新。'));
    const toggle = switchInput(document); toggle.id = 'dshcfg-auto-follow'; toggle.checked = draft.autoFollow; toggle.disabled = busy; toggle.setAttribute('aria-label', '自动跟随来源更新');
    toggle.addEventListener('change', () => { draft.autoFollow = toggle.checked; render(toggle.id); });
    follow.append(followText, toggle);
    const actions = el(document, 'div', 'work-row');
    const save = el(document, 'button', 'btn primary', '保存选择'); save.type = 'button'; save.disabled = busy || !dirty();
    save.addEventListener('click', () => {
      const plan = configureBody(status, draft); if (plan.error) { say(plan.error, true); return; }
      const what = plan.body.sourceIds.length ? '' : '使用 DSH 默认服务配置';
      call('/api/dsh/config-sources/configure', plan.body, status.activation?.state === 'active' ? `已保存${what ? '为' + what : ''}：之后新建的 runtime 生效，运行中的任务不受影响。` : `已保存${what ? '为' + what : '配置'}；重启 DSH 桥后才会对新 runtime 生效。`);
    });
    const revert = el(document, 'button', 'btn', '撤销修改'); revert.type = 'button'; revert.disabled = busy || !dirty(); revert.addEventListener('click', () => { resetDraft(); message = { text: '', error: false }; render(); });
    const refresh = el(document, 'button', 'btn', '立即更新快照'); refresh.type = 'button'; refresh.disabled = busy || dirty() || !(status.selectedSourceIds || []).length;
    refresh.title = dirty() ? '先保存或撤销当前修改' : !(status.selectedSourceIds || []).length ? '尚未导入额外配置文件，无需重新读取' : '重新读取所选文件，下次启动 DSH 任务环境时生效';
    refresh.addEventListener('click', () => call('/api/dsh/config-sources/refresh', {}, '快照已更新；只影响之后新建的 runtime。'));
    actions.append(save, revert, refresh);
    const controls = el(document, 'div', 'dsh-source-controls'); controls.append(follow, actions);
    const register = el(document, 'form', 'dshcfg-register');
    const input = el(document, 'input'); input.placeholder = '自定义 cordis.patch.yml 的绝对路径'; input.setAttribute('aria-label', '自定义配置文件路径'); input.autocomplete = 'off'; input.spellcheck = false; input.disabled = busy;
    const add = el(document, 'button', 'btn', '注册来源'); add.type = 'submit'; add.disabled = busy;
    register.append(icon(document, 'file', { size: 16 }), input, add);
    register.addEventListener('submit', event => { event.preventDefault(); const path = input.value.trim(); if (!path) return; call('/api/dsh/config-sources/register', { path }, '已注册并校验，选中后保存才会使用。'); });
    root.append(register, controls);
    const details=sourceDetails();
    if(details)root.append(details);
    appendMessage();
    if (focusId) root.querySelector('#' + focusId)?.focus({ preventScroll: true });
  }
  function appendMessage() { if (!message.text) return; const p = el(document, 'p', message.error ? 'inline-error' : 'fine', message.text); p.setAttribute('role', 'status'); root.append(p); }
  render();
  return { activate() { message = { text: '', error: false }; load(); }, deactivate() { generation++; busy = false; }, snapshot: () => ({ status, draft }) };
}
