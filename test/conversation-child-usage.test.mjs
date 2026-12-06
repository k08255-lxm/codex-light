import test from 'node:test';
import assert from 'node:assert/strict';
import {ConversationChildUsage} from '../src/conversation-child-usage.mjs';
import {Manager} from '../components/dsh-bridge/src/manager.mjs';
import {readAgentUsage} from '../components/dsh-bridge/src/usage.mjs';
import {priceDshUsage} from '../src/dsh-usage.mjs';
import {ConversationMeter} from '../src/conversation-meter.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const child=(id,parent)=>({id,parentThreadId:parent,path:'/rollouts/'+id});
const count=amount=>({total:{inputTokens:amount-1,cachedInputTokens:0,cacheWriteInputTokens:0,outputTokens:1,reasoningOutputTokens:0,totalTokens:amount},usd:amount/100,coveredTokens:amount,tokenPartial:false,partial:false});
const native=id=>({type:'subAgentActivity',kind:'started',agentThreadId:id});
const dsh=(id,parent)=>({type:'mcpToolCall',server:'dsh_subagent',tool:'dsh_start',status:'completed',result:{structuredContent:{agent_id:id,status:'running',parent_thread_id:parent}}});
test('DSH counters sum independent responses, fold cache into input, preserve missing receipts, and verify ownership',async()=>{
 const manager=new Manager({database:':memory:'});
 try{
  manager.save({id:'a',parent_thread_id:'root',provider:'test',model:'m'});
  const tracker=new ConversationChildUsage({rpc:{call:async()=>({data:[]})},readDshUsage:async(parent,id)=>priceDshUsage(readAgentUsage(manager.db,id,parent),{get:()=>null})});
  tracker.addDsh('root','a');
  for(const seq of [1,2,2])manager.event('a','assistant/message',{seq,usage:{inputTokens:2,cacheReadTokens:8,outputTokens:1,totalTokens:11}});
  let result=await tracker.read('root');
  assert.equal(result.measuredCount,1);assert.equal(result.tokenPartial,false);
  assert.equal(result.total.totalTokens,22);assert.equal(result.total.inputTokens,20);assert.equal(result.total.cachedInputTokens,16);
  manager.event('a','assistant/message',{seq:3,interrupted:true});
  result=await tracker.read('root');assert.equal(result.measuredCount,1);assert.equal(result.tokenPartial,true);
  assert.equal(readAgentUsage(manager.db,'a','elsewhere'),null);
 }finally{manager.db.close();}
});

test('reopen verifies archived and nested children, excludes copied fork history, and deduplicates streamed rows',async()=>{
  const children=[child('grand','child'),child('foreign','other')],reads=[],changed=[];
  const rpc={async call(method,p){
    if(method==='thread/list')return {data:p.archived?[child('child','root')]:children,nextCursor:null};
    if(method==='thread/items/list')return {data:(p.threadId==='root'?[native('child'),native('foreign'),dsh('d','root'),dsh('copied','other')]:[]).map(item=>({item})),nextCursor:null};
    throw Error(method);
  }};
  const tracker=new ConversationChildUsage({rpc,onChanged:id=>changed.push(id),readUsage:async thread=>{reads.push(thread.id);return count(thread.id==='child'?5:10);}});
  const emit=(threadId,item)=>tracker.observe({method:'item/completed',params:{threadId,item}});
  emit('root',native('child'));emit('root',dsh('d','root'));
  emit('child',{type:'subAgentActivity',kind:'interacted',agentThreadId:'root'});
  assert.equal(tracker.parents.has('root'),false);
  const result=await tracker.read('root');
  assert.deepEqual(reads.sort(),['child','grand']);
  assert.equal(result.count,3);assert.equal(result.measuredCount,2);
  assert.equal(result.total.totalTokens,15);assert.equal(result.coveredTokens,15);assert.ok(Math.abs(result.usd-.15)<1e-12);assert.equal(result.tokenPartial,true);
  changed.length=0;tracker.observe({method:'thread/tokenUsage/updated',params:{threadId:'grand'}});
  assert.deepEqual(changed,['child','root']);
});

test('a proven child with unknown pricing keeps its measured token coverage; provider switches cancel old reads',async()=>{
  let hold;
  const tracker=new ConversationChildUsage({rpc:{async call(method){
    if(hold)await hold.promise;
    return {data:method==='thread/list'?[child('c','r')]:[]};
  }},readUsage:async()=>({...count(5),usd:null,coveredTokens:0,partial:true})});
  const result=await tracker.read('r');
  assert.equal(result.total.totalTokens,5);assert.equal(result.tokenPartial,false);assert.equal(result.partial,true);
  tracker.reset();hold=Promise.withResolvers();
  const outstanding=tracker.read('r');
  tracker.reset();hold.resolve();
  await assert.rejects(outstanding,/已切换/);
});

