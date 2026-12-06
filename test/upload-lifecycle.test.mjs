import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from '../src/server.mjs';
import {OngoingDemoClient} from './fixtures/ongoing-demo-client.mjs';

test('long chat sends over 20 images, side chat and steer free quota only on engine confirmation',async t=>{
 const app=await createServer({demo:true,client:new OngoingDemoClient()});
 await app.started;t.after(()=>app.close());
 const headers={Authorization:'Bearer '+app.token};
 let sequence=0;
 const requestId=()=>app.operations.serverInstance+':'+Date.now()+':image-fixture-'+(++sequence);
 const post=async(route,data)=>{
  const r=await fetch(app.origin+route,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(data)});
  return {status:r.status,value:await r.json()};
 };
 const rpc=(method,params,extra={})=>post('/api/rpc',{method,params,requestId:requestId(),...extra});
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=','base64');
 const upload=async()=>{
  const r=await fetch(app.origin+'/api/uploads',{method:'POST',headers,body:png});assert.equal(r.status,200);
  return (await r.json()).id;
 };
 const thread=(await rpc('thread/start',{cwd:process.cwd(),sandbox:'workspace-write',approvalPolicy:'on-request'})).value.thread;
 const first=await upload(),localPath=app.uploads.resolve([first])[0].path;
 const firstBody={method:'turn/start',requestId:requestId(),params:{threadId:thread.id,cwd:process.cwd(),input:[{type:'text',text:''}]},attachmentIds:[first]};
 const sent=await post('/api/rpc',firstBody);assert.equal(sent.status,200,JSON.stringify(sent.value));const turnId=sent.value.turn.id;
 const user=sent.value.turn.items.find(item=>item.type==='userMessage');
 assert.doesNotMatch(JSON.stringify(app.operations.get(firstBody.requestId)),/data:image\/png;base64,/);
 const preview=await app.artifacts.preview({threadId:thread.id,historyImage:{itemId:user.id,slot:0,key:user._historyImages[0]}});
 assert.ok(preview.bytes.equals(png));
 assert.equal(app.uploads.total,0);
 for(let i=0;i<21;i++) {
  const id=await upload();
  const steered=await rpc('turn/steer',{threadId:thread.id,expectedTurnId:turnId,input:[{type:'text',text:''}]},{attachmentIds:[id]});
  assert.equal(steered.value.turnId,turnId,JSON.stringify(steered.value));assert.equal(app.uploads.total,0);
 }
 const replay=await post('/api/rpc',firstBody);assert.equal(replay.value.turn.id,turnId);
 assert.equal(app.rpc.items.get(thread.id).filter(row=>row.item.type==='userMessage').length,22);
 assert.ok((await readFile(localPath)).equals(png));
 const failed=await upload();
 const wrong=await rpc('turn/steer',{threadId:thread.id,expectedTurnId:'wrong-turn',input:[{type:'text',text:''}]},{attachmentIds:[failed]});
 assert.notEqual(wrong.status,200);assert.equal(app.uploads.pending.has(failed),true);
 const side=await post('/api/side-chat/start',{threadId:thread.id,requestId:requestId()});
 assert.ok(side.value.child,JSON.stringify(side.value));
 const reply=await post('/api/side-chat/send',{child:side.value.child,question:'',attachmentIds:[failed],requestId:requestId()});
 assert.ok(reply.value.turnId,JSON.stringify(reply.value));assert.equal(app.uploads.total,0);
 assert.ok([...app.uploads.records.values()].every(record=>!record.inlinePromise));
 const extra=await upload(),remove={ids:[extra,first]};
 assert.equal((await fetch(app.origin+'/api/uploads/discard',{method:'POST',body:JSON.stringify(remove)})).status,401);
 assert.deepEqual((await post('/api/uploads/discard',remove)).value,{ok:true});
 assert.deepEqual((await post('/api/uploads/discard',remove)).value,{ok:true});
 assert.throws(()=>app.uploads.resolve([extra]),/不存在/);assert.equal(app.uploads.resolve([first])[0].path,localPath);
});
