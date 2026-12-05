import test from 'node:test';
import assert from 'node:assert/strict';
import {ConversationChildUsage} from '../src/conversation-child-usage.mjs';

const child=(id,parent)=>({id,parentThreadId:parent,path:'/rollouts/'+id});
const count=amount=>({total:{inputTokens:amount-1,cachedInputTokens:0,cacheWriteInputTokens:0,outputTokens:1,reasoningOutputTokens:0,totalTokens:amount},usd:amount/100,coveredTokens:amount,tokenPartial:false,partial:false});
const native=id=>({type:'subAgentActivity',kind:'started',agentThreadId:id});
const dsh=(id,parent)=>({type:'mcpToolCall',server:'dsh_subagent',tool:'dsh_start',status:'completed',result:{structuredContent:{agent_id:id,status:'running',parent_thread_id:parent}}});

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
    if(p.threadId==='root'&&page<10)return {data:[],nextCursor:String(page+1)};
    return {data:p.threadId==='root'?[{item:native('old-child')}]:[]};
  }};
  for(let restart=0;restart<2;restart++){
    const tracker=new ConversationChildUsage({rpc,readUsage:async()=>count(7)});
    const result=await tracker.read('root');
    assert.equal(result.total.totalTokens,7);assert.equal(result.discoveryPartial,false);
    assert.equal(result.tokenPartial,false);assert.equal(result.partial,false);
  }
  assert.equal(calls.filter(([id,page])=>id==='root'&&page===10).length,2);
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
