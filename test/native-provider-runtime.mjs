// CODEX_NATIVE_TEST_EXE must point to a native Codex engine. All test requests use loopback.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ProviderRuntime,providerEngineId,providerLaunchOptions} from '../src/provider-runtime.mjs';
import {RpcClient} from '../src/rpc.mjs';

const command=process.env.CODEX_NATIVE_TEST_EXE;
assert.ok(command && path.isAbsolute(command));
const fixtures=fileURLToPath(new URL('../.tmp/',import.meta.url));
await mkdir(fixtures,{recursive:true});
const root=await mkdtemp(path.join(fixtures,'provider-test-'));
const home=path.join(root,'home');
await mkdir(home);
const seen=[],wire=[],windows=new Map();
const image={type:'image',url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAC0lEQVR4nGNgQAYAAA4AAamRc7EAAAAASUVORK5CYII='};
const stub=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url.endsWith('/responses')) {res.writeHead(404).end();return;}
  const body=[];
  for await(const bytes of req) body.push(bytes);
  const request=JSON.parse(Buffer.concat(body));
  seen.push([req.url,request.model,req.headers.authorization]);
  wire.push({effort:request.reasoning?.effort,image:request.input?.some(i=>i.content?.some?.(c=>c.type==='input_image'))});
  const events=[
    {type:'response.created',response:{id:'r'}},
    {type:'response.output_item.done',item:{type:'message',id:'m',role:'assistant',content:[{type:'output_text',text:'test'}]}},
    {type:'response.completed',response:{id:'r',usage:{input_tokens:1,output_tokens:1,total_tokens:2}}},
  ];
  res.writeHead(200,{'content-type':'text/event-stream'}).end(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''));
});
stub.listen(0,'127.0.0.1');await once(stub,'listening');
const endpoint='http://127.0.0.1:'+stub.address().port;
const file=path.join(home,'config.toml');
const initial=['model_provider="openai"','model="original-model"','model_reasoning_effort="high"','openai_base_url='+JSON.stringify(endpoint+'/default')].join('\n');
await writeFile(file,initial);
await writeFile(path.join(home,'auth.json'),'{"OPENAI_API_KEY":"fixture-shared"}');
const platformEnv=Object.fromEntries(['SystemRoot','ComSpec','PATH','TEMP','TMP','USERPROFILE','HOME','LANG']
  .filter(name=>process.env[name]).map(name=>[name,process.env[name]]));
const base={command,cwd:root,timeout:15000,env:{...platformEnv,CODEX_HOME:home,APPDATA:root,LOCALAPPDATA:root,TMP:root,TEMP:root,
  OPENAI_API_KEY:'fixture-shared',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost'}};
let selected=null;
function create(){
  const runtime=new ProviderRuntime({store:{active:async()=>selected,apiModelIds:async()=>['service-a','other-a','service-b']},
    createClient:profile=>new RpcClient(providerLaunchOptions(base,profile))});
  runtime.on('event',e=>{if(e.method==='thread/tokenUsage/updated') windows.set(e.params.threadId,e.params.tokenUsage.modelContextWindow);});
  return runtime;
}
let rpc=create();
async function send(threadId,model,{attach=false,effort}={}) {
  const completed=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{rpc.off('event',observe);reject(new Error('turn did not complete'));},20000);
    function observe(e) {
      if(e.method!=='turn/completed' || e.params.threadId!==threadId) return;
      clearTimeout(timer);rpc.off('event',observe);resolve(e.params.turn);
    }
    rpc.on('event',observe);
  });
  completed.catch(()=>{});
  await rpc.call('turn/start',{threadId,input:[{type:'text',text:'fixture',text_elements:[]},...(attach?[image]:[])],...(model?{model}:{}),...(effort?{effort}:{})});
  const turn=await completed;assert.equal(turn.status,'completed',JSON.stringify(turn.error));
}
const api={id:'fixture-a',kind:'api',name:'Fixture',baseUrl:endpoint+'/a',apiKey:'fixture-private-provider-a-195377',models:['service-a','other-a'],
  modelMetadata:{'service-a':{inputModalities:['text','image'],reasoningEfforts:['low','high'],defaultReasoningEffort:'low',contextWindow:123456},
    'other-a':{inputModalities:['text'],reasoningEfforts:[]}}};
const b={...api,id:'fixture-b',baseUrl:endpoint+'/b',apiKey:'fixture-private-provider-b-764913',models:['service-b'],modelMetadata:{}};
const syntheticJwt='eyJhbGciOiJub25lIn0.'+Buffer.from(JSON.stringify({email:'synthetic@example.invalid',exp:2000000000,
  'https://api.openai.com/auth':{chatgpt_account_id:'fixture-account',chatgpt_plan_type:'plus'}})).toString('base64url')+'.ZmFrZQ';
