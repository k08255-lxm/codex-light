import test from 'node:test';
import assert from 'node:assert/strict';
import { createDesktopCompanion } from '../public/ui/desktop-companion.js';
import { mountAccountQuota } from '../public/account-quota.js';
import { createDocument } from './mini-dom.mjs';

test('desktop companion joins task and quota updates without polling, leaking content or replaying unchanged snapshots',async()=>{
  const messages=[], pet=createDesktopCompanion(message=>messages.push(message));
  const tasks=(connected,...ids)=>{
    pet.tasks(connected,new Map(ids.map(id=>[id,'任务 '+id])));
    pet.activity({connected,running:ids.map(id=>({threadId:id,turnId:'turn-'+id,phase:'work'}))});
  };
  const document=createDocument(), host=document.createElement('div');
  const appearance={theme:'dark',reducedMotion:true};
  let fail=false;
  const quota=mountAccountQuota(host,{rpc:async()=>{
    if(fail)throw new Error('offline');
    return {rateLimits:{limitName:'private bucket',primary:{windowDurationMins:300,usedPercent:92}}};
  },onChange:pet.quota});
  tasks(true,'a','b','c');pet.pending(2,1);await quota.start();
  assert.equal(messages.length,0);
  pet.appearance('lulu',appearance,125);await Promise.resolve();
  assert.deepEqual(messages[0],{type:'desktopCompanion',character:'lulu',size:125,alwaysOnTop:true,dark:true,reducedMotion:true,
    connected:true,running:3,agents:0,tasks:['a','b','c'].map(threadId=>({threadId,title:'任务 '+threadId})),phase:'work',activityStatus:'ready',questions:2,approvals:1,quota:[{minutes:300,remaining:8}],stale:false});
  tasks(true,'a','b','c');pet.pending(2,1);await Promise.resolve();assert.equal(messages.length,1);
  fail=true;await quota.refresh();assert.equal(messages.at(-1).stale,true);
  quota.reset();pet.pending(0,0);tasks(false);await Promise.resolve();
  assert.deepEqual(messages.at(-1),{...messages[0],questions:0,approvals:0,connected:false,running:0,tasks:[],activityStatus:'checking',quota:[],stale:false});
  pet.appearance('off',appearance,125);await Promise.resolve();
  assert.deepEqual(messages.at(-1),{type:'desktopCompanion',character:'off'});
  const count=messages.length;quota.stop();tasks(true,'a');await Promise.resolve();assert.equal(messages.length,count);
  pet.appearance('nailong',appearance,125);await Promise.resolve();
  assert.equal(messages.at(-1).running,1);assert.equal(messages.at(-1).character,'nailong');
  pet.appearance('nailong',appearance,125,false);await Promise.resolve();assert.equal(messages.at(-1).alwaysOnTop,false);
});

test('the live companion snapshot owns background activity across navigation and clears completed turns',async()=>{
  const messages=[],pet=createDesktopCompanion(message=>messages.push(message));
  const sync=()=>pet.tasks(true,new Map());
  const thinking={threadId:'background',turnId:'b1',name:'画角色',phase:'thinking'};
  const tool={threadId:'front',turnId:'f1',phase:'work'};
  const send=(...running)=>pet.activity({connected:true,running});
  async function expect(phase,running){
    await Promise.resolve();
    assert.equal(messages.at(-1).phase,phase);assert.equal(messages.at(-1).running,running);
    assert.doesNotMatch(JSON.stringify(messages.at(-1)),/private text|fileChange/);
  }
  pet.appearance('nailong',{theme:'light',reducedMotion:false},100);sync();
  send(thinking,tool);await expect('thinking',2);
  pet.tasks(true,new Map([['background','同名'],['front','同名']]));
  await Promise.resolve();
  assert.deepEqual(messages.at(-1).tasks,[{threadId:'background',title:'同名'},{threadId:'front',title:'同名'}]);
  tool.phase='command';send(tool,thinking);await expect('command',2);
  tool.agents=1;send(thinking,tool);await expect('team',2);
  tool.agents=3;send(thinking,tool);await expect('team',2);
  pet.tasks(true,new Map([['unrelated','历史会话']]));await expect('team',2);
  send(thinking);await expect('thinking',1);
  send();await expect('work',0);
  pet.tasks(false,new Map());send(tool);await expect('work',0);
});

test('an initial activity snapshot survives startup and toggling the pet during a running turn', async () => {
  const messages = [], pet = createDesktopCompanion(message => messages.push(message));
  const appearance = {theme:'light', reducedMotion:false};
  const sync = connected => pet.tasks(connected, new Map());
  pet.activity({connected:true, running:[{threadId:'root', turnId:'turn', phase:'command'}]});
  sync(false);
  pet.appearance('nailong', appearance, 100);
  sync(true);
  await Promise.resolve();
  assert.equal(messages.at(-1).phase, 'command');
  pet.appearance('off', appearance, 100);
  await Promise.resolve();
  pet.appearance('nailong', appearance, 100);
  await Promise.resolve();
  assert.equal(messages.at(-1).activityStatus, 'checking');
  pet.activity({connected:true, running:[{threadId:'root', turnId:'turn', phase:'command'}]});
  await Promise.resolve();
  assert.equal(messages.at(-1).running, 1);
  sync(false);
  sync(true);
  await Promise.resolve();
  assert.equal(messages.at(-1).running, 0);
  assert.equal(messages.at(-1).activityStatus, 'checking');
  pet.activity({connected:true, running:[], diagnostic:{code:'COMPANION_ACTIVITY_READ_FAILED'}});
  await Promise.resolve();
  assert.equal(messages.at(-1).activityStatus, 'unavailable');
  pet.activity({connected:true, running:[]});
  await Promise.resolve();
  assert.equal(messages.at(-1).activityStatus, 'ready');
});
