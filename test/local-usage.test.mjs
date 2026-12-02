import test from 'node:test';
import assert from 'node:assert/strict';
import {parseLocalCodexUsage as parse,mergeLocalCodexUsage as merge} from '../src/local-usage.mjs';
const id='11111111-1111-4111-8111-111111111111';
const meta=extra=>({type:'session_meta',payload:{id,source:'cli',...extra}});
const context=model=>({type:'turn_context',payload:{model}});
const token=(n,extra={})=>({timestamp:'2030-01-01T01:00:00Z',type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{input_tokens:n,output_tokens:0,total_tokens:n,cached_input_tokens:0,reasoning_output_tokens:0,...extra},last_token_usage:{total_tokens:999999}}}});
const run=records=>parse(records,{sourceId:'synthetic-A'});
test('first snapshot is baseline, repeated totals and last are not additions',()=>{
 const result=run([meta(),context('m'),token(100),token(100),token(105)]);
 assert.equal(result.snapshot.totalTokens,105);assert.equal(result.duplicateEvents,1);assert.equal(result.increments.length,1);assert.equal(result.increments[0].tokens.totalTokens,5);assert.equal(result.increments[0].tokens.cacheWriteInputTokens,null);
});
test('model and rate-limit switches do not reset cumulative baseline',()=>{
 const a=token(10),b=token(15);a.payload.rate_limits={limit_id:'a'};b.payload.rate_limits={limit_id:'b'};
 const result=run([meta(),context('first'),token(0),a,context('second'),b]);
 assert.deepEqual(result.increments.map(e=>[e.model,e.tokens.totalTokens]),[['first',10],['second',5]]);
});

test('unbound legacy context does not assign its model to a later turn without its own context',()=>{
 const result=run([meta(),context('older'),token(0),{type:'event_msg',payload:{type:'task_started',turn_id:'new-turn'}},token(5)]);
 assert.equal(result.increments[0].turnId,'new-turn');assert.equal(result.increments[0].model,null);
});
test('reset, historical replay, parent and continuation defer attribution',()=>{
 for(const records of [[meta(),token(5),token(9),token(5)],[meta(),token(5),token(9),token(2)],[meta({forked_from_id:id}),token(0),token(9)],[meta({history_mode:'paginated',history_base:{thread_id:id}}),token(0),token(9)]]){
 const r=run(records);assert.equal(r.attribution,'deferred');assert.deepEqual(r.increments,[]);
 }
});
test('missing, invalid and overflow tokens stay unknown, only observed differences exported',()=>{
 const r=run([meta(),token(Number.MAX_SAFE_INTEGER+1),token(0),token(3)]);
 assert.equal(r.increments[0].model,null);assert.equal(r.increments[0].tokens.totalTokens,3);
 assert.equal(run([meta(),token(-1)]).snapshot.totalTokens,null);
 assert.equal(run([meta(),{type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{total_tokens:3}}}}]).snapshot,null);
});
test('complete EOF accepted; incomplete/invalid lines diagnosed with no raw text retained',()=>{
 const json=[meta(),token(0),token(2)].map(x=>JSON.stringify(x)).join('\n');assert.equal(parse(json,{sourceId:'fixture'}).snapshot.totalTokens,2);
 const r=parse(json+'\n{"secret":',{sourceId:'fixture'});assert.equal(r.attribution,'deferred');assert.ok(r.diagnosticCounts['incomplete-tail']);assert.ok(!JSON.stringify(r).includes('secret'));
});
test('source identity dedup replaces; overlapping sources never summed',()=>{
 const a=run([meta(),token(1)]),b=run([meta(),token(2)]),c=parse([meta(),token(3)],{sourceId:'synthetic-B'});
 const r=merge([a,b,c]);assert.equal(r.sessions.length,2);assert.equal(r.sessions[0].snapshot.totalTokens,2);assert.deepEqual(r.overlappingThreadIds,[id]);assert.equal(r.totalTokens,null);
});
test('WB and tool usage excluded; new unsupported records do not masquerade as zero',()=>{
 const r=run([meta({source:'workbuddy'}),token(123)]);assert.equal(r.snapshot,null);assert.equal(r.tokenEvents,0);assert.deepEqual(r.increments,[]);
 const q=run([meta(),{type:'response_item',payload:{usage:{total_tokens:123},text:'dsh'}},{type:'event_msg',payload:{type:'token_usage_record',usage:{total_tokens:99}}}]);assert.equal(q.snapshot,null);assert.ok(q.diagnosticCounts['usage-record-not-supported']);
});

