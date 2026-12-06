import test from 'node:test';
import assert from 'node:assert/strict';
import {createDocument,visibleText} from './mini-dom.mjs';
import {createAgentInspector} from '../public/ui/agent-inspector.js';
import {mergeDshEvents} from '../public/dsh.js';

// Shapes follow the recorded DSH projection: tool/call carries summary.name plus the real target,
// tool/result carries summary.callId/status, and parent assignments arrive as user/message.
const call=(event_id,summary,taskTurn=1)=>({event_id,seq:event_id,taskTurn,type:'tool/call',summary});
const result=(event_id,callId,status='completed',taskTurn=1)=>({event_id,seq:event_id,taskTurn,type:'tool/result',summary:{callId,status}});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const verified=(path,added,removed,diff)=>({path,kind:{type:'update'},diffFormat:'fragment',diff,diffTruncated:false,lineStats:{added,removed}});

function mount({raw=[],changes=new Map(),row={},detail}={}){
  const document=createDocument(),host=document.createElement('div');document.body.append(host);
  const el=(tag,cls,text)=>{const node=document.createElement(tag);node.className=cls||'';if(text!=null)node.textContent=text;return node;};
  const events=mergeDshEvents([],raw,{limit:Infinity});
  const task={threadId:'parent',agentId:'child',name:'child',status:'running',liveEvents:events,...row};
  const state={connected:true,serverInstance:'fixture',thread:{id:'parent'},dshReadErrors:new Map(),store:{values:()=>[]}};
  const live={selectedAgentId:'child',selected:{events,has_more:false,syncing_history:false}};
  const reads=[];
  const inspector=createAgentInspector({document,state,host,el,
    dshTasks:{values:()=>[task],editChangesByCall:()=>changes},
    dshLive:{selectAgent(){},snapshot:()=>live,pinVisibleHistory(){}},
    readDshTask:async()=>{},
    readToolDetail:async(owner,agent,eventId,resultIds)=>{reads.push({owner,agent,eventId,resultIds});return detail?detail(eventId,resultIds):{name:'pwsh',arguments:{command:'git status --porcelain'},status:'completed',output:'working tree clean',resultId:resultIds[0]};},
    rpc:async()=>({})});
  inspector.render();
  assert.equal(inspector.open('child','dsh'),true);
  return {document,host,inspector,live,task,reads,state,events,raw};
}
const rows=host=>host.querySelectorAll('.agent-tool-record');
const texts=host=>rows(host).map(row=>visibleText(row));

test('DSH operations show their real command, path and search term on the first paint',()=>{
  const {host}=mount({raw:[
   {event_id:1,type:'user/message',taskTurn:1,text:'修好 DSH 活动面板'},
   {event_id:2,type:'step/start',taskTurn:1,data:{turn:1,step:1}},
   {event_id:3,type:'permission/preset',taskTurn:1,summary:{preset:'workspace-write'}},
   call(4,{name:'pwsh',command:'git status --porcelain',callId:'c1'}),
   result(5,'c1'),
   call(6,{name:'read',path:'public/ui/agent-inspector.js',callId:'c2'}),
   result(7,'c2'),
   call(8,{name:'grep',pattern:'createAgentInspector',path:'public',callId:'c3'}),
   result(9,'c3'),
   {event_id:10,type:'approval/asked',taskTurn:1,summary:{tool:'pwsh',command:'git commit'}},
  ]});
  const shown=texts(host).join('\n');
  assert.match(shown,/git status --porcelain/);
  assert.match(shown,/agent-inspector\.js/);
  assert.match(shown,/createAgentInspector/);
  assert.doesNotMatch(shown,/读取\s*文件/);
  assert.doesNotMatch(shown,/运行\s*PowerShell/);
  assert.doesNotMatch(shown,/approval\/asked/);
  const notes=host.querySelectorAll('.agent-dsh-note').map(node=>visibleText(node)).join('\n');
  assert.match(notes,/会话设置：权限预设：workspace-write/);
  assert.match(notes,/请求审批[^\n]*git commit/);
  assert.equal(rows(host).length,3,'step markers and configuration are not operations');
  const group=host.querySelector('.agent-operation-summary');
  assert.match(group.getAttribute('aria-label'),/3 项操作.*createAgentInspector/);
});

