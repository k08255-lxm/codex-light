import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocument, visibleText } from './mini-dom.mjs';
import { mountConversation } from '../public/activity-feed.js';
import { TurnLedger, buildTurns,historyEntry } from '../public/state.js';
import { DshTaskStore, dshTaskLifecycleNotices } from '../public/dsh.js';

// A parent call that reports a DSH lifecycle in the conversation itself.
const dshCall=(id,tool,args,result,status='completed')=>({id,type:'mcpToolCall',server:'dsh_subagent',tool,arguments:args,status,result:{structuredContent:result}});
const user=(id,turnId,text)=>({id,type:'userMessage',content:[{type:'text',text}],_turnId:turnId,_complete:true});
const agent=(id,turnId,text)=>({id,type:'agentMessage',text,_turnId:turnId,_complete:true});

function mount({items=[],store,threadId='parent',onOpenAgent}={}){
  const document=createDocument(),host=document.createElement('div');document.body.append(host);
  const opened=[];
  const view=mountConversation(host,{getCwd:()=>'C:/proj',getThreadId:()=>threadId,
    onOpenAgent:(id,kind,taskTurn)=>{opened.push({id,kind});onOpenAgent?.(id,kind,taskTurn);},
    getAgentNotices:()=>dshTaskLifecycleNotices(store,threadId)});
  const ledger=new TurnLedger();
  const render=()=>view.render(buildTurns(items,ledger));
  return {document,host,view,opened,render,ledger};
}
const notices=host=>host.querySelectorAll('.agent-lifecycle-event');
const storeWith=(threadId,rows)=>{const store=new DshTaskStore();store.reset(threadId);for(const row of rows)store.ingestLiveStatus(threadId,row.agent_id,row,{checkedAt:row.updated_at});return store;};

test('a finished task of this thread appears once in the conversation and opens its detail',()=>{
  const store=storeWith('parent',[{agent_id:'child',name:'DSH reviewer',status:'completed',updated_at:'2026-12-06T06:00:00.000Z'}]);
  const h=mount({items:[user('u','t','跑一下')],store});
  h.render();
  const rows=notices(h.host);
  assert.equal(rows.length,1);
  assert.match(visibleText(rows[0]),/DSH reviewer/);
  assert.match(visibleText(rows[0]),/已完成/);
  rows[0].click();
  assert.deepEqual(h.opened,[{id:'child',kind:'dsh'}]);
  // The record carries no subagent prose; it is the existing lightweight status card.
  assert.doesNotMatch(visibleText(h.host),/长篇总结/);
  assert.equal(h.host.querySelectorAll('.agent-reply').length,0);
});

test('confirmed running tasks appear before a terminal receipt and unknown states stay hidden',()=>{
  const store=storeWith('parent',[
    {agent_id:'a',name:'A',status:'completed',updated_at:'2026-12-06T06:00:00.000Z'},
    {agent_id:'b',name:'B',status:'error',updated_at:'2026-12-06T06:01:00.000Z'},
    {agent_id:'c',name:'C',status:'interrupted',updated_at:'2026-12-06T06:02:00.000Z'},
    {agent_id:'d',name:'D',status:'running',updated_at:'2026-12-06T06:03:00.000Z'},
    {agent_id:'e',name:'E',status:'',updated_at:'2026-12-06T06:04:00.000Z'},
  ]);
  const h=mount({items:[user('u','t','跑一下')],store});
  h.render();
  const shown=notices(h.host).map(node=>visibleText(node));
  assert.equal(shown.length,4);
  const byName=name=>shown.find(text=>text.startsWith(name));
  assert.match(byName('A'),/已完成/);
  assert.match(byName('B'),/出错/);
  assert.match(byName('C'),/已中断/);
  assert.match(byName('D'),/进行中/);
  assert.equal(byName('E'),undefined);
});

test('a task of another thread never reaches this conversation',()=>{
  const store=storeWith('other',[{agent_id:'foreign',name:'Foreign',status:'completed',updated_at:'2026-12-06T06:00:00.000Z'}]);
  const h=mount({items:[user('u','t','跑一下')],store,threadId:'parent'});
  h.render();
  assert.equal(notices(h.host).length,0);
  // Switching the store to this thread still shows nothing until a task of this thread ends.
  store.reset('parent');
  h.render();
  assert.equal(notices(h.host).length,0);
  store.ingestLiveStatus('parent','mine',{agent_id:'mine',name:'Mine',status:'completed',updated_at:'2026-12-06T07:00:00.000Z'},{checkedAt:'2026-12-06T07:00:00.000Z'});
  h.render();
  assert.equal(notices(h.host).length,1);
  assert.match(visibleText(notices(h.host)[0]),/Mine[\s\S]*已完成/);
});

