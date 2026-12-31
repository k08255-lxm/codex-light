import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {mountDesktopClosePreference} from '../public/ui/desktop-close-preference.js';
class Element extends EventTarget{value='';disabled=true;textContent='';hidden=true;classList={remove:()=>{this.hidden=false;}};}
function fixture(api){const elements=Object.fromEntries(['desktop-close-preference','desktop-close-behavior','desktop-close-status'].map(id=>[id,new Element()]));const host=new EventTarget();host.codexLightCloseBehavior=api;const view=mountDesktopClosePreference({root:{getElementById:id=>elements[id]},host});return{elements,host,view,panel:elements['desktop-close-preference'],select:elements['desktop-close-behavior'],status:elements['desktop-close-status']};}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('browser and LAN have no native preference bridge',()=>{const f=fixture(null);assert.equal(f.view,null);assert.equal(f.panel.hidden,true);assert.equal(f.select.disabled,true);});
test('loads saved value, persists explicit changes and allows returning to ask',async()=>{const saved=[];const f=fixture({get:async()=>({behavior:'tray'}),set:async behavior=>{saved.push(behavior);return{behavior};}});await tick();assert.equal(f.select.value,'tray');assert.equal(f.panel.hidden,false);for(const value of ['exit','ask']){f.select.value=value;f.select.dispatchEvent(new Event('change'));assert.equal(f.select.disabled,true);await tick();assert.equal(f.select.value,value);assert.equal(f.status.textContent,'已保存');}assert.deepEqual(saved,['exit','ask']);});
test('save failure rolls back control and never claims saved',async()=>{const f=fixture({get:async()=>({behavior:'ask'}),set:async()=>{throw Error('disk');}});await tick();f.select.value='exit';f.select.dispatchEvent(new Event('change'));await tick();assert.equal(f.select.value,'ask');assert.match(f.status.textContent,/未能保存/);assert.equal(f.select.disabled,false);});
test('native prompt notification refreshes visible settings and rejects stale get',async()=>{let resolve;const f=fixture({get:()=>new Promise(r=>resolve=r)});const event=new Event('desktop-close-behavior-changed');event.detail='tray';f.host.dispatchEvent(event);resolve({behavior:'ask'});await tick();assert.equal(f.select.value,'tray');assert.equal(f.select.disabled,false);});
test('native host gate and updater early-exit remain separate from preference policy',async()=>{const code=await readFile(new URL('../desktop/MainWindow.cs',import.meta.url),'utf8');assert.match(code,/LocalPathLinks.TrustedSource\(e.Source,origin\)&&LocalPathLinks.TrustedSource\(core.Source,origin\)/);const closing=code.slice(code.indexOf('async void OnClosing'),code.indexOf('Task StopBackendAsync'));assert.ok(closing.indexOf('if(allowClose)return')<closing.indexOf('closeBehavior.Load()'));assert.ok(closing.indexOf('sessionEnd.DeferCleanup')<closing.indexOf('closeBehavior.Load()'));assert.match(closing,/!exitRequested&&e.CloseReason==CloseReason.UserClosing/);const update=code.slice(code.indexOf('async Task QuitForVerifiedUpdateAsync'),code.indexOf('async Task WriteHostAsync'));assert.doesNotMatch(update,/closeBehavior|CloseChoiceDialog|StopBackendAsync\(\)/);});

test('close preference module is included in static public allowlist',async()=>{const code=await readFile(new URL('../src/server.mjs',import.meta.url),'utf8');assert.match(code,/publicFiles\['\/ui\/desktop-close-preference.js'\]/);});

test('startup or interface failure restores native caption, hides webview, bypasses tray preference, and guards early frontend boot',async()=>{
 const mainWindow=await readFile(new URL('../desktop/MainWindow.cs',import.meta.url),'utf8');
 const showFailure=mainWindow.slice(mainWindow.indexOf('void ShowFailure'),mainWindow.indexOf('void MoveToTray'));
 assert.match(showFailure,/DisableWebCaption\(\)/);
 assert.match(showFailure,/DisposePreview\(\)/);
 assert.match(showFailure,/webView\.Hide\(\)/);
 assert.match(mainWindow,/core\.NavigationCompleted\+=\(_,e\)=>\{if\(e\.IsSuccess\)\{if\(!failed\)\{if\(HasIntegratedCaption\)EnableWebCaption\(\);loading\.Hide\(\);\}\}/);
 assert.match(mainWindow,/if\(!failed&&!loading\.Visible&&!exitRequested&&e\.CloseReason==CloseReason\.UserClosing\)/);
 assert.match(mainWindow,/case "desktopStartupError":/);
 assert.match(mainWindow,/window\.__codeCangWindowCommandsBound=true/);
 const appJs=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 assert.match(appJs,/if\(!globalThis\.__codeCangWindowCommandsBound\)for\(const button of document\.querySelectorAll\('\[data-window-command\]'\)\)/);
 assert.match(appJs,/async function init\(\)\s*\{\s*window\.__codeCangUiReady = true;/);
});
