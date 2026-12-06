// Provider/model cascade from CC Switch's UsageDashboard at 39f1059d (MIT).
import {icon} from '../icons.js';
import {el,integer} from './format.js';
import {mountStatPopover} from './stat-popover.js';

const descending=(a,b)=>b.requestCount-a.requestCount;
function sameRows(a=[],b=[],matches){
  return a===b||(a.length===b.length&&a.every((row,i)=>matches(row,b[i])));
}
const sameModels=(a,b)=>sameRows(a,b,(x,y)=>x.model===y.model&&x.requestCount===y.requestCount);
function sameOptions(a,b){
  return a===b||(a.requestCount===b.requestCount&&sameModels(a.models,b.models)&&sameRows(a.providers,b.providers,
    (x,y)=>x.provider===y.provider&&x.label===y.label&&x.requestCount===y.requestCount&&sameModels(x.models,y.models)));
}

export function mountUsageFilter(document,{boundary,onPick}){
  const win=document.defaultView;
  const make=(tag,cls,text)=>el(document,tag,cls,text);
  const trigger=make('button','btn small usage-filter-trigger'),label=make('span','usage-filter-text');
  const panel=make('div','usage-filter-panel'),providers=make('div','usage-filter-menu'),models=make('div','usage-filter-menu usage-filter-models');
  providers.id='usage-filter-providers';models.id='usage-filter-models';
  for(const [menu,name] of [[providers,'供应商'],[models,'模型']]){
    menu.setAttribute('role','menu');menu.setAttribute('aria-label',name);
  }
  trigger.type='button';trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');
  trigger.setAttribute('aria-controls',providers.id);trigger.append(icon(document,'list-tree',{size:16}),label,icon(document,'down',{size:14}));
  panel.append(providers,models);models.hidden=true;
  let options={},selection={provider:'',model:''},providerRows=[],active=null,frame=0;

  function renderLabel(){
    const provider=options.providers?.find(item=>item.provider===selection.provider);
    const name=provider?.label||selection.provider;
    label.textContent=(name||'供应商')+' / '+(selection.model||'模型');
    trigger.title=(name?(name===selection.provider?name:name+' ('+selection.provider+')'):'全部供应商')+' / '+(selection.model||'全部模型');
  }
  function pick(provider,model){
    popup.close(true);selection={provider,model};renderLabel();onPick(provider,model);
  }
  function item(name,count,checked,title=name){
    const button=make('button','usage-filter-item');
    button.type='button';button.tabIndex=-1;button.title=title;button.setAttribute('role','menuitemradio');
    button.setAttribute('aria-label',name);button.setAttribute('aria-checked',String(checked));
    const number=integer(count);
    button.setAttribute('aria-description',Number.isFinite(count)?number+' 次请求':'请求数未知');
    button.append(icon(document,'check',{size:14}),make('span','usage-filter-text',name),make('span','usage-filter-count',number));
    return button;
  }
  function hideModels(){
    active?.button.setAttribute('aria-expanded','false');
    active=null;providers.hidden=false;models.hidden=true;delete panel.dataset.drill;
  }
  function back(){
    const button=active?.button;
    hideModels();popup.position();button?.focus({preventScroll:true});
  }
  function viewport(){
    const visual=win.visualViewport,root=document.documentElement;
    const x=visual?.offsetLeft||0,y=visual?.offsetTop||0;
    return {left:x+8,right:x+(visual?.width||root.clientWidth)-8,top:y+8,bottom:y+(visual?.height||root.clientHeight)-8};
  }
  function placement(){
    const view=viewport(),box=providers.getBoundingClientRect();
    const right=view.right-box.right,left=box.left-view.left;
    return {view,box,right,left,inline:Math.max(right,left)>=200};
  }
  function drill(){
    panel.dataset.drill='true';providers.hidden=true;models.firstElementChild.hidden=false;
    models.style.maxWidth='';models.style.maxHeight='';popup.position();
  }
  function positionModels(){
    frame=0;
    if(!active||providers.hidden)return;
    const {view,box,right,left,inline}=placement(),anchor=active.button.getBoundingClientRect();
    if(anchor.bottom<=box.top||anchor.top>=box.bottom){back();return;}
    if(!inline){drill();return;}
    models.style.maxWidth='320px';
    const natural=models.offsetWidth;
    const toRight=right>=natural||right>=left;
    models.style.maxWidth=Math.min(320,Math.floor(toRight?right:left))+'px';
    models.style.maxHeight=Math.min(360,view.bottom-view.top)+'px';
    models.style.left=(toRight?box.right:box.left-models.offsetWidth)+'px';
    models.style.top=Math.max(view.top,Math.min(anchor.top-5,view.bottom-models.offsetHeight))+'px';
  }
  function schedulePosition(){
    if(active&&!frame)frame=win.requestAnimationFrame(positionModels);
  }
  function openModels(row,{focus=false,touch=false}={}){
    const inline=!touch&&!providers.hidden&&placement().inline;
    if(!inline&&!focus)return;
    if(row!==active){
      hideModels();active=row;row.button.setAttribute('aria-expanded','true');
      const provider=row.data.provider,selected=selection.provider===provider;
      const values=[...(row.data.models||[])];
      if(selected&&selection.model&&!values.some(x=>x.model===selection.model))values.push({model:selection.model,requestCount:Number.isFinite(row.data.requestCount)?0:null});
      const previous=make('button','usage-filter-back');
      previous.type='button';previous.tabIndex=-1;previous.hidden=true;previous.setAttribute('role','menuitem');
      previous.setAttribute('aria-label','返回供应商');previous.append(icon(document,'left',{size:14}),make('span','usage-filter-text','返回供应商'));
      previous.addEventListener('click',back);models.replaceChildren(previous);
      for(const {model,requestCount} of [{model:'',requestCount:row.data.requestCount},...values.sort(descending)]){
        const button=item(model||'全部模型',requestCount,selected&&selection.model===model);
        if(model)button.classList.add('usage-filter-model');
        button.dataset.model=model;button.addEventListener('click',()=>pick(provider,model));models.append(button);
      }
      models.hidden=false;
    }
    if(inline)positionModels();else drill();
    if(focus)(models.querySelector('[aria-checked="true"]')||models.children[1]).focus();
  }
  function renderProviders(){
    hideModels();providers.replaceChildren();
    const values=[...(options.providers||[])];
    if(selection.provider&&!values.some(x=>x.provider===selection.provider))values.push({provider:selection.provider,requestCount:Number.isFinite(options.requestCount)?0:null});
    const all={provider:'',label:'全部供应商',models:options.models,requestCount:options.requestCount};
    providerRows=[all,...values.sort(descending)].map(data=>{
      const name=data.label||data.provider,button=item(name,data.requestCount,data.provider===selection.provider,data.provider||name);
      const row={data,button};
      button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-controls',models.id);button.setAttribute('aria-expanded','false');
      const arrow=make('span','usage-filter-arrow');arrow.append(icon(document,'right',{size:14}));
      button.append(arrow);providers.append(button);
      button.addEventListener('pointerenter',event=>{
        if(event.pointerType==='mouse'){button.focus({preventScroll:true});openModels(row);}
      });
      button.addEventListener('click',event=>{
        const touch=event.pointerType==='touch'||event.pointerType==='pen'||(event.detail>0&&win.matchMedia?.('(hover: none)')?.matches);
        if(touch||(arrow.contains(event.target)&&!placement().inline))openModels(row,{focus:true,touch});
        else pick(data.provider,'');
      });
      return row;
    });
  }
  function keys(event){
    const button=document.activeElement,menu=button?.parentElement;
    if(menu!==providers&&menu!==models)return;
    const inModels=menu===models,buttons=Array.from(menu.children).filter(node=>!node.hidden);
    let index=buttons.indexOf(button);
    switch(event.key){
      case 'ArrowDown':index=(index+1)%buttons.length;break;
      case 'ArrowUp':index=(index+buttons.length-1)%buttons.length;break;
      case 'Home':index=0;break;
      case 'End':index=buttons.length-1;break;
      case 'ArrowRight':
        if(!inModels){event.preventDefault();openModels(providerRows.find(row=>row.button===button),{focus:true});}
        return;
      case 'ArrowLeft':case 'Escape':
        if(inModels){event.preventDefault();event.stopImmediatePropagation();back();}
        return;
      case 'Tab':popup.close(true);return;
      default:return;
    }
    event.preventDefault();if(!inModels&&active)hideModels();buttons[index].focus();
  }
  const popup=mountStatPopover(trigger,panel,{boundary,onOpen(){
    renderProviders();(providers.querySelector('[aria-checked="true"]')||providers.firstElementChild).focus({preventScroll:true});
    // Capture before the shared popover so Escape can return from its second menu.
    document.addEventListener('keydown',keys,true);document.addEventListener('scroll',schedulePosition,true);
    win.addEventListener('resize',schedulePosition);win.visualViewport?.addEventListener('resize',schedulePosition);win.visualViewport?.addEventListener('scroll',schedulePosition);
  },onClose(){
    hideModels();document.removeEventListener('keydown',keys,true);document.removeEventListener('scroll',schedulePosition,true);
    win.removeEventListener('resize',schedulePosition);win.visualViewport?.removeEventListener('resize',schedulePosition);win.visualViewport?.removeEventListener('scroll',schedulePosition);
    if(frame){win.cancelAnimationFrame(frame);frame=0;}
  }});
  trigger.addEventListener('keydown',event=>{
    if(event.key!=='ArrowDown'&&event.key!=='ArrowUp')return;
    event.preventDefault();popup.show();(event.key==='ArrowUp'?providers.lastElementChild:providers.firstElementChild).focus();
  });
  renderLabel();
  return {trigger,panel,close:()=>popup.close(),update(nextOptions,nextSelection){
    const next={provider:nextSelection?.provider||'',model:nextSelection?.model||''};
    nextOptions=nextOptions||{};
    const unchanged=selection.provider===next.provider&&selection.model===next.model&&
      (options===nextOptions||(popup.open&&sameOptions(options,nextOptions)));
    options=nextOptions;
    if(unchanged)return;
    selection=next;renderLabel();
    if(!popup.open)return;
    const provider=active?.data.provider,focused=document.activeElement,inModels=models.contains(focused),inProviders=providers.contains(focused);
    const focusedProvider=providerRows.find(row=>row.button===focused)?.data.provider,model=focused?.dataset.model,wasDrilled=providers.hidden;
    const providerScroll=providers.scrollTop,modelScroll=models.scrollTop;
    renderProviders();providers.scrollTop=providerScroll;popup.position();
    const row=providerRows.find(row=>row.data.provider===provider);
    if(row)openModels(row,{focus:inModels,touch:wasDrilled});
    if(row&&inModels){
      const target=Array.from(models.children).find(node=>node.dataset.model===model&&!node.hidden);
      target?.focus({preventScroll:true});
    }else if(inProviders||inModels)(providerRows.find(row=>row.data.provider===focusedProvider)||providerRows[0]).button.focus({preventScroll:true});
    if(row)models.scrollTop=modelScroll;
  }};
}
