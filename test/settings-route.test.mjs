import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createDocument} from './mini-dom.mjs';
import {createNavigationHistory} from '../public/ui/navigation-history.js';

const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const router=app.slice(app.indexOf('const STAGES ='),app.indexOf('function openSettings('));
const sections=app.slice(app.indexOf("function selectSettingsSection("),app.indexOf('function rowsNode('));

function setup(){
  const document=createDocument(),nodes=new Map(),calls=[];
  const $=id=>{if(!nodes.has(id)){const node=document.createElement('div');node.id=id;document.body.append(node);nodes.set(id,node);}return nodes.get(id);};
  for(const name of ['general','archived','remote','plugins','skills','appearance','notifications','shortcuts','configuration','lan','about']){
    $('settings-'+name);
    const button=document.createElement('button');button.dataset.settingsSection=name;document.body.append(button);
  }
  const content=document.createElement('div');content.className='settings-content';document.body.append(content);
  const query=document.querySelector.bind(document);
  document.querySelector=selector=>selector.startsWith('#')&&selector.includes(' ')?null:query(selector);
  const view=name=>({activate(){calls.push([name,'activate']);},deactivate(){calls.push([name,'deactivate']);},setActive(){},reset(){}});
  const noop=()=>{};
  const state={cwd:'/project',lan:false,connected:false};
  const dependencies={document,$,state,createNavigationHistory,conversationScroll:{capture:()=>null,restore:noop},renderThreads:noop,configPanel:view('config'),closeWindowMenu:noop,closeThreadMenu:noop,
    renderContext:()=>calls.push(['context','render']),contextDetails:{close:noop},sessionUsage:{close:noop},sessionSpeed:{close:noop},sidebarController:{setRoute:value=>calls.push(['sidebar',value]),open:()=>calls.push(['sidebar','open']),closeForNavigation:noop},
    statsView:view('stats'),accountView:view('account'),accountLoginPanel:view('login'),providersView:view('providers'),pluginPanel:view('plugins'),skillsView:view('skills'),aboutView:view('about'),storageView:view('storage'),
    computerUsePanel:{show:noop,hide:noop},slashMenu:{close:()=>calls.push(['slash','close'])},
    runtimePanel:null,wslRuntimePanel:view('wsl'),prReviewPanel:null,dshConnectionView:view('dsh'),dshConfigView:view('dsh-config'),dshBridgeView:view('dsh-bridge'),lanView:view('lan'),
    renderDshConnection:noop,workbench:{label:()=>'/project'},terminalControls:noop,syncDshLiveContext:noop,syncDelegationMonitor:noop,syncRuntimePanelActivity:noop,
    loadArchived:async()=>{},notice:noop,renderPluginPending:noop,refreshRemote:noop,remoteReset:noop};
  const names=Object.keys(dependencies);
  const panelVisibility=app.slice(app.indexOf('function setDetailsVisible('),app.indexOf("$('toggle-details').addEventListener"));
  const create=new Function(...names,router+'\n'+panelVisibility+'\n'+sections+'\nreturn {route,selectSettingsSection};');
  return {...create(...names.map(key=>dependencies[key])),state,calls,$};
}

test('settings about is a real exclusive section and opens its dedicated sidebar',()=>{
  const h=setup();h.route('settings',{section:'about'});
  assert.equal(h.state.settingsPage,'about');
  assert.equal(h.$('settings-about').classList.contains('hidden'),false);
  assert.equal(h.$('settings-general').classList.contains('hidden'),true);
  assert.equal(h.$('chat-sidebar').classList.contains('hidden'),true);
  assert.equal(h.$('settings-sidebar').classList.contains('hidden'),false);
  assert.ok(h.calls.some(([view,action])=>view==='about'&&action==='activate'));
  assert.ok(h.calls.some(([view,action])=>view==='sidebar'&&action==='open'));
  h.route('usage');
  assert.equal(h.$('chat-sidebar').classList.contains('hidden'),false);
  assert.equal(h.$('settings-sidebar').classList.contains('hidden'),true);
  assert.ok(h.calls.some(([view,action])=>view==='about'&&action==='deactivate'));
  h.route('chat');assert.equal(h.$('chat-sidebar').classList.contains('hidden'),false);
  assert.equal(h.calls.filter(([view,action])=>view==='context'&&action==='render').length,2);
});

test('paired settings can navigate to About without falling back to General',()=>{
  const h=setup();h.state.lan=true;h.route('settings',{section:'about'});
  assert.equal(h.state.settingsPage,'about');
  assert.equal(h.$('settings-general').classList.contains('hidden'),true);
  assert.equal(h.$('settings-about').classList.contains('hidden'),false);
  assert.ok(h.calls.some(([view,action])=>view==='about'&&action==='activate'));
});

test('leaving the conversation closes the agent inspector',()=>{
  const h=setup();
  h.$('details').classList.remove('hidden');h.$('toggle-details').setAttribute('aria-pressed','true');
  h.route('usage');
  assert.equal(h.$('details').classList.contains('hidden'),true);
  assert.equal(h.$('toggle-details').getAttribute('aria-pressed'),'false');
});

test('storage settings is local-only and activates its own view',()=>{const x=setup();x.selectSettingsSection('storage');assert.equal(x.state.settingsPage,'storage');assert.ok(x.calls.some(c=>c[0]==='storage'&&c[1]==='activate'));x.state.lan=true;x.selectSettingsSection('storage');assert.equal(x.state.settingsPage,'general');assert.equal(x.$('settings-storage').classList.contains('hidden'),true);});

test('Skills is available to paired LAN clients and deactivates on leaving settings',()=>{
  const h=setup();
  h.state.lan=true;
  h.route('settings',{section:'skills'});
  assert.equal(h.state.settingsPage,'skills');
  assert.equal(h.$('settings-skills').classList.contains('hidden'),false);
  assert.ok(h.calls.some(([view,action])=>view==='skills'&&action==='activate'));
  assert.ok(h.calls.some(([view,action])=>view==='slash'&&action==='close'));
  h.route('chat');
  assert.ok(h.calls.some(([view,action])=>view==='skills'&&action==='deactivate'));
});

test('Engines settings activates the standalone DSH bridge updater locally and deactivates when leaving',()=>{
  const h=setup();
  h.route('settings',{section:'engines'});
  assert.equal(h.state.settingsPage,'engines');
  assert.ok(h.calls.some(([view,action])=>view==='dsh-bridge'&&action==='activate'));
  h.route('chat');
  assert.ok(h.calls.some(([view,action])=>view==='dsh-bridge'&&action==='deactivate'));
});
