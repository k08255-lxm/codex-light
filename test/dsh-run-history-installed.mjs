// Explicit Windows integration check. The installed SDK only sees a temporary
// DSH profile, a fake local provider key and a loopback-only model endpoint.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {Client} from '../components/dsh-bridge/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import {InMemoryTransport} from '../components/dsh-bridge/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js';
import {BundledDshBridge} from '../src/dsh-connection.mjs';
import {DemoClient} from '../src/demo.mjs';
import {createServer} from '../src/server.mjs';
import {Manager} from '../components/dsh-bridge/src/manager.mjs';
import {makeServer} from '../components/dsh-bridge/src/server.mjs';

const exe=new BundledDshBridge().detect().executablePath;assert.ok(exe,'Install the supported Windows DSH desktop application first');
fs.mkdirSync(path.resolve('.tmp'),{recursive:true});
const root=fs.mkdtempSync(path.resolve('.tmp/rounds-sdk-')),workspace=path.join(root,'project');fs.mkdirSync(workspace);
for(const k of Object.keys(process.env))if(!['PATH','SYSTEMROOT','COMSPEC','PATHEXT','WINDIR','LANG'].includes(k.toUpperCase()))delete process.env[k];
for(const key of ['DSH_HOME','HOME','USERPROFILE','LOCALAPPDATA','APPDATA','TMPDIR','TEMP','TMP','CODEX_HOME','DSH_SUBAGENT_CONFIG','DSH_SUBAGENT_STATE','DSH_SUBAGENT_DATA']){
  process.env[key]=path.join(root,key);fs.mkdirSync(process.env[key]);
}
Object.assign(process.env,{CODEX_LIGHT_DSH_EXECUTABLE:exe,DSH_TELEMETRY_DISABLED:'1',LOCAL_FIXTURE_KEY:'local-test-only'});
let releaseSecond,arriveSecond;
const secondArrived=new Promise(resolve=>{arriveSecond=resolve;}),secondGate=new Promise(resolve=>{releaseSecond=resolve;});
const calls=[];
const provider=http.createServer(async(req,res)=>{
  const chunks=[];for await(const c of req)chunks.push(c);
  const input=JSON.parse(Buffer.concat(chunks));assert.equal(input.model,'fixture');
  const n=calls.push(input.messages.filter(m=>m.role==='user').at(-1)?.content);
  if(n===2){arriveSecond();await secondGate;}
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const shell={id:'chatcmpl-local-'+n,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'fixture'};
  for(const delta of [{choices:[{index:0,delta:{role:'assistant',content:'离线回答 '+n},finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:8,completion_tokens:3,total_tokens:11}}])res.write('data: '+JSON.stringify({...shell,...delta})+'\n\n');
  res.end('data: [DONE]\n\n');
});
provider.listen(0,'127.0.0.1');await once(provider,'listening');
const source=path.join(process.env.DSH_HOME,'profiles','desktop','cordis.patch.yml');
fs.mkdirSync(path.dirname(source),{recursive:true});
fs.writeFileSync(source,JSON.stringify([{id:'llm-pi-ai',name:'@deepseek-ai/dsh-llm-pi-ai',config:{providers:{local:{api:'openai-completions',apiKeyEnv:'LOCAL_FIXTURE_KEY',baseURL:'http://127.0.0.1:'+provider.address().port+'/v1',models:[{id:'fixture',contextWindow:65536,maxTokens:2048,reasoningEfforts:{off:null,high:'high'}}]}}}}]));
const bundle=new BundledDshBridge({stateRoot:path.join(root,'bridge'),home:process.env.HOME}),probe=await bundle.probeForDefault(exe);
bundle.prepare(probe);
const env={...process.env,...JSON.parse(fs.readFileSync(path.join(bundle.configDir,'installation.json'),'utf8')).env};
const {stdout}=await bundle.runCatalog(exe,['--expose-internals',path.join(bundle.root,'src/root-runtime-config.mjs')],{env,windowsHide:true,timeout:20000});
const manager=new Manager({...JSON.parse(stdout),database:path.join(bundle.stateDir,'state.sqlite'),desktopExecutable:exe,providerConfigDir:bundle.configDir,env,workspaceIsolation:'shared'});
const mcp=makeServer(manager,{desktop:true}),client=new Client({name:'isolated-parent',version:'1'});
const [a,b]=InMemoryTransport.createLinkedPair();await mcp.connect(a);await client.connect(b);
let api,parent,instance;
async function open(){
  const rpc=new DemoClient();
  if(parent){rpc.threads.set(parent.id,parent);rpc.turns.set(parent.id,[]);rpc.items.set(parent.id,[]);}
  api=await createServer({client:rpc,projectsRoot:path.join(root,'projects'),statisticsRoot:path.join(root,'stats'),dshConnectionService:{read:async()=>({exists:true,value:{env:{DSH_SUBAGENT_STATE:bundle.stateDir}}})}});
  await api.started;instance=api.operations.serverInstance;
}
async function post(route,body){
  const response=await fetch(api.origin+route,{method:'POST',headers:{Authorization:'Bearer '+api.token,Origin:api.origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result;
}
async function tool(name,args){
  const result=await client.callTool({name,arguments:args,_meta:{threadId:parent.id}});
  assert.ok(!result.isError,JSON.stringify(result));return JSON.parse(result.content[0].text);
}
const monitor=()=>post('/api/dsh/monitor',{threadId:parent.id});
let finished=false;
try{
  await open();
  ({thread:parent}=await post('/api/rpc',{method:'thread/start',params:{cwd:workspace},requestId:instance+':'+Date.now()+':'+randomUUID()}));
  const first=await tool('dsh_start',{cwd:workspace,task:'第一轮指令',provider:'local',model:'fixture',effort:'off',permission:'read-only'});
  assert.equal(first.parent_thread_id,parent.id);
  const savedWait=await tool('dsh_wait',{agent_id:first.agent_id,seconds:30});
  assert.equal(savedWait.status,'completed');assert.equal(savedWait.generationId,first.generationId);
  const next=await tool('dsh_followup',{agent_id:first.agent_id,task:'第二轮指令'});
  assert.equal(next.parent_thread_id,parent.id);assert.equal(next.agent_id,first.agent_id);
  assert.notEqual(first.generationId,next.generationId);
  await Promise.race([secondArrived,new Promise((_,reject)=>setTimeout(()=>reject(Error('Second SDK call did not reach loopback')),30000).unref())]);
  const late={id:'late-first-wait',type:'mcpToolCall',server:'dsh_subagent',tool:'dsh_wait',status:'completed',arguments:{agent_id:first.agent_id},result:{structuredContent:savedWait}};
  api.rpc.emit('event',{method:'item/completed',params:{threadId:parent.id,turnId:'parent-turn',item:late}});
  const during=(await monitor()).runs;
  assert.deepEqual(during.map(r=>[r.runId,r.status]),[[first.generationId,'completed'],[next.generationId,'running']]);
  releaseSecond();const settled=await tool('dsh_wait',{agent_id:first.agent_id,seconds:30});assert.equal(settled.status,'completed');
  assert.equal(settled.generationId,next.generationId);assert.equal(calls.length,2);
  await api.close();api=null;await client.close();await mcp.close();await manager.shutdown();finished=true;
  await open();await post('/api/rpc',{method:'thread/read',params:{threadId:parent.id,includeTurns:false}});
  const cold=(await monitor()).runs,page=await post('/api/dsh/read',{threadId:parent.id,agentId:first.agent_id,kind:'history'});
  assert.deepEqual(cold.map(r=>[r.runId,r.taskTurn,r.task,r.answer,r.status]),[
    [first.generationId,1,'第一轮指令','离线回答 1','completed'],[next.generationId,2,'第二轮指令','离线回答 2','completed']]);
  assert.deepEqual(page.runs,cold);assert.ok(cold.every(r=>r.agentId===first.agent_id&&r.startedAt&&r.endedAt));
  const output={sdk:probe.version,parent:parent.id,agent:first.agent_id,localModelCalls:calls.length,queuedFirstWait:savedWait.generationId,during,cold};
  fs.writeFileSync(path.join(root,'verified.json'),JSON.stringify(output,null,2));
  console.log(JSON.stringify({verified:path.join(root,'verified.json'),sdk:probe.version,localModelCalls:calls.length,during:during.map(r=>r.status),cold:cold.map(r=>r.status)}));
}finally{
  releaseSecond();await api?.close();if(!finished){await client.close();await mcp.close();await manager.shutdown();}
  provider.closeAllConnections();await new Promise(resolve=>provider.close(resolve));
}
