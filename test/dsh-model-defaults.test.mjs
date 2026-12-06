import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {BundledDshBridge,DshConnectionService} from '../src/dsh-connection.mjs';
import {yamlParser} from '../src/dsh-provider-sources.mjs';
import {WslNativeDshBridge} from '../src/dsh-wsl-native.mjs';
import {WslWindowsDshBridge} from '../src/dsh-wsl-windows.mjs';
import {applyModelDefaults,modelChoices} from '../components/dsh-bridge/src/model-defaults.mjs';
import {createServer} from '../src/server.mjs';

const request = (id,name,args={}) => ({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}});
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'codecang-model-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const bundle=new BundledDshBridge({stateRoot:root,home:root,env:{}});
  return {root,bundle,service:new DshConnectionService({bundle})};
}

test('DSH approval choices persist independently of filesystem permission and each other',async t=>{
 const {service,bundle}=fixture(t);
 assert.deepEqual((await service.reviewerStatus()).reviewer,{mode:'human'});
 const selection={mode:'selected-model',provider:'gateway',model:'example/model'};
 await service.saveReviewer({reviewer:selection});
 await service.savePermission({permission:'read-only'});
 assert.deepEqual(await bundle.reviewerStatus(),selection);
 for(const mode of ['current-model','guardian','human'])assert.deepEqual((await service.saveReviewer({reviewer:{mode}})).reviewer,{mode});
 assert.equal(await bundle.permissionStatus(),'read-only');
 await assert.rejects(service.saveReviewer({reviewer:{mode:'selected-model',model:'no-owner'}}));
 await assert.rejects(service.saveReviewer({reviewer:{mode:'guardian',provider:'another-route'}}));
 assert.deepEqual((await service.reviewerStatus()).reviewer,{mode:'human'});
});

test('saved DSH permission applies to new starts with or without a model override and preserves existing task permissions',async t=>{
 const {service,bundle}=fixture(t),start=args=>applyModelDefaults(request(1,'dsh_start',args),bundle.configDir).params.arguments;
 assert.equal((await service.permissionStatus()).permission,'workspace-write');
 for(const permission of ['read-only','danger-full-access','workspace-write']){
  await service.savePermission({permission});
  assert.equal((await service.permissionStatus()).permission,permission);
  assert.equal(start({model:'minimax-m4',provider:'wb-proxy'}).permission??'workspace-write',permission);
  assert.equal(start({permission:'read-only'}).permission,'read-only');
 }
 await assert.rejects(service.savePermission({permission:'invalid'}),/权限/);
 const old=request(2,'dsh_followup',{agent_id:'a',task:'continue'});
 assert.equal(applyModelDefaults(old,bundle.configDir),old);
});

test('desktop HTTP settings persist under the app-owned bridge and require authentication',async t=>{
  const {service}=fixture(t);
  const app=await createServer({demo:true,dshConnectionService:service});
  await app.started;t.after(()=>app.close());
  const post=(action,input,authenticated=true)=>fetch(app.origin+'/api/dsh/connection/'+action,{method:'POST',
    headers:{'Content-Type':'application/json',...(authenticated?{Authorization:'Bearer '+app.token}:{})},body:JSON.stringify(input)});
  assert.equal((await post('saveModel',{selection:{model:'local-test'}},false)).status,401);
  assert.deepEqual(await(await post('modelReminder',{})).json(),{needed:true});
  assert.deepEqual((await(await post('saveModel',{selection:{model:'local-test'}})).json()).selection,{model:'local-test'});
  assert.deepEqual((await(await post('modelStatus',{})).json()).selection,{model:'local-test'});
  assert.deepEqual(await(await post('modelReminder',{})).json(),{needed:false});
  assert.equal((await post('saveModel',{selection:{model:'bad model'}})).status,400);
});

