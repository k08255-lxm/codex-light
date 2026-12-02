import test from 'node:test';
import assert from 'node:assert/strict';
import {availableProviderModels,matchProviderModelIds,prepareProviderSave} from '../src/provider-catalog.mjs';
import {PricingService} from '../src/pricing.mjs';

test('model discovery keeps the saved key bound to the original endpoint and never returns upstream error text',async()=>{
 const baseUrl='https://example.test/v1';
 const store={resolve:async()=>({kind:'api',baseUrl,apiKey:'fixture-key'})};
 let calls=0;
 const fetcher=async(url,options)=>{
  calls++;
  assert.equal(url,baseUrl+'/models');
  assert.equal(options.redirect,'error');
  assert.equal(options.headers.Authorization,'Bearer fixture-key');
  return Response.json({data:[{id:'model-b'},{id:'model-a'},{id:'model-b'}]});
 };
 const result=await availableProviderModels(store,{id:'a',baseUrl},fetcher);
 assert.deepEqual(result.models,['model-b','model-a']);
 assert.deepEqual(result.modelMetadata,{'model-b':{},'model-a':{}});
 await assert.rejects(availableProviderModels(store,{id:'a',baseUrl:'https://other.test/v1'},fetcher),/基础地址已变更/);
 assert.equal(calls,1);
 await assert.rejects(availableProviderModels(store,{id:'a',baseUrl},async()=>new Response('sensitive upstream text',{status:403})),
  error=>error.message.includes('HTTP 403')&&!error.message.includes('sensitive'));
});

test('explicit upstream fields win, exact native and public matches fill holes, near matches stay unknown',async()=>{
 const rows=[
  {id:'native',name:'Proxy',architecture:{input_modalities:['text']},supported_reasoning_efforts:['low','high']},
  {id:'exact'}, {id:'almost-exact'}, {id:'vision-cap',capabilities:{supports:{vision:true}}},
  {id:'off',reasoning:false}, {id:'same'}, {id:'vector',supported_endpoint_types:['embeddings']},
 ];
 const result=await availableProviderModels(null,{baseUrl:'https://proxy.test/v1'},async()=>Response.json({data:rows}),{
  readNativePage:async()=>({data:[{model:'native',displayName:'Official',inputModalities:['text','image'],defaultReasoningEffort:'high',serviceTiers:[{id:'ultrafast'}]}]}),
  readCatalog:async()=>({custom:{models:{native:{limit:{context:272000}},exact:{name:'Exact',reasoning_options:[{type:'effort',values:['minimal','high']}],modalities:{input:['text','image']},limit:{context:40000}},off:{reasoning_options:[{type:'effort',values:['high']}]},same:{inputModalities:['text']}}},other:{models:{same:{inputModalities:['text','image']}}}}),
 });
 assert.deepEqual(result.models,['native','exact','almost-exact','vision-cap','off','same']);
 assert.deepEqual(result.modelMetadata.native,{displayName:'Proxy',inputModalities:['text'],reasoningEfforts:['low','high'],defaultReasoningEffort:'high',contextWindow:272000});
 assert.deepEqual(result.modelMetadataSources.native,{displayName:'upstream',inputModalities:'upstream',reasoningEfforts:'upstream',defaultReasoningEffort:'codex',contextWindow:'models.dev'});
 assert.deepEqual(result.modelMetadata.exact,{displayName:'Exact',reasoningEfforts:['minimal','high'],inputModalities:['text','image'],contextWindow:40000});
 assert.deepEqual(result.modelMetadata['almost-exact'],{});
 assert.deepEqual(result.modelMetadata.same,{});
 assert.deepEqual(result.modelMetadata.off.reasoningEfforts,[]);
 assert.deepEqual(result.modelMetadata['vision-cap'].inputModalities,['text','image']);
});

test('fully described upstream Codex catalog bypasses all external lookups',async()=>{
 const result=await availableProviderModels(null,{baseUrl:'https://only.test/v1'},async()=>Response.json({models:[
  {slug:'private',display_name:'Private',supported_reasoning_levels:[{effort:'high'}],default_reasoning_level:'high',input_modalities:['text','image'],context_window:60000},
 ]}),{readNativePage:()=>assert.fail('unexpected native lookup'),readCatalog:()=>assert.fail('unexpected external lookup')});
 assert.equal(result.modelMetadata.private.contextWindow,60000);
 assert.equal(result.modelMetadataSources.private.defaultReasoningEffort,'upstream');
 assert.equal(result.warnings,undefined);
});

test('manual additions fill missing fields while existing overrides, intentional unknowns, and metadata-only catalog rows survive',async()=>{
 const pricing=new PricingService();
 pricing.acceptCatalog({proxy:{api:'https://api.test/v1',models:{
  priced:{cost:{input:1}}, alias:{name:'Directory label',reasoning_options:[{type:'effort',values:['low','high']}],limit:{context:42000},modalities:{input:['text','image']}},
 }}});
 const base={kind:'api',name:'Custom',baseUrl:'https://api.test/v1',models:['alias']};
 const readCatalog=()=>pricing.catalog, options={readCatalog};
 const req={...base,modelMetadata:{alias:{displayName:'Manual alias',inputModalities:['text'],defaultReasoningEffort:null}},
  modelMetadataOverrides:{alias:['displayName','inputModalities','defaultReasoningEffort','contextWindow']}};
 const result=await prepareProviderSave(null,req,options);
 assert.deepEqual(result.modelMetadata.alias,{displayName:'Manual alias',inputModalities:['text'],defaultReasoningEffort:null,reasoningEfforts:['low','high']});
 assert.deepEqual(result.modelMetadataOverrides,req.modelMetadataOverrides);
 const unchanged={id:'fixture',...result};
 const refuse=()=>assert.fail('unchanged configuration performed a lookup');
 assert.deepEqual(await prepareProviderSave({resolve:()=>unchanged},unchanged,{readCatalog:refuse}),unchanged);
 assert.deepEqual(await prepareProviderSave({resolve:refuse},{id:'fixture',name:'Renamed'},{readCatalog:refuse}),{id:'fixture',name:'Renamed'});
 const fallback=await matchProviderModelIds(base.models,base.baseUrl,options);
 assert.equal(fallback.modelMetadata.alias.contextWindow,42000);
 assert.equal(pricing.get('alias','proxy').input,null);
 assert.throws(()=>matchProviderModelIds(['constructor'],base.baseUrl,options));
});