const select=profile=>rpc.switchProvider(profile,async()=>{selected=profile;});
try {
  await rpc.start();
  const {thread}=await rpc.call('thread/start',{cwd:root,sandbox:'read-only',approvalPolicy:'never'});
  await send(thread.id);
  await select(api);
  // Compare a digest inside an actual engine-launched tool. Its command line
  // and output contain neither the synthetic key nor any environment values.
  const digest=createHash('sha256').update(api.apiKey).digest('hex');
  const probe="const {createHash}=require('node:crypto');process.stdout.write(Object.values(process.env).some(v=>createHash('sha256').update(v).digest('hex')==="+JSON.stringify(digest)+")?'present':'absent')";
  const child=await rpc.call('command/exec',{command:[process.execPath,'-e',probe],cwd:root,timeoutMs:5000});
  assert.equal(child.exitCode,0);assert.equal(child.stdout,'absent');
  assert.equal((await rpc.call('config/read',{includeLayers:false})).config.model_provider,providerEngineId(api));
  assert.ok((await rpc.call('thread/list',{limit:25})).data.some(t=>t.id===thread.id));
  const resumed=await rpc.call('thread/resume',{threadId:thread.id,excludeTurns:true});
  assert.equal(resumed.modelProvider,'openai');
  await send(thread.id,'previous-model',{attach:true,effort:'high'});
  assert.deepEqual(wire.at(-1),{effort:'high',image:true});
  await assert.rejects(rpc.call('turn/start',{threadId:thread.id,model:'other-a',input:[image]}),{code:'MODEL_IMAGE_UNSUPPORTED'});
  await assert.rejects(rpc.call('turn/start',{threadId:thread.id,model:'other-a',effort:'high',input:[]}),{code:'MODEL_EFFORT_UNSUPPORTED'});
  await send(thread.id,'other-a');
  assert.deepEqual(wire.at(-1),{effort:undefined,image:false});
  const auto=await rpc.call('thread/start',{cwd:root,sandbox:'read-only',approvalPolicy:'never'});
  await send(auto.thread.id);
  assert.equal(wire.at(-1).effort,'low');
  assert.equal(windows.get(auto.thread.id),Math.floor(123456*0.95));
  const manual=await rpc.call('thread/start',{cwd:root,sandbox:'read-only',approvalPolicy:'never',config:{model_context_window:200000}});
  await send(manual.thread.id);
  assert.equal(windows.get(manual.thread.id),190000);
  await select(b);
  const fresh=await rpc.call('thread/start',{cwd:root,model:'other-a',sandbox:'read-only',approvalPolicy:'never'});
  await send(fresh.thread.id);
  await select(api);
  await rpc.call('thread/resume',{threadId:fresh.thread.id,excludeTurns:true});
  await send(fresh.thread.id,'other-a');
  assert.equal(wire.at(-1).effort,undefined);
  await select(b);
  await rpc.close();rpc=create();await rpc.start();
  await rpc.call('thread/resume',{threadId:fresh.thread.id,excludeTurns:true});
  await send(fresh.thread.id);
  await select(null);
  await rpc.call('thread/resume',{threadId:thread.id,excludeTurns:true});
  await send(thread.id,'service-a');
  await rpc.call('thread/resume',{threadId:fresh.thread.id,excludeTurns:true});
  await send(fresh.thread.id);
  assert.deepEqual(seen,[
    ['/default/responses','original-model','Bearer fixture-shared'],['/a/responses','service-a','Bearer '+api.apiKey],
    ['/a/responses','other-a','Bearer '+api.apiKey],['/a/responses','service-a','Bearer '+api.apiKey],
    ['/a/responses','service-a','Bearer '+api.apiKey],
    ['/b/responses','service-b','Bearer '+b.apiKey],['/a/responses','other-a','Bearer '+api.apiKey],
    ['/b/responses','service-b','Bearer '+b.apiKey],['/default/responses','original-model','Bearer fixture-shared'],
    ['/default/responses','original-model','Bearer fixture-shared'],
  ]);
  await select({kind:'official',id:'fixture-account',name:'Synthetic',models:[],auth:{tokens:{account_id:'fixture-account',access_token:syntheticJwt}}});
  assert.equal((await rpc.call('config/read',{includeLayers:false})).config.openai_base_url,'https://chatgpt.com/backend-api/codex');
  assert.equal(await readFile(file,'utf8'),initial);
  assert.equal(await readFile(path.join(home,'auth.json'),'utf8'),'{"OPENAI_API_KEY":"fixture-shared"}');
  await rpc.close();
  for(const entry of await readdir(home,{recursive:true,withFileTypes:true})) {
    if(!entry.isFile()) continue;
    const bytes=await readFile(path.join(entry.parentPath,entry.name));
    for(const secret of [api.apiKey,b.apiKey,syntheticJwt]) assert.ok(!bytes.includes(secret),'private credential persisted in '+entry.name);
  }
  console.log('Verified provider, model, credentials, image, reasoning and context across ten native Responses requests, including resume and restart.');
} finally {
  await rpc.close();
  stub.closeAllConnections();await new Promise(r=>stub.close(r));
  await rm(root,{recursive:true,force:true,maxRetries:3});
}
