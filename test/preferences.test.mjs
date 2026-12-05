import test from 'node:test';import assert from 'node:assert/strict';import {DEFAULT_PREFERENCES,PREFERENCE_KEY,validatePreferences,readPreferences,savePreferences,effectiveAppearance} from '../public/preferences.js';
import {createDocument} from './mini-dom.mjs';import {createPreferences} from '../public/ui/preferences-view.js';
const memory=(raw=null)=>({raw,getItem(){return this.raw;},setItem(key,value){assert.equal(key,PREFERENCE_KEY);this.raw=value;}});
const {visualStyle:_omit,keepAwakeDuringTask:_task,keepAwakeDuringRemote:_remote,desktopCompanion:_companion,desktopCompanionSize:_size,desktopCompanionAlwaysOnTop:_topmost,...LEGACY}=DEFAULT_PREFERENCES;

test('strict non-sensitive preference schema rejects unknown, invalid and mixed legacy data',()=>{
 for(const change of [{token:'secret'},{theme:'invert'},{fontScale:99},{motion:'yes'},{approvalNotice:'true'},{version:2},{visualStyle:'neon'},{visualStyle:null}])assert.throws(()=>validatePreferences({...DEFAULT_PREFERENCES,...change}),JSON.stringify(change));
 for(const change of [{token:'secret'},{fontScale:undefined},{theme:undefined},{motion:'yes'},{version:2},{extra:true}])assert.throws(()=>validatePreferences({...LEGACY,...change}),JSON.stringify(change));
 assert.deepEqual([DEFAULT_PREFERENCES.theme,DEFAULT_PREFERENCES.motion,DEFAULT_PREFERENCES.visualStyle],['dark','system','codex']);
 assert.equal(validatePreferences(LEGACY).desktopCompanion,'off');
 assert.equal(validatePreferences(LEGACY).desktopCompanionSize,100);
 assert.equal(validatePreferences(LEGACY).desktopCompanionAlwaysOnTop,true);
 assert.throws(()=>validatePreferences({...LEGACY,desktopCompanionAlwaysOnTop:'false'}));
 for(const size of ['125',49.9,200.1,NaN,Infinity])assert.throws(()=>validatePreferences({...LEGACY,desktopCompanionSize:size}));
 for(const size of [50,75,110,137.49,137.5,137.625,200])assert.equal(validatePreferences({...LEGACY,desktopCompanionSize:size}).desktopCompanionSize,Math.round(size));
 assert.throws(()=>validatePreferences({...LEGACY,desktopCompanion:'unknown'}));
 for(const key of ['keepAwakeDuringTask','keepAwakeDuringRemote']){
  assert.equal(validatePreferences(LEGACY)[key],false);
  assert.throws(()=>validatePreferences({...DEFAULT_PREFERENCES,[key]:1}));
 }
});

test('storage roundtrips only known preferences; corrupt data is reported and left untouched',()=>{
 const storage=memory();
 for(const visualStyle of ['codex','claude','dsh']){assert.equal(savePreferences(storage,{...DEFAULT_PREFERENCES,visualStyle,fontScale:125}).visualStyle,visualStyle);assert.deepEqual(readPreferences(storage),{preferences:{...DEFAULT_PREFERENCES,visualStyle,fontScale:125},error:null});}
 storage.raw='{"token":"no"}';const corrupt=readPreferences(storage);assert.ok(corrupt.error);assert.deepEqual(corrupt.preferences,DEFAULT_PREFERENCES);assert.equal(storage.raw,'{"token":"no"}');
 assert.throws(()=>savePreferences({setItem(){throw new Error('blocked');}},DEFAULT_PREFERENCES));
});

test('complete legacy version-1 data is normalized to codex without rewriting untouched storage',()=>{
 const oldRaw=JSON.stringify({...LEGACY,theme:'light',fontScale:110,motion:'off',completionNotice:false});const storage=memory(oldRaw);
 const read=readPreferences(storage);assert.equal(read.error,null);assert.deepEqual(read.preferences,{...DEFAULT_PREFERENCES,theme:'light',fontScale:110,motion:'off',completionNotice:false});assert.equal(storage.raw,oldRaw);
 assert.deepEqual(JSON.parse(storage.raw=JSON.stringify(savePreferences(storage,read.preferences))).visualStyle,'codex');
});

test('system theme/motion, explicit override and visual style resolve deterministically',()=>{
 assert.deepEqual(effectiveAppearance({...DEFAULT_PREFERENCES,theme:'system'},{dark:false,reduced:true}),{theme:'light',fontScale:'100',reducedMotion:true,visualStyle:'codex'});
 assert.equal(effectiveAppearance({...DEFAULT_PREFERENCES,motion:'off'},{reduced:true}).reducedMotion,false);
 assert.equal(effectiveAppearance({...DEFAULT_PREFERENCES,motion:'on'},{reduced:false}).reducedMotion,true);
 assert.equal(effectiveAppearance({...DEFAULT_PREFERENCES,visualStyle:'claude'}).visualStyle,'claude');
});


