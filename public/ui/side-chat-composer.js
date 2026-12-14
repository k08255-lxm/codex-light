import {AttachmentDraft,FileAttachmentDraft,validateFileSelection,validateImageSelection,fileAttachmentCard,mediaLabel} from '../attachments.js';
import {mountEffortSlider} from './effort-slider.js';
import {permissionChoices,permissionForMode,supportsTier} from '../session-controls.js';
import {effortLabel,reasoningChoices,switchedReasoning} from '../reasoning.js';
import {icon} from '../icons.js';
import {pastedFiles,isImageFile} from './paste.js';

export function createSideChatDraft(settings){
 return {settings,images:new AttachmentDraft(),files:new FileAttachmentDraft(),previews:new Map()};
}

export function clearSideChatAttachments(chat){
 for(const url of chat.previews.values())URL.revokeObjectURL(url);
 chat.previews.clear();
 for(const id of chat.images.ids())chat.images.remove(id);
 for(const id of chat.files.ids())chat.files.remove(id);
}

export function mountSideChatComposer({document,form,field,send,current,getModels,getDefaults,prepareAttachment,discardImages,onChange,isRetained}){
 const make=(tag,cls)=>{const el=document.createElement(tag);if(cls)el.className=cls;return el;};
 const makeSelect=(name,id)=>{const el=make('select');el.id='side-chat-'+id;el.title=name;el.setAttribute('aria-label',name);return el;};
 const preferences=make('div','side-chat-preferences'),tools=make('div','side-chat-tools'),attachments=make('div','side-chat-attachments');
 const model=makeSelect('辅助对话模型','model'),effort=makeSelect('辅助对话思考强度','effort'),permission=makeSelect('辅助对话批准方式','permission');
 const option=(value,label)=>new document.defaultView.Option(label,value);
 const modelEntry=chat=>getModels().find(entry=>entry.model===chat.settings.model);
 const inherited=option('','跟随主对话');inherited.disabled=true;permission.append(inherited);
 for(const [value,label,description] of permissionChoices){
  const row=option(value,label);row.title=description;permission.append(row);
 }
 preferences.append(model,effort);
 form.insertBefore(attachments,field);form.append(preferences,tools);
 function pick(image){
  const input=make('input');input.type='file';input.multiple=true;input.hidden=true;
  if(image)input.accept='image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif';
  input.id=image?'side-chat-image-input':'side-chat-file-input';
  const trigger=make('button','tool');trigger.type='button';trigger.title=image?'添加图片':'添加文件';
  trigger.setAttribute('aria-label',trigger.title);trigger.append(icon(document,image?'image':'file'));
  trigger.addEventListener('click',()=>input.click());
  input.addEventListener('change',()=>{const files=[...input.files];input.value='';void upload(files,()=>image);});
  tools.append(trigger,input);
  return trigger;
 }
 const addImage=pick(true),addFile=pick(false);
 tools.append(permission);
 const picker=mountPicker();
 tools.append(send);
 function mountPicker(){
  const source=document.getElementById?.('reasoning-controls');
  if(!source)return;
  preferences.hidden=true;
  const root=make('div','model-control'),trigger=make('button','tool side-model-trigger'),popup=make('section','reasoning-popover hidden');
  trigger.type='button';trigger.setAttribute('aria-haspopup','dialog');trigger.setAttribute('aria-expanded','false');
  popup.setAttribute('role','dialog');popup.setAttribute('aria-label','侧边聊天模型与思考强度');
  const controls=source.cloneNode(true),list=document.getElementById('reasoning-model-list').cloneNode(true);
  popup.append(controls,list);root.append(trigger,popup);tools.append(root);
  for(const node of popup.querySelectorAll('[id]'))node.id='side-'+node.id;
  const find=id=>root.querySelector('#side-'+id);
  find('reasoning-label').setAttribute('for','side-reasoning-range');
  const fast=find('fast-toggle'),speed=find('speed-list-open');
  speed.removeAttribute('aria-controls');speed.removeAttribute('aria-haspopup');
  const select=(input,value)=>{input.value=value;input.dispatchEvent(new Event('change'));};
  const slider=mountEffortSlider(document,value=>select(effort,value),root);
  function pane(showList){
   list.classList.toggle('hidden',!showList);controls.classList.toggle('hidden',showList);popup.classList.toggle('models-open',showList);
  }
  function close(){slider.cancel();popup.classList.add('hidden');trigger.setAttribute('aria-expanded','false');}
  trigger.addEventListener('click',()=>{
   if(!popup.classList.contains('hidden'))return close();
   pane(false);popup.classList.remove('hidden');trigger.setAttribute('aria-expanded','true');
   find('model-list-open').focus({preventScroll:true});
  });
  find('model-list-open').addEventListener('click',()=>{pane(true);find('model-list-back').focus();});
  find('model-list-back').addEventListener('click',()=>{pane(false);find('model-list-open').focus();});
  find('reasoning-reset').addEventListener('click',()=>select(effort,''));
  fast.addEventListener('change',()=>edit(chat=>{chat.settings.serviceTier=fast.checked?'fast':'default';}));
  speed.addEventListener('click',()=>edit(chat=>{
   const options=supportsTier(modelEntry(chat),'fast')?['default','fast','ultrafast']:['default','ultrafast'];
   chat.settings.serviceTier=options[(options.indexOf(chat.settings.serviceTier||'default')+1)%options.length];
  }));
  document.addEventListener('pointerdown',event=>{if(!root.contains(event.target))close();});
  root.addEventListener('keydown',event=>{if(event.key==='Escape'&&!popup.classList.contains('hidden')){event.preventDefault();event.stopPropagation();close();trigger.focus();}});
  function render(chat,choices){
   const row=modelEntry(chat),name=row?.displayName||chat.settings.model||'默认模型',value=chat.settings.effort||row?.defaultReasoningEffort;
   const label=effortLabel(value),tier=chat.settings.serviceTier;
   trigger.title=name+' · '+label;
   const caption=make('span','model-trigger-label');caption.textContent=trigger.title;
   trigger.replaceChildren(caption,icon(document,'down',{size:13}));
   find('reasoning-model-name').textContent=name;find('reasoning-label').textContent=label;
   fast.checked=tier==='fast';fast.parentElement.classList.toggle('hidden',!supportsTier(row,'fast')||supportsTier(row,'ultrafast'));
   speed.classList.toggle('hidden',!supportsTier(row,'ultrafast'));
   speed.title=tier==='fast'?'快速':tier==='ultrafast'?'超快':'标准';
   find('reasoning-track').dataset.speed=tier||'default';
   slider.render(JSON.stringify([chat.threadId,chat.settings.model]),{choices,effective:value,index:choices.indexOf(value)},false,label);
   const buttons=[...model.options].map(option=>{
    const button=make('button','model-option'),text=make('span');button.type='button';text.textContent=option.textContent;
    button.setAttribute('aria-pressed',String(option.value===model.value));button.append(text);
    if(option.value===model.value)button.append(icon(document,'check',{size:15}));
    button.addEventListener('click',()=>{select(model,option.value);pane(false);find('model-list-open').focus();});
    return button;
   });
   find('model-options').replaceChildren(...buttons);
  }
  return {render,close,lock(locked){trigger.disabled=locked;if(locked)close();}};
 }
 function edit(change){
  const chat=current();if(!chat||chat.pending||chat.sending||chat.uploading)return;
  try{change(chat);chat.error='';}catch(error){chat.error=error.message;}
  renderSettings(chat);onChange(chat);
 }
 model.addEventListener('change',()=>edit(chat=>{
  chat.settings.model=model.value||getDefaults()?.model||null;
  const entry=modelEntry(chat);
  chat.settings.effort=switchedReasoning(entry,{override:chat.settings.effort},{selectedModel:model.value}).override;
  // A speed override inherited from another model can be unsupported here.
  if(chat.settings.serviceTier)chat.settings.serviceTier='default';
 }));
 effort.addEventListener('change',()=>edit(chat=>{
  const defaults=getDefaults(),entry=modelEntry(chat);
  chat.settings.effort=effort.value||(defaults?.model===chat.settings.model?defaults?.reasoningEffort:null)||entry?.defaultReasoningEffort||null;
 }));
 permission.addEventListener('change',()=>edit(chat=>{
  chat.settings.permission=permissionForMode(permission.value,getDefaults());
  chat.settings.permissionMode=permission.value;
 }));
 function renderSettings(chat){
  const entries=getModels().filter(entry=>!entry.hidden),active=chat.settings.model;
  model.replaceChildren(option('','默认模型'),...entries.map(entry=>option(entry.model,entry.displayName||entry.model)));
  if(active&&!entries.some(entry=>entry.model===active))model.append(option(active,active));
  model.value=active||'';
  const choices=reasoningChoices(modelEntry(chat));
  effort.replaceChildren(option('','默认强度'),...choices.map(value=>option(value,effortLabel(value))));
  if(chat.settings.effort&&!choices.includes(chat.settings.effort))effort.append(option(chat.settings.effort,effortLabel(chat.settings.effort)));
  effort.value=chat.settings.effort||'';
  permission.value=chat.settings.permissionMode||'';
  picker?.render(chat,choices);
 }
 function renderAttachments(chat){
  const rows=document.createDocumentFragment();
  for(const [draft,image] of [[chat.images,true],[chat.files,false]])for(const file of draft.values()){
   const chip=image?make('div','attachment-chip'):fileAttachmentCard(document,file,file.riskWarning?'发送前需确认风险':mediaLabel(file,modelEntry(chat))||undefined);
   if(image){const thumbnail=make('img');thumbnail.src=chat.previews.get(file.id);thumbnail.alt=file.name;thumbnail.title=file.name;chip.append(thumbnail);}
   const remove=make('button','icon-btn');remove.type='button';remove.title='取消附带 '+file.name;remove.setAttribute('aria-label',remove.title);remove.append(icon(document,'close'));
   remove.addEventListener('click',async()=>{
    if(chat!==current()||chat.pending||chat.sending||chat.uploading)return;
    try{
     if(image){
      chat.uploading=true;chat.error='';onChange(chat);await discardImages([file.id]);
      const url=chat.previews.get(file.id);if(url)URL.revokeObjectURL(url);chat.previews.delete(file.id);
     }
     draft.remove(file.id);
    }catch(error){chat.error='图片移除未确认，可再次点击取消附带。'+error.message;}
    finally{if(image)chat.uploading=false;if(chat===current()){renderAttachments(chat);onChange(chat);}}
   });
   chip.append(remove);rows.append(chip);
  }
  attachments.replaceChildren(rows);
 }
 function lock(chat,locked){
  for(const el of [model,permission,addImage,addFile,...attachments.querySelectorAll('button')])el.disabled=locked;
  picker?.lock(locked);
  effort.disabled=locked||effort.options.length<2;
  const modalities=modelEntry(chat)?.inputModalities;
  if(Array.isArray(modalities)&&!modalities.includes('image'))addImage.disabled=true;
 }
 async function upload(files,asImage){
  const chat=current();if(!chat||chat.uploading||chat.pending||chat.sending||!files.length)return;
  chat.uploading=true;chat.error='';onChange(chat);
  try{
   validateFileSelection(files,chat.images.ids().length+chat.files.ids().length);
   const images=files.filter(asImage);validateImageSelection(images,chat.images.ids().length);
   const modalities=modelEntry(chat)?.inputModalities;
   if(images.length&&Array.isArray(modalities)&&!modalities.includes('image'))throw new Error('当前模型不支持图片输入，请先选择支持识图的模型。');
   for(const file of files){
    const image=asImage(file),record=await prepareAttachment(file,image);
    if(!isRetained(chat))return;
    if(image){chat.images.add(record);chat.previews.set(record.id,URL.createObjectURL(new Blob([file],{type:record.mime})));}
    else chat.files.add(record);
   }
  }catch(error){chat.error='准备附件失败：'+error.message;}
  finally{chat.uploading=false;if(chat===current()){renderAttachments(chat);onChange(chat);}}
 }
 field.addEventListener('paste',event=>{
  const files=pastedFiles(event.clipboardData);if(!files.length)return;
  event.preventDefault();void upload(files,file=>isImageFile(file)||file.type.startsWith('image/'));
 });
 for(const type of ['dragenter','dragover','drop'])form.closest('aside').addEventListener(type,event=>{
  if(!Array.from(event.dataTransfer.types).includes('Files'))return;
  event.preventDefault();event.stopPropagation();
  if(type==='drop')void upload([...event.dataTransfer.files],file=>isImageFile(file)||file.type.startsWith('image/'));
 });
 return {renderSettings,renderAttachments,lock,modelEntry,closePicker:()=>picker?.close()};
}
