import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';import http from 'node:http';import {spawnSync} from 'node:child_process';
const tmp=path.resolve('.tmp/dsh-bundle-runtime');fs.mkdirSync(tmp,{recursive:true});for(const key of ['DSH_SUBAGENT_CONFIG','DSH_SUBAGENT_STATE','DSH_SUBAGENT_DATA','CODEX_HOME','DSH_HOME']){process.env[key]=path.join(tmp,key);fs.mkdirSync(process.env[key],{recursive:true});}
const sdk='../components/dsh-bridge/node_modules/@modelcontextprotocol/sdk/dist/esm/';
const {Client}=await import(sdk+'client/index.js');const {InMemoryTransport}=await import(sdk+'inMemory.js');
const {makeServer}=await import('../components/dsh-bridge/dist/src/server.mjs');
const checks=[];const manager=new Proxy({config:{},list:()=>[],external:{}},{get(t,p){return p in t?t[p]:(()=>{throw Error('fixture-no-agent');});}});

{
 const received=[];
 const manager={config:{},assertOwner(){},followup(id,task,options){
  received.push(options);return {id,status:'running',permission:options.permission};
 }};
 const server=makeServer(manager,{desktop:true}),client=new Client({name:'followup-fixture',version:'1'});
 const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);
 try{
  const followup=(await client.listTools()).tools.find(tool=>tool.name==='dsh_followup');
  assert.ok(followup.inputSchema.properties.permission.enum.includes('danger-full-access'));
  const result=await client.callTool({name:'dsh_followup',arguments:{agent_id:'existing',task:'continue',permission:'danger-full-access'},_meta:{threadId:'parent'}});
  assert.equal(JSON.parse(result.content[0].text).permission,'danger-full-access');
  assert.equal(received[0].threadId,'parent');assert.equal(received[0].permission,'danger-full-access');
  checks.push('existing session permission crosses MCP schema and retains its calling parent');
 }finally{await client.close();await server.close();}
}
// Upgrade a private bundle copy after daemon module load, then handshake with that daemon.
{
 const copy=fs.mkdtempSync(path.join(tmp,'version-'));
 try{
  fs.cpSync('components/dsh-bridge/dist',copy,{recursive:true});
  const pkgFile=path.join(copy,'package.json'),pkg=JSON.parse(fs.readFileSync(pkgFile,'utf8'));
  const manifest=JSON.parse(fs.readFileSync(path.join(copy,'manifest.json'),'utf8'));
  assert.equal(manifest.version,pkg.version);
  const {makeServer:loaded}=await import(pathToFileURL(path.join(copy,'src','server.mjs')));
  fs.writeFileSync(pkgFile,JSON.stringify({...pkg,version:'99.0.0-test'}));
  const server=loaded(manager),client=new Client({name:'upgrade-fixture',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);await client.connect(b);
  assert.equal(client.getServerVersion().version,manifest.version);
  assert.equal(client.getServerCapabilities().experimental.codecangBridge.version,manifest.version);
  await client.close();await server.close();
  checks.push('MCP handshake retains the running bridge version across an on-disk replacement');
 }finally{fs.rmSync(copy,{recursive:true,force:true});}
}
const args={dsh_start:{task:'fixture',cwd:tmp},dsh_attach:{session_id:'fixture',web_url:'http://127.0.0.1'},dsh_send:{agent_id:'fixture',task:'fixture'},dsh_status:{agent_id:'fixture'},dsh_reply:{agent_id:'fixture',message_id:'34fb39a1-e4a8-4bda-a078-0048ad363d5d',text:'fixture'},dsh_list:{},dsh_events:{agent_id:'fixture'},dsh_rename:{agent_id:'fixture',name:'fixture'},dsh_followup:{agent_id:'fixture',task:'fixture'},dsh_interrupt:{agent_id:'fixture'},dsh_close:{agent_id:'fixture'},dsh_release:{agent_id:'fixture'},dsh_wait:{agent_id:'fixture',seconds:0},dsh_watch:{agent_id:'fixture'},dsh_unwatch:{agent_id:'fixture',output_dir:tmp}};
for(const desktop of [false,true]){const server=makeServer(manager,{desktop});const client=new Client({name:'bundle-fixture',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);const {tools}=await client.listTools();assert.deepEqual(tools.map(tool=>tool.name).sort(),Object.keys(args).filter(key=>!desktop||!['dsh_watch','dsh_unwatch'].includes(key)).sort());for(const tool of tools){const result=await client.callTool({name:tool.name,arguments:args[tool.name]});if(tool.name==='dsh_list')assert.ok(!result.isError);else assert.equal(result.isError,true,tool.name);}const invalid=await client.callTool({name:'dsh_start',arguments:{task:1}});assert.equal(invalid.isError,true);await client.close();await server.close();checks.push(`MCP ${desktop?'desktop':'full'} tools discovery + all tool dispatch, mock failures + list success + invalid schema`);}
{const server=makeServer(manager,{desktop:true,desktopQueue:true});const client=new Client({name:'queue-fixture',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);assert.equal(client.getServerCapabilities().experimental.codecangCallbackQueue.version,1);assert.deepEqual((await client.listTools()).tools.map(tool=>tool.name).sort(),Object.keys(args).sort());await client.close();await server.close();checks.push('MCP queue capability schema and desktop queue tools validated by actual SDK');}
const {projectRoot}=await import('../components/dsh-bridge/dist/src/config.mjs');assert.equal(projectRoot,path.resolve('components/dsh-bridge/dist'));const {yamlParser}=await import('../components/dsh-bridge/dist/src/provider-sources.mjs');const yaml=yamlParser({home:tmp});assert.equal(yaml('a: 42').a,42);checks.push('import.meta project root + dynamic yaml createRequire preserved');
const {startHttpMcp}=await import('../components/dsh-bridge/dist/src/http-mcp.mjs');const listener=await startHttpMcp(tmp,()=>makeServer(manager,{desktop:true}));try{const conf=JSON.parse(fs.readFileSync(path.join(tmp,'http.json')));const url=`http://127.0.0.1:${conf.port}/mcp`;assert.equal((await fetch(url,{method:'POST'})).status,401);assert.equal((await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+conf.token,Origin:'https://invalid.example'}})).status,403);const headers={Authorization:'Bearer '+conf.token,'Content-Type':'application/json',Accept:'application/json, text/event-stream'};const r=await fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});assert.equal(r.status,200);assert.equal((await r.json()).result.tools.length,Object.keys(args).length-2);checks.push('bundled HTTP transport tools/list + auth/origin rejection');}finally{await listener.close();}
const {WebSocketServer}=await import('../components/dsh-bridge/node_modules/ws/wrapper.mjs');const {WebClient,authenticateWeb}=await import('../components/dsh-bridge/dist/src/web-client.mjs');const web=http.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({result:{ok:true,value:42}}));});const wss=new WebSocketServer({server:web});wss.on('connection',socket=>socket.on('message',raw=>{const x=JSON.parse(raw);socket.send(JSON.stringify({type:x.endpoint==='bad'?'error':'item',streamId:x.streamId,value:42,error:{code:'FIXTURE',message:'expected'}}));}));await new Promise(r=>web.listen(0,'127.0.0.1',r));const wc=new WebClient({origin:`http://127.0.0.1:${web.address().port}`,cookie:'synthetic=1'});try{await wc.connect(()=>{});assert.equal(await wc.rpc('fixture',{}),42);assert.equal(await wc.subscribe('ok',{},()=>{}),42);await assert.rejects(wc.subscribe('bad',{},()=>{}),/FIXTURE/);await assert.rejects(authenticateWeb('http://unsafe.example/'),/HTTPS/);checks.push('bundled ws handshake + mux success/error + HTTP RPC + insecure-remote rejection');}finally{wc.close();wss.close();await new Promise(r=>web.close(r));}
const bad=spawnSync(process.execPath,['components/dsh-bridge/dist/src/light-entry.mjs'],{encoding:'utf8',env:process.env,windowsHide:true});assert.equal(bad.status,2);checks.push('installed entry rejects invalid launch without daemon startup');
fs.writeFileSync('.tmp/dsh-bundle-runtime/results.json',JSON.stringify({checks},null,2));console.log(checks.join('\n'));
