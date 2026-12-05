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

test('a reopened child extends a saved response ledger only across a proven live boundary',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'codecang-child-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const before=fixture({root});before.start();before.usage(100,100);before.event('turn/completed',{turn:{id:turnId,status:'completed'}});await before.service.close();
 const {service,event}=fixture({root});await service.load();
 service.thread({id:threadId,model,modelProvider:'openai'});
 event('turn/started',{turnId:'resumed',turn:{id:'resumed'}});
 const usage=(total,last)=>event('thread/tokenUsage/updated',{turnId:'resumed',tokenUsage:{total:counters(total),last:counters(last)}});
 const group={turnId,model,provider:'openai',serviceTier:'default',timestamp,tokens:counters(120),
  coverageComplete:true,responseRecord:true,responseId:'history-response',endTokens:120,liveEndTokens:100};
 usage(130,30);
 const combined=service.childThreadUsage(threadId,[group],100);
 assert.equal(combined.total.totalTokens,150);assert.equal(combined.tokenPartial,false);
 const priced=service.sessionCost(threadId,[group],100);
 assert.equal(priced.mainTotal.totalTokens,150);assert.equal(priced.coveredTokens,150);
 assert.equal(priced.partial,false);assert.equal(priced.usd,combined.usd);
 const compaction={...group,responseId:'compaction',endTokens:140,liveEndTokens:null,tokens:counters(20)};
 const afterCompaction=service.sessionCost(threadId,[group,compaction],100);
 assert.equal(afterCompaction.mainTotal.totalTokens,170);assert.equal(afterCompaction.partial,false);
 assert.equal(service.childThreadUsage(threadId,[{...group,liveEndTokens:null}],100).tokenPartial,true);
 usage(180,20);
 const gap=service.childThreadUsage(threadId,[group],100);
 assert.equal(gap.total.totalTokens,170);assert.equal(gap.tokenPartial,true);
 await service.close();
});

test('account-scoped guardian receipts retain their included reference price across views and reload',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'codecang-guardian-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const child='33333333-3333-4333-8333-333333333333',rootTurn='22222222-2222-4222-8222-222222222222';
 const guardian='codex-auto-review',rec=(type,payload)=>({type,timestamp,payload});
 const rollout=[
  rec('session_meta',{id:child,parent_thread_id:threadId,source:{subagent:{other:'guardian'}},model_provider:'custom',
   account_scoped:true,creator_account_id:'private-identity'}),
  rec('turn_context',{turn_id:turnId,model:guardian}),
  rec('token_usage_record',{thread_id:child,session_id:threadId,turn_id:turnId,root_turn_id:rootTurn,response_id:'guardian-response',
   usage:native(1e6),thread_token_usage:native(1e6),service_tier:'default'}),
  rec('event_msg',{type:'token_count',info:{total_token_usage:native(1e6),last_token_usage:native(1e6)},
   rate_limits:{limit_id:'codex',plan_type:'pro',primary:{used_percent:4,window_minutes:10080}}}),
 ];
 const nativeSession=parseLocalCodexUsage(rollout,{sourceId:'guardian'}),receipt=nativeSession.requests[0];
 assert.equal(receipt.codexPlan,'pro');assert.ok(!JSON.stringify(nativeSession).includes('private-identity'));
 for(const [index,patch] of [[0,{account_scoped:false}],[3,{rate_limits:{limit_id:'other',plan_type:'pro',primary:{}}}],[3,{info:{total_token_usage:native(1e6+1),last_token_usage:native(1)}}]]){
  const changed=structuredClone(rollout);Object.assign(changed[index].payload,patch);
  assert.equal(parseLocalCodexUsage(changed,{sourceId:'unknown'}).requests[0].codexPlan,undefined);
 }
 const {service}=fixture({root});
 service.setAccount(account);
 service.acknowledge('thread/start',{}, {thread:{id:threadId,model,modelProvider:'custom'}});
 service.observe({method:'turn/started',params:{threadId,turn:{id:rootTurn}}});
 const {codexPlan,...legacy}=receipt;service.rememberRequest(legacy);
 assert.equal(service.query({model:guardian,detailLevel:'request'}).totals.estimatedCost.usd,null);
 assert.equal(service.importLocal({sessions:[nativeSession]}).recovered.requestRows,1);
 assert.equal(service.importLocal({sessions:[nativeSession]}).recovered.requestRows,0);
 const validate=svc=>{
  const result=svc.query({model:guardian,detailLevel:'request'});
  assert.deepEqual([result.totals.requestCount,result.totals.totalTokens,result.totals.estimatedCost.usd,result.totals.estimatedCost.complete],[1,1e6,0,true]);
  assert.equal(result.models[0].estimatedCost.usd,0);assert.equal(result.details.data[0].estimatedCost.reference.source,'codecang');
  assert.equal(svc.sessionCost(child).usd,0);
  const childUsage=svc.childThreadUsage(child,[{...receipt,coverageComplete:true,responseRecord:true}],1e6);
  assert.deepEqual([childUsage.usd,childUsage.coveredTokens,childUsage.partial],[0,1e6,false]);
  const {windows:[quota]}=svc.quotaEstimate(account,{rateLimits:{primary:{usedPercent:25,resetsAt:now/1000+60,windowDurationMins:5}}},now);
  assert.deepEqual([quota.count,quota.spentUsd,quota.unpriced,quota.estimatedTotalUsd],[1,0,0,null]);
 };
 validate(service);await service.close();
 const {service:restored}=fixture({root});await restored.load();restored.setAccount({type:'apiKey'});validate(restored);
 await restored.pricing.configure({mode:'manual',model:guardian,input:3,cacheWrite:3,cacheRead:1,output:8});
 assert.equal(restored.sessionCost(child).usd,3);await restored.close();
});