test('model choices combine installed metadata with active declared and implicit provider catalogs',()=>{
  const providers={
    custom:{displayName:'Team',models:[{id:'vendor/fast',name:'Fast'},{id:'vendor/fast'},{id:'invalid model'}],apiKeyEnv:'PRIVATE_REFERENCE',baseURL:'https://private.invalid'},
    'openai-codex':{modelOverrides:{'gpt-test':{name:'Renamed'}}},
  };
  const catalog={builtin:[{id:'deepseek-test',name:'Installed DeepSeek'}],providers:{'openai-codex':[{id:'gpt-test',name:'Installed GPT'}],custom:[{id:'ignored'}]}};
  assert.deepEqual(modelChoices(providers,{catalog}),[
    {provider:'deepseek-official',providerName:'DeepSeek 官方',model:'deepseek-test',name:'Installed DeepSeek'},
    {provider:'custom',providerName:'Team',model:'vendor/fast',name:'Fast'},
    {provider:'openai-codex',providerName:'openai-codex',model:'gpt-test',name:'Renamed'},
  ]);
});

test('desktop model status delegates only implicit provider IDs to the installed SDK helper',async t=>{
  const {root}=fixture(t);
  const home=path.join(root,'dsh-home');
  try{yamlParser({home});}catch{t.skip('DSH YAML parser is optional and not installed');return;}
  const profile=path.join(home,'profiles','desktop');
  fs.mkdirSync(profile,{recursive:true});
  fs.writeFileSync(path.join(profile,'cordis.patch.yml'),JSON.stringify([{
    id:'llm-pi-ai',config:{providers:{'openai-codex':{},team:{apiKeyEnv:'PRIVATE_REFERENCE',models:[{id:'explicit-model'}]}}},
  }]));
  const executable=path.join(root,'DeepSeek Harness.exe');
  fs.writeFileSync(executable,'test fixture');
  fs.mkdirSync(path.join(root,'resources'));
  fs.writeFileSync(path.join(root,'resources','app.asar'),'test fixture');
  const stateRoot=path.join(root,'state');
  const bundle=new BundledDshBridge({
    home,stateRoot,env:{DSH_HOME:home,CODEX_LIGHT_DSH_EXECUTABLE:executable,FIXTURE_TOKEN:'DO_NOT_INHERIT'},
    runCatalogFn:async(command,args,options)=>{
      assert.equal(command,fs.realpathSync(executable));
      assert.deepEqual(JSON.parse(args.at(-1)),['openai-codex']);
      assert.equal(options.env.FIXTURE_TOKEN,undefined);
      return {stdout:JSON.stringify({builtin:[{id:'installed-model'}],providers:{'openai-codex':[{id:'implicit-model'}]}})};
    },
  });
  bundle.bundled=()=>({available:true});
  const result=await new DshConnectionService({bundle}).modelStatus();
  assert.deepEqual(result.models.map(row=>[row.provider,row.model]),[
    ['deepseek-official','installed-model'],['openai-codex','implicit-model'],['team','explicit-model'],
  ]);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_REFERENCE/);
  assert.equal(fs.existsSync(stateRoot),false);
});

test('first-launch reminder can be deferred permanently, settings survive reopening and reset',async t=>{
  const {bundle,service,root}=fixture(t);
  assert.deepEqual(await service.modelReminder(),{needed:true});
  assert.deepEqual(fs.readdirSync(root),[]);
  assert.deepEqual(await service.modelReminder({dismiss:true}),{needed:false});
  const reopened=new DshConnectionService({bundle});
  assert.deepEqual(await reopened.modelReminder(),{needed:false});
  assert.equal((await reopened.modelStatus()).selection,null);
  await reopened.saveModel({selection:{model:'alpha/fast:0.4',provider:'team'}});
  assert.deepEqual((await service.modelStatus()).selection,{model:'alpha/fast:0.4',provider:'team'});
  await assert.rejects(service.saveModel({selection:{model:'x',apiKey:'do-not-persist'}}),{code:'INVALID_INPUT'});
  await service.saveModel({selection:null});
  assert.deepEqual(await reopened.modelReminder(),{needed:false});
  assert.equal((await reopened.modelStatus()).selection,null);
});