test('Only declared 0.157.1 missing cache-write uses protocol default; null remains unknown',()=>{
 const known=run([meta({cli_version:'0.157.1'}),context('m'),token(0),token(3)]);assert.equal(known.increments[0].tokens.cacheWriteInputTokens,0);assert.match(known.compatibilityNotice,/逐条/);
 for(const version of ['', '0.156.0', '0.158.0'])assert.equal(run([meta({cli_version:version}),token(3)]).snapshot.cacheWriteInputTokens,null);
 assert.equal(run([meta({cli_version:'0.157.1'}),token(3,{cache_write_input_tokens:null})]).snapshot.cacheWriteInputTokens,null);
 assert.equal(run([meta({parent_thread_id:'22222222-2222-4222-8222-222222222222'}),token(0),token(3)]).attribution,'deferred');
});

test('explicit fresh first request anchors zero only with identical complete last and total',()=>{
 const tid='turn-safe';const full={input_tokens:10,cached_input_tokens:2,cache_write_input_tokens:0,output_tokens:3,reasoning_output_tokens:1,total_tokens:13};
 const start={type:'event_msg',timestamp:'2030-01-01T00:00:00Z',payload:{type:'task_started',turn_id:tid}};
 const ctx={type:'turn_context',payload:{turn_id:tid,model:'m'}};
 const usage={type:'event_msg',timestamp:'2030-01-01T00:00:01Z',payload:{type:'token_count',info:{total_token_usage:full,last_token_usage:full}}};
 const done={type:'event_msg',timestamp:'2030-01-01T00:00:02Z',payload:{type:'task_complete',turn_id:tid}};
 const result=run([meta(),start,ctx,usage,done]);assert.equal(result.increments[0].tokens.totalTokens,13);assert.equal(result.turns[0].coverageComplete,true);
 const empty={...usage,payload:{type:'token_count',info:null}};
 const placeholder=run([meta(),start,ctx,empty,usage,done]);assert.equal(placeholder.turns[0].coverageComplete,true);
 const broken=run([meta(),start,ctx,usage,{...usage,payload:{...usage.payload,info:{total_token_usage:{...full,total_tokens:null},last_token_usage:full}}},done]);assert.equal(broken.turns[0].coverageComplete,false);
 for(const records of [[meta(),ctx,usage,done],[meta({parent_thread_id:id}),start,ctx,usage,done],[meta({history_base:1}),start,ctx,usage,done],[meta(),start,ctx,{...usage,payload:{...usage.payload,info:{total_token_usage:full,last_token_usage:{...full,total_tokens:4}}}},done],[meta(),start,ctx,usage]]){const r=run(records);assert.ok(r.turns.every(t=>!t.coverageComplete));}
});

test('subagent lineage accepted only for own timestamped exact request deltas, copied prefixes deferred',()=>{
 const t='child-turn',full={input_tokens:10,cached_input_tokens:2,cache_write_input_tokens:0,output_tokens:3,reasoning_output_tokens:1,total_tokens:13};
 const m=meta({parent_thread_id:id,timestamp:'2030-01-01T00:00:00Z',source:{subagent:{thread_spawn:{parent_thread_id:id}}}});
 const start={type:'event_msg',timestamp:'2030-01-01T00:00:01Z',payload:{type:'task_started',turn_id:t}},ctx={type:'turn_context',payload:{turn_id:t,model:'m'}};
 const u={type:'event_msg',timestamp:'2030-01-01T00:00:02Z',payload:{type:'token_count',info:{total_token_usage:full,last_token_usage:full}}},done={type:'event_msg',timestamp:'2030-01-01T00:00:03Z',payload:{type:'task_complete',turn_id:t}};
 const good=run([m,start,ctx,u,done]);assert.equal(good.turns[0].coverageComplete,true);assert.equal(good.increments[0].tokens.totalTokens,13);
 for(const records of [[m,start,ctx,{...u,timestamp:'2029-12-31T23:59:59Z'},done],[m,start,ctx,{...u,payload:{...u.payload,info:{total_token_usage:full,last_token_usage:{...full,input_tokens:1}}}},done],[{...m,payload:{...m.payload,history_base:1}},start,ctx,u,done],[m,ctx,u,done]]){const r=run(records);assert.equal(r.increments.length,0);assert.ok(r.turns.every(x=>!x.coverageComplete));}
});

