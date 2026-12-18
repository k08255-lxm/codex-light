import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {ProviderSources} from '../src/dsh-provider-sources.mjs';
import {DshSharedProviders} from '../src/dsh-shared-providers.mjs';
import {nativeSharedProviders} from '../src/dsh-shared-providers-wsl.mjs';
import {createServer} from '../src/server.mjs';
import {DshProviderManagement} from '../src/dsh-provider-management.mjs';
import {BundledDshBridge} from '../src/dsh-connection.mjs';

const apis=['openai-completions','openai-responses','anthropic-messages','google-generative-ai'];
const profile={id:'gateway',displayName:'Gateway',api:'openai-responses',baseURL:'https://fixture.invalid/v1',apiKeyEnv:'GATEWAY_KEY',models:[{id:'model-a',name:'Model A'}]};
const desktopText=`# Desktop patch
- id: local-tool
  name: fixture-tool
  config:
    headers: { Authorization: PRIVATE_MARKER }
- insert:
    - id: unrelated
      name: fixture-other
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      gateway:
        apiKeyEnv: GATEWAY_KEY
        api: openai-responses
        baseURL: https://fixture.invalid/v1
        defaultContextWindow: 4096
        defaultMaxTokens: 512
        models:
          - id: model-a
            name: Model A # keep model label comment
            contextWindow: 2048
            maxTokens: 512
            input: [text, image]
            reasoningEfforts: { off: null, high: high }
`;
function fixture(t) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'codecang-provider-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const home=path.join(root,'.dsh'), configDir=path.join(root,'config'),stateDir=path.join(root,'state');
  function write(name,text) {
    const file=path.join(home,'profiles',name,'cordis.patch.yml');
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);return file;
  }
  const file=write('desktop',desktopText), secondary=write('sdk','[]\n');
  const sources=new ProviderSources({home,configDir,stateDir});
  const service=new DshSharedProviders({sources,supportedApis:async()=>apis});
  return {root,home,configDir,stateDir,file,secondary,sources,service};
}
const configure=(sources,sourceIds,autoFollow)=>sources.configure({sourceIds,autoFollow,expectedRevision:sources.settings().revision});
test('authenticated desktop HTTP round trip feeds a new runtime, preserves YAML and keeps local details private',async t=>{
  const f=fixture(t);
  const factory=handler=>{
    const server=http.createServer(handler),listen=server.listen.bind(server);
    server.listen=(options,...rest)=>listen({...options,host:'127.0.0.1'},...rest);
    return server;
  };
  const app=await createServer({demo:true,projectsRoot:path.join(f.root,'projects'),dshSharedProvidersService:f.service,
    lanOptions:{networkInterfaces:()=>({fixture:[{address:'192.168.77.19',family:'IPv4',internal:false}]}),serverFactory:factory}});
  await app.started;t.after(()=>app.close());
  const post=async(action,input={})=>{
    const r=await fetch(app.origin+'/api/dsh/providers/'+action,{method:'POST',headers:{Authorization:'Bearer '+app.token},body:JSON.stringify(input)});
    const result=await r.json(); assert.ok(!JSON.stringify(result).includes('PRIVATE_MARKER')); return [r.status,result];
  };
  const [,list]=await post('list');
  assert.equal(list.activeTargetId,'host:desktop');assert.deepEqual(list.supportedApis,apis);
  assert.deepEqual(list.providers[0].models,[{id:'model-a',name:'Model A',contextWindow:2048,maxTokens:512,input:['text','image'],reasoningEfforts:{off:null,high:'high'}}]);
  const update={...profile,models:[{id:'model-a',name:'Renamed'},{id:'new-model'}],targetId:list.selectedTargetId,expectedRevision:list.revision};
  const [savedStatus,saved]=await post('save',update);
  assert.equal(savedStatus,200);assert.equal(saved.available,true);assert.notEqual(saved.revision,list.revision);
  assert.match(fs.readFileSync(f.file,'utf8'),/Renamed # keep model label comment/);
  const active=f.sources.modelProviders();
  assert.equal(active.gateway.defaultContextWindow,4096);
  assert.deepEqual(active.gateway.models[0],{id:'model-a',name:'Renamed',contextWindow:2048,maxTokens:512,input:['text','image'],reasoningEfforts:{off:null,high:'high'}});
  const [conflict]=await post('save',update);assert.equal(conflict,409);
  const add={...profile,id:'gemini',api:'google-generative-ai',expectedRevision:saved.revision,targetId:saved.selectedTargetId};
  const [addedStatus,added]=await post('save',add);assert.equal(addedStatus,200);
  fs.mkdirSync(f.stateDir,{recursive:true});const patch=path.join(f.stateDir,'base.yml');fs.writeFileSync(patch,'[]\n');
  const runtime=f.sources.prepare({patch,legacyPatch:patch});
  assert.match(fs.readFileSync(runtime.patch,'utf8'),/google-generative-ai/);
  assert.doesNotMatch(fs.readFileSync(runtime.patch,'utf8'),/PRIVATE_MARKER/);
  assert.deepEqual((await post('list'))[1].providers,added.providers);
  const [,removed]=await post('remove',{id:'gemini',expectedRevision:added.revision,targetId:added.selectedTargetId});
  assert.deepEqual(removed.providers.map(x=>x.id),['gateway']);
  const before=fs.readFileSync(f.file);
  // Saving an API key writes the secret ONLY to private provider.json, never to cordis.patch.yml and never echoed back.
  const [withKeyStatus,withKey]=await post('save',{...add,apiKey:'DSH_SECRET_TOKEN_XYZ',expectedRevision:removed.revision});
  assert.equal(withKeyStatus,200);
  assert.ok(!JSON.stringify(withKey).includes('DSH_SECRET_TOKEN_XYZ'));
  assert.equal(withKey.providers.find(x=>x.id==='gemini').hasApiKey,true);
  assert.equal(withKey.providers.find(x=>x.id==='gemini').apiKeySource,'saved');
  assert.ok(!fs.readFileSync(f.file,'utf8').includes('DSH_SECRET_TOKEN_XYZ'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.configDir,'provider.json'),'utf8'))[profile.apiKeyEnv],'DSH_SECRET_TOKEN_XYZ');
  const [,cleaned]=await post('remove',{id:'gemini',expectedRevision:withKey.revision,targetId:withKey.selectedTargetId});
  assert.equal((await post('save',{...add,baseURL:'https://x.invalid/?auth=PRIVATE_MARKER',expectedRevision:cleaned.revision}))[0],400);
  assert.deepEqual(fs.readFileSync(f.file),before);
  const lan=await app.lan.enable({address:'192.168.77.19'}),token=new URL(lan.url).hash.slice(7);
  for(const action of ['list','save','remove']){
    const response=await fetch('http://127.0.0.1:'+lan.port+'/api/dsh/providers/'+action,{method:'POST',
      headers:{Host:'192.168.77.19:'+lan.port,Authorization:'Bearer '+token},body:'{}'});
    assert.equal(response.status,403);
  }
});
test('default follows configured source, manual snapshots, explicit target and multiple source ownership',async t=>{
  const f=fixture(t),desktopBytes=fs.readFileSync(f.file);
  configure(f.sources,['profile:sdk'],true);
  const sdk=await f.service.execute('list',{});
  assert.equal(sdk.targets.find(x=>x.id===sdk.selectedTargetId).path,f.secondary);
  const desktop=await f.service.execute('list',{targetId:'host:desktop'});
  await assert.rejects(f.service.execute('save',{...profile,targetId:sdk.selectedTargetId,expectedRevision:desktop.revision}),{code:'REVISION_CONFLICT'});
  await f.service.execute('save',{...profile,id:'sdk-gateway',expectedRevision:sdk.revision,targetId:sdk.selectedTargetId});
  assert.deepEqual(fs.readFileSync(f.file),desktopBytes);assert.equal(f.sources.modelProviders()['sdk-gateway'].api,profile.api);
  await assert.rejects(f.service.execute('list',{targetId:f.file}),{code:'INVALID_TARGET'});
  configure(f.sources,['profile:sdk','default'],true);
  assert.equal((await f.service.execute('list',{})).selectedTargetId,'host:effective');
  f.service.defaultProvider=()=>profile.id;
  assert.equal((await f.service.execute('list',{})).selectedTargetId,'host:desktop');
  configure(f.sources,['profile:sdk'],false);
  const frozen=await f.service.execute('list',{});
  assert.equal(frozen.selectedTargetId,'host:effective');assert.equal(frozen.targets[0].writable,false);
  await assert.rejects(f.service.execute('remove',{targetId:frozen.selectedTargetId,expectedRevision:frozen.revision,id:'sdk-gateway'}),{code:'TARGET_READ_ONLY'});
  fs.writeFileSync(f.secondary,'[]\n');
  assert.equal((await f.service.execute('list',{})).providers[0].id,'sdk-gateway');
});
test('desktop editor refuses links, contended native locks and syntax errors without revealing secrets',async t=>{
  const f=fixture(t),current=await f.service.execute('list',{});
  const input={...profile,expectedRevision:current.revision,targetId:current.selectedTargetId};
  const lock=path.join(path.dirname(f.file),'package.json.lock');
  fs.writeFileSync(lock,process.pid+'\n'); await assert.rejects(f.service.execute('save',input),{code:'SOURCE_BUSY'});fs.unlinkSync(lock);
  fs.linkSync(f.file,path.join(f.root,'hardlink'));
  assert.equal((await f.service.execute('list',{})).available,false); await assert.rejects(f.service.execute('save',input),{code:'TARGET_READ_ONLY'});
  fs.unlinkSync(path.join(f.root,'hardlink'));
  fs.writeFileSync(f.file,'- !!PRIVATE_MARKER {}\n');
  const bad=await f.service.execute('list',{});assert.equal(bad.available,false);assert.ok(!JSON.stringify(bad).includes('PRIVATE_MARKER'));
  fs.writeFileSync(f.file,'- insert:\n    - name: "@deepseek-ai/dsh-llm-pi-ai/provider"\n      config:\n        provider: gateway\n        headers: { Authorization: PRIVATE_MARKER }\n        models: [{id: first, maxTokens: 20}]\n');
  const standalone=await f.service.execute('list',{});assert.deepEqual(standalone.providers[0].models,[{id:'first',maxTokens:20}]);
  assert.ok(!JSON.stringify(standalone).includes('PRIVATE_MARKER'));
  await f.service.execute('save',{...profile,models:[{id:'first',name:'edited'}],expectedRevision:standalone.revision,targetId:standalone.selectedTargetId});
  assert.match(fs.readFileSync(f.file,'utf8'),/maxTokens: 20/);assert.match(fs.readFileSync(f.file,'utf8'),/PRIVATE_MARKER/);
});
test('native WSL reads the prepared explicit Linux source and keeps its builtin-only selection',async t=>{
  const f=fixture(t),root=path.join(f.root,'.local','share','codecang','dsh-native'),configDir=path.join(root,'config');
  fs.mkdirSync(configDir,{recursive:true});
  const env={CODEX_LIGHT_DSH_TARGET:'wsl',DSH_SUBAGENT_CONFIG:configDir,DSH_SUBAGENT_STATE:path.join(root,'state'),DSH_HOME:f.home,
    DSH_CLI:path.join(f.root,'dsh'),DSH_NATIVE_PROVIDER_CONFIG:f.secondary};
  const file=path.join(configDir,'installation.json');
  const record={owner:'codecang-wsl',state:env.DSH_SUBAGENT_STATE,dsh:env.DSH_CLI,env};
  fs.writeFileSync(file,JSON.stringify(record));
  const options={home:f.root,loadProtocols:()=>apis};
  const list=await nativeSharedProviders('list',{},options),target=list.targets.find(row=>row.id===list.activeTargetId);
  assert.equal(target.path,f.secondary);assert.match(target.id,/^wsl:/);
  await nativeSharedProviders('save',{...profile,expectedRevision:list.revision,targetId:target.id},options);
  assert.match(fs.readFileSync(f.secondary,'utf8'),/fixture.invalid/);
  env.DSH_NATIVE_PROVIDER_CONFIG='';fs.writeFileSync(file,JSON.stringify(record));
  const builtin=await nativeSharedProviders('list',{},options);assert.equal(builtin.activeTargetId,'wsl:effective');assert.deepEqual(builtin.providers,[]);
});