// ---- Real preferences view over a minimal DOM ----
async function view({desktop=false,storage=memory(),androidBridge,webview,api=async()=>{throw new Error('unexpected api');}}={}){
 const document=createDocument();document.documentElement=document.createElement('html');
 const nodes=new Map(),calls=[],notices=[];
 const $=id=>{if(!nodes.has(id)){const node=document.createElement(id.startsWith('preference-')&&!['preference-status','preference-native-reload'].includes(id)?'input':'div');node.id=id;nodes.set(id,node);}return nodes.get(id);};
 const choices=[...['system','light','dark'].map(theme=>{const b=document.createElement('button');b.dataset.themeChoice=theme;return b;}),...['codex','claude','dsh'].map(style=>{const b=document.createElement('button');b.dataset.styleChoice=style;return b;})];
 document.querySelectorAll=selector=>choices.filter(button=>selector==='[data-theme-choice]'?button.dataset.themeChoice:button.dataset.styleChoice);
 const media={matches:false,addEventListener(){}};
 const prefs=createPreferences({document,window:{localStorage:storage,matchMedia:()=>media,CodexLightNative:androidBridge,chrome:{webview}},state:{desktop,serverInstance:'i'},$,el:(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;},
  api:async(path,body)=>{calls.push([path,body]);return api(path,body);},notice:(text,error)=>notices.push([text,!!error]),confirm:()=>true});
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 return {prefs,document,$,calls,notices,storage,settle,click:async value=>{choices.find(b=>b.dataset.styleChoice===value||b.dataset.themeChoice===value).click();await settle();},pressed:()=>choices.map(b=>b.getAttribute('aria-pressed'))};
}

test('browser appearance choices apply to the root, persist locally and never touch desktop APIs',async()=>{
 const h=await view();const root=h.document.documentElement.dataset;
 assert.deepEqual([root.theme,root.visualStyle,root.fontScale],['dark','codex','100']);assert.deepEqual(h.pressed(),['false','false','true','true','false','false']);
 await h.click('dsh');await h.click('light');
 assert.deepEqual([root.theme,root.visualStyle],['light','dsh']);assert.deepEqual(h.pressed(),['false','true','false','false','false','true']);
 assert.deepEqual(JSON.parse(h.storage.raw),{...DEFAULT_PREFERENCES,theme:'light',visualStyle:'dsh'});h.prefs.syncHostTheme();await h.settle();assert.deepEqual(h.calls,[]);
 const reloaded=await view({storage:h.storage});assert.equal(reloaded.document.documentElement.dataset.visualStyle,'dsh','choice restores independently of theme');
});

test('the phone theme follows the device across paired origins and keeps each origin’s visual style',async()=>{
 let theme='light';
 const androidBridge={getPreferredTheme:()=>theme,setPreferredTheme:value=>{theme=value;}};
 const a=await view({androidBridge});a.prefs.offerFirstTheme();
 assert.equal(a.document.documentElement.dataset.theme,'light');
 await a.click('claude');await a.click('dark');
 const b=await view({androidBridge});b.prefs.offerFirstTheme();
 assert.equal(b.document.documentElement.dataset.theme,'dark');
 await b.click('dsh');await b.click('light');
 const reopened=await view({androidBridge,storage:a.storage});reopened.prefs.offerFirstTheme();
 assert.deepEqual([reopened.document.documentElement.dataset.theme,reopened.document.documentElement.dataset.visualStyle],['light','claude']);
 const otherPhone=await view({androidBridge:{getPreferredTheme:()=>'dark'}});otherPhone.prefs.offerFirstTheme();
 assert.equal(otherPhone.document.documentElement.dataset.theme,'dark');
});

test('desktop preferences load from and save to the native state API and sync the caption theme',async()=>{
 let saved={...DEFAULT_PREFERENCES,theme:'light'};
 const h=await view({desktop:true,api:async(path,body)=>{if(path==='/api/desktop/preferences')return body?{preferences:saved=body.preferences}:{preferences:saved};if(path==='/api/desktop/theme')return body;throw new Error(path);}});
 await h.prefs.loadDesktopState();await h.settle();
 assert.equal(h.document.documentElement.dataset.theme,'light');
 await h.click('claude');
 assert.deepEqual(h.calls.filter(([path])=>path==='/api/desktop/preferences').map(([,body])=>body),[undefined,{preferences:{...DEFAULT_PREFERENCES,theme:'light',visualStyle:'claude'}}]);
 assert.deepEqual(h.calls.filter(([path])=>path==='/api/desktop/theme').at(-1)[1],{theme:'light',visualStyle:'claude'});
 assert.equal(h.storage.raw,null,'desktop mode never falls back to browser storage');
});