test('a cold read follows a long root beyond eight pages and discovers children on its oldest page',async()=>{
  const calls=[];
  const rpc={async call(method,p){
    if(method==='thread/list')return {data:[]};
    if(method==='thread/read')return {thread:child(p.threadId,'root')};
    const page=Number(p.cursor??0);
    calls.push([p.threadId,page]);
    if(p.threadId==='root'&&page<150)return {data:[],nextCursor:String(page+1)};
    return {data:p.threadId==='root'?[{item:native('old-child')}]:[]};
  }};
  for(let restart=0;restart<2;restart++){
    const tracker=new ConversationChildUsage({rpc,readUsage:async()=>count(7)});
    const result=await tracker.read('root');
    assert.equal(result.total.totalTokens,7);assert.equal(result.discoveryPartial,false);
    assert.equal(result.tokenPartial,false);assert.equal(result.partial,false);
  }
  assert.equal(calls.filter(([id,page])=>id==='root'&&page===150).length,2);
});

test('compact DSH dispatch history resolves its owner once and ignores fork copies',async()=>{
  const owners=[];
  const tracker=new ConversationChildUsage({rpc:{async call(method){
    return {data:method==='thread/list'?[]:[{item:dsh('own')},{item:dsh('other')}]};
  }},readUsage:async()=>count(5),readDshOwner:async(parent,id)=>{owners.push(id);return id==='own'?parent:'another';}});
  const result=await tracker.read('root');
  assert.deepEqual(owners,['own','other']);assert.equal(result.count,1);assert.equal(result.discoveryPartial,false);
});

test('a cursor loop marks discovery incomplete while known children and their breakdowns remain measured',async()=>{
  const c1=child('first','root'),c2=child('second','root');
  const tracker=new ConversationChildUsage({rpc:{async call(method,p){
    if(method==='thread/list')return {data:[c1,c2]};
    return {data:[],nextCursor:p.threadId==='root'?'same':null};
  }},readUsage:async thread=>{const r=count(8);if(thread.id===c2.id)r.total.inputTokens=null;return r;}});
  const result=await tracker.read('root');
  assert.equal(result.discoveryPartial,true);assert.equal(result.measuredPartial,false);
  assert.equal(result.total.totalTokens,16);assert.equal(result.measuredCount,2);
  assert.deepEqual(result.breakdowns.map(r=>r.inputTokens),[7,null]);
});

test('subsequent discovery stops on the prior page head and follows new pages and new children',async()=>{
 let now=0;
 const rows=Array.from({length:160},(_,i)=>({turnId:'turn',item:{id:'row'+i,type:'agentMessage'}}));
 const calls=[];
 const tracker=new ConversationChildUsage({now:()=>now,readUsage:async()=>count(5),rpc:{async call(method,p){
  if(method==='thread/list')return {data:[]};
  if(method==='thread/read')return {thread:child(p.threadId,'root')};
  if(p.threadId!=='root')return {data:[]};
  calls.push(p.cursor??'0');const i=Number(p.cursor??0);
  return {data:rows.slice(i,i+64),nextCursor:i+64<rows.length?String(i+64):null};
 }}});
 await tracker.read('root');assert.equal(calls.length,3);calls.length=0;
 now+=31000;await tracker.read('root');assert.equal(calls.length,1);calls.length=0;
 rows.unshift(...Array.from({length:70},(_,i)=>({turnId:'next',item:i===66?{...native('fresh'),id:'spawn'}:{type:'agentMessage',id:'new'+i}})));
 now+=31000;const result=await tracker.read('root');
 assert.equal(calls.length,2);assert.equal(result.count,1);assert.equal(result.total.totalTokens,5);
});

test('strict database ownership includes external-only children and coalesces simultaneous reads; receipts grow without replay',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'meter-dsh-')),manager=new Manager({database:path.join(dir,'state.sqlite')}),meter=new ConversationMeter();
 t.after(async()=>{await meter.clear();manager.db.close();await rm(dir,{recursive:true,force:true});});
 const add=id=>manager.event(id,'assistant/message',{seq:1,usage:{inputTokens:5,cacheReadTokens:2,outputTokens:1,totalTokens:8}});
 for(const [id,parent] of [['external','root'],['compact','root'],['foreign','another']]){manager.save({id,parent_thread_id:parent,cwd:'shared'});add(id);}
 let loads=0;
 const tracker=new ConversationChildUsage({rpc:{async call(m){return {data:m==='thread/items/list'?[{item:dsh('compact')}]:[]};}},
  readDshOwner:()=>assert.fail('local owner was available'),dshSource:async parents=>{
   loads++;const values=await meter.request('dsh',{dir,parents}),agents=new Map(values.map(r=>[r.id,r]));
   return {agents,read:(p,id)=>priceDshUsage(agents.get(id)?.receipt,{get:()=>null})};
  }});
 const [first,concurrent]=await Promise.all([tracker.read('root'),tracker.read('root')]);
 assert.equal(loads,1);assert.deepEqual(first,concurrent);assert.equal(first.count,2);assert.equal(first.total.totalTokens,16);
 add('compact');assert.equal((await tracker.read('root')).total.totalTokens,16);
 manager.event('compact','turn/start',{});add('compact');
 const after=await tracker.read('root');assert.equal(after.total.totalTokens,24);assert.equal(after.measuredCount,2);
 manager.save({id:'external',parent_thread_id:'another',cwd:'shared'});
 const moved=await tracker.read('root');assert.equal(moved.count,1);assert.equal(moved.total.totalTokens,16);
});
