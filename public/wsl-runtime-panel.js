// Reading auto-detects Codex in running WSL distributions only. Starting a
// stopped distro is explicit; saving changes the next launch, never this session.
export const runtimeTargetLabel = value => value?.target === 'wsl'
  ? `WSL · ${value.distribution || '未知发行版'}${value.user ? ` · ${value.user}` : ''}`
  : 'Windows 本机';
const key = value => JSON.stringify([value?.target || 'native', value?.distribution || '', value?.user || '']);
const selectionKey = value => key(value) + (value?.codexPath || '');
const message = error => String(error?.message || '请求失败，请重试。').slice(0,800);

export function mountWslRuntimePanel(host, { read, discoverRunning, discover, select, isLocal = () => true }) {
  const doc = host.ownerDocument;
  const el = (tag, text, className = '') => { const node = doc.createElement(tag); node.className = className; if(text !== undefined)node.textContent = text; return node; };
  let active = false, generation = 0, busy = false, saving = false, autoChecked = false, snapshot = null, candidates = [], draft = null;
  const root = el('section', undefined, 'panel settings-card runtime-panel wsl-runtime-panel');
  const title = el('h2','Codex 运行环境','section-title');
  const facts = el('dl',undefined,'runtime-setting-rows wsl-runtime-facts');
  const compatibility = el('details',undefined,'wsl-compatibility');
  const limitations = el('ul');
  compatibility.append(el('summary','WSL 兼容说明'),limitations);
  const controls = el('div',undefined,'wsl-runtime-controls');
  const label = el('label','下次启动使用','field');
  const picker = el('select');picker.setAttribute('aria-label','下次启动使用的 Codex 环境');label.append(picker);
  const pathLabel = el('label','Linux Codex 路径（可选）','field');
  const path = el('input');path.type='text';path.placeholder='留空自动查找';path.autocomplete='off';path.spellcheck=false;path.setAttribute('aria-label','Linux Codex 绝对路径');pathLabel.append(path);
  const actions = el('div',undefined,'runtime-actions');
  const scan = el('button','检测 WSL','btn');
  scan.title='查找各发行版中的 Codex，可能启动已停止的发行版';
  const save = el('button','保存环境','btn primary');
  scan.type=save.type='button';
  actions.append(scan,save);controls.append(label,pathLabel,actions);
  const status = el('p','','runtime-status');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  root.append(title,facts,controls,status,compatibility);host.replaceChildren(root);
  const say = text => { status.textContent=text; };
  const row = (title,text) => { const node=el('div',undefined,'setting-row');node.append(el('dt',title),el('dd',text));return node; };
  function targets(){
    const values=[{target:'native'},...candidates.map(c=>({target:'wsl',distribution:c.distribution,user:c.user,...(c.probePending?{probePending:true}:{})}))];
    for(const item of [snapshot?.selected,draft])if(item?.target==='wsl'&&!values.some(v=>key(v)===key(item)))values.push(item);
    return values;
  }
  function canSave(){
    if(busy||!isLocal()||!snapshot?.canSelect||!draft||selectionKey(draft)===selectionKey(snapshot.selected))return false;
    if(draft.target!=='wsl')return true;
    if(draft.codexPath)return draft.codexPath.startsWith('/')&&!/[\r\n\0]/.test(draft.codexPath);
    if(draft.probePending)return false;
    return candidates.some(c=>key({...c,target:'wsl'})===key(draft)&&c.available);
  }
  function render(){
    const local=isLocal();root.hidden=!local || snapshot?.supported===false;
    root.setAttribute('aria-busy',String(busy));
    facts.replaceChildren();
    const notes=Array.isArray(snapshot?.limitations)?snapshot.limitations.filter(note=>typeof note==='string'&&note.trim()):[];
    compatibility.hidden=notes.length===0;
    limitations.replaceChildren(...notes.map(note=>el('li',note)));
    if(snapshot){
      facts.append(row('当前运行',runtimeTargetLabel(snapshot.current)));
      if(snapshot.restartRequired)facts.append(row('下次启动',runtimeTargetLabel(snapshot.selected)));
      if(snapshot.current.target==='wsl'&&snapshot.engineVersion)facts.append(row('当前引擎版本',String(snapshot.engineVersion)));
      if(snapshot.restartRequired)facts.append(row('重启后生效','完全退出并重新打开码舱。'));
      if(snapshot.current.target==='wsl'||snapshot.selected.target==='wsl')facts.append(row('WSL 引擎更新','在所选发行版内使用原安装方式更新 Linux Codex CLI，例如该 Linux 用户自己的 npm。'));
      for(const candidate of candidates)facts.append(row(`${candidate.distribution} · ${candidate.user || '默认用户'}`,candidate.available ? `${candidate.codexPath || '已找到 Codex'}${candidate.codexHome ? ` · 配置：${candidate.codexHome}` : ''}` : candidate.diagnostic || '未发现可用 Codex。请在此发行版内检查安装与 PATH。'));
    }
    picker.replaceChildren();
    for(const target of targets()){const option=el('option',runtimeTargetLabel(target));option.value=key(target);picker.append(option);}
    picker.value=key(draft||snapshot?.selected);
    pathLabel.hidden=draft?.target!=='wsl';path.value=draft?.codexPath||'';path.disabled=busy||!local||!snapshot?.canSelect;
    const allowed=local&&snapshot?.canSelect===true;
    picker.disabled=busy||!allowed;scan.disabled=busy||!local;
    save.disabled=!canSave();
  }
  function matchesSelection(selection,target){
    return selection&&selection.target===target.target&&selection.distribution===target.distribution&&(!target.user||selection.user===target.user)&&(selection.codexPath||'')===(target.codexPath||'');
  }
  async function load(mode='status',saveAttempt=null){
    if(busy||!active||!isLocal())return;
    const mine=++generation;busy=true;render();say(mode==='manual'?'正在检测 WSL 环境…':mode==='auto'?'正在自动检测已运行的 WSL…':'正在读取运行环境…');
    try{
      const scan=mode==='manual'?discover:mode==='auto'?discoverRunning:read;
      const next=await scan();if(mine!==generation||!active||!isLocal())return;
      if(!next||typeof next.supported!=='boolean'||!next.current||!next.selected)throw new Error('运行环境状态格式无效');
      snapshot=next;draft=next.selected;
      if(mode!=='status')candidates=Array.isArray(next.candidates)?next.candidates:[];
      if(mode==='auto')autoChecked=true;
      const checked=mode!=='status';
      if(saveAttempt)say(matchesSelection(next.selected,saveAttempt.target)?'运行环境已保存。':'运行环境未保存：'+saveAttempt.message);
      else say(!checked?'':next.diagnostic||(mode==='auto'?'':candidates.some(c=>c.available)?'已找到 WSL 中的 Codex。':'未找到 WSL 中的 Codex。'));
    }catch(error){if(mine===generation){if(mode==='status')snapshot=null;say(saveAttempt?'保存后读取运行环境失败：'+message(error):message(error));}}
    finally{if(mine===generation){busy=false;render();}}
  }
  async function saveSelection(){
    if(!active||!canSave())return;
    let errorMessage=null;
    const mine=++generation;const {probePending:_pending,...target}=draft;if(!target.codexPath)delete target.codexPath;busy=true;saving=true;render();say('正在保存下次启动的环境…');
    try{
      const next=await select(target);if(mine!==generation||!active||!isLocal())return;
      if(!matchesSelection(next?.selected,target))throw new Error('服务返回的运行环境与所选环境不同');
      snapshot=next;draft=next.selected;say(next.restartRequired?'已保存，完全退出并重新打开码舱后生效。当前任务保持原环境。':'已保存。');
    }catch(error){errorMessage=message(error);}
    finally{saving=false;if(mine===generation){busy=false;if(errorMessage!==null)await load('status',{target,message:errorMessage});else render();}else if(active){busy=false;void load();}}
  }
  picker.addEventListener('change',()=>{draft=targets().find(value=>key(value)===picker.value)||snapshot?.selected;pathLabel.hidden=draft?.target!=='wsl';path.value=draft?.codexPath||'';save.disabled=!canSave();});
  path.addEventListener('input',()=>{if(draft?.target!=='wsl')return;draft={...draft};if(path.value.trim())draft.codexPath=path.value.trim();else delete draft.codexPath;save.disabled=!canSave();});
  scan.addEventListener('click',()=>load(snapshot?.canSelect?'manual':discoverRunning?'auto':'status'));
  save.addEventListener('click',saveSelection);
  render();
  return {
    setActive(value){const next=!!value&&isLocal();if(next===active)return;active=next;if(!active){generation++;busy=saving;return;}if(!saving){busy=false;void load(discoverRunning&&!autoChecked?'auto':'status');}},
    reset(){generation++;snapshot=null;candidates=[];draft=null;autoChecked=false;busy=saving;render();if(active&&!saving)void load(discoverRunning?'auto':'status');},
  };
}