test('parent assignments, subagent speech and the final reply keep their roles, order and deduplication',()=>{
  const {host}=mount({raw:[
   {event_id:1,type:'user/message',taskTurn:1,text:'任务一：修面板'},
   {event_id:2,type:'assistant/message',taskTurn:1,scope:'root',text:'我先看代码'},
   {event_id:3,type:'assistant/message',taskTurn:1,scope:'root',text:'我先看代码，再改测试'},
   // A context page reports the same utterance again under its own event id.
   {event_id:4,type:'assistant/message',taskTurn:1,scope:'root',text:'我先看代码'},
   {event_id:5,type:'assistant/reasoning',taskTurn:1,text:'不要展示的私有推理'},
   {event_id:6,type:'user/message',taskTurn:2,text:'任务二：补测试'},
   {event_id:7,type:'assistant/message',taskTurn:2,scope:'root',text:'我先看代码'},
   {event_id:8,type:'assistant/final',taskTurn:2,text:'两个任务都完成了'},
   {event_id:9,type:'assistant/message',taskTurn:2,scope:'descendant',text:'嵌套子代理的进度'},
  ]});
  const labels=host.querySelectorAll('.agent-role-label').map(node=>visibleText(node));
  assert.deepEqual(labels,['主代理交代','子代理发言','子代理发言','主代理追加任务','子代理发言','子代理最终答复','子代理（嵌套）发言']);
  const sections=host.querySelectorAll('.agent-run');
  assert.deepEqual(sections.map(node=>node.dataset.taskTurn),['1','2']);
  const first=visibleText(sections[0]);
  assert.equal(first.split('我先看代码，再改测试').length-1,1,'a repeated report of the same utterance is shown once');
  assert.equal(first.split('我先看代码').length-1,2,'a longer message that starts like an earlier one is kept');
  assert.match(first,/任务一：修面板[\s\S]*我先看代码[\s\S]*我先看代码，再改测试/);
  assert.doesNotMatch(first,/任务二/);
  assert.doesNotMatch(visibleText(host),/私有推理/);
});

test('only bridge-verified change records become file rows with a diff and line counts',async()=>{
  const {host}=mount({raw:[
   call(1,{name:'edit',path:'public/a.js',callId:'e1'}),
   result(2,'e1'),
   call(3,{name:'edit',path:'public/b.js',callId:'e2'}),
   result(4,'e2','failed'),
   call(5,{name:'write',path:'public/c.js',callId:'w1'}),
   result(6,'w1'),
  ],changes:new Map([['e1',[verified('public/a.js',2,1,'已应用的编辑片段（无完整文件行号）\n-old\n+new\n+second')]]])});
  const list=rows(host);
  assert.equal(list.length,3);
  assert.match(visibleText(list[0]),/已编辑[\s\S]*a\.js/);
  assert.match(list[0].querySelector('.step-change-stats').textContent,/\+2-1/);
  assert.match(visibleText(list[1]),/b\.js[\s\S]*失败/);
  assert.equal(list[1].querySelector('.step-change-stats'),null,'a failed call changed nothing');
  assert.match(visibleText(list[2]),/c\.js/);
  assert.equal(list[2].querySelector('.step-change-stats'),null,'unverified arguments never produce counts');
  assert.equal(host.querySelectorAll('.file-batch').length,0);
  list[0].open=true;
  const diff=host.querySelector('.diff-view');
  assert.ok(diff,'the verified diff is shown');
  assert.match(diff.textContent,/-old/);
  assert.match(diff.textContent,/\+second/);
});