test('editing a source keeps bytes outside the edited declaration and rejects simultaneous stale writes',async t=>{
  const f=fixture(t);
  const sibling='      untouched: {  displayName: "Keep  me", models: [ { id: a } ]  } # exact spacing\r\n';
  const head='# local tooling\r\n- id: custom\r\n  config: { log: 0x0e, text: "ＡＢＣ" } # exact bytes\r\n';
  fs.writeFileSync(f.file,'\uFEFF'+head+desktopText.replace(/\n/g,'\r\n')+sibling);
  let value=await f.service.execute('list',{});
  const body=(row,extra={})=>({...profile,id:row,targetId:value.selectedTargetId,expectedRevision:value.revision,...extra});
  await assert.rejects(f.service.execute('save',{...body('missing-target'),targetId:undefined}),{code:'INVALID_INPUT'});
  const results=await Promise.allSettled([f.service.execute('save',body('one')),f.service.execute('save',body('two'))]);
  assert.deepEqual(results.map(r=>r.status).sort(),['fulfilled','rejected']);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'REVISION_CONFLICT');
  value=results.find(r=>r.status==='fulfilled').value;
  const winner=value.providers.find(row=>['one','two'].includes(row.id));
  value=await f.service.execute('save',body('gateway',{displayName:'Changed'}));
  value=await f.service.execute('remove',{id:winner.id,targetId:value.selectedTargetId,expectedRevision:value.revision});
  const saved=fs.readFileSync(f.file,'utf8');
  assert.ok(saved.startsWith('\uFEFF'+head));assert.ok(saved.endsWith(sibling));
});