test('the installed MCP entry forwards fresh defaults to a running daemon and honors per-call overrides', {timeout:10000}, async t=>{
  const {bundle,service}=fixture(t);
  fs.mkdirSync(bundle.stateDir);
  const daemon=net.createServer();daemon.listen(0,'127.0.0.1');await once(daemon,'listening');
  t.after(()=>daemon.close());
  fs.writeFileSync(path.join(bundle.stateDir,'endpoint.json'),JSON.stringify({port:daemon.address().port}));
  const connected=once(daemon,'connection');
  const entry=fileURLToPath(new URL('../components/dsh-bridge/src/light-entry.mjs',import.meta.url));
  // Node 20 supports CodeCang's HTTP service, while the installed DSH host supplies SQLite.
  const proxy=new URL('../components/dsh-bridge/src/stdio-proxy.mjs',import.meta.url).href;
  const args=process.getBuiltinModule?.('node:sqlite')?[entry,'mcp','--desktop']:
    ['--input-type=module','-e',`import {stdioProxy} from ${JSON.stringify(proxy)};await stdioProxy({desktop:true});`];
  const child=spawn(process.execPath,args,{windowsHide:true,stdio:['pipe','pipe','pipe'],
    env:{...process.env,CODEX_LIGHT_DSH_BRIDGE:'1',DSH_CODEX_QUEUE:'',DSH_SUBAGENT_STATE:bundle.stateDir,DSH_SUBAGENT_CONFIG:bundle.configDir}});
  t.after(()=>child.kill());
  const [socket]=await connected;t.after(()=>socket.destroy());
  const lines=createInterface({input:socket})[Symbol.asyncIterator]();
  async function send(name,args){child.stdin.write(JSON.stringify(request(1,name,args))+'\n');return JSON.parse((await lines.next()).value).params.arguments;}
  const task={task:'fixture only',cwd:bundle.stateRoot};
  assert.deepEqual(await send('dsh_start',task),task);
  await service.saveModel({selection:{model:'v1',provider:'team-a'}});
  assert.deepEqual(await send('dsh_start',task),{...task,model:'v1',provider:'team-a'});
  assert.deepEqual(await send('dsh_start',{...task,model:'one-off'}),{...task,provider:'team-a',model:'one-off'});
  const other={...task,provider:'team-b'};assert.deepEqual(await send('dsh_start',other),other);
  await service.saveModel({selection:{model:'v2'}});
  assert.deepEqual(await send('dsh_start',task),{...task,model:'v2'});
  assert.deepEqual(await send('dsh_followup',{agent_id:'old',task:'next'}),{agent_id:'old',task:'next'});
  await service.saveModel({selection:null});
  assert.deepEqual(await send('dsh_start',task),task);
});

test('WSL interop shares Windows settings; Linux settings travel as positional JSON to its selected user',async t=>{
  const {bundle,service}=fixture(t);
  const interop=new WslWindowsDshBridge({bundle});
  await interop.saveModel({model:'interop'});
  assert.equal((await service.modelStatus()).selection.model,'interop');
  assert.equal(applyModelDefaults(request(1,'dsh_start',{}),bundle.configDir).params.arguments.model,'interop');
  const calls=[],candidate={distribution:'Ubuntu',user:'fixture',home:'/home/fixture'};
  const linux=new WslNativeDshBridge({candidate,bundle:{bundled:()=>({available:true,dependenciesReady:true})},runtime:{
    toLinux:async()=>'/mnt/c/bridge',
    invoke:async args=>{calls.push(args);return JSON.stringify({ok:true,settings:{acknowledged:true,selection:{model:'linux'}}});}
  }});
  const separate=new DshConnectionService({bundle,bundles:{windows:interop,'native-wsl':linux}});
  const {selection}=await separate.saveModel({mode:'native-wsl',selection:{model:'linux'}});
  assert.equal(selection.model,'linux');
  assert.deepEqual(calls[0].slice(0,6),['--distribution','Ubuntu','--user','fixture','--cd','/home/fixture']);
  assert.deepEqual(calls[0].slice(-3),['model-save','',JSON.stringify({selection:{model:'linux'}})]);
  assert.equal((await separate.modelStatus({mode:'native-wsl'})).selection.model,'linux');
  assert.equal(calls[1].at(-3),'model-status');
  assert.equal((await separate.modelStatus({mode:'windows'})).selection.model,'interop');
});