test('a later wait receipt does not duplicate the previously observed ending',()=>{
  const store=storeWith('parent',[{agent_id:'child',name:'Child',status:'completed',updated_at:'2026-12-06T06:00:00.000Z'}]);
  const items=[user('u','t','跑一下')];
  const h=mount({items,store});
  h.render();
  assert.equal(notices(h.host).length,1);
  // The parent later calls dsh_wait and the receipt lands in the conversation.
  items.push(dshCall('call-wait','dsh_wait',{agent_id:'child'},{agent_id:'child',name:'Child',status:'completed'}));
  h.render();
  assert.equal(notices(h.host).length,1,'the receipt describes the same run');
  assert.match(visibleText(h.host),/Child[\s\S]*已完成/);
});

test('an older status-only bridge preserves an observed ending when the same agent resumes',()=>{
  const store=storeWith('parent',[{agent_id:'child',name:'Child',status:'completed',updated_at:'2026-12-06T06:00:00.000Z'}]);
  const items=[user('u','t','跑一下')];
  const h=mount({items,store});
  h.render();
  assert.equal(notices(h.host).length,1);
  // The second dispatch has an inline receipt and the earlier ending remains in history.
  items.push(dshCall('call-follow','dsh_followup',{agent_id:'child'},{agent_id:'child',name:'Child',status:'running'}));
  store.ingestLiveStatus('parent','child',{agent_id:'child',name:'Child',status:'running',updated_at:'2026-12-06T06:10:00.000Z'},{checkedAt:'2026-12-06T06:10:00.000Z'});
  h.render();
  assert.equal(notices(h.host).length,2);
  assert.ok(notices(h.host).some(row=>/已完成/.test(visibleText(row))));
  // It ends again with a real failure and that new state is what the conversation shows.
  store.ingestLiveStatus('parent','child',{agent_id:'child',name:'Child',status:'error',updated_at:'2026-12-06T06:20:00.000Z'},{checkedAt:'2026-12-06T06:20:00.000Z'});
  h.render();
  const rows=notices(h.host);
  assert.equal(rows.length,2);
  assert.match(visibleText(h.host),/Child[\s\S]*出错/);
});

test('reopening the thread history keeps the record and repeated renders keep one button',()=>{
  const store=storeWith('parent',[{agent_id:'child',name:'Child',status:'completed',updated_at:'2026-12-06T06:00:00.000Z'}]);
  const h=mount({items:[user('u','t','跑一下'),agent('a','t','好的')],store});
  h.render();
  const first=notices(h.host)[0];
  h.render();
  assert.equal(notices(h.host).length,1);
  assert.equal(notices(h.host)[0],first,'the same button survives a re-render');
  // A fresh store, as after reopening the thread, still reports the finished task.
  h.view.clear();
  const reopened=storeWith('parent',[{agent_id:'child',name:'Child',status:'completed',updated_at:'2026-12-06T06:00:00.000Z'}]);
  const again=mount({items:[user('u','t','跑一下')],store:reopened});
  again.render();
  assert.equal(notices(again.host).length,1);
});

test('more finished agents than the visible cap say how many were left out',()=>{
  const rows=Array.from({length:10},(_,n)=>({agent_id:`a${n}`,name:`Agent ${n}`,status:'completed',updated_at:`2026-12-06T06:0${n}:00.000Z`}));
  const h=mount({items:[user('u','t','跑一下')],store:storeWith('parent',rows)});
  h.render();
  assert.equal(notices(h.host).length,8);
  assert.match(visibleText(h.host.querySelector('.agent-lifecycle-more')),/显示其余 2 轮/);
  h.host.querySelector('.agent-lifecycle-more').click();
  assert.equal(notices(h.host).length,10);
});

test('reopening after two completed runs recovers both even if the second start was missed',()=>{
  const store=new DshTaskStore();store.reset('parent');
  const runs=[{agentId:'child',runId:'g1',taskTurn:1,task:'检查桌面',startedAt:'2026-12-06T06:00:00Z',status:'running'}];
  const push=()=>store.ingestLiveList('parent',{items:[{agent_id:'child',name:'同一个代理',status:runs.at(-1).status}],runs});
  const items=[user('u','t','开始')];const h=mount({items,store});
  push();h.render();const first=notices(h.host)[0];assert.match(visibleText(first),/第 1 轮 · 进行中/);
  Object.assign(runs[0],{status:'completed',endedAt:'2026-12-06T06:05:00Z'});
  runs.push({agentId:'child',runId:'g2',taskTurn:2,task:'检查手机',startedAt:'2026-12-06T06:10:00Z',endedAt:'2026-12-06T06:12:00Z',status:'completed'});
  push();h.render();
  assert.equal(notices(h.host).length,2);assert.match(visibleText(first),/第 1 轮 · 已完成/);
  const start=dshCall('s2','dsh_followup',{agent_id:'child'},{agent_id:'child',generationId:'g2',status:'running'});
  const wait=dshCall('w2','dsh_wait',{agent_id:'child'},{agent_id:'child',generationId:'g2',status:'completed'});
  items.push({...start,_turnId:'t'},{...wait,_turnId:'t'});
  push();h.render();
  assert.equal(h.host.querySelectorAll('.agent-lifecycle-event').length,2);
  assert.equal(notices(h.host).length,2);
  assert.match(visibleText(h.host),/第 2 轮 · 已完成/);
  store.reset('parent');h.view.clear();push();h.render();
  assert.equal(h.host.querySelectorAll('.agent-lifecycle-event').length,2);
});

