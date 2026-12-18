import {formatBalance} from '../account-quota.js';
import { icon } from '../icons.js';
import { mountAccountLoginPanel } from '../account-login-panel.js';
import { confirmApp } from '../app-confirm-dialog.js';
import { mountProviderQuotas } from './provider-quota.js';
import { mountProviderModelEditor } from './provider-model-editor.js';
import { mountDshProviders } from './dsh-providers.js';

const avatarHues = [209, 165, 263, 25, 344, 188, 229, 102];

function providerAvatar(doc, profile) {
  const seed = profile.id || profile.email || profile.name;
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
  const mark = doc.createElement('span');
  mark.className = 'provider-mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.style.setProperty('--avatar-hue', avatarHues[hash % avatarHues.length]);
  const initial = profile.name.normalize('NFC').match(/[\p{L}\p{N}]\p{M}*/u)?.[0];
  if (initial) mark.textContent = initial.toUpperCase();
  else mark.append(icon(doc, profile.kind === 'official' ? 'user' : 'terminal', {size:16}));
  return mark;
}

export function mountProvidersView(root, { api, paired, onBalance=()=>{}, onDshChanged=()=>{} }) {
  const doc = root.ownerDocument;
  const $ = id => root.querySelector('#' + id);
  $('provider-paired').hidden = !paired;
  $('providers-local').hidden = paired;
  // Codex / DSH 分页由 DSH 模块持有；配对（手机）模式下它不提供任何控件。
  const dshProviders = mountDshProviders(root, { api, paired, onChange: onDshChanged });
  if (paired) return { activate() {}, deactivate() {}, updateLogin() {}, refresh() {} };

  const editor = $('provider-editor'), form = $('provider-form'), fields = form.elements;
  const loginDialog = $('provider-login-dialog');
  const pasteDialog = $('provider-paste-dialog'), paste = $('provider-paste-data');
  const local = $('providers-local'), feedback = $('provider-status');
  const backupName = 'codecang-providers.json';
  const call = (action, body = {}) => api('/api/providers/' + action, body);
  let active = false, busy = false, generation = 0, readSequence = 0;
  let snapshot, editing = null, confirmation;
  const login = mountAccountLoginPanel($('provider-login'), {
    api, provider: true, onAccountChanged: () => refresh(),
  });
  const make = (tag, text, className) => {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const quotas = mountProviderQuotas({ make, read: (id, fresh) => call('quota', fresh ? { id, fresh:true } : { id }) });
  const testDialog = $('provider-test-dialog'), testMode = $('provider-test-mode'), testModel = $('provider-test-model');
  const testModelField = $('provider-test-model-field'), manualModel = $('provider-test-model-id'), testRun = $('provider-test-run');
  let testTarget, testGeneration = 0;
  function testOptions() {
    const inference = testMode.value === 'response';
    testModelField.hidden = !inference;
    manualModel.hidden = !inference || Boolean(testModel.value);
    manualModel.required = !manualModel.hidden;
    manualModel.disabled = manualModel.hidden || testRun.disabled;
  }
  function setTestModels(keepSelection = false) {
    const ids = [...new Set([...testTarget.menu, ...testTarget.listed])];
    const previous = testModel.value;
    const wasManual = !previous && (!testModel.hidden || manualModel.value);
    const options = ids.map(id => new Option(id, id));
    testModel.replaceChildren(...options, new Option('手动填写模型 ID', ''));
    if (keepSelection && (wasManual || ids.includes(previous))) testModel.value = previous;
    testModel.hidden = !ids.length;
    testModelField.querySelector('label').htmlFor = testModel.hidden ? manualModel.id : testModel.id;
    testOptions();
  }
  function openTest(profile, connection, menu = []) {
    testGeneration++;
    testTarget = { connection, menu, listed:[] };
    $('provider-test-target').textContent = profile.name || connection.baseUrl;
    testMode.value = 'models';
    manualModel.value = '';
    testRun.disabled = testMode.disabled = testModel.disabled = false;
    $('provider-test-result').textContent = '';
    setTestModels();
    testDialog.showModal();
  }
  testMode.addEventListener('change',testOptions);
  testModel.addEventListener('change',testOptions);
  $('provider-test-form').addEventListener('input',()=>{ $('provider-test-result').textContent = ''; });
  testDialog.addEventListener('close',()=>{testGeneration++;testTarget=null;});
  $('provider-test-form').addEventListener('submit',async event=>{
    event.preventDefault();
    const result=$('provider-test-result');
    if(!testTarget||testRun.disabled)return;
    const ticket=testGeneration,mode=testMode.value;
    const input={...testTarget.connection,mode,...(mode==='response'?{model:testModel.value||manualModel.value.trim()}:{})};
    testRun.disabled=testMode.disabled=testModel.disabled=manualModel.disabled=true;
    result.classList.remove('error');result.textContent='正在测试…';
    try{
      const answer=await call('test',input);
      if(ticket!==testGeneration)return;
      if (mode === 'models') {
        if (answer.models) {
          testTarget.listed = answer.models;
          setTestModels(true);
        }
        result.textContent = '已连接，读取到 '+answer.count+' 个模型。';
      } else result.textContent = answer.model+' 已返回文本回复。';
    }catch(error){if(ticket===testGeneration){result.textContent=error.message;result.classList.add('error');}}
    finally{if(ticket===testGeneration){testRun.disabled=testMode.disabled=testModel.disabled=false;testOptions();}}
  });
  function button(label, action) {
    const node = make('button', label, 'btn small');
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }
  function status(text = '', error = false) {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
    feedback.classList.remove('loading-label');
  }
  function errorTarget() {
    if (pasteDialog.open) return $('provider-paste-error');
    if (editor.open) return $('provider-form-error');
    if (loginDialog.open) return $('provider-login-error');
    return null;
  }
  function setBusy(value) {
    busy = value;
    local.inert = value;
    form.inert = value;
    $('provider-paste-form').inert = value;
    root.setAttribute('aria-busy', String(value));
  }
  async function mutate(work) {
    if (!active || busy) return;
    const visit = generation;
    const here = () => active && generation === visit;
    ++readSequence;
    setBusy(true);
    status();
    const target = errorTarget();
    if (target) target.textContent = '';
    try { await work(here); }
    catch (error) {
      if (here()) {
        if (target && target === errorTarget()) target.textContent = error.message;
        else status(error.message, true);
      }
    } finally { if (generation === visit) setBusy(false); }
  }
  function row(profile) {
    const current = snapshot.activeId === profile.id;
    const item = make('div', '', 'provider-row');
    item.dataset.kind=profile.kind;
    item.dataset.current=String(current);
    const mark = providerAvatar(doc, profile);
    const copy = make('div', '', 'provider-copy');
    const name = make('strong', profile.name);
    copy.append(name);
    let detail = profile.kind === 'api' ? profile.baseUrl : profile.email !== profile.name ? profile.email : '';
    if (profile.kind === 'official') detail = [detail, profile.currentLogin && '本机已登录'].filter(Boolean).join(' · ');
    if (profile.id === null) detail = '本机已登录';
    if (detail) copy.append(make('small', detail, 'fine'));
    if (profile.subscriptionUntil || profile.subscriptionStart || profile.subscriptionCheckedAt) {
      const date = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'short',day:'numeric'});
      const details=make('details','','provider-dates'),summary=make('summary','','provider-subscription');
      summary.append(icon(doc,'calendar',{size:14}),doc.createTextNode(profile.subscriptionUntil
        ? (Date.parse(profile.subscriptionUntil)<Date.now()?'订阅到期日 ':'订阅有效至 ')+date.format(Date.parse(profile.subscriptionUntil)) : '订阅详情'),icon(doc,'down',{size:12}));
      details.append(summary);
      const stamp=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'});
      for(const [label,value] of [['本期开始',profile.subscriptionStart],['本期到期',profile.subscriptionUntil],['账号记录更新',profile.subscriptionCheckedAt]]) {
        if(value)details.append(make('div',label+' · '+stamp.format(Date.parse(value))));
      }
      copy.append(details);
    }
    if (profile.kind==='api' && profile.models?.length) {
      const id=profile.models[0],info=profile.modelMetadata?.[id];
      copy.append(make('small',profile.models.length+' 个模型 · 默认模型：'+(info?.displayName||id),'provider-menu-summary'));
    }
    let quota, accountAction;
    if (profile.kind === 'official' || (profile.id === null && snapshot.defaultAccount)) {
      const account = profile.id === null ? snapshot.defaultAccount : profile;
      accountAction = button('刷新额度',()=>quotas.refresh(quota));
      accountAction.classList.add('ghost');
      accountAction.prepend(icon(doc,'refresh',{size:15}));
      accountAction.setAttribute('aria-label','刷新'+profile.name+'的额度');
      quota = quotas.attach(name, { ...account, id: profile.id }, accountAction);
      item.classList.add('provider-account-row');
    }
    const actions = make('div', '', 'provider-actions');
    if (current) {
      const flag = make('span', '使用中', 'provider-current');
      flag.prepend(icon(doc, 'check', { size: 15 })); actions.append(flag);
    } else {
      const use = button('切换', () => mutate(async here => {
        const result = await call('activate', { id: profile.id });
        if (here()) { render(result); status('正在使用' + profile.name + '。'); }
      }));
      use.setAttribute('aria-label', '切换到' + profile.name);
      use.classList.add('provider-switch');actions.append(use);
    }
    if(accountAction)actions.append(accountAction);
    else {
      if(profile.kind==='api'&&profile.hasApiKey){
        const value=make('small','','provider-menu-summary');value.setAttribute('role','status');copy.append(value);
        const read=button('查询余额',async()=>{
          if(read.disabled)return;
          read.disabled=true;value.textContent='正在读取余额…';
          try{
            const data=await call('balance',{id:profile.id});
            value.textContent=data.balances?.length?'余额 '+formatBalance(data.balances):data.reason||'无法读取余额。';
            onBalance(profile.id);
            read.textContent='刷新余额';
          }catch(error){value.textContent=error.message;}
          finally{read.disabled=false;}
        });
        read.classList.add('ghost');actions.append(read);
      }
      const test=button('测试连接',()=>openTest(profile,{id:profile.id,baseUrl:profile.baseUrl},profile.models));
      test.classList.add('ghost');test.prepend(icon(doc,'activity',{size:15}));test.setAttribute('aria-label','测试'+profile.name+'的连接');
      actions.append(test);
    }
    if (profile.id !== null) {
      if (profile.kind === 'official') {
        const download = button('导出账号配置', () => exportProfiles(profile));
        download.classList.add('ghost','icon-only');
        download.replaceChildren(icon(doc,'download',{size:16}));
        download.title='导出账号配置';
        download.setAttribute('aria-label', '导出'+profile.name+'的账号配置');
        actions.append(download);
      }
      const edit = button('编辑', () => openEditor(profile));
      edit.classList.add('ghost','icon-only');edit.replaceChildren(icon(doc,'edit',{size:15}));edit.title='编辑'+profile.name;
      edit.setAttribute('aria-label', '编辑' + profile.name); actions.append(edit);
    }
    item.append(mark, copy);
    if (quota) item.append(quota);
    item.append(actions);
    return item;
  }
  function render(data) {
    quotas.clear();
    snapshot = data;
    $('provider-warning').textContent = data.warning || '';
    const selected=data.profiles.find(p=>p.id===data.activeId);
    $('provider-source').textContent=selected?'当前使用 · '+selected.name:'当前使用 Codex 本机设置';
    $('provider-use-local').hidden=data.activeId===null;
    for (const kind of ['official', 'api']) {
      const list = $('provider-' + kind + '-list');
      const profiles = data.profiles.filter(p => p.kind === kind);
      if(kind==='official'&&data.defaultAccount)profiles.unshift({id:null,kind,name:data.defaultAccount.email||'本机登录账号',...data.defaultAccount});
      list.replaceChildren(...profiles.map(row));
      if (!profiles.length && !(kind === 'official' && data.defaultAccount)) list.append(make('p', kind === 'api' ? '尚未添加自定义API。' : '尚未添加官方账号。', 'provider-empty'));
    }
  }
  async function refresh() {
    if (!active || busy) return;
    const sequence = ++readSequence;
    status(snapshot ? '正在刷新供应商…' : '正在读取供应商…');
    feedback.classList.add('loading-label');
    try {
      const result = await call('list');
      if (active && sequence === readSequence) { render(result); status(); }
    } catch (error) {
      if (active && sequence === readSequence) status('读取供应商失败。' + error.message, true);
    }
  }
  function showPanel(models) {
    $('provider-connection-panel').hidden=models;
    $('provider-model-panel').hidden=!models;
    $('provider-connection-tab').setAttribute('aria-pressed',String(!models));
    $('provider-model-tab').setAttribute('aria-pressed',String(models));
    form.querySelector('.provider-editor-body').scrollTop=0;
  }
  function draftConnection() {
    const key=fields.apiKey.value.trim();
    return {baseUrl:fields.baseUrl.value.trim(),...(editing?.id?{id:editing.id}:{}),...(key?{apiKey:key}:{})};
  }
  const models = mountProviderModelEditor(form,{
    readModels:params=>call('models',params),
    connection:draftConnection,
    showModels:()=>showPanel(true),
    feedback:(message,error=false)=>{
      const node=$('provider-discovery-status');node.textContent=message;node.classList.toggle('error',error);
    },
  });
  $('provider-connection-tab').addEventListener('click',()=>showPanel(false));
  $('provider-editor-test').addEventListener('click',()=>{
    if(!fields.baseUrl.reportValidity())return;
    openTest({kind:'api',name:fields.name.value.trim()},draftConnection(),models.testModelIds);
    const target = testTarget;
    models.pending?.then(found => {
      if (found && target === testTarget) {
        target.menu = models.testModelIds;
        setTestModels(true);
      }
    }, () => {}); // Discovery errors are already shown in the editor.
  });
  $('provider-use-local').addEventListener('click',()=>mutate(async here=>{
    const result=await call('activate',{id:null});
    if(here()){render(result);status('已恢复 Codex 本机设置。');}
  }));
  $('provider-model-tab').addEventListener('click',()=>{showPanel(true);models.auto();});
  for(const field of [fields.baseUrl,fields.apiKey])field.addEventListener('input',models.connectionChanged);
  const endpointFields=$('provider-endpoint-fields');
  let automaticRead;
  endpointFields.addEventListener('focusout',event=>{
    clearTimeout(automaticRead);
    if(endpointFields.contains(event.relatedTarget)||event.relatedTarget?.closest?.('[data-provider-close],#provider-remove'))return;
    // Showing feedback resizes the centered dialog. Let the pointer's click
    // reach its original target before starting a read on focus departure.
    automaticRead=setTimeout(()=>{if(editor.open&&!testDialog.open&&doc.hasFocus()&&!endpointFields.contains(doc.activeElement))models.auto();},200);
  });
  form.addEventListener('invalid',event=>{if($('provider-connection-panel').contains(event.target))showPanel(false);},true);
  function openEditor(profile = { kind: 'api', models: [] }) {
    editing = profile;
    const isApi = profile.kind === 'api';
    form.reset();
    $('provider-form-error').textContent = '';
    $('provider-editor-title').textContent = profile.id ? '编辑'+profile.name : '添加自定义API';
    fields.name.value = profile.name || '';
    fields.baseUrl.value = profile.baseUrl || '';
    fields.baseUrl.required = isApi;
    editor.classList.toggle('provider-api-editor',isApi);
    for (const label of form.querySelectorAll('[data-api-field]')) label.hidden = !isApi;
    models.reset(profile);showPanel(false);
    $('provider-key-hint').textContent = profile.hasApiKey ? '已保存密钥。留空沿用，输入新密钥即可替换。' : '服务无需认证时可以留空。';
    const remove = $('provider-remove');
    remove.hidden = !profile.id;
    remove.disabled = !!profile.id && profile.id === snapshot?.activeId;
    remove.title = remove.disabled ? '切换到其他供应商后即可移除。' : '';
    editor.showModal();
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!editing) return;
    const { id, kind } = editing;
    const body = { id, kind, name: fields.name.value.trim() };
    if (kind === 'api') Object.assign(body,draftConnection());
    void mutate(async here => {
      if (kind==='api') {
        if(models.pending || !models.length&&!models.discovered){
          try { await (models.pending||models.discover()); }
          catch(error){showPanel(true);if(!models.length)$('provider-manual-ids').open=true;throw error;}
        }
        if(!here())return;
        if(!models.length){showPanel(true);throw new Error(models.discovered?'请从已发现的模型中选择要加入菜单的模型。':'请获取模型或手动填写一个模型 ID。');}
        Object.assign(body,models.payload());
      }
      const data = await call('save', body);
      if (here()) { render(data); editor.close(); status('已保存供应商。'); }
    });
  });
  $('provider-remove').addEventListener('click', async () => {
    const profile = editing;
    if (!profile?.id || busy || !await confirmApp(doc, '从供应商列表移除「' + profile.name + '」？', {
      titleText: '移除供应商', acceptText: '移除', danger: true, signal: confirmation.signal,
    })) return;
    await mutate(async here => {
      const result = await call('remove', { id: profile.id });
      if (here()) { render(result); editor.close(); status('已移除供应商。'); }
    });
  });
  $('provider-add-api').addEventListener('click', () => openEditor());
  $('provider-add-official').addEventListener('click', () => {
    $('provider-login-error').textContent = ''; loginDialog.showModal(); void login.activate();
  });
  loginDialog.addEventListener('close', () => login.deactivate());
  editor.addEventListener('close', () => { clearTimeout(automaticRead);editing = null; models.close();form.reset(); });
  for (const close of root.querySelectorAll('[data-provider-close]')) {
    close.addEventListener('click', () => { if (!busy) close.closest('dialog').close(); });
  }
  for (const dialog of [editor, loginDialog, pasteDialog]) dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('providers-refresh').addEventListener('click', refresh);
  async function importProfiles(type, data, here) {
    if (!here()) return;
    if (type === 'backup') {
      if (data?.format !== 'codecang-provider-profiles') throw new Error('请选择码舱导出的供应商备份 JSON。');
      if (!await confirmApp(doc, '将合并备份中的供应商，同一供应商的设置可能被更新。', {
        titleText:'导入码舱备份', acceptText:'导入', signal:confirmation.signal,
      })) return;
    }
    const result = await call('import', {type, data});
    if (!here()) return;
    render(result);
    if (pasteDialog.open) pasteDialog.close();
    if (loginDialog.open) loginDialog.close();
    status(type === 'backup' ? '已导入码舱供应商备份。' : '已导入账号认证。');
  }
  function readImportJson(value, type) {
    try { return JSON.parse(value.trim()); }
    catch { throw new Error(type === 'backup' ? '请选择码舱导出的供应商备份 JSON。' : '请提供有效的账号认证 JSON。'); }
  }
  $('provider-paste-auth').addEventListener('click',()=>{
    $('provider-paste-error').textContent='';paste.value='';pasteDialog.showModal();paste.focus();
  });
  pasteDialog.addEventListener('close',()=>{paste.value='';});
  $('provider-paste-form').addEventListener('submit',event=>{
    event.preventDefault();
    void mutate(async here=>{
      const value=paste.value.trim();
      if(new Blob([value]).size>8*1024*1024)throw new Error('导入内容超过 8 MB。');
      await importProfiles('official',readImportJson(value,'official'),here);
    });
  });
  for (const [type, buttonId, fileId] of [
    ['backup', 'providers-import', 'provider-backup-file'],
    ['official', 'provider-import-auth', 'provider-auth-files'],
  ]) {
    const file = $(fileId);
    $(buttonId).addEventListener('click', () => file.click());
    file.addEventListener('change', () => {
      const selected = Array.from(file.files); file.value = '';
      if (!selected.length) return;
      void mutate(async here => {
        if (selected.reduce((sum,f)=>sum+f.size,0) > 8 * 1024 * 1024) throw new Error('文件总大小超过 8 MB。');
        const rows = await Promise.all(selected.map(async f => readImportJson(await f.text(), type)));
        await importProfiles(type, type === 'backup' ? rows[0] : rows.flat(), here);
      });
    });
  }
  $('providers-export').addEventListener('click', () => exportProfiles());
  async function exportProfiles(profile) {
    const warning=profile?'此 JSON 包含 '+profile.name+' 的登录凭据，仅供本人备份。请勿分享或上传。':'此 JSON 文件包含可直接使用的登录凭据和 API 密钥。请保存到仅自己可访问的位置。';
    if (busy || !await confirmApp(doc, warning, {
      titleText: profile?'导出账号配置':'导出码舱备份', acceptText: '导出', signal: confirmation.signal,
    })) return;
    await mutate(async here => {
      const data = await call('export', { confirmed: true, ...(profile?{id:profile.id}:{}) });
      if (!here()) return;
      const link = doc.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
      link.download = profile?'codecang-account.json':backupName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      status('已发起备份下载。');
    });
  }
  return {
    activate() {
      active = true;
      confirmation ??= new AbortController();
      dshProviders.activate();
      return refresh();
    },
    deactivate() {
      if (!active) return;
      active = false; ++generation; ++readSequence;
      dshProviders.deactivate();
      quotas.clear();
      confirmation?.abort(); confirmation = null;
      if (editor.open) editor.close();
      if (testDialog.open) testDialog.close();
      if (pasteDialog.open) pasteDialog.close();
      if (loginDialog.open) loginDialog.close();
      login.deactivate();
      setBusy(false);
    },
    updateLogin(event) {
      if (loginDialog.open) login.update(event);
      else if (event?.state === 'completed') void refresh();
    },
    refresh() {
      dshProviders.refresh();
      return refresh();
    },
  };
}
