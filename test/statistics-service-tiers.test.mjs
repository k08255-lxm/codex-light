import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {parseLocalCodexUsage} from '../src/local-usage.mjs';
import {PricingService} from '../src/pricing.mjs';
import {StatisticsService} from '../src/statistics.mjs';

const model='gpt-6.2-sol',threadId='12345678-abcd-4321-a321-fedcba987654',turnId='turn';
const timestamp='2026-12-02T00:00:00.000Z',now=Date.parse(timestamp);
const account={type:'chatgpt',email:'fixture@example.test',planType:'pro'};
const counters=n=>({inputTokens:n,outputTokens:0,cachedInputTokens:0,cacheWriteInputTokens:0,reasoningOutputTokens:0,totalTokens:n});
const native=n=>({input_tokens:n,output_tokens:0,cached_input_tokens:0,cache_write_input_tokens:0,reasoning_output_tokens:0,total_tokens:n});
function fixture(options){
 const pricing=new PricingService();
 pricing.catalog={openai:{models:{[model]:{cost:{input:2,output:10,cache_read:.1,cache_write:2,
  tiers:[{tier:{type:'context',size:272000},input:4,output:15,cache_read:.2,cache_write:4}]}}}}};
 const service=new StatisticsService({pricing,now:()=>now,...options});
 const event=(method,extra={})=>service.observe({method,params:{threadId,turnId,...extra}});
 const start=()=>{service.setAccount(account);service.acknowledge('thread/start',{}, {thread:{id:threadId,model,modelProvider:'openai'}});event('turn/started',{turn:{id:turnId}});};
 const ack=tier=>service.acknowledge('turn/start',{threadId,model,serviceTier:tier},{turn:{id:turnId}});
 const update=(tier,status='applied')=>service.acknowledge('turn/settings/update',{threadId,turnId,serviceTier:tier},{status});
 const usage=(total,last,extra={})=>event('thread/tokenUsage/updated',{tokenUsage:{total:counters(total),last:counters(last),...extra}});
 return {service,start,ack,update,usage,event};
}

test('in-flight work keeps its tier; request, turn, subscription and reopened estimates agree',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'codecang-tier-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const {service,start,ack,update,usage,event}=fixture({root});start();ack('priority');
 event('item/started',{item:{id:'msg',type:'reasoning'}});update('ultrafast');usage(1e6,1e6);
 update('default','targetUnavailable');usage(2e6,1e6);usage(2e6,1e6);
 const validate=service=>{
  const query=service.query({detailLevel:'request'}),turn=service.turnUsage({threadId,turnIds:[turnId]}).turns[0];
  assert.deepEqual(query.details.data.map(r=>[r.serviceTier,r.estimatedCost.usd]).sort(),[['fast',4],['ultrafast',6]]);
  assert.equal(query.totals.estimatedCost.usd,10);
  assert.equal(turn.estimatedCost.serviceTier,'mixed');assert.equal(turn.estimatedCost.usd,10);
  assert.equal(service.sessionCost(threadId).usd,10);
  const {windows:[quota]}=service.quotaEstimate(account,{rateLimits:{primary:{usedPercent:25,resetsAt:now/1000+60,windowDurationMins:5}}},now);
  assert.equal(quota.spentUsd,10);assert.equal(quota.estimatedTotalUsd,40);assert.equal(quota.serviceTier,'mixed');
 };
 validate(service);await service.close();
 const {service:restored}=fixture({root});await restored.load();validate(restored);await restored.close();
});

test('late turn acknowledgment attributes a request; actual provider and returned tier take precedence',()=>{
 const {service,start,ack,usage}=fixture({getActiveProvider:()=> 'codecang_api-test'});
 start();usage(1e6,1e6);ack('fast');usage(2e6,1e6,{serviceTier:'default'});
 const records=service.query({detailLevel:'request'}).details.data;
 assert.ok(records.every(r=>r.provider==='codecang_api-test'));
 assert.equal(records.find(r=>r.serviceTier==='fast').estimatedCost.usd,null);
 assert.match(records.find(r=>r.serviceTier==='fast').estimatedCost.tierPricingNote,/供应商/);
 assert.equal(records.find(r=>r.serviceTier==='default').estimatedCost.usd,2);
 assert.equal(service.query().details.data[0].estimatedCost.usd,2);
});

test('million-token requests retain base context prices across standard, Fast and Ultrafast tiers',()=>{
 const event=(type,extra={})=>({type:'event_msg',timestamp,payload:{type,...extra}});
 const token=(end)=>event('token_count',{info:{total_token_usage:native(end),last_token_usage:native(1e6)}});
 const rows=[{type:'session_meta',payload:{id:threadId,model_provider:'openai'}},event('task_started',{turn_id:turnId}),
  {type:'turn_context',payload:{model,turn_id:turnId}},token(1e6),
  event('thread_settings_applied',{thread_id:threadId,thread_settings:{model,service_tier:'priority'}}),token(2e6),
  event('token_count',{info:{service_tier:'ultrafast',total_token_usage:native(3e6),last_token_usage:native(1e6)}}),
  event('task_complete',{turn_id:turnId})];
 const session=parseLocalCodexUsage(rows,{sourceId:'fixture'}),{service}=fixture();service.importLocal({sessions:[session]});
 const turn=service.query({scope:'local'}).details.data[0];
 assert.equal(turn.estimatedCost.usd,12);assert.equal(turn.estimatedCost.serviceTier,'mixed');
 assert.match(turn.estimatedCost.tierPricingNote,/基础参考/);
 assert.equal(service.query({scope:'local',detailLevel:'request'}).totals.estimatedCost.usd,12);
});

test('child receipts use their own verified cumulative boundary and separate price from token coverage',()=>{
 const {service}=fixture();
 assert.deepEqual(service.childThreadUsage(threadId),{total:null,usd:null,coveredTokens:0,partial:true,tokenPartial:true});
 const base={turnId,model,provider:'openai',timestamp,tokens:counters(1e6),coverageComplete:true,responseRecord:true};
 const groups=[{...base,serviceTier:'fast',endTokens:1e6},{...base,provider:'custom',serviceTier:'ultrafast',endTokens:2e6}];
 const result=service.childThreadUsage(threadId,groups,99e6);
 assert.equal(result.total.totalTokens,2e6);assert.equal(result.tokenPartial,false);
 assert.equal(result.usd,4);assert.equal(result.coveredTokens,1e6);assert.equal(result.partial,true);
});