test('an expanded record keeps its content, position and focus when new results arrive',async()=>{
  const {host,inspector,live,reads}=mount({raw:[
   call(1,{name:'pwsh',command:'git status --porcelain',callId:'c1'}),
  ]});
  const record=rows(host)[0];
  record.querySelector('summary').focus();
  record.open=true;
  assert.match(visibleText(record),/git status --porcelain/,'the row content is there before any read');
  assert.equal(record.querySelector('.step-detail').textContent.includes('正在读取'),true);
  await tick();await tick();
  assert.doesNotMatch(record.textContent,/正在读取工具详情/,'no loading text survives the read');
  assert.match(record.textContent,/working tree clean/);
  assert.equal(reads.length,1);
  const pane=record.querySelector('.step-detail');
  pane.scrollTop=140;pane.scrollLeft=20;
  // A later result for the same call arrives and the panel re-renders.
  live.selected.events=mergeDshEvents(live.selected.events,[result(2,'c1')],{limit:Infinity});
  inspector.render();
  const next=rows(host)[0];
  assert.equal(next.open,true,'expansion survives the update');
  assert.match(next.textContent,/working tree clean/,'the read detail is not lost');
  assert.equal(next.querySelector('.step-detail').scrollTop,140);
  assert.equal(next.querySelector('.step-detail').scrollLeft,20);
  assert.equal(host.ownerDocument.activeElement,next.querySelector('summary'),'focus stays on the same record');
  await tick();await tick();
  assert.doesNotMatch(rows(host)[0].textContent,/正在读取工具详情/);
  assert.deepEqual(reads.map(read=>read.eventId),[1,1],'a new result may refresh the call once');
  assert.notDeepEqual(reads[0].resultIds,reads[1].resultIds,'the refresh reads the newly paired result');
  assert.match(rows(host)[0].textContent,/working tree clean/);
});

test('a recreated edit record keeps its verified diff and reading position',async()=>{
  const diff='已应用的编辑片段（无完整文件行号）\n'+Array.from({length:60},(_,n)=>' context '+n).join('\n')+'\n-old\n+new';
  const {host,inspector,live,reads}=mount({raw:[call(1,{name:'edit',path:'public/a.js',callId:'e1'})],
   changes:new Map([['e1',[verified('public/a.js',1,1,diff)]]]),
   detail:(eventId,resultIds)=>({name:'edit',arguments:{file_path:'public/a.js'},status:'completed',output:'Edit applied',resultId:resultIds[0]})});
  const record=rows(host)[0];
  record.open=true;
  await tick();await tick();
  const pane=record.querySelector('.diff-view');
  assert.ok(pane,'the verified diff is mounted on expansion');
  pane.scrollTop=80;
  // A later result for the same call changes what a detail read would return.
  live.selected.events=mergeDshEvents(live.selected.events,[result(2,'e1')],{limit:Infinity});
  inspector.render();
  const next=rows(host)[0];
  assert.equal(next.open,true);
  assert.match(next.textContent,/-old/);
  assert.equal(next.querySelector('.diff-view').scrollTop,80,'the diff keeps its reading position');
  await tick();await tick();
  assert.deepEqual(reads.map(read=>read.resultIds),[[],[2]],'the record is refreshed once for the new result');
  assert.doesNotMatch(rows(host)[0].textContent,/正在读取工具详情/);
  assert.match(rows(host)[0].textContent,/-old/);
});

test('an older page keeps chronological task groups and never invents speech',()=>{
  const {host,inspector,live}=mount({raw:[
   {event_id:9,type:'user/message',taskTurn:2,text:'第二轮任务'},
   call(10,{name:'pwsh',command:'npm test',callId:'c9'},2),
   result(11,'c9','completed',2),
  ]});
  live.selected.events=mergeDshEvents([
   {event_id:1,type:'user/message',taskTurn:1,text:'第一轮任务'},
   call(2,{name:'read',path:'src/server.mjs',callId:'c1'},1),
   result(3,'c1','completed',1),
  ],live.selected.events,{limit:Infinity});
  inspector.render();
  assert.deepEqual(host.querySelectorAll('.agent-run').map(node=>node.dataset.taskTurn),['1','2']);
  assert.match(visibleText(host.querySelectorAll('.agent-run')[0]),/第一轮任务[\s\S]*server\.mjs/);
  assert.match(visibleText(host),/尚未记录子代理的公开发言/);
});
