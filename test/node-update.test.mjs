import test from 'node:test';
import assert from 'node:assert/strict';
import {NodeUpdateCheck} from '../src/node-update.mjs';
import {mountNodeRuntimePanel} from '../public/runtime-panel.js';
import {createDocument} from './mini-dom.mjs';

const schedule={v20:{end:'2026-04-30',lts:'2023-10-24'},v24:{end:'2028-04-30',lts:'2025-10-28'},v26:{end:'2029-04-30',lts:'2026-10-28'}};
function fixture(current,lines){
 const calls=[];
 const check=new NodeUpdateCheck({current,now:()=>new Date('2026-11-26'),fetchFn:async url=>{
  calls.push(url);
  return new Response(url.endsWith('schedule.json')?JSON.stringify(schedule):lines);
 }});
 return {check,calls};
}
const msi=version=>'a'.repeat(64)+'  node-v'+version+'-x64.msi\r\n';
test('the engine card retains a newer broadcast or access change when a manual Node check finishes late',async()=>{
 const document=createDocument(),host=document.createElement('section'),button=document.createElement('button');
 const status=document.createElement('p'),download=document.createElement('div'),link=document.createElement('a');
 status.setAttribute('role','status');download.id='node-runtime-download';download.append(link);host.append(button,status,download);
 let finish,checks=0;
 const panel=mountNodeRuntimePanel(host,{check:()=>{checks++;return new Promise(resolve=>{finish=resolve;});}});
 const current={current:'24.22.2'};
 panel.update(current);
 button.click();button.click();
 assert.equal(checks,1);
 panel.update({...current,available:true,latest:'24.22.3'});
 finish(current);await Promise.resolve();
 assert.equal(download.hidden,false);assert.equal(link.href,'https://nodejs.org/dist/v24.22.3/node-v24.22.3-x64.msi');
 button.click();panel.update(null);finish(current);await Promise.resolve();
 assert.equal(host.hidden,true);
});
test('an existing supported Node stays on its major, with overlapping checks coalesced',async()=>{
 const {check,calls}=fixture('24.22.2',msi('24.22.3'));const [a,b]=await Promise.all([check.check(),check.check()]);
 assert.deepEqual(a,b);assert.equal(a.available,true);assert.equal(a.latest,'24.22.3');
 assert.equal(calls.length,2);assert.match(calls[1],/latest-v24\.x/);
 assert.equal((await fixture('24.22.3',msi('24.22.3')).check.check()).available,false);
});
test('EOL selects supported LTS and malformed official data cannot advertise an update',async()=>{
 const {check,calls}=fixture('20.0.0',msi('26.13.1'));assert.equal((await check.check()).endOfLife,true);assert.match(calls[1],/latest-v26\.x/);
 for(const manifest of [msi('26.0.0'),msi('24.22.3')+msi('24.22.4'),'unavailable']){
  const {check}=fixture('24.22.2',manifest);await assert.rejects(check.check());assert.ok(check.status.error);assert.equal(check.status.available,undefined);
 }
});
