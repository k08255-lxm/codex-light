import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../components/dsh-bridge/src/manager.mjs';
import {DshChangeReader} from '../src/dsh-changes.mjs';
import {ConversationMeter} from '../src/conversation-meter.mjs';

test('local edit summaries survive reopen and extend a pending write across reads using strict parent and call identity',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'local-edit-events-')),m=new Manager({database:path.join(dir,'state.sqlite')});
 const worker=new ConversationMeter(),reader=new DshChangeReader(),id='test-agent',parent='thread',cwd=dir;
 t.after(async()=>{await worker.clear();m.db.close();await rm(dir,{recursive:true,force:true});});
 m.save({id,parent_thread_id:parent,cwd});
 const deltas=[];
 const read=()=>reader.readLocal(id,async checkpoint=>{
  const result=await worker.request('changes',{dir,parent,id,cwd,checkpoint});
  deltas.push(result.events.length);return result;
 });
 const emitCall=(callId,name='edit',args)=>m.event(id,'tool/call',{turn:1,name,callId,arguments:args});
 const emitResult=(callId,meta,isError=false)=>m.event(id,'tool/result',{turn:1,message:{toolCallId:callId,isError,content:'PRIVATE_BODY'},meta});
 const update={operation:'update',diffs:[{path:'a',oldText:'x\ny',newText:'x\nz'}]};
 for(let i=0;i<450;i++)m.event(id,'unrelated/activity',{text:'PRIVATE_BODY'});
 for(let i=0;i<26;i++){emitCall('edit-'+i);emitResult('edit-'+i,update);}
 emitCall('failed');emitResult('failed',update,true);emitResult('unpaired',update);
 emitCall('cancelled');emitResult('cancelled',{...update,status:'cancelled'});
 emitCall('create','write',{file_path:'./created',content:'a\r\nb\r\n'});
 const cold=await read();assert.equal(cold.structuredContent.events.length,26);
 assert.deepEqual(cold.structuredContent.events[0].changes[0].lineStats,{added:1,removed:1});
 assert.equal(cold.structuredContent.has_more,false);assert.deepEqual(deltas,[26]);
 assert.equal(await read(),cold);assert.deepEqual(deltas,[26,0]);
 emitResult('create',{operation:'create',path:path.join(dir,'created')});
 const changed=await read();assert.deepEqual(deltas,[26,0,1]);
 assert.equal(changed.structuredContent.events.length,27);
 assert.deepEqual(changed.structuredContent.events.at(-1).changes[0].lineStats,{added:2,removed:0});
 assert.doesNotMatch(JSON.stringify(changed),/PRIVATE_BODY/);
 // A nested session can reuse a call ID from the root without owning its edit.
 emitCall('collision');
 m.event(id,'descendant/event',{sessionId:'other',event:{type:'tool/result',data:{turn:1,message:{toolCallId:'collision',isError:false},meta:update}}});
 assert.equal((await read()).structuredContent.events.length,27);
 emitResult('collision',update);assert.equal((await read()).structuredContent.events.length,28);
 await assert.rejects(worker.request('changes',{dir,id,parent:'foreign',cwd}),/不属于当前对话/);
});
