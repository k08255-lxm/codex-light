// Integration fixture. Run with the path to an installed DeepSeek Harness.exe.
// Only the loopback fixture receives requests. All settings and credentials are synthetic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {once} from 'node:events';
import {BundledDshBridge} from '../src/dsh-connection.mjs';
import {reviewDshModel} from '../src/dsh-model-review.mjs';
import {reviewDshApproval} from '../src/dsh-approval-review.mjs';

const exe=process.argv[2],root=fs.mkdtempSync(path.join(os.tmpdir(),'codecang-review-'));
const bundle=new BundledDshBridge({stateRoot:root,home:root,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}});
const records=[],sentinel=path.join(root,'must-not-exist');
let scenario='allow';
let stopped;
const server=http.createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const body=JSON.parse(Buffer.concat(chunks));
  records.push(body);
  if(req.url==='/v1/messages'){
    assert.equal(req.headers['x-api-key'],'official-fixture-key');
    assert.equal(body.model,'deepseek-flash');assert.equal(body.tools?.length??0,0);
    const content=body.messages.at(-1).content;
    const input=JSON.parse(typeof content==='string'?content:content.map(block=>block.text).join(''));
    const verdict=JSON.stringify({requestId:input.requestId,outcome:'deny',rationale:'超出本次授权。'});
    const event=(type,data)=>'event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(event('message_start',{message:{id:'msg-fixture',type:'message',role:'assistant',model:body.model,
      content:[],stop_reason:null,usage:{input_tokens:10,output_tokens:0}}})+
      event('content_block_start',{index:0,content_block:{type:'text',text:''}})+
      event('content_block_delta',{index:0,delta:{type:'text_delta',text:verdict}})+event('content_block_stop',{index:0})+
      event('message_delta',{delta:{stop_reason:'end_turn'},usage:{output_tokens:8}})+event('message_stop',{}));return;
  }
  assert.equal(req.headers.authorization,'Bearer local-fixture-key');
  assert.equal(req.url,'/v1/chat/completions');
  assert.ok(['review-model','chosen-reviewer'].includes(body.model));
  assert.equal(body.tools?.length??0,0);
  assert.equal(body.messages.length,2);
  assert.ok(!JSON.stringify(body).includes('local-fixture-key'));
  const content=body.messages.at(-1).content;
  const input=JSON.parse(typeof content==='string'?content:content.map(block=>block.text).join(''));
  if(scenario==='auth'){res.writeHead(401);res.end('unauthorized');return;}
  if(scenario==='timeout'){res.once('close',()=>stopped?.());return;}
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const data={requestId:scenario==='wrongId'?'incorrect':input.requestId,outcome:scenario==='deny'?'deny':'allow',rationale:'测试端点确认范围。'};
  const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta,finish_reason}]})+'\n\n';
  res.end(frame({role:'assistant',content:scenario==='malformed'?'invalid':JSON.stringify(data)})+frame({},'stop')+'data: [DONE]\n\n');
});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  fs.mkdirSync(bundle.configDir,{recursive:true});fs.mkdirSync(bundle.stateDir,{recursive:true});
  const home=path.join(root,'home'),source=path.join(home,'profiles','desktop','cordis.patch.yml');
  fs.mkdirSync(path.dirname(source),{recursive:true});
  fs.writeFileSync(source,JSON.stringify([{id:'llm-pi-ai',config:{providers:{fixture:{apiKeyEnv:'REVIEW_FIXTURE_KEY',api:'openai-completions',
    baseURL:'http://127.0.0.1:'+server.address().port+'/v1',models:['review-model','chosen-reviewer'].map(id=>({id,name:id,contextWindow:16000,maxTokens:2048}))}}}}]));
  fs.writeFileSync(path.join(home,'.credentials.yaml'),'version: 1\nrefs:\n  REVIEW_FIXTURE_KEY: local-fixture-key\n  DEEPSEEK_API_KEY: official-fixture-key\n',{mode:0o600});
  fs.writeFileSync(path.join(bundle.configDir,'installation.json'),JSON.stringify({owner:'codex-light',root:bundle.root,state:bundle.stateDir,
    env:{DSH_HOME:home,DSH_DESKTOP_EXECUTABLE:exe,DSH_DESKTOP_PROVIDER_CONFIG:source}}));
  const command='echo fixture > "'+sentinel+'"';
  const options={taskId:'managed-child',requestId:'pending-approval',tool:'pwsh',command,reason:'Inspect the test request',cwd:root,
    task:'Review the fixture',rootEvidence:'Inspect the isolated test request.',
    reviewAction:{tool:'pwsh',command,workdir:root,requestedPermission:'danger-full-access'},permission:'workspace-write',provider:'fixture',model:'review-model',timeoutMs:12000};
  for(const [mode,expected] of [['allow','allow'],['deny','deny'],['wrongId','undetermined'],['malformed','undetermined'],['auth','undetermined']]){
    scenario=mode;const before=records.length;
    const result=await reviewDshModel(bundle,options);
    assert.equal(records.length,before+1,JSON.stringify(result));
    assert.equal(result.outcome,expected,JSON.stringify(result));assert.equal(result.provider,'fixture');assert.equal(result.model,'review-model');
    assert.equal(result.requestId,options.requestId);assert.notEqual(result.reviewId,options.requestId);
    if(mode==='auth')assert.match(result.rationale,/凭据/);
    assert.ok(!fs.existsSync(sentinel));console.log(mode,result.outcome);
  }
  scenario='allow';
  for(const reviewer of [{mode:'current-model'},{mode:'selected-model',provider:'fixture',model:'chosen-reviewer'}]){
    const expected=reviewer.model??options.model;
    const receipt=await reviewDshApproval({rpc:null,bundle,reviewer,request:options});
    assert.equal(receipt.outcome,'allowed-once');assert.equal(receipt.model,expected);assert.equal(records.at(-1).model,expected);
  }
  const before=records.length;
  for(const override of [{model:'unlisted'},{task:'Contains local-fixture-key'},{command:'API_KEY=private-example-token'},{permission:'unknown'},
    {rootEvidence:undefined},{reviewAction:undefined},{reviewAction:{...options.reviewAction,command:'different command'}}]){
    assert.equal((await reviewDshModel(bundle,{...options,...override})).outcome,'undetermined');
  }
  assert.equal(records.length,before);
  scenario='timeout';
  const controller=new AbortController(),onRequest=()=>setTimeout(()=>controller.abort(),50);
  const disconnected=new Promise(resolve=>stopped=resolve);
  server.once('request',onRequest);
  assert.equal((await reviewDshModel(bundle,{...options,signal:controller.signal})).outcome,'undetermined');
  await Promise.race([disconnected,new Promise((_,reject)=>setTimeout(()=>reject(Error('Provider connection remained open')),2000).unref())]);
  assert.equal(records.length,before+1);assert.ok(!fs.existsSync(sentinel));
  const timed=await reviewDshModel(bundle,{...options,timeoutMs:3000});
  assert.equal(timed.outcome,'undetermined');assert.match(timed.rationale,/超时/);
  scenario='deny';bundle.env.DEEPSEEK_BASE_URL='http://127.0.0.1:'+server.address().port;
  const native=await reviewDshModel(bundle,{...options,provider:'deepseek-official',model:'deepseek-flash'});
  assert.equal(native.outcome,'deny',JSON.stringify(native));assert.equal(records.length,before+3);
  assert.equal(fs.existsSync(path.join(home,'sessions')),false);
  console.log('official Messages deny; unknown route, missing evidence, sensitive inputs, cancellation, timeout, no tools, no session history, sentinel unchanged');
}finally{server.closeAllConnections();server.close();fs.rmSync(root,{recursive:true,force:true});}
