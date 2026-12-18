// Per-conversation overrides; never written to config.toml or browser storage.
import { icon } from './icons.js';
import {approvalMode} from './permission-mode.js';
export const permissionChoices=[['request','请求批准','需要额外权限时由你决定','lock'],['auto','帮我批准','由自动审查代理评估批准请求','shield'],['full','完全访问权限','无需批准，可访问沙箱外文件和网络','globe'],['custom','自定义 (config.toml)','沿用 config.toml 中定义的权限','settings']];
export const dshPermissionChoices=[['default','跟随 DSH 配置','使用 DSH 设置中的默认权限','settings'],['read-only','只读','仅允许读取工作区，修改与命令需审批','lock'],['workspace-write','工作区可写','可在工作区内读写，外部操作需审批','shield'],['danger-full-access','完全访问','无需审批，可访问工作区外文件和网络','globe']];
export function permissionForMode(mode,config){
 if(mode==='request'||mode==='auto'){
  const constrained=['workspace-write','read-only'].includes(config?.sandbox);
  const sandbox=constrained?config.sandbox:'workspace-write';
  if(constrained&&!config.sandboxPolicy)throw new Error('配置中的沙箱策略无法安全还原，草稿已保留。');
  const policy=config?.approvalPolicy;
  const approvalPolicy=policy==='untrusted'||(policy&&typeof policy==='object')?policy:'on-request';
  return {approvalPolicy,approvalsReviewer:mode==='auto'?'auto_review':'user',sandbox,sandboxPolicy:constrained?config.sandboxPolicy:{type:'workspaceWrite'}};
 }
 if(mode==='full')return {approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access',sandboxPolicy:{type:'dangerFullAccess'}};
 if(mode==='custom'){
  if(!config?.approvalPolicy||!config.sandbox||!config.sandboxPolicy)throw new Error('配置权限尚未完整读取，无法安全还原沙箱策略，草稿已保留。');
  return {approvalPolicy:config.approvalPolicy,approvalsReviewer:config.approvalsReviewer||'user',sandbox:config.sandbox,sandboxPolicy:config.sandboxPolicy};
 }
 return null;
}
const normalizeTier=tier=>tier==='priority'?'fast':tier;
const speedNames={default:'标准',fast:'快速',ultrafast:'超快'};
export function supportsTier(model,tier){
 if(normalizeTier(model?.defaultServiceTier)===tier)return true;
 if(model?.serviceTiers?.length)return model.serviceTiers.some(row=>normalizeTier(row?.id)===tier);
 if(Array.isArray(model?.additionalSpeedTiers))return model.additionalSpeedTiers.some(id=>normalizeTier(id)===tier);
 return tier==='fast'&&!Array.isArray(model?.serviceTiers);
}
export function createSessionControls({document, defaults, threadId, model=()=>null, onFastChange, notice, permissionStore, engine=()=>'codex'}) {
 const sessions=new Map();
 // A draft with no choice inherits the engine configuration, using automatic
 // review only when no approval settings were specified.
 const draftKey=Symbol('draft');
 const dshDraftKey=Symbol('dsh-draft');
 function session(id=threadId()||draftKey){
  if(!sessions.has(id))sessions.set(id,{permission:null,sandbox:null,observed:null,observations:0,tier:null,scope:null,pending:null,revision:0,read:0,selection:0,stale:false});
  return sessions.get(id);
 }
 // A DSH conversation has its own permission preset chosen on draft creation; existing threads report it read-only.
 const dsh=id=>engine(id)==='dsh';
 const current=()=>session(threadId()||(dsh()?dshDraftKey:draftKey));
 const chip=document.getElementById('permissions-info'), fast=document.getElementById('fast-toggle');
 const speedOpen=document.getElementById('speed-list-open');
 function speedState(value=current(),config=defaults()){
  const selected=model(),fast=supportsTier(selected,'fast'),ultrafast=supportsTier(selected,'ultrafast');
  const requested=normalizeTier(value.tier??value.inheritedTier??config?.serviceTier??selected?.defaultServiceTier);
  const tier=(requested==='fast'&&fast||requested==='ultrafast'&&ultrafast)?requested:'default';
  // Omitting a tier on turn/start can keep the previous turn's Ultrafast
  // override. Explicitly return to Standard when the next model lacks it.
  const clearUltra=requested==='ultrafast'&&!ultrafast;
  return {fast,ultrafast,tier,override:clearUltra||value.tier!==null&&(fast||ultrafast)?tier:null};
 }
 function modelChangeTier(){
  const speed=speedState();
  return speed.override??(speed.tier==='default'?null:speed.tier);
 }
 let typed='',typedAt=0;
 const menu=document.createElement('div');menu.className='permission-menu hidden';menu.id='permission-menu';menu.setAttribute('role','menu');
 chip.parentElement.append(menu);chip.setAttribute('aria-haspopup','menu');chip.setAttribute('aria-controls',menu.id);chip.setAttribute('aria-expanded','false');
 const choices=permissionChoices;
 const heading=document.createElement('div');heading.className='permission-menu-heading';heading.id='permission-menu-heading';heading.textContent='操作权限';menu.setAttribute('aria-labelledby',heading.id);menu.append(heading);
 const chipIcon=document.createElement('span');chipIcon.className='permission-chip-icon';chipIcon.setAttribute('aria-hidden','true');const oldChipIcon=chip.querySelector(':scope > .ui-icon, :scope > [data-icon]');if(oldChipIcon)oldChipIcon.replaceWith(chipIcon);else chip.prepend(chipIcon);
 let renderedMenuEngine=null;
 function renderMenuChoices(onDsh){
  const kind=onDsh?'dsh':'codex';
  if(renderedMenuEngine===kind)return;
  renderedMenuEngine=kind;
  heading.textContent=onDsh?'DSH 操作权限（新对话）':'操作权限';
  menu.replaceChildren(heading);
  const list=onDsh?dshPermissionChoices:choices;
  for(const [id,label,description,glyph] of list){
   const button=document.createElement('button');button.type='button';button.dataset.value=id;button.setAttribute('role','menuitemradio');
   const content=document.createElement('span');content.className='permission-choice-copy';
   const title=document.createElement('span');title.className='permission-choice-title';title.textContent=label;
   const detail=document.createElement('small');detail.textContent=description;
   content.append(title,detail);
   const check=icon(document,'check',{size:18});check.classList.add('permission-choice-check');
   button.append(icon(document,glyph,{size:20}),content,check);
   if(id==='full'||id==='danger-full-access')button.className='permission-danger';
   button.addEventListener('click',()=>choose(id));
   menu.append(button);
  }
 }
 // Display-only inference: reading a configuration never creates a turn override.
 function defaultAuto(config){return !!config&&!config.approvalPolicy&&!config.approvalsReviewer;}
 function configuredMode(config){return defaultAuto(config)?'auto':config?approvalMode(config.approvalPolicy??'on-request',config.approvalsReviewer??'user',config.sandbox==='danger-full-access'):null;}
 function positionMenu(){
  const window=document.defaultView,rect=chip.getBoundingClientRect(),viewport=window.visualViewport;
  const left=viewport?.offsetLeft||0,top=viewport?.offsetTop||0,width=viewport?.width||document.documentElement.clientWidth,height=viewport?.height||window.innerHeight;
  menu.style.maxWidth=`${Math.max(0,width-16)}px`;menu.style.maxHeight=`${Math.max(0,height-16)}px`;
  menu.style.left=`${Math.max(left+8,Math.min(rect.left,left+width-menu.offsetWidth-8))}px`;
  menu.style.top=`${Math.max(top+8,Math.min(rect.top-menu.offsetHeight-10,top+height-menu.offsetHeight-8))}px`;
 }
 function close(focus=false){menu.classList.add('hidden');chip.setAttribute('aria-expanded','false');if(focus)chip.focus();}
 function render(){
  const value=current(), config=defaults(), onDsh=dsh(), hasThread=Boolean(threadId()), unavailable=!onDsh&&hasThread&&permissionStore&&(!value.scope||value.stale);
  renderMenuChoices(onDsh);
  const followsConfig=value.permission==='custom';
  const displayMode=followsConfig?approvalMode(config?.approvalPolicy,config?.approvalsReviewer??'user',config?.sandbox==='danger-full-access'):value.permission||(hasThread?value.observed:configuredMode(config));
  const choice=choices.find(([id])=>id===displayMode);
  const dshDraftPreset=value.sandbox||'default';
  const dshDraftChoice=dshPermissionChoices.find(([id])=>id===dshDraftPreset);
  // Existing DSH threads report their creation-time preset read-only; new DSH drafts allow choosing any DSH preset.
  const label=onDsh
   ?(hasThread
     ?(value.sandbox==='read-only'?'DSH · 只读':value.permission==='full'||value.sandbox==='danger-full-access'?'DSH · 完全访问':value.permission==='request'||value.sandbox==='workspace-write'?'DSH · 请求批准':'DSH 权限')
     :(dshDraftPreset==='default'?'DSH · 默认权限':'DSH · '+dshDraftChoice[1]))
   :value.pending?'正在保存':unavailable?'读取批准方式':displayMode==='custom'?'自定义':choice?.[1]||(followsConfig||!hasThread?'跟随配置':'跟随会话');
  chip.querySelector('.label').textContent=label;
  chip.disabled=onDsh&&hasThread;
  chipIcon.replaceChildren(icon(document,onDsh?(hasThread?'settings':dshDraftChoice?.[3]||'settings'):unavailable?'shield':choice?.[3]||'shield',{size:15}));
  chip.title=onDsh
   ?(hasThread?'DSH 主引擎使用创建会话时的权限预设，不能在此更改':'选择新 DSH 对话的权限预设（默认跟随 DSH 设置）')
   :unavailable?'正在确认此对话保存的批准方式':followsConfig?label+' · 继承 config.toml':value.permission?label+' · 下一条消息生效':hasThread?(displayMode?label+' · 此对话的引擎设置':'沿用此对话的引擎设置，尚无可确认的审批记录'):label+' · 新对话默认值';
  chip.dataset.warning=String(onDsh?(!hasThread&&dshDraftPreset==='danger-full-access'):(!unavailable&&displayMode==='full'));
  const speed=speedState(value,config);
  const track=document.getElementById('reasoning-track');
  if(track)track.dataset.speed=onDsh?'default':speed.tier;
  fast.checked=!onDsh&&speed.tier==='fast';
  fast.disabled=onDsh||!speed.fast;
  fast.parentElement.classList.toggle('hidden',onDsh||speed.ultrafast);
  fast.parentElement.title=fast.title=speed.fast?'Fast 模式'+(fast.checked?'已开启':'已关闭')+(value.tier===null?'（继承）':''):'当前模型不支持 Fast 模式';
  if(speedOpen){
   speedOpen.classList.toggle('hidden',onDsh||!speed.ultrafast);
   speedOpen.dataset.tier=speed.tier;
   speedOpen.title='响应速度 · '+speedNames[speed.tier];
   if((onDsh||!speed.ultrafast)&&speedOpen.getAttribute('aria-expanded')==='true'){
    document.getElementById('reasoning-speed-list').classList.add('hidden');
    speedOpen.setAttribute('aria-expanded','false');
   }
   document.getElementById('speed-current').textContent=speedNames[speed.tier];
   for(const button of document.getElementById('speed-options').querySelectorAll('button')){
    const tier=button.dataset.tier;
    button.hidden=tier==='fast'&&!speed.fast||tier==='ultrafast'&&!speed.ultrafast;
    button.setAttribute('aria-checked',String(tier===speed.tier));
   }
   const description=model()?.serviceTiers?.find(row=>normalizeTier(row?.id)==='fast')?.description;
   const multiplier=description?.match(/^(\d+(?:\.\d+)?)x speed\b/i)?.[1];
   document.getElementById('speed-fast-detail').textContent=multiplier?`${multiplier} 倍速度，用量更多`:'更快生成回复，用量更多';
  }
  const trigger=document.getElementById('model-trigger');
  if(trigger){
   const badge=document.getElementById('model-trigger-fast');
   badge.classList.toggle('hidden',onDsh||speed.tier==='default');
   badge.dataset.tier=speed.tier;
   const name=document.getElementById('model-trigger-name').textContent, speedLabel=onDsh?'':speed.tier==='ultrafast'?'超快模式已开启':speed.tier==='fast'?'Fast 模式已开启':'';
   trigger.setAttribute('aria-label',['模型与思考强度',name,document.getElementById('reasoning-label').textContent,speedLabel].filter(Boolean).join('，'));
   trigger.title=[document.getElementById('reasoning-model-name').title||name,speedLabel].filter(Boolean).join(' · ');
  }
  for(const button of menu.querySelectorAll('button'))button.setAttribute('aria-checked',String(onDsh?button.dataset.value===dshDraftPreset:!unavailable&&button.dataset.value===(value.permission||displayMode)));
  if(!menu.classList.contains('hidden'))positionMenu();
 }
 function choose(mode){
  const id=threadId(), value=current();
  if(dsh()){
   if(id){notice('DSH 主引擎使用创建会话时的权限预设，不能在此更改。');return;}
   value.sandbox=mode==='default'?null:mode;
   value.permission=mode==='danger-full-access'?'full':mode==='default'?null:'request';
   render();close(true);
   return;
  }
  const selection=++value.selection;
  if(id&&permissionStore&&(!value.scope||value.stale&&!value.pending)){
   load(id).then(()=>{
    if(threadId()===id&&sessions.get(id)===value&&value.selection===selection&&value.scope&&!value.stale)choose(mode);
   }).catch(error=>notice('未能读取对话批准方式：'+error.message,true));
   return;
  }
  try{permissionForMode(mode,defaults());}catch(error){notice(error.message,true);return;}
  value.permission=mode;value.revision++;
  if(id && permissionStore){
   const scope=value.scope,revision=value.revision;
   const task=Promise.resolve(value.pending).then(async()=>{
    if(sessions.get(id)!==value)return;
    const saved=await permissionStore({threadId:id,scope,mode});
    if(saved?.scope!==scope||saved?.mode!==mode)throw new Error('保存回执与所选批准方式不符。');
   }).catch(error=>{
    if(sessions.get(id)!==value||value.revision!==revision)return;
    value.scope=null;value.permission=null;
    notice('未能保存对话批准方式：'+error.message,true);
   });
   value.pending=task;task.finally(()=>{
    if(value.pending!==task)return;
    value.pending=null;
    if(id!==threadId()||sessions.get(id)!==value)return;
    render();
    if(!value.scope&&!value.stale)void load(id).catch(()=>{ /* The failed save is already reported. */ });
   });
  }
  render();close(true);
 }
 chip.addEventListener('click',()=>{if(chip.disabled)return;renderMenuChoices(dsh());const open=menu.classList.contains('hidden');menu.classList.toggle('hidden',!open);chip.setAttribute('aria-expanded',String(open));if(open){positionMenu();menu.querySelector('[aria-checked="true"]')?.focus();}});
 document.defaultView.addEventListener('resize',()=>close());document.defaultView.visualViewport?.addEventListener('resize',()=>close());
 menu.addEventListener('keydown',event=>{
  if(event.key==='Escape'){event.preventDefault();close(true);return;}
  const buttons=[...menu.querySelectorAll('button')];
  if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
   event.preventDefault();
   const index=buttons.indexOf(document.activeElement);
   buttons[event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length].focus();
   return;
  }
  // Type-ahead matches the shared select component: a short prefix, restarted after a pause.
  if(event.key.length===1&&event.key!==' '&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
   const now=Date.now();typed=(now-typedAt<700?typed:'')+event.key.toLocaleLowerCase();typedAt=now;
   const index=buttons.indexOf(document.activeElement);
   const match=buttons.slice(index+1).concat(buttons.slice(0,index+1)).find(button=>button.querySelector('.permission-choice-title')?.textContent.toLocaleLowerCase().startsWith(typed));
   if(match){event.preventDefault();match.focus();}
  }
 });
 document.addEventListener('pointerdown',event=>{if(!menu.contains(event.target)&&!chip.contains(event.target))close();});menu.addEventListener('focusout',event=>{if(!menu.contains(event.relatedTarget)&&event.relatedTarget!==chip)close();});
 function chooseTier(tier){
  if(tier!=='default'&&!supportsTier(model(),tier))return;
  current().tier=tier;
  render();
  onFastChange?.(tier);
 }
 fast.addEventListener('click',()=>chooseTier(speedState().tier==='fast'?'default':'fast'));
 for(const button of document.getElementById('speed-options')?.querySelectorAll('button')??[]){
  button.addEventListener('click',()=>chooseTier(button.dataset.tier));
 }
 function snapshot(id=threadId(),config=defaults()){
  if(dsh(id)){
   if(id)return {permission:null,serviceTier:null};
   const draft=session(dshDraftKey);
   return {permission:draft.sandbox?{dshSandbox:draft.sandbox}:null,serviceTier:null};
  }
  const value=id?session(id):session(draftKey);
  if(id&&permissionStore&&!value.scope)throw new Error('正在读取对话批准方式，请稍后再试。');
  const permission=permissionForMode(value.permission,config)??(!id&&defaultAuto(config)?{approvalsReviewer:'auto_review'}:null);
  return structuredClone({permission,serviceTier:speedState(value,config).override});
 }
 function params(snapshot,kind){
  const result={};
  if(snapshot?.permission?.dshSandbox){
   if(kind==='thread')result.sandbox=snapshot.permission.dshSandbox;
   return result;
  }
  if(snapshot?.permission){
   const {approvalPolicy,approvalsReviewer,sandbox,sandboxPolicy}=snapshot.permission;
   Object.assign(result,{approvalsReviewer},approvalPolicy&&{approvalPolicy},sandboxPolicy&&(kind==='thread'?{sandbox}:{sandboxPolicy}));
  }
  if(snapshot?.serviceTier)result.serviceTier=snapshot.serviceTier;
  return result;
 }
 function hydrate(value,stored){
  if(typeof stored?.scope!=='string'||(stored.mode!==null&&!choices.some(([mode])=>mode===stored.mode)))throw new Error('无法读取对话批准方式。');
  if(stored.warning){
   value.scope=null;value.permission=null;
   notice(stored.warning,true);return;
  }
  value.scope=stored.scope;value.permission=stored.mode;
 }
 async function load(id,knownEngine){
  // A DSH conversation has no Codex approval record to read or reconcile.
  if((knownEngine??engine(id))==='dsh'){
   // Read-only: the service reports the preset chosen when the DSH conversation was created.
   const value=session(id);value.stale=false;
   if(permissionStore){
    try{const stored=await permissionStore({threadId:id});if(sessions.get(id)===value&&typeof stored?.scope==='string'){if(choices.some(([mode])=>mode===stored.mode))value.permission=stored.mode;if(['read-only','workspace-write','danger-full-access'].includes(stored.sandbox))value.sandbox=stored.sandbox;}}
    catch{/* An unreadable preset only means the chip keeps its neutral label. */}
   }
   if(id===threadId())render();
   return;
  }
  if(!permissionStore)return;
  const value=session(id), revision=value.revision, observations=value.observations, read=++value.read;
  value.stale=true;
  if(id===threadId())render();
  await value.pending;
  const latest=()=>sessions.get(id)===value&&value.revision===revision&&value.read===read;
  try{
   const stored=await permissionStore({threadId:id});
   if(latest()){
    hydrate(value,stored);
    if(value.observations===observations&&stored.observedMode)value.observed=stored.observedMode;
   }
  }catch(error){
   if(latest()){value.scope=null;value.permission=null;}
   throw error;
  }finally{if(latest()){value.stale=false;if(id===threadId())render();}}
 }
 function adopt(id,createdEngine){
  const key=createdEngine==='dsh'?dshDraftKey:draftKey;
  const draft=sessions.get(key);if(draft)sessions.set(id,{...draft});
  sessions.delete(key);
  // Explicit choices receive their account scope in thread/start. Inherited
  // drafts have no stored override but still need that scope for later sends.
  if(createdEngine==='dsh'){if(permissionStore)void load(id,'dsh');render();return;}
  if(!draft?.permission&&permissionStore)void load(id).catch(error=>notice('未能读取对话批准方式：'+error.message,true));
  render();
 }
 function restore(stored,serviceTier){if(stored)hydrate(current(),stored);if(serviceTier!==undefined)current().inheritedTier=serviceTier;close();render();}
 function observe(id,settings){
  if(!id||!settings?.approvalPolicy||(id!==threadId()&&!sessions.has(id)))return;
  const value=session(id);value.observations++;
  value.observed=approvalMode(settings.approvalPolicy,settings.approvalsReviewer,(settings.sandboxPolicy??settings.sandbox)?.type==='dangerFullAccess');
  if(id===threadId())render();
 }
 function reset(){sessions.clear();close();render();}
 function invalidate(){
  for(const [id,value] of sessions)if(id!==draftKey){value.stale=true;value.read++;}
  render();
 }
 async function changed({threadId:id,scope}={}){
  if(!sessions.has(id)||typeof scope!=='string')return;
  await load(id);
 }
 function confirmedSnapshot(id=threadId(),config=defaults()){
  if(dsh(id))return snapshot(id,config);
  if(id&&session(id).pending)throw new Error('正在保存对话批准方式，请稍后再发送。');
  if(id&&session(id).stale)throw new Error('正在同步此对话的批准方式，请稍后再发送。');
  return snapshot(id,config);
 }
 render();return {snapshot:confirmedSnapshot,params,adopt,restore,observe,render,load,changed,invalidate,reset,modelChangeTier,mode:(id)=>{const onDsh=dsh(id);return session(id||(onDsh?dshDraftKey:draftKey)).permission;}};
}
