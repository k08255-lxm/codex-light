import test from 'node:test';import assert from 'node:assert/strict';import {StatisticsService} from '../src/statistics.mjs';import {PricingService} from '../src/pricing.mjs';
const tokens={inputTokens:763854,cachedInputTokens:738304,cacheWriteInputTokens:0,outputTokens:10005,reasoningOutputTokens:2873,totalTokens:773859};
function fixture(){const s=new StatisticsService({pricing:new PricingService()});const key=JSON.stringify(['thread','turn']);s.rows.set(key,{id:key,kind:'turn',source:'light-events',threadId:'thread',turnId:'turn',model:'m',provider:'custom',status:'completed',tokens:{...tokens,outputTokens:9955,totalTokens:773809},tokensComplete:false,unknownTokenFields:[],account:{label:'keep'},performance:{}});const session={threadId:'thread',attribution:'observed-differences-only',turns:[{turnId:'turn',model:'m',provider:'custom',status:'completed',coverageComplete:true}],increments:[{turnId:'turn',model:'m',provider:'custom',tokens}]};return{s,key,session};}
test('verified same native turn replaces incomplete observed counts without summing or changing account',()=>{const{s,key,session}=fixture();const result=s.importLocal({sessions:[session]});assert.equal(result.recovered.tokenRows,1);assert.deepEqual(s.rows.get(key).tokens,tokens);assert.equal(s.rows.get(key).account.label,'keep');assert.equal(s.rows.get(key).tokenSource,'verified-local-turn');assert.equal(s.localRows[0].tokensComplete,true);});
test('unknown coverage, duplicate proof, mismatched identity, active turn and lower recovered counters never rewrite live usage',()=>{for(const mode of ['unknown','duplicate','provider','active','lower']){const{s,key,session}=fixture();if(mode==='unknown')session.turns[0].coverageComplete=false;if(mode==='provider')session.turns[0].provider='other';if(mode==='active')s.rows.get(key).status='inProgress';if(mode==='lower')session.increments[0].tokens={...tokens,outputTokens:100};const before=JSON.stringify(s.rows.get(key));s.importLocal({sessions:mode==='duplicate'?[session,session]:[session]});assert.equal(JSON.stringify(s.rows.get(key)),before,mode);}});

import {createServer} from '../src/server.mjs';import {DemoClient} from '../src/demo.mjs';
import {parseLocalCodexUsage} from '../src/local-usage.mjs';
test('response receipts recover compaction and owned guardian calls once across shifted live counters',()=>{
 const root='11111111-1111-4111-8111-111111111111',turn='22222222-2222-4222-8222-222222222222';
 const child='33333333-3333-4333-8333-333333333333',timestamp='2026-12-05T03:30:00.000Z';
 const usage=n=>({input_tokens:n-1,output_tokens:1,cached_input_tokens:0,cache_write_input_tokens:0,reasoning_output_tokens:0,total_tokens:n});
 const rec=(type,payload)=>({timestamp,type,payload});
 const event=(type,extra)=>rec('event_msg',{type,...extra});
 const response=(thread_id,turn_id,response_id,end,n,extra)=>rec('token_usage_record',{thread_id,turn_id,response_id,
  model:thread_id===child?'codex-auto-review':'m',thread_token_usage:{total_tokens:end},usage:usage(n),...extra});
 const live=(n,end)=>event('token_count',{info:{last_token_usage:usage(n),total_token_usage:usage(end)}});
 const compact=response(root,turn,'compact',30,20);
 const parent=parseLocalCodexUsage([rec('session_meta',{id:root}),event('task_started',{turn_id:turn}),response(root,turn,'first',10,10),live(10,10),
  compact,rec('compacted',{compaction_response_id:'compact'}),compact,response(root,turn,'last',60,30),live(30,40),event('task_complete',{turn_id:turn})],{sourceId:'root'});
 const review=(rootTurn)=>parseLocalCodexUsage([rec('session_meta',{id:child,parent_thread_id:root,source:{subagent:{other:'guardian'}}}),
  response(child,'review','review-1',5,5,{session_id:root,root_turn_id:rootTurn})],{sourceId:'review'});
 const s=new StatisticsService({pricing:new PricingService(),now:()=>Date.parse(timestamp)});
 s.setAccount({type:'chatgpt',email:'fixture@example.test'});
 s.observe({method:'turn/started',params:{threadId:root,turn:{id:turn}}});
 for(const [end,n] of [[10,10],[40,30]]){
  const u=parent.requests.find(r=>r.liveEndTokens===end);
  s.rememberRequest({threadId:root,turnId:turn,endTokens:end,tokens:u.tokens,model:'m',timestamp,serviceTier:'default'});
 }
 s.importLocal({sessions:[parent,review(child)]});
 assert.equal(s.query({detailLevel:'request'}).totals.requestCount,3);
 const scan={sessions:[parent,review(turn)]};
 for(let i=0;i<2;i++){
  s.importLocal(scan);
  const result=s.query({scope:'light',detailLevel:'request'});
  assert.equal(result.totals.requestCount,4);assert.equal(result.totals.totalTokens,65);
  assert.equal(result.totals.turnCount,1);assert.equal(result.models.find(m=>m.model==='codex-auto-review').totalTokens,5);
  assert.equal(result.accounts.length,1);
 }
});
test('slow account RPC cannot block local statistics query',async t=>{const client=new DemoClient();const app=await createServer({client,demo:false});await app.started;t.after(()=>app.close());app.rpc.connected=true;let resolveAccount;app.rpc.call=async method=>method==='account/read'?new Promise(r=>resolveAccount=r):{};const started=performance.now();const response=await fetch(app.origin+'/api/statistics/query',{method:'POST',headers:{Authorization:'Bearer '+app.token,'Content-Type':'application/json'},body:JSON.stringify({scope:'local'})});assert.equal(response.status,200);assert.ok(performance.now()-started<1500);resolveAccount?.({account:null});});