test('forked subagent ignores copied parent IDs, models and counters until its own settings',()=>{
 const parent='22222222-2222-4222-8222-222222222222',time='2030-01-01T00:00:00Z';
 const root=meta({parent_thread_id:parent,forked_from_id:parent,timestamp:time,model_provider:'p',source:{subagent:{thread_spawn:{parent_thread_id:parent}}}});
 const event=(type,fields)=>({type:'event_msg',timestamp:'2030-01-01T00:00:01Z',payload:{type,...fields}});
 const settings=thread_id=>event('thread_settings_applied',{thread_id,thread_settings:{model:'child-model',model_provider_id:'child-route'}});
 const full={input_tokens:6,cached_input_tokens:1,cache_write_input_tokens:0,output_tokens:2,reasoning_output_tokens:1,total_tokens:8};
 const child=[event('task_started',{turn_id:'child'}),event('token_count',{info:{last_token_usage:full,total_token_usage:full}}),event('task_complete',{turn_id:'child'})];
 const prefix=[root,meta({id:parent}),settings(parent),event('task_started',{turn_id:'parent'}),context('parent-model'),token(80),event('task_complete',{turn_id:'parent'})];
 const original=[...prefix,settings(id),...child];
 for(const result of [run(original),run(Buffer.from('\ufeff'+original.map(r=>JSON.stringify(r)).join('\n')))]){
  assert.deepEqual(result.turns.map(t=>[t.turnId,t.model,t.provider,t.coverageComplete]),[['child','child-model','child-route',true]]);
  assert.equal(result.increments[0].tokens.totalTokens,8);
 }
 const noMarker=run([...prefix,...child]);assert.equal(noMarker.attribution,'deferred');assert.deepEqual(noMarker.turns,[]);
 const contradictory=run([...prefix,settings(id),child[0],event('token_count',{info:{last_token_usage:{...full,total_tokens:2},total_token_usage:full}}),child[2]]);
 assert.equal(contradictory.attribution,'deferred');assert.deepEqual(contradictory.increments,[]);
});

test('child response records select own identified requests once, including forks with an inherited counter',()=>{
 const parent='22222222-2222-4222-8222-222222222222',date='2030-01-01T00:00:01Z';
 const own=meta({parent_thread_id:parent,forked_from_id:parent,source:{subagent:{thread_spawn:{parent_thread_id:parent}}}});
 const record=(thread_id,response_id,end,amount)=>({type:'token_usage_record',timestamp:date,payload:{thread_id,response_id,turn_id:'turn',
   model:'child-model',usage:{input_tokens:amount-2,output_tokens:2,cached_input_tokens:0,reasoning_output_tokens:1,cache_write_input_tokens:0,total_tokens:amount},thread_token_usage:{total_tokens:end}}});
 const a=record(id,'a',8,8),b=record(id,'b',18,10);
 const rows=[own,record(parent,'parent-response',1000,1000),a,a,b];
 const result=run(rows);
 assert.deepEqual(result.increments.map(row=>row.tokens.totalTokens),[8,10]);assert.equal(result.requests.length,2);assert.equal(result.receiptCoverage,true);
 const partial=run([own,record(id,'c',1020,20)]);assert.deepEqual(partial.increments.map(row=>row.tokens.totalTokens),[20]);assert.equal(partial.receiptCoverage,false);
});
