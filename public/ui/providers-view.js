import { icon } from '../icons.js';
import { mountAccountLoginPanel } from '../account-login-panel.js';
import { confirmApp } from '../app-confirm-dialog.js';
import { mountProviderQuotas } from './provider-quota.js';
import { mountProviderModelEditor } from './provider-model-editor.js';

export function mountProvidersView(root, { api, paired }) {
  const doc = root.ownerDocument;
  const $ = id => root.querySelector('#' + id);
  $('provider-paired').hidden = !paired;
  $('providers-local').hidden = paired;
  if (paired) return { activate() {}, deactivate() {}, updateLogin() {}, refresh() {} };

  const editor = $('provider-editor'), form = $('provider-form'), fields = form.elements;
  const loginDialog = $('provider-login-dialog'), file = $('provider-file');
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
    const mark = make('span', '', 'provider-mark');
    mark.append(icon(doc, profile.kind === 'official' ? 'user' : profile.kind === 'api' ? 'terminal' : 'computer'));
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
        ? '订阅有效至 '+date.format(Date.parse(profile.subscriptionUntil)) : '订阅详情'),icon(doc,'down',{size:12}));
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
      const test=button('测试连接',()=>openTest(profile,{id:profile.id,baseUrl:profile.baseUrl},profile.models));
      test.classList.add('ghost');test.prepend(icon(doc,'activity',{size:15}));test.setAttribute('aria-label','测试'+profile.name+'的连接');
      actions.append(test);
    }
    if (profile.id !== null) {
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
  function closeImport(){
    if(pasteDialog.open)pasteDialog.close();
    if(loginDialog.open)loginDialog.close();
  }
  async function importProfiles(data,here){
    const rows=Array.isArray(data)?data:[data];
    if(rows.some(row=>row?.format==='codecang-provider-profiles')&&!await confirmApp(doc,'将合并备份中的供应商，同一供应商的设置可能被更新。',{
      titleText:'导入供应商备份',acceptText:'导入',signal:confirmation.signal,
    }))return;
    const result=await call('import',{data});
    if(here()){render(result);closeImport();status('导入完成。');}
  }
  for(const id of ['providers-paste','provider-paste-auth'])$(id).addEventListener('click',()=>{
    $('provider-paste-error').textContent='';paste.value='';pasteDialog.showModal();paste.focus();
  });
  pasteDialog.addEventListener('close',()=>{paste.value='';});
  $('provider-paste-form').addEventListener('submit',event=>{
    event.preventDefault();
    void mutate(async here=>{
      const value=paste.value.trim();if(!value)throw new Error('请粘贴认证 JSON 或分享链接。');
      if(new Blob([value]).size>8*1024*1024)throw new Error('导入内容超过 8 MB。');
      let data=value;
      if(value.startsWith('{')||value.startsWith('[')){
        try{data=JSON.parse(value);}catch{/* TOML can also begin with a table header. */}
      }
      await importProfiles(data,here);
    });
  });
  for (const id of ['providers-import', 'provider-import-auth']) $(id).addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const selected = Array.from(file.files); file.value = '';
    if (!selected.length) return;
    void mutate(async here => {
      if (selected.reduce((sum,f)=>sum+f.size,0) > 8 * 1024 * 1024) throw new Error('文件总大小超过 8 MB。');
      const rows=[];
      for(const f of selected){
        const source=(await f.text()).replace(/^\uFEFF/,'');
        if(/\.toml$/i.test(f.name)){rows.push(source);continue;}
        try{rows.push(JSON.parse(source));}
        catch{throw new Error(f.name+' 不是有效的 JSON。');}
      }
      let data=rows.length===1?rows[0]:rows;
      const configs=rows.filter(row=>typeof row==='string');
      const apiKeys=rows.filter(row=>typeof row?.OPENAI_API_KEY==='string');
      if(rows.length===2&&configs.length===1&&apiKeys.length===1){
        data={settingsConfig:{config:configs[0],auth:apiKeys[0]}};
      }
      if (!here()) return;
      await importProfiles(data,here);
    });
  });
  $('providers-export').addEventListener('click', async () => {
    if (busy || !await confirmApp(doc, '此 JSON 文件包含可直接使用的登录凭据和 API 密钥。请保存到仅自己可访问的位置。', {
      titleText: '导出供应商备份', acceptText: '导出', signal: confirmation.signal,
    })) return;
    await mutate(async here => {
      const data = await call('export', { confirmed: true });
      if (!here()) return;
      const link = doc.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
      link.download = backupName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      status('已发起备份下载。');
    });
  });
  return {
    activate() {
      active = true;
      confirmation ??= new AbortController();
      if (!snapshot) status('正在读取供应商…');
      return refresh();
    },
    deactivate() {
      if (!active) return;
      active = false; ++generation; ++readSequence;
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
    refresh,
  };
}
