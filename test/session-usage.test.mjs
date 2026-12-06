import assert from 'node:assert/strict';
import test from 'node:test';
import { mountSessionUsage } from '../public/ui/session-usage.js';
import { createDocument } from './mini-dom.mjs';

test('session totals follow only the selected parent and distinguish missing child counters from zero',async()=>{
  const doc=createDocument(),nodes=new Map();
  doc.getElementById=id=>{
    if(!nodes.has(id))nodes.set(id,doc.createElement('div'));
    return nodes.get(id);
  };
  const reads=[];
  const view=mountSessionUsage(doc,(id,history)=>new Promise(resolve=>reads.push({id,history,resolve})));
  const text=id=>nodes.get(id).textContent;
  const settled=()=>new Promise(resolve=>setImmediate(resolve));
  const main={totalTokens:100,inputTokens:80,cachedInputTokens:20,outputTokens:20};
  const childUsage={count:1,measuredCount:1,total:{totalTokens:50,inputTokens:40,cachedInputTokens:28,outputTokens:10}};
  view.update('parent',main);
  view.refreshFor('unrelated');
  assert.deepEqual(reads.map(r=>r.id),['parent']);
  reads[0].resolve({usd:0.01,coveredTokens:150,childUsage});await settled();
  assert.equal(text('session-token-total'),'150 tok');
  assert.equal(text('session-cache-hit'),'40.0%');
  assert.equal(text('session-input'),'72 tok');
  assert.equal(text('session-main-tokens'),'100 tok');
  assert.equal(text('session-child-tokens'),'50 tok');
  view.refreshFor('parent');
  assert.equal(reads[1].history,false);
  reads[1].resolve({usd:null,coveredTokens:0,childUsage:{...childUsage,count:2,tokenPartial:true}});await settled();
  assert.equal(text('session-token-total'),'≥ 150 tok');
  assert.equal(text('session-child-tokens'),'≥ 50 tok');
  assert.equal(text('session-cache-hit'),'已知记录 40.0%');
  assert.equal(text('session-input'),'≥ 72 tok');
  assert.equal(text('session-cached'),'≥ 48 tok');
  assert.equal(text('session-output'),'≥ 30 tok');
  assert.match(text('session-child-status'),/1 \/ 2/);
  assert.doesNotMatch(text('session-cost-status'),/个子代理的用量/);
  view.refreshFor('parent');
  view.update('another',null);
  reads[3].resolve({usd:null,childUsage:{count:1,measuredCount:0,total:null,tokenPartial:true}});await settled();
  reads[2].resolve({usd:999,coveredTokens:150,childUsage});await settled();
  assert.equal(text('session-token-total'),'—');
  assert.equal(text('session-child-tokens'),'—');
  assert.equal(text('session-cost'),'—');
});

test('partial fields preserve only paired cache counters and distinguish an unfinished history scan',async()=>{
  const doc=createDocument(),nodes=new Map();
  doc.getElementById=id=>{if(!nodes.has(id))nodes.set(id,doc.createElement('div'));return nodes.get(id);};
  const childUsage={count:2,measuredCount:2,total:{totalTokens:90,inputTokens:null,cachedInputTokens:18,outputTokens:null},
    breakdowns:[{inputTokens:40,cachedInputTokens:10,outputTokens:5},{inputTokens:null,cachedInputTokens:8,outputTokens:null}],
    discoveryPartial:true,discoveryReason:'任务历史返回了重复的分页位置。',tokenPartial:true};
  const view=mountSessionUsage(doc,async()=>({usd:null,coveredTokens:0,childUsage}));
  view.update('reopened',{totalTokens:20,inputTokens:10,cachedInputTokens:5,outputTokens:10});
  await new Promise(resolve=>setImmediate(resolve));
  const text=id=>nodes.get(id).textContent;
  assert.equal(text('session-cache-hit'),'已知记录 30.0%');
  assert.equal(text('session-input'),'≥ 35 tok');
  assert.equal(text('session-cached'),'≥ 23 tok');
  assert.equal(text('session-output'),'≥ 15 tok');
  assert.equal(text('session-child-status'),'任务历史返回了重复的分页位置。');
  assert.doesNotMatch(text('session-cost-status'),/分页位置/);
});

test('a pending live refresh keeps the last priced snapshot including compaction until the next result',async()=>{
  const doc=createDocument(),nodes=new Map(),reads=[];
  doc.getElementById=id=>{if(!nodes.has(id))nodes.set(id,doc.createElement('div'));return nodes.get(id);};
  const view=mountSessionUsage(doc,()=>new Promise(resolve=>reads.push(resolve)));
  const counters=n=>({totalTokens:n,inputTokens:n,cachedInputTokens:n,outputTokens:0});
  const snapshot=n=>({mainTotal:counters(n),coveredTokens:n,usd:1,childUsage:{count:0,measuredCount:0}});
  const text=id=>nodes.get(id).textContent,settle=()=>new Promise(r=>setImmediate(r));
  view.update('root',counters(90));
  reads.shift()(snapshot(100));await settle();
  view.update('root',counters(120));view.update('root',counters(130));
  assert.equal(text('session-main-tokens'),'100 tok');
  assert.doesNotMatch(text('session-cost'),/已知部分/);
  reads.shift()(snapshot(130));await settle();
  assert.equal(text('session-token-total'),'130 tok');
  assert.doesNotMatch(text('session-cost'),/已知部分/);
  reads.shift()({...snapshot(140),partial:true,coveredTokens:130,reason:'model-a · 缺少参考单价（1 条记录）'});await settle();
  assert.match(text('session-cost'),/已知部分/);
  assert.match(text('session-cost-status'),/model-a.*10 个 token/);
});