const time=minute=>Date.UTC(2026,11,6,6,minute);
const output=(id,minute)=>historyEntry({turnId:'t',startedAtMs:time(minute)-1000,completedAtMs:time(minute),
  item:{id,type:'agentMessage',text:id,phase:'commentary'}});
const run=(number,minute,status='running')=>({agentId:'same',runId:'g'+number,taskTurn:number,
  task:'任务'+number,status,startedAt:new Date(time(minute)).toISOString()});
const feed=(store,runs)=>store.ingestLiveList('parent',{items:[{agent_id:'same',name:'同一个助手',status:runs.at(-1).status}],runs});
function layout(host){
  return host.descendants.flatMap(node=>{
    if(['output-A','output-B','tail'].includes(node.dataset.itemId))return [node.dataset.itemId];
    if(!node.classList.contains('agent-lifecycle-event'))return [];
    const n=/第 (\d+) 轮/.exec(visibleText(node));return ['run-'+(n?.[1]??'unknown')];
  });
}
test('separate parent outputs own the two runs; late status and wait never become their anchors, including cold history',()=>{
  const items=[user('u','t','开始'),output('output-A',0)];
  const store=new DshTaskStore();store.reset('parent');
  const opened=[],runs=[run(1,1)],h=mount({items,store,onOpenAgent:(...args)=>opened.push(args)});
  feed(store,runs);h.render();const first=notices(h.host)[0];
  assert.deepEqual(layout(h.host),['output-A','run-1']);assert.match(visibleText(first),/进行中/);
  items.push(output('output-B',6));runs.push(run(2,7));
  runs[0]={...runs[0],status:'completed',endedAt:new Date(time(5)).toISOString()};
  feed(store,runs);h.render();
  assert.deepEqual(layout(h.host),['output-A','run-1','output-B','run-2']);
  assert.equal(notices(h.host)[0],first);assert.match(visibleText(first),/第 1 轮 · 已完成/);
  const second=notices(h.host)[1];assert.match(visibleText(second),/进行中/);
  items.push(output('tail',9));
  for(const [number,tool] of [[1,'dsh_wait'],[2,'dsh_status']]){
    const receipt=dshCall('late-'+number,tool,{agent_id:'same'},{agent_id:'same',generationId:'g'+number,status:'completed'});
    items.push(historyEntry({turnId:'t',startedAtMs:time(10+number),completedAtMs:time(10+number),item:receipt}));
  }
  runs[1]={...runs[1],status:'completed',endedAt:new Date(time(8)).toISOString()};
  feed(store,runs);h.render();const expected=['output-A','run-1','output-B','run-2','tail'];
  assert.deepEqual(layout(h.host),expected);assert.equal(notices(h.host)[0],first);assert.equal(notices(h.host)[1],second);
  assert.match(visibleText(second),/第 2 轮 · 已完成/);
  first.click();second.click();assert.deepEqual(opened,[['same','dsh',1],['same','dsh',2]]);
  const reopened=new DshTaskStore();reopened.reset('parent');feed(reopened,runs);
  const fresh=mount({items,store:reopened});fresh.render();assert.deepEqual(layout(fresh.host),expected);
});
test('expanding one output reveals its remaining runs without consuming the next output’s eight slots',()=>{
  const items=[user('u','t','开始'),output('output-A',0),output('output-B',15),output('tail',30)];
  const store=new DshTaskStore();store.reset('parent');
  const runs=Array.from({length:19},(_,i)=>({...run(i+1,i<10?i+1:16+i-10,'completed'),agentId:i<10?'first':'second',endedAt:new Date(time(i<10?i+1:16+i-10)+1000).toISOString()}));
  store.ingestLiveList('parent',{items:['first','second'].map(agent_id=>({agent_id,name:agent_id,status:'completed'})),runs});
  const h=mount({items,store});h.render();
  const initial=layout(h.host),between=(order,a,b)=>order.slice(order.indexOf(a)+1,order.indexOf(b));
  assert.equal(between(initial,'output-A','output-B').length,8);
  const second=between(initial,'output-B','tail');assert.equal(second.length,8);
  assert.ok(second.every(id=>Number(id.slice(4))>=11));
  const buttons=h.host.querySelectorAll('.agent-lifecycle-more');assert.equal(buttons.length,2);
  const more=buttons.find(button=>/显示其余 2 轮/.test(visibleText(button)));assert.ok(more);more.click();
  const all=layout(h.host);
  assert.equal(between(all,'output-A','output-B').length,10);assert.deepEqual(between(all,'output-B','tail'),second);
  assert.match(visibleText(h.host.querySelector('.agent-lifecycle-more')),/显示其余 1 轮/);
});
