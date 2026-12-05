import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {ProviderRuntime,providerLaunchOptions,providerEngineId,officialBackend} from '../src/provider-runtime.mjs';
import {APP_SERVER_ARGS} from '../src/rpc.mjs';
import {engineModelCatalog} from '../src/provider-engine-catalog.mjs';

const api={kind:'api',id:'a',name:'Fixture',baseUrl:'https://fixture.invalid/v1',models:['fixture-model'],apiKey:'fixture-private-test-key'};
const official={kind:'official',id:'o',models:[],credentialVersion:'v1',auth:{tokens:{account_id:'one',access_token:'old-token'}}};
const deferred=()=>Promise.withResolvers();
class Peer extends EventEmitter {
  requests=new Map();
  calls=[];
  replies=[];
  constructor(profile) {
    super();
    this.config=profile?{cli_auth_credentials_store:'ephemeral',model_provider:providerEngineId(profile),
      chatgpt_base_url:officialBackend,openai_base_url:profile.baseUrl||officialBackend+'codex',
      model_providers:profile.kind==='api'?{[providerEngineId(profile)]:{wire_api:'responses',base_url:profile.baseUrl,requires_openai_auth:!!profile.apiKey,supports_websockets:false}}:{}}:{};
  }
  async start(){this.connected=true;return {};}
  async close(){this.connected=false;this.closed=true;}
  async call(method,params){
    this.calls.push({method,params});
    if(method==='config/read') return {config:this.config};
    if(method==='account/login/start') return {type:params.type};
    if(method==='command/exec') return this.job.promise;
    return {};
  }
  respond(id,result,error){this.replies.push({id,result,error});this.requests.delete(id);this.emit('event',{method:'serverRequest/resolved',params:{requestId:id}});}
}

test('native and WSL pass keys only through private RPC; saved official endpoints override inherited settings',()=>{
  const args=['--exec','/bin/sh','-lc','exec "$@"','fixture','/bin/codex',...APP_SERVER_ARGS];
  const env={OPENAI_API_KEY:'ambient-secret',CODEX_ACCESS_TOKEN:'ambient-token',OPENAI_BASE_URL:'https://unrelated.invalid'};
  for(const wsl of [false,true]) {
    for(const profile of [api,official]) {
      const options=providerLaunchOptions({args:wsl?args:APP_SERVER_ARGS,env},profile,{wsl});
      const launch=JSON.stringify(options);
      for(const token of ['ambient-secret','ambient-token','old-token',api.apiKey,'unrelated.invalid']) assert.ok(!launch.includes(token));
      if(wsl) {
        const blocked=options.args.indexOf('CODEX_APP_SERVER_LOGIN_ISSUER');
        assert.ok(blocked>0 && blocked<options.args.indexOf('/bin/codex'));
      }
      if(profile===official) assert.ok(options.args.includes('openai_base_url="https://chatgpt.com/backend-api/codex"'));
    }
  }
});

test('statistics follow the selected API and the native route actually applied to an API-pinned thread',async()=>{
  const runtime=new ProviderRuntime({store:{active:async()=>api,apiModelIds:async()=>[]},createClient:profile=>{
    const peer=new Peer(profile);
    if(!profile){
      peer.config={model:'native-model',model_provider:'local-relay',model_providers:{'local-relay':{name:'Local',wire_api:'responses',base_url:'https://example.test'}}};
      const call=peer.call.bind(peer);
      peer.call=(method,params)=>method==='thread/read'||method==='thread/resume'
        ?{thread:{id:'t',model:'native-model',modelProvider:providerEngineId(api)}}:call(method,params);
    }
    return peer;
  }});
  await runtime.start();
  assert.deepEqual(runtime.statisticsProvider('t'),{route:providerEngineId(api),name:api.name});
  await runtime.switchProvider(null,async()=>{});
  assert.equal(runtime.statisticsProvider('t'),null);
  await runtime.call('thread/resume',{threadId:'t'});
  assert.deepEqual(runtime.statisticsProvider('t'),{route:'local-relay',native:true});
  assert.equal(runtime.statisticsProvider('other'),null);
  await runtime.close();
});

test('native catalog accepts model capabilities only and keeps instructions and tools from trusted engine metadata',()=>{
  const injected={base_instructions:'untrusted',shell_type:'untrusted',context_window:1};
  const profile={models:['known','new'],modelMetadata:{
    known:{...injected,displayName:'Known API',reasoningEfforts:['high'],contextWindow:200000},
    new:{...injected,inputModalities:['text'],defaultReasoningEffort:null},
  }};
  const trusted={slug:'known',display_name:'Known',base_instructions:'engine instructions',shell_type:'unified_exec',
    supported_reasoning_levels:[{effort:'high',description:'engine level'}],max_context_window:98000};
  trusted.auto_review_model_override='engine-selected';
  const [known,custom]=engineModelCatalog(profile,{models:[trusted]},'engine generic instructions').models;
  assert.equal(known.auto_review_model_override,'engine-selected');
  assert.ok(!Object.hasOwn(custom,'auto_review_model_override'));
  const selected=engineModelCatalog({...profile,autoReviewModel:custom.slug},{models:[trusted]},'engine generic instructions').models;
  assert.ok(selected.every(model=>model.auto_review_model_override===custom.slug));
  assert.equal(known.base_instructions,trusted.base_instructions);assert.equal(known.shell_type,trusted.shell_type);
  assert.equal(known.context_window,200000);assert.equal(known.max_context_window,undefined);
  assert.deepEqual(known.supported_reasoning_levels,trusted.supported_reasoning_levels);
  assert.equal(custom.base_instructions,'engine generic instructions');assert.equal(custom.context_window,undefined);
  assert.deepEqual(custom.input_modalities,['text']);
});

