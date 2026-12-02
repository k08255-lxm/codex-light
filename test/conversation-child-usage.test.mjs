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