test('explicit desktop remains editable when an external bridge cannot identify its source',async t=>{
  const f=fixture(t),desktop=new BundledDshBridge({home:f.root,stateRoot:path.join(f.root,'bridge')});
  const manage=new DshProviderManagement({desktop,registration:async()=>({command:'another-bridge',env:{DSH_SUBAGENT_CONFIG:f.root}})});
  manage.desktopProtocols=async()=>apis;
  const unknown=await manage.execute('list',{});
  assert.equal(unknown.available,false);assert.equal(unknown.activeTargetId,'host:unknown');
  const shared=await manage.execute('list',{targetId:'host:desktop'});
  assert.equal(shared.available,true);assert.equal(shared.targets.find(row=>row.id===shared.selectedTargetId).active,false);
  const changed=await manage.execute('save',{...profile,id:'external-choice',targetId:shared.selectedTargetId,expectedRevision:shared.revision});
  assert.ok(changed.providers.some(row=>row.id==='external-choice'));
});

test('the independent main runtime follows the prepared bundled installation when no MCP bridge is registered',async t=>{
  const f=fixture(t),desktop=new BundledDshBridge({home:f.root,stateRoot:path.join(f.root,'bridge')});
  fs.mkdirSync(desktop.configDir,{recursive:true});
  fs.writeFileSync(path.join(desktop.configDir,'installation.json'),JSON.stringify({owner:'codex-light',root:desktop.root,
    state:desktop.stateDir,env:{DSH_HOME:f.home,DSH_DESKTOP_PROVIDER_CONFIG:f.secondary}}));
  const manage=new DshProviderManagement({desktop,registration:async()=>null});
  manage.desktopProtocols=async()=>apis;
  const active=await manage.execute('list',{});
  assert.equal(active.available,true);assert.equal(active.targets.find(row=>row.active).path,f.secondary);
  const shared=await manage.execute('list',{targetId:'host:desktop'});
  assert.equal(shared.targets.find(row=>row.id===shared.selectedTargetId).path,f.file);
  assert.equal(shared.bridgeFollowsDesktop,false);
});