test('a failed desktop preference read uses defaults explicitly instead of browser storage',async()=>{
 const storage=memory(JSON.stringify({...DEFAULT_PREFERENCES,theme:'light'}));
 const h=await view({desktop:true,storage,api:async path=>{if(path==='/api/desktop/theme')return {};throw new Error('state unavailable');}});
 await h.prefs.loadDesktopState();
 assert.equal(h.document.documentElement.dataset.theme,'dark');assert.match(h.$('preference-status').textContent,/无法读取本机偏好.*默认外观/);assert.equal(h.notices.at(-1)[1],true);
});

test('appearance refresh retries a failed caption sync and clears the icon feedback after acknowledgement',async()=>{
 let fail=true;
 const h=await view({desktop:true,api:async path=>{
  if(path==='/api/desktop/preferences')return {preferences:DEFAULT_PREFERENCES};
  if(path==='/api/desktop/theme'&&fail)throw new Error('caption unavailable');
  return {};
 }});
 await h.prefs.loadDesktopState();await h.settle();
 const refresh=h.$('preference-native-reload');
 assert.equal(refresh.dataset.syncFailed,'true');
 assert.equal(h.$('preference-status').textContent,'');
 fail=false;const before=h.calls.length;refresh.click();await h.settle();
 assert.deepEqual(h.calls.slice(before).map(([path])=>path),['/api/desktop/preferences','/api/desktop/theme']);
 assert.equal(refresh.dataset.syncFailed,'false');assert.equal(refresh.title,'刷新外观设置');
});

test('companion slider previews continuously and preserves the latest release across a slow or failed save',async()=>{
 const messages=[],sizes=[];
 let saved={...DEFAULT_PREFERENCES,desktopCompanion:'lulu'},resume,fail=false;
 const h=await view({desktop:true,webview:{postMessage:m=>messages.push(m)},api:async(path,body)=>{
  if(path==='/api/desktop/theme')return {};
  if(body){
   sizes.push(body.preferences.desktopCompanionSize);
   if(sizes.length===1)await new Promise(resolve=>{resume=resolve;});
   if(fail)throw new Error('disk unavailable');
   saved=body.preferences;
  }
  return {preferences:saved};
 }});
 await h.prefs.loadDesktopState();
 const control=h.$('preference-companion-size');
 function drag(value){control.value=String(value);control.dispatch('input');}
 drag(111.25);drag(123.375);
 assert.deepEqual(messages.map(m=>m.size),[111,123]);assert.deepEqual(sizes,[]);
 control.dispatch('change');await h.settle();
 drag(135.5);control.dispatch('change');drag(157.625);control.dispatch('change');
 resume();await h.settle();
 assert.deepEqual(sizes,[123,158]);assert.equal(saved.desktopCompanionSize,158);
 assert.equal(control.value,'158');assert.equal(control.getAttribute('aria-valuetext'),'158%');assert.equal(messages.at(-1).size,null);
 fail=true;drag(92.5);control.dispatch('change');await h.settle();
 assert.equal(control.value,'158');assert.equal(h.notices.at(-1)[1],true);
 assert.deepEqual(messages.at(-1),{type:'companionSizePreview',size:null});
});

test('system sleep switches are desktop-only and persist each choice independently',async()=>{
 const browser=await view();
 assert.equal(browser.$('desktop-power-preferences').hidden,true);
 let saved={...DEFAULT_PREFERENCES,keepAwakeDuringRemote:true};
 const desktop=await view({desktop:true,api:async(path,data)=>{
  if(path==='/api/desktop/preferences'){if(data)saved=data.preferences;return {preferences:saved};}
  if(path==='/api/desktop/theme')return {};
  throw new Error(path);
 }});
 await desktop.prefs.loadDesktopState();
 assert.equal(desktop.$('desktop-power-preferences').hidden,false);
 const task=desktop.$('preference-awake-task'),remote=desktop.$('preference-awake-remote');
 assert.equal(task.checked,false);assert.equal(remote.checked,true);
 task.checked=true;task.dispatch('change');await desktop.settle();
 remote.checked=false;remote.dispatch('change');await desktop.settle();
 assert.deepEqual([saved.keepAwakeDuringTask,saved.keepAwakeDuringRemote],[true,false]);
 assert.equal(desktop.storage.raw,null);
});
