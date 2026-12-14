import {effortLabel,effortAccessibleLabel} from '../reasoning.js';
import {mountEffortEffects} from './effort-effects.js';

// Pointer position is continuous. Only a committed catalog stop changes the thread.
export function mountEffortSlider(document,commit,root=document){
 const find=id=>root===document?document.getElementById(id):root.querySelector('#side-'+id);
 const range=find('reasoning-range'),track=range.parentElement;
 const ticks=find('reasoning-ticks'),label=find('reasoning-label');
 const persistent=find('persistent-effort'),modelButton=find('model-list-open');
 let activePersistent=false,regularIndex=-1,unlock=null;
 persistent.addEventListener('pointerdown',event=>{
  if(!activePersistent||!event.isPrimary||event.button!==0)return;
  unlock={id:event.pointerId,x:event.clientX};
  persistent.setPointerCapture(event.pointerId);
 });
 persistent.addEventListener('pointermove',event=>{
  if(unlock?.id!==event.pointerId||unlock.x-event.clientX<15)return;
  unlock=null;
  begin(event);
 });
 for(const type of ['pointerup','pointercancel','lostpointercapture'])persistent.addEventListener(type,()=>{unlock=null;});
 persistent.addEventListener('click',()=>{
  if(!persistent.disabled&&!persistent.hidden)commit(activePersistent?choices[regularIndex]:'persistent');
 });
 const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
 const reduceMotion=()=>document.documentElement.dataset.reducedMotion==='true'||motion.matches;
 const maxEffect=mountEffortEffects(track,reduceMotion);
 let choices=[],scope=null,index=-1,drag=null,position=0,frame=0,target=0;
 let wheelDelta=0,lastWheel=-Infinity;
 const clamp=value=>Math.min(1,Math.max(0,value));
 function paint(fraction){
  position=fraction;
  track.style.setProperty('--effort-fill',`calc(${fraction*100}% + ${13-26*fraction}px)`);
 }
 function settle(fraction,animate){
  cancelAnimationFrame(frame);frame=0;target=fraction;
  if(!animate||reduceMotion()||fraction===position){paint(fraction);return;}
  const start=performance.now(),distance=position-fraction;
  // Match the official model picker spring used for the position snap.
  const stiffness=490,damping=32,friction=damping/2,frequency=Math.sqrt(stiffness-friction*friction);
  function step(now){
   const t=(now-start)/1000;
   const offset=distance*Math.exp(-friction*t)*(Math.cos(frequency*t)+friction/frequency*Math.sin(frequency*t));
   paint(fraction+offset);
   const velocity=-distance*stiffness/frequency*Math.exp(-friction*t)*Math.sin(frequency*t);
   const intervals=Math.max(1,choices.length-1);
   if((Math.abs(offset)*intervals>1e-4||Math.abs(velocity)*intervals>.001)&&!reduceMotion())frame=requestAnimationFrame(step);
   else{paint(fraction);frame=0;}
  }
  frame=requestAnimationFrame(step);
 }
 function mark(value,fromPointer=false){
  for(let i=0;i<ticks.children.length;i++)ticks.children[i].classList.toggle('filled',i<=value);
  const maximum=choices.length>1&&value===choices.length-1;
  track.classList.toggle('is-persistent',activePersistent&&!fromPointer);
  persistent.setAttribute('aria-pressed',String(activePersistent&&!fromPointer));
  track.classList.toggle('at-max',maximum);maxEffect(maximum,fromPointer);
 }
 function preview(value){
  const effort=choices[value];
  range.value=String(value);
  range.setAttribute('aria-valuetext',effortAccessibleLabel(effort));
  label.textContent=effortLabel(effort);
  track.classList.remove('unknown');mark(value,true);
 }
 function release(){
  if(!drag)return;
  clearTimeout(drag.timer);persistent.removeAttribute('data-holding');
  const id=drag.id;drag=null;
  delete track.dataset.dragging;
  if(range.hasPointerCapture(id))range.releasePointerCapture(id);
 }
 function cancel(){
  if(!drag)return;
  const {originalLabel,originalAria}=drag;
  release();label.textContent=originalLabel;
  range.value=String(Math.max(0,index));range.setAttribute('aria-valuetext',originalAria);
  track.classList.toggle('unknown',index<0);mark(index);
  settle(Math.max(0,index)/Math.max(1,choices.length-1),false);
 }
 function move(event){
  const x=(event.clientX-drag.start-drag.offset)/drag.scale,over=x-drag.width;
  const fraction=clamp(x/drag.width);
  paint(fraction);preview(Math.round(fraction*(choices.length-1)));
  if(persistent.hidden||activePersistent)return;
  if(over<=73){
   clearTimeout(drag.timer);drag.timer=null;drag.ready=false;
   persistent.removeAttribute('data-holding');
  }else if(over>=80&&!drag.timer){
   persistent.setAttribute('data-holding','');
   drag.timer=setTimeout(()=>{drag.ready=true;label.textContent=effortLabel('persistent');},1000);
  }
  if(drag.ready)label.textContent=effortLabel('persistent');
  else if(drag.timer)label.textContent='按住进入持续模式';
 }
 function begin(event){
  if(range.disabled||!choices.length||!event.isPrimary||event.button!==0||drag)return;
  event.preventDefault();range.focus({preventScroll:true});
  const rect=range.getBoundingClientRect(),scale=rect.width/range.offsetWidth||1;
  const start=rect.left+13*scale,width=Math.max(1,range.offsetWidth-26-(activePersistent?36:0));
  const offset=event.clientX-start-position*width*scale;
  drag={id:event.pointerId,start,width,scale,offset:index>=0&&Math.abs(offset)<=14*scale?offset:0,
   originalLabel:label.textContent,originalAria:range.getAttribute('aria-valuetext')};
  cancelAnimationFrame(frame);frame=0;
  range.setPointerCapture(event.pointerId);track.dataset.dragging='true';move(event);
 }
 range.addEventListener('pointerdown',begin);
 range.addEventListener('pointermove',event=>{
  if(drag?.id===event.pointerId){move(event);return;}
  if(event.pointerType==='touch'||range.disabled)return;
  const rect=range.getBoundingClientRect();
  track.toggleAttribute('data-thumb-hover',index>=0&&Math.abs(event.clientX-rect.left-13-position*(rect.width-26))<=14);
 });
 range.addEventListener('pointerleave',()=>track.removeAttribute('data-thumb-hover'));
 range.addEventListener('pointerup',event=>{
  if(drag?.id!==event.pointerId)return;
  move(event);const stop=Number(range.value),{originalAria,ready}=drag;release();
  if(ready){commit('persistent');return;}
  label.textContent=effortLabel(choices[stop]);
  settle(stop/Math.max(1,choices.length-1),true);
  if(stop!==index||activePersistent)commit(choices[stop]);else range.setAttribute('aria-valuetext',originalAria);
 });
 for(const name of ['pointercancel','lostpointercapture'])range.addEventListener(name,event=>{if(drag?.id===event.pointerId)cancel();});
 range.addEventListener('input',()=>{if(!drag&&choices[Number(range.value)])commit(choices[Number(range.value)]);});
 range.addEventListener('wheel',event=>{
  if(event.ctrlKey||range.disabled||drag||choices.length<2)return;
  const delta=Math.abs(event.deltaX)>Math.abs(event.deltaY)?event.deltaX:-event.deltaY;
  if(!delta)return;
  event.preventDefault();
  if(event.timeStamp-lastWheel>160||Math.sign(delta)!==Math.sign(wheelDelta))wheelDelta=0;
  lastWheel=event.timeStamp;wheelDelta+=event.deltaMode===0?delta:30*Math.sign(delta);
  if(Math.abs(wheelDelta)<30)return;
  const direction=Math.sign(wheelDelta);wheelDelta-=30*direction;
  const next=Math.max(0,Math.min(choices.length-1,index+direction));
  if(next!==index)commit(choices[next]);else wheelDelta=0;
 },{passive:false});
 function render(key,view,disabled,ariaLabel){
  const entering=!activePersistent&&view.effective==='persistent';
  const regular=view.choices.filter(x=>x!=='persistent');
  const hasPersistent=regular.length>0&&regular.length!==view.choices.length;
  const changed=key!==scope||choices.join()!==regular.join()||persistent.hidden===hasPersistent;
  if(changed)regularIndex=regular.length-1;
  activePersistent=hasPersistent&&view.effective==='persistent';
  persistent.hidden=!hasPersistent;
  persistent.disabled=disabled;
  persistent.title=activePersistent?'退出持续模式':'持续工作，使用额度消耗更快';
  modelButton.classList.toggle('persistent-active',activePersistent);
  if(!activePersistent&&regular.includes(view.effective))regularIndex=regular.indexOf(view.effective);
  if(hasPersistent)view={choices:regular,index:activePersistent?regular.length-1:regular.indexOf(view.effective)};
  if(changed||disabled||index!==view.index)release();
  const previous=index;
  choices=view.choices;scope=key;index=view.index;
  range.disabled=disabled||!choices.length;range.max=String(Math.max(0,choices.length-1));
  if(changed){
   ticks.replaceChildren(...choices.map((_,i)=>{
    const tick=document.createElement('i');tick.style.left=(i*100/Math.max(1,choices.length-1))+'%';return tick;
   }));
  }
  if(drag){preview(Math.round(position*(choices.length-1)));if(drag.ready)label.textContent=effortLabel('persistent');return;}
  range.value=String(Math.max(0,index));range.setAttribute('aria-valuetext',ariaLabel);
  track.classList.toggle('unknown',index<0);mark(index);
  const fraction=Math.max(0,index)/Math.max(1,choices.length-1);
  if(entering||changed||target!==fraction||!frame&&position!==fraction)settle(fraction,!entering&&!changed&&previous>=0);
 }
 return {render,cancel};
}
