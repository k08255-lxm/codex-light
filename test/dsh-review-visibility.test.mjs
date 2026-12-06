import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createServer} from '../src/server.mjs';
import {DemoClient} from '../src/demo.mjs';
import {dshReviewSource,dshReviewThreads} from '../src/dsh-review-threads.mjs';

test('private reviews stay out of lists, event streams, approval requests and direct operations, including after restart',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-review-private-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const projectsRoot=path.join(root,'projects');
  const privateThread={id:'private-review-id',threadSource:dshReviewSource,ephemeral:false,name:'private review fixture',cwd:root,updatedAt:10};
  const publicThread={id:'visible-thread-id',name:'visible',cwd:root,updatedAt:9};
  const create=async()=>{
    const client=new DemoClient();
    client.threads.set(privateThread.id,privateThread);client.threads.set(publicThread.id,publicThread);
    const server=await createServer({client,demo:true,projectsRoot,desktopStateRoot:path.join(root,'desktop')});await server.started;
    const headers={Authorization:'Bearer '+server.token,'Content-Type':'application/json'};
    const post=async(method,params)=>{
      const r=await fetch(server.origin+'/api/rpc',{method:'POST',headers,body:JSON.stringify({method,params})});
      return {status:r.status,result:await r.json()};
    };
    return {server,client,headers,post};
  };
  const f=await create();
  try {
    const stream=await fetch(f.server.origin+'/api/events',{headers:f.headers});
    const reader=stream.body.getReader();
    try {
      await reader.read();
      dshReviewThreads(f.client).register(privateThread);
      for (const message of [
        {method:'thread/started',params:{thread:privateThread}},
        {method:'turn/started',params:{threadId:privateThread.id,turn:{id:'private-turn'}}},
        {method:'item/agentMessage/delta',params:{threadId:privateThread.id,delta:'PRIVATE_FIXTURE'}},
        {method:'item/commandExecution/requestApproval',id:654,params:{threadId:privateThread.id}},
      ]) f.client.emit('event',message);
      f.client.emit('event',{method:'bridge/public-fixture',params:{}});
      let events='';
      while(!events.includes('bridge/public-fixture')) events+=new TextDecoder().decode((await reader.read()).value);
      assert.doesNotMatch(events,/private-review-id|PRIVATE_FIXTURE|private-turn|requestApproval/);
    } finally {await reader.cancel();}
    const list=await f.post('thread/list',{limit:1});assert.equal(list.status,200);assert.deepEqual(list.result.data.map(t=>t.id),[publicThread.id]);
    assert.deepEqual((await f.post('thread/loaded/list',{})).result.data,[publicThread.id]);
    const pending={id:1234,method:'item/commandExecution/requestApproval',params:{threadId:privateThread.id}};
    f.client.requests.set(pending.id,pending);
    const response=await fetch(f.server.origin+'/api/status',{headers:f.headers});assert.equal(response.status,200);
    const state=await response.json();assert.ok(Array.isArray(state.pendingRequests));
    assert.ok(!JSON.stringify(state).includes(privateThread.id));assert.ok(!state.pendingRequests.some(r=>r.id===pending.id));
  } finally {await f.server.close();}
  const second=await create();
  try {
    for (const [method,params] of [
      ['thread/read',{threadId:privateThread.id,includeTurns:true}],['thread/delete',{threadId:privateThread.id}],['turn/start',{threadId:privateThread.id}],
    ]) assert.equal((await second.post(method,params)).status,404);
    assert.equal((await second.post('thread/read',{threadId:publicThread.id})).status,200);
  } finally {await second.server.close();}
});
