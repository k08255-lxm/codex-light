import assert from 'node:assert/strict';
import test from 'node:test';
import {TurnFileCache} from '../public/turn-file-cache.js';
import {pillChanges} from '../public/ui/live-changes.js';
import {DshTaskStore} from '../public/dsh.js';

const cwd='C:/repo',turn='t',opts={cwd,running:false};
const item=(id,path,n)=>({id,type:'fileChange',status:'completed',changes:[{path,kind:{type:'add'},diff:'PRIVATE_TEXT\n'.repeat(n)}]});
const record=(id,path,n)=>({agentId:'d',eventId:id,turnId:turn,cwd,success:true,changes:[{path,kind:{type:'update'},lineStats:{added:n,removed:1}}]});
function draw(c,items=[],live=[],diff){
 const files=c.filesForTurn(turn,items,diff,c.delegates(live),opts),turns=[{id:turn,status:'completed',files}];
 return c.pill(turns,pillChanges(turns));
}
test('return immediately restores counts and paths; partial results retain unseen operations, definitive removals reduce the same file',()=>{
 const c=new TurnFileCache();c.select('local','A');
 const first=item('parent','main.js',3),a=record('1','child.js',5),b=record('2','child.js',6);
 assert.equal(draw(c,[first],[a,b]).added,14);
 c.select('local','B');assert.equal(c.last().count,0);draw(c,[item('b','B.js',2)]);
 c.select('local','A');assert.equal(c.last().added,14);assert.ok(c.last().rows.every(r=>!r.diffs.length));
 assert.equal(draw(c,[],[a]).added,14);
 const partial={...a,changes:[{path:'child.js',statsReason:'missing'}]};
 assert.equal(draw(c,[],[partial]).added,14);
 c.reconcileAgent('dsh','d',new Set([JSON.stringify(['d','1'])]),new Set(),true);
 assert.equal(draw(c,[first],[a]).added,8);
 c.removeDsh('A','d','1');assert.equal(draw(c,[first],[]).added,3);
 assert.equal(draw(c,[first],[],'').count,0);
 c.select('local','B');c.select('local','A');assert.equal(c.last().count,0);
});
test('mutable file arrays invalidate counts and both rename paths before and after returning',()=>{
 const c=new TurnFileCache();c.select('local','A');
 const f=item('f','original.js',2),change=f.changes[0];
 assert.equal(draw(c,[f]).added,2);
 change.diff='a\nb\nc\n';assert.equal(draw(c,[f]).added,3);
 change.kind.type='update';change.kind.move_path='target.js';change.lineStats={added:4,removed:2};
 let p=draw(c,[f]);assert.equal(p.added,4);assert.equal(p.rows[0].movePath,'target.js');
 change.kind.move_path='other.js';change.lineStats.added=1;change.lineStats.removed=3;
 p=draw(c,[f]);assert.equal(p.added,1);assert.equal(p.removed,3);assert.equal(p.rows[0].diffLocations[0].newPath,'other.js');
 c.select('local','B');c.select('local','A');p=c.last();assert.equal(p.rows[0].fullPath,'original.js');assert.equal(p.rows[0].movePath,'other.js');assert.equal(p.rows[0].diffLocations[0].newPath,'other.js');
 delete change.lineStats;change.diff='';assert.equal(draw(c,[f]).added,0);
 f.status='cancelled';assert.equal(draw(c,[f]).count,0);
});
test('isolated scopes, whole-thread budget and completed inventory cannot revive stale counts',()=>{
 const c=new TurnFileCache({maxThreads:2});c.select('server/account/codex','A');draw(c,[item('f','one',2)]);
 for(const scope of ['server/account/dsh','another/account/codex']){c.select(scope,'A');assert.equal(c.last().count,0);}
 c.select('server/account/codex','A');assert.equal(c.last().count,0);
 draw(c,[item('f','one',4)]);const pager={threadId:'A'};c.historyPage(pager,[],false);assert.equal(draw(c).added,4);
 c.historyPage(pager,[],true);assert.equal(draw(c).count,0);
 draw(c,[item('f','one',5)]);c.knownTurns(new Set());assert.equal(c.last().count,0);
 c.clear();assert.equal(c.last().count,0);
 const limited=new TurnFileCache({threadBytes:512});limited.select('s','A');
 assert.equal(draw(limited,[item('f','a'.repeat(600),9)]).added,9);limited.select('s','B');limited.select('s','A');assert.equal(limited.last().count,0);
});
test('partial child inventories retain earlier evidence; complete and failed receipts retract it',()=>{
 const s=new DshTaskStore();s.reset('A');
 const e=(id,n)=>({event_id:id,seq:id,taskTurn:1,success:true,changes:[{path:'same',kind:{type:'update',move_path:'next'},lineStats:{added:n,removed:0}}]});
 const one=e(1,2),two=e(2,3),ingest=(rows,hasMore)=>s.ingestChanges('A','d',rows,{authoritative:true,hasMore,projected:true});
 ingest([one,two],false);ingest([one],true);assert.equal(s.editEvidence.size,2);
 one.changes[0].kind.move_path='else';one.changes[0].lineStats.added=0;assert.equal(ingest([one],true),true);
 assert.equal(s.editEvidence.get('d:1').changes[0].lineStats.added,0);
 ingest([one],false);assert.equal(s.editEvidence.size,1);ingest([{...one,success:false}],true);assert.equal(s.editEvidence.size,0);
});
