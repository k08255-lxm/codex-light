import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {StatisticsService,publicAccountIdentity} from '../src/statistics.mjs';
import {PricingService} from '../src/pricing.mjs';
import {providerEngineId} from '../src/provider-runtime.mjs';
const account=email=>({account:{type:'chatgpt',email,planType:'pro',accessToken:'PRIVATE_TOKEN',id:'PRIVATE_ID'}});
const start=(service,id)=>service.observe({method:'turn/started',params:{threadId:'thread',turn:{id}}});
test('public identity keeps only public fields and never invents an API-key account',()=>{
 const identity=publicAccountIdentity(account('one@example.test'));assert.equal(identity.email,'one@example.test');assert.equal(identity.id.length,64);assert.ok(!JSON.stringify(identity).includes('PRIVATE'));
 assert.equal(publicAccountIdentity({account:null}),null);assert.equal(publicAccountIdentity({type:'apiKey',apiKey:'PRIVATE_KEY'}).id,null);assert.equal(publicAccountIdentity({type:'apiKey',email:'PRIVATE_KEY'}).email,null);
});
test('saved API routes split usage and filters, even before account/read and after reopening old history',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'light-provider-stats-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const pricing=new PricingService(),first=providerEngineId({id:'first',kind:'api'}),second=providerEngineId({id:'second',kind:'api'});
 let selected={route:first,name:'甲供应商',apiKey:'PRIVATE_KEY',baseUrl:'PRIVATE_ENDPOINT'};
 const service=new StatisticsService({root,pricing,getActiveProvider:()=>selected});
 service.acknowledge('thread/start',{}, {thread:{id:'thread',model:'m',modelProvider:first}});
 const counters=n=>({inputTokens:n,outputTokens:0,cachedInputTokens:0,cacheWriteInputTokens:0,reasoningOutputTokens:0,totalTokens:n});
 function record(id,total,last){
  start(service,id);
  service.observe({method:'thread/tokenUsage/updated',params:{threadId:'thread',turnId:id,tokenUsage:{last:counters(last),total:counters(total)}}});
  service.observe({method:'turn/completed',params:{threadId:'thread',turn:{id,status:'completed'}}});
 }
 record('one',100,100);
 service.setAccount({type:'apiKey',apiKey:'PRIVATE_OTHER'});
 selected={route:second,name:'乙供应商'};record('two',300,200);
 selected={route:'openai',native:true};service.setAccount(account('official@example.test'));record('three',600,300);
 selected=null;service.setAccount(null);start(service,'unknown');
 const check=service=>{
  for(const detailLevel of ['request','turn']){
   const data=service.query({detailLevel,account:'provider:'+second});
   assert.deepEqual(data.accounts.map(({label,totalTokens,turnCount})=>[label,totalTokens,turnCount]),[['乙供应商',200,1]]);
   assert.equal(data.details.data[0].accountGroup.label,'乙供应商');assert.equal(data.details.data[0].turnId,'two');
   assert.deepEqual(data.accountOptions.map(group=>group.label).sort(),['甲供应商','乙供应商','official@example.test','历史账户未知'].sort());
  }
 };
 check(service);
 service.importLocal({sessions:[{threadId:'thread',attribution:'observed-differences-only',turns:[{turnId:'two',provider:first},{turnId:'three',provider:first}]}]});
 assert.deepEqual(service.query({scope:'local',account:'provider:'+second}).details.data.map(row=>row.turnId),['two']);
 await service.close();const saved=await fs.readFile(path.join(root,'live.json'),'utf8');
 assert.ok(!saved.includes('PRIVATE'));const restored=new StatisticsService({root,pricing});await restored.load();check(restored);
 const old=JSON.parse(saved);delete old.providerNames;await fs.writeFile(path.join(root,'live.json'),JSON.stringify(old));
 const legacy=new StatisticsService({root,pricing});await legacy.load();assert.equal(legacy.query({account:'provider:'+first}).accounts[0].label,first);
 legacy.rememberProvider(first,'甲供应商');legacy.rememberProvider(second,'乙供应商');check(legacy);
});
test('account snapshots belong only to new observed turns, retain routing filters and survive reload',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'light-account-stats-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const pricing=new PricingService(),service=new StatisticsService({pricing,root});
 start(service,'historical');service.acknowledge('account/read',{},account('one@example.test'));start(service,'one');service.setAccount(account('two@example.test'));start(service,'two');start(service,'one');
 service.thread({id:'thread',model:'m',modelProvider:'custom'});service.acknowledge('turn/start',{threadId:'thread'},{turn:{id:'two'}});
 const data=service.query();assert.equal(data.currentAccount.email,'two@example.test');assert.equal(data.details.data.find(row=>row.turnId==='historical').account,null);assert.equal(data.details.data.find(row=>row.turnId==='one').account.email,'one@example.test');assert.equal(data.details.data.find(row=>row.turnId==='two').provider,'custom');assert.equal(service.query({account:data.currentAccount.id}).totals.turnCount,1);assert.equal(service.query({account:'unknown'}).totals.turnCount,1);
 service.importLocal({sessions:[{threadId:'old',attribution:'observed-differences-only',turns:[{turnId:'imported',model:'m',provider:'custom'}]}]});assert.equal(service.query({scope:'local'}).details.data[0].account,null);
 await service.close();const saved=await fs.readFile(path.join(root,'live.json'),'utf8');assert.ok(!saved.includes('PRIVATE'));const restored=new StatisticsService({pricing,root});await restored.load();assert.equal(restored.currentAccount,null);assert.equal(restored.query().details.data.find(row=>row.turnId==='one').account.email,'one@example.test');await restored.close();
});