test('installed DSH Desktop composes the isolated shared file and resolves its saved provider',async t=>{
  const f=fixture(t),desktop=new BundledDshBridge();
  const {executablePath}=desktop.detect();
  if (!executablePath) return t.skip('DSH Desktop is not installed');
  const manage=new DshProviderManagement({desktop});
  const supported=await manage.desktopProtocols(executablePath);
  assert.ok(supported.includes(profile.api));
  // Read the isolated file through Desktop's actual profile loader and adapter.
  // The read has no persistent profile and does not initialize DSH or call a model.
  const code=`
    const {createRequire}=require('node:module'),path=require('node:path'),{pathToFileURL}=require('node:url');
    (async()=>{
      const cli=path.join(path.dirname(process.execPath),'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js');
      const req=createRequire(cli),load=async name=>import(pathToFileURL(req.resolve(name)).href);
      const {composeEntries,loadOptionalPatches}=await load('@deepseek-ai/dsh-app-boot');
      const adapter=await load('@deepseek-ai/dsh-llm-pi-ai');
      const base=path.resolve(path.dirname(req.resolve('@deepseek-ai/dsh-base')),'..','cordis.patch.yml');
      const rows=composeEntries([loadOptionalPatches('dsh',base),loadOptionalPatches('dsh',process.argv[1])]);
      const settings=rows.find(row=>row.id==='llm-pi-ai').config;
      const providers=adapter.Config(settings).providers.get();
      const route=providers['installed-check'];
      process.stdout.write(JSON.stringify(route?{api:route.api,models:route.models.map(m=>m.id)}:null));
    })().catch(()=>process.exitCode=1);
  `;
  const read=async()=>JSON.parse((await desktop.runCatalog(executablePath,['--expose-internals','--conditions=import','-e',code,f.file],
    {env:{SystemRoot:process.env.SystemRoot,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,timeout:15000,maxBuffer:4096})).stdout);
  let current=await f.service.execute('list',{});
  const save=models=>f.service.execute('save',{...profile,id:'installed-check',models,targetId:current.selectedTargetId,expectedRevision:current.revision});
  current=await save([{id:'first'}]);
  assert.deepEqual(await read(),{api:profile.api,models:['first']});
  current=await save([{id:'second'}]);
  assert.deepEqual(await read(),{api:profile.api,models:['second']});
  await f.service.execute('remove',{id:'installed-check',targetId:current.selectedTargetId,expectedRevision:current.revision});
  assert.equal(await read(),null);
});