test('a busy call prevents staging and a failed save leaves the original engine live',async()=>{
  const clients=[];
  const runtime=new ProviderRuntime({store:{active:async()=>null},createClient:profile=>{const peer=new Peer(profile);clients.push(peer);return peer;}});
  await runtime.start();
  const original=clients[0];original.job=deferred();const work=runtime.call('command/exec');
  await assert.rejects(runtime.switchProvider(api,async()=>{}),{code:'PROVIDER_BUSY'});
  assert.equal(clients.length,1);original.job.resolve({});await work;
  const ready=deferred(),save=deferred();
  const switching=runtime.switchProvider(api,async()=>{ready.resolve();await save.promise;});
  await ready.promise;
  await assert.rejects(runtime.call('turn/start'),{code:'PROVIDER_BUSY'});
  assert.equal(original.connected,true);save.reject(new Error('storage unavailable'));
  await assert.rejects(switching,/storage unavailable/);
  assert.equal(runtime.activeProfile,null);assert.equal(original.connected,true);assert.equal(clients[1].closed,true);
  await runtime.close();
});

test('official refresh stays private and captures rotated credentials even when the later account lookup fails',async()=>{
  const peer=new Peer(official),gate=deferred();
  const rotated={tokens:{account_id:'one',access_token:'new-token',refresh_token:'private-refresh'}};
  let captured,closed=false,count=0;
  const store={active:async()=>official,refreshAuth:async(_id,version,refresh)=>{
    assert.equal(version,'v1');count++;captured=await refresh(official.auth,{currentLogin:false});
    return {...official,credentialVersion:'v2',auth:captured};
  }};
  const runtime=new ProviderRuntime({store,createClient:()=>peer,createAuthSession:async()=>({
    rpc:{call:async()=>{await gate.promise;throw new Error('workspace metadata offline');}},
    readAuth:async()=>rotated,close:async()=>{closed=true;},
  })});
  const visible=[];runtime.on('event',e=>visible.push(e));await runtime.start();
  for(const id of ['one',2]){
    const req={id,method:'account/chatgptAuthTokens/refresh',params:{previousAccountId:'one',reason:'unauthorized'}};
    peer.requests.set(id,req);peer.emit('event',req);
  }
  assert.equal(runtime.requests.size,0);await assert.rejects(runtime.switchProvider(api,async()=>{}),{code:'PROVIDER_BUSY'});
  gate.resolve();await new Promise(resolve=>setImmediate(resolve));assert.equal(count,1);assert.equal(closed,true);assert.equal(captured,rotated);
  assert.deepEqual(peer.replies.map(r=>r.result),Array(2).fill({accessToken:'new-token',chatgptAccountId:'one'}));
  assert.deepEqual(visible.map(e=>e.method),['bridge/status']);await runtime.close();
});

test('effective provider configuration must be safe before credentials are supplied and before a project starts work',async()=>{
  for(const extra of [{http_headers:{example:'fixture'}},{query_params:{fixture:'test'}},
    {env_http_headers:{test:'ENV'}},{auth:{command:'fixture'}},{experimental_bearer_token:'fixture'}]) {
    const peer=new Peer(api);
    Object.assign(peer.config.model_providers[providerEngineId(api)],extra);
    const runtime=new ProviderRuntime({store:{active:async()=>api},createClient:()=>peer});
    await assert.rejects(runtime.start(),{code:'PROVIDER_ROUTE'});
    assert.equal(peer.calls.some(c=>c.method==='account/login/start'),false);
  }
  const peer=new Peer(api);
  const runtime=new ProviderRuntime({store:{active:async()=>api},createClient:()=>peer});
  await runtime.start();
  peer.config.model_providers.openai={model_catalog_url:'https://different.invalid/models'};
  await assert.rejects(runtime.call('thread/start',{cwd:'/project'}),{code:'PROVIDER_ROUTE'});
  assert.equal(peer.calls.some(c=>c.method==='thread/start'),false);
  await runtime.close();
});

test('preserves upstream status while redacting credentials in RPC exceptions, turn notifications and history errors',async()=>{
  const peer=new Peer(api);
  const runtime=new ProviderRuntime({store:{active:async()=>api},createClient:()=>peer});
  await runtime.start();
  const details='HTTP 401: '+api.apiKey, visible='HTTP 401: [凭据已隐藏]';
  peer.call=async()=>{throw new Error(details);};
  await assert.rejects(runtime.call('account/read'),{message:visible});
  const events=[];runtime.on('event',event=>events.push(event));
  peer.emit('event',{method:'error',params:{error:{message:details},threadId:'t'}});
  peer.emit('event',{method:'turn/completed',params:{turn:{error:{additionalDetails:details}}}});
  assert.equal(events[0].params.error.message,visible);assert.equal(events[1].params.turn.error.additionalDetails,visible);
  peer.call=async()=>({thread:{turns:[{error:{message:details}}]}});
  assert.equal((await runtime.call('thread/read')).thread.turns[0].error.message,visible);
  await runtime.close();
});
