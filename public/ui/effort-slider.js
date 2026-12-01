import {effortLabel,effortAccessibleLabel} from '../reasoning.js';
import {mountEffortEffects} from './effort-effects.js';

// Pointer position is continuous. Only a committed catalog stop changes the thread.
export function mountEffortSlider(document,commit){
 const range=document.getElementById('reasoning-range'),track=range.parentElement;
 const ticks=document.getElementById('reasoning-ticks'),label=document.getElementById('reasoning-label');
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
  // Unit-mass spring used for the official position snap (k=300, damping=27).
  const friction=13.5,frequency=Math.sqrt(300-friction*friction);
  function step(now){
   const t=(now-start)/1000;
   const offset=distance*Math.exp(-friction*t)*(Math.cos(frequency*t)+friction/frequency*Math.sin(frequency*t));
   paint(fraction+offset);
   if(t<0.7&&!reduceMotion())frame=requestAnimationFrame(step);
   else{paint(fraction);frame=0;}
  }
  frame=requestAnimationFrame(step);
 }
 function mark(value,fromPointer=false){
  for(let i=0;i<ticks.children.length;i++)ticks.children[i].classList.toggle('filled',i<=value);
  const maximum=choices.length>1&&value===choices.length-1;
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
  const fraction=clamp((event.clientX-drag.start-drag.offset)/drag.width);
  paint(fraction);preview(Math.round(fraction*(choices.length-1)));
 }
 range.addEventListener('pointerdown',event=>{
  if(range.disabled||!choices.length||!event.isPrimary||event.button!==0||drag)return;
  event.preventDefault();range.focus({preventScroll:true});
  const rect=range.getBoundingClientRect(),start=rect.left+13,width=Math.max(1,rect.width-26);
  const offset=event.clientX-start-position*width;
  drag={id:event.pointerId,start,width,offset:index>=0&&Math.abs(offset)<=14?offset:0,
   originalLabel:label.textContent,originalAria:range.getAttribute('aria-valuetext')};
  cancelAnimationFrame(frame);frame=0;
  range.setPointerCapture(event.pointerId);track.dataset.dragging='true';move(event);
 });
 range.addEventListener('pointermove',event=>{
  if(drag?.id===event.pointerId){move(event);return;}
  if(event.pointerType==='touch'||range.disabled)return;
  const rect=range.getBoundingClientRect();
  track.toggleAttribute('data-thumb-hover',index>=0&&Math.abs(event.clientX-rect.left-13-position*(rect.width-26))<=14);
 });
 range.addEventListener('pointerleave',()=>track.removeAttribute('data-thumb-hover'));
 range.addEventListener('pointerup',event=>{
  if(drag?.id!==event.pointerId)return;
  move(event);const stop=Number(range.value),originalAria=drag.originalAria;release();
  settle(stop/Math.max(1,choices.length-1),true);
  if(stop!==index)commit(choices[stop]);else range.setAttribute('aria-valuetext',originalAria);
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
  const changed=key!==scope||choices.join()!==view.choices.join();
  if(changed||disabled||index!==view.index)release();
  const previous=index;
  choices=view.choices;scope=key;index=view.index;
  range.disabled=disabled||!choices.length;range.max=String(Math.max(0,choices.length-1));
  if(changed){
   ticks.replaceChildren(...choices.map((_,i)=>{
    const tick=document.createElement('i');tick.style.left=(i*100/Math.max(1,choices.length-1))+'%';return tick;
   }));
  }
  if(drag){preview(Math.round(position*(choices.length-1)));return;}
  range.value=String(Math.max(0,index));range.setAttribute('aria-valuetext',ariaLabel);
  track.classList.toggle('unknown',index<0);mark(index);
  const fraction=Math.max(0,index)/Math.max(1,choices.length-1);
  if(changed||target!==fraction||!frame&&position!==fraction)settle(fraction,!changed&&previous>=0);
 }
 return {render,cancel};
}
