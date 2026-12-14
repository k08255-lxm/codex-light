import {effortLabel} from '../reasoning.js';

const levels=['minimal','low','medium','high','xhigh','max','ultra','persistent'];
const menuLimit=500;
const originLabels={upstream:'API 声明',codex:'Codex 同名匹配','models.dev':'models.dev 匹配',saved:'上次识别'};
const fieldNames=['displayName','reasoningEfforts','defaultReasoningEffort','inputModalities','contextWindow'];
const unique=values=>[...new Set(values)];
const own=(obj,key)=>Object.hasOwn(obj,key);
const splitIds=text=>unique(text.split(/\r?\n/).map(id=>id.trim()).filter(Boolean));

export function mountProviderModelEditor(form,{readModels,connection,showModels,feedback}) {
  const doc=form.ownerDocument,$=id=>form.querySelector('#'+id);
  const picker=$('provider-selected-model'),available=$('provider-available-models'),manual=form.elements.models;
  const effortBox=$('provider-efforts'),defaultLevel=$('provider-default-effort'),images=$('provider-images');
  const title=$('provider-model-name'),windowSize=$('provider-model-window');
  const reviewer=$('provider-review-model');
  let savedReviewer='', reviewModel='';
  let menu=[],selected='',remote=[],entries=new Map(),v=0,pending=null,replaceMenu=false,dirtyAddress=false;
  const option=(value,text)=>{const o=doc.createElement('option');o.value=value;o.textContent=text;return o;};
  reviewer.addEventListener('change',()=>{reviewModel=reviewer.value;});
  function entry(id){
    if(!entries.has(id))entries.set(id,{auto:{},custom:{},sources:{}});
    return entries.get(id);
  }
  function effective(draft){
    const result={...draft.auto,...draft.custom};
    if(result.defaultReasoningEffort&&result.reasoningEfforts&&!result.reasoningEfforts.includes(result.defaultReasoningEffort))delete result.defaultReasoningEffort;
    return result;
  }
  function origins(){
    if(!selected)return;
    const draft=entry(selected),info=effective(draft);
    for(const key of fieldNames){
      const changed=own(draft.custom,key);
      const text=changed?'手动设置':own(info,key)?originLabels[draft.sources[key]]||'自动识别':'未声明';
      form.querySelector('[data-source="'+key+'"]').textContent=text;
      form.querySelector('[data-auto="'+key+'"]').hidden=!changed;
    }
  }
  function renderFields(){
    $('provider-model-settings').hidden=!selected;
    if(!selected)return;
    const info=effective(entry(selected));
    title.value=info.displayName||'';title.placeholder=selected;
    windowSize.value=info.contextWindow??'';windowSize.setCustomValidity('');
    const modes=info.inputModalities;
    images.value=modes?['text','image','audio'].filter(x=>modes.includes(x)).join(',')||'empty':'unknown';
    const list=unique([...levels,...(info.reasoningEfforts||[]),...(info.defaultReasoningEffort?[info.defaultReasoningEffort]:[])]);
    const checks=list.map(value=>{
      const label=doc.createElement('label'),input=doc.createElement('input');
      input.type='checkbox';input.value=value;input.checked=info.reasoningEfforts?.includes(value)===true;
      const name=doc.createElement('span');name.textContent=effortLabel(value);label.append(input,name);return label;
    });
    const none=doc.createElement('label'),off=doc.createElement('input'),name=doc.createElement('span');
    off.type='checkbox';off.value='';off.checked=info.reasoningEfforts?.length===0;
    name.textContent='无档位';none.append(off,name);effortBox.replaceChildren(...checks,none);
    defaultLevel.replaceChildren(option('',info.defaultReasoningEffort===null?'未指定':'由服务决定'),
      ...(info.reasoningEfforts||list).map(value=>option(value,effortLabel(value))));
    defaultLevel.value=info.defaultReasoningEffort||'';
    defaultLevel.disabled=info.reasoningEfforts?.length===0;
    origins();
  }
  function draw(keepText=false){
    reviewer.replaceChildren(option('','Codex 默认'),...menu.map(id=>option(id,id)));
    if(reviewModel&&!menu.includes(reviewModel)) reviewer.append(option(reviewModel,reviewModel+'（已移出菜单）'));
    reviewer.value=reviewModel;
    reviewer.disabled=!menu.length&&!reviewModel;
    if(!menu.includes(selected))selected=menu[0]||'';
    if(!keepText)manual.value=menu.join('\n');
    $('provider-model-tab').textContent='模型菜单'+(menu.length?' · '+menu.length:'');
    $('provider-model-picker').hidden=!menu.length;
    picker.replaceChildren(...menu.map((id,i)=>option(id,(i===0?'默认 · ':'')+id)));picker.value=selected;
    $('provider-model-up').disabled=menu.indexOf(selected)<=0;
    $('provider-model-down').disabled=menu.indexOf(selected)>=menu.length-1;
    const members=new Set(menu),remaining=remote.filter(id=>!members.has(id));
    $('provider-discovered').hidden=!remaining.length;
    available.replaceChildren(...remaining.map(id=>option(id,id)));
    const room=Math.max(0,menuLimit-menu.length);
    $('provider-append-model').disabled=$('provider-append-all').disabled=!room;
    $('provider-append-all').textContent=remaining.length>room?(room?'加入前 '+room+' 个':'菜单已满'):'全部加入';
    renderFields();
  }
  picker.addEventListener('change',()=>{selected=picker.value;renderFields();$('provider-model-up').disabled=menu.indexOf(selected)<=0;$('provider-model-down').disabled=menu.indexOf(selected)>=menu.length-1;});
  function move(step){
    const i=menu.indexOf(selected),j=i+step;if(i<0||j<0||j>=menu.length)return;
    [menu[i],menu[j]]=[menu[j],menu[i]];replaceMenu=false;draw();
  }
  $('provider-model-up').addEventListener('click',()=>move(-1));
  $('provider-model-down').addEventListener('click',()=>move(1));
  $('provider-model-remove').addEventListener('click',()=>{menu=menu.filter(id=>id!==selected);replaceMenu=false;draw();});
  manual.addEventListener('input',()=>{menu=splitIds(manual.value);replaceMenu=false;draw(true);});
  $('provider-append-model').addEventListener('click',()=>{if(available.value&&menu.length<menuLimit){selected=available.value;menu.push(selected);replaceMenu=false;draw();}});
  $('provider-append-all').addEventListener('click',()=>{menu=unique([...menu,...remote]).slice(0,menuLimit);replaceMenu=false;draw();});
  function edit(key,value,refresh=false){
    if(!selected)return;
    const custom=entry(selected).custom;
    if(value===undefined)delete custom[key];else custom[key]=value;
    if(refresh)renderFields();else origins();
  }
  title.addEventListener('input',()=>edit('displayName',title.value.trim()||undefined));
  windowSize.addEventListener('input',()=>{windowSize.setCustomValidity('');edit('contextWindow',windowSize.value.trim()||undefined);});
  images.addEventListener('change',()=>edit('inputModalities',images.value==='empty'?[]:images.value.split(',')));
  defaultLevel.addEventListener('change',()=>edit('defaultReasoningEffort',defaultLevel.value||null));
  effortBox.addEventListener('change',e=>{
    const value=e.target.value;
    const next=e.target.value?[...effortBox.querySelectorAll('input:checked')].map(x=>x.value).filter(Boolean):[];
    edit('reasoningEfforts',next,true);
    [...effortBox.querySelectorAll('input')].find(input=>input.value===value)?.focus({preventScroll:true});
  });
  for(const button of form.querySelectorAll('[data-auto]'))button.addEventListener('click',()=>edit(button.dataset.auto,undefined,true));
  function reset(profile){
    savedReviewer=reviewModel=profile.autoReviewModel || '';
    v++;pending=null;dirtyAddress=false;remote=[];menu=[...(profile.models||[])];selected=menu[0]||'';replaceMenu=!menu.length;entries=new Map();
    for(const [id,info] of Object.entries(profile.modelMetadata||{})){
      const draft=entry(id);
      const overridden=profile.modelMetadataOverrides===undefined?Object.keys(info):profile.modelMetadataOverrides[id]||[];
      for(const key of fieldNames)if(own(info,key)){
        if(overridden.includes(key))draft.custom[key]=info[key];
        else{draft.auto[key]=info[key];draft.sources[key]='saved';}
      }
    }
    $('provider-manual-ids').open=!menu.length;feedback('');draw();
  }
  function connectionChanged(){
    v++;pending=null;dirtyAddress=true;remote=[];feedback('');draw(true);
  }
  function discover(){
    if(pending)return pending;
    const params=connection();
    if(!params?.baseUrl)return Promise.reject(new Error('请先填写 API 基础地址。'));
    const ticket=++v;dirtyAddress=false;
    feedback('正在获取模型及可用能力…');
    const work=(async()=>{
      const response=await readModels(params);
      if(v!==ticket)return false;
      if(!Array.isArray(response.models)||!response.models.length)throw new Error('此 API 没有返回模型，可手动填写模型 ID。');
      remote=unique(response.models);
      for(const id of remote){
        const draft=entry(id);draft.auto={...response.modelMetadata?.[id]};draft.sources={...response.modelMetadataSources?.[id]};
      }
      if((!menu.length||replaceMenu)&&remote.length<=menuLimit){menu=[...remote];replaceMenu=true;}
      draw();feedback(['已获取 '+remote.length+' 个模型。',...(remote.length>menuLimit?['菜单最多 500 个，请选择要加入的模型。']:[]),...(response.warnings||[])].join(' '));
      return true;
    })().catch(error=>{
      if(v!==ticket)return false;
      $('provider-manual-ids').open=true;
      feedback('未能获取模型：'+error.message,true);throw error;
    }).finally(()=>{if(v===ticket)pending=null;});
    pending=work;return work;
  }
  $('provider-read-models').addEventListener('click',()=>{discover().catch(()=>{});});
  function payload(){
    if(reviewModel&&!menu.includes(reviewModel))throw new Error('自动审批模型已移出模型菜单，请在「连接」中重新选择，或将模型加回菜单。');
    if(menu.length>menuLimit){showModels();$('provider-manual-ids').open=true;manual.focus();throw new Error('菜单最多支持 500 个模型，请缩短清单后保存。');}
    const metadata=[],overrides=[];
    for(const id of menu){
      const draft=entry(id),info=effective(draft);
      if(own(info,'contextWindow')){
        const digits=String(info.contextWindow).replace(/[,，\s]/g,''),size=Number(digits);
        if(!/^\d+$/.test(digits)||!Number.isSafeInteger(size)||size<=0){
          selected=id;showModels();draw();windowSize.focus();throw new Error('上下文窗口须为正整数，单位为 tokens。');
        }
        info.contextWindow=size;
      }
      if(Object.keys(info).length)metadata.push([id,info]);
      const keys=Object.keys(draft.custom).filter(key=>own(info,key));
      if(keys.length)overrides.push([id,keys]);
    }
    return {models:[...menu],modelMetadata:Object.fromEntries(metadata),modelMetadataOverrides:Object.fromEntries(overrides),
      ...(reviewModel!==savedReviewer?{autoReviewModel:reviewModel || null}:{})};
  }
  return {reset,connectionChanged,discover,payload,get length(){return menu.length;},get discovered(){return remote.length;},get pending(){return pending;},
    get testModelIds(){return unique([...menu,...remote]);},
    auto(){if(dirtyAddress&&form.elements.baseUrl.value&&form.elements.baseUrl.validity.valid)discover().catch(()=>{});},
    close(){v++;pending=null;dirtyAddress=false;}
  };
}
