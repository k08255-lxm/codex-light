import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {createServer} from '../src/server.mjs';
import {DshMainHistory} from '../src/dsh-main-history.mjs';
import {DemoClient} from '../src/demo.mjs';

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'engine-projects-')),cwd=path.join(root,'workspace');
  await fs.mkdir(cwd);await fs.writeFile(path.join(cwd,'keep.txt'),'kept');
  let app;const opened=[];
  const start=async(options={})=>{
    if(app)await app.close();
    app=await createServer({demo:true,projectsRoot:root,cwd,openProjectFolder:async dir=>opened.push(dir),...options});await app.started;
  };
  const request=async(route,body)=>fetch(app.origin+route,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+app.token,Origin:app.origin,'Content-Type':'application/json'},...(body!==undefined&&{body:JSON.stringify(body)})});
  const json=async(route,body)=>{const r=await request(route,body),out=await r.json();assert.equal(r.status,200,JSON.stringify(out));return out;};
  t.after(async()=>{await app?.close();await fs.rm(root,{recursive:true,force:true});});
  return {root,cwd,opened,start,request,json,get app(){return app;}};
}

test('saved projects with the same path keep separate IDs, selected drafts, metadata, folder access and remembered order after reopening',async t=>{
  const f=await fixture(t);await f.start();
  const p=(action='',engine='')=>'/api/projects'+(action?'/'+action:'')+(engine?'?engine='+engine:'');
  assert.equal((await f.json(p())).draftCwd,f.cwd);assert.equal((await f.json(p('','dsh'))).draftCwd,'');
  const codex=(await f.json(p('add'),{path:f.cwd})).selectedId;
  const nativeFile=await fs.readFile(path.join(f.root,'projects.json'),'utf8');
  const other=await f.json(p('add','dsh'),{path:f.cwd,recent:false,select:false}),dsh=other.projects[0].id;
  assert.notEqual(codex,dsh);assert.equal(other.selectedId,null);assert.equal(other.projects[0].addedAt,undefined);
  await f.json(p('select','dsh'),{id:dsh});
  await f.json(p('update','dsh'),{id:dsh,name:'DSH workspace',pinned:true});
  await f.json(p('navigation','dsh'),{order:['@projectless','@saved:'+dsh],depth:120});
  assert.equal(await fs.readFile(path.join(f.root,'projects.json'),'utf8'),nativeFile);
  await f.json(p('navigation','codex'),{order:['@saved:'+codex,'@other'],depth:80});
  await f.json(p('select','codex'),{id:null});
  assert.equal((await f.request(p('open','codex'),{id:dsh})).status,400);
  await f.json(p('open','dsh'),{id:dsh});assert.deepEqual(f.opened,[f.cwd]);
  assert.equal((await f.request('/api/files/preview?engine=codex',{projectId:dsh,path:'keep.txt'})).status,403);
  assert.equal((await f.request('/api/files/preview?engine=codex',{projectId:dsh,path:path.join(f.cwd,'keep.txt')})).status,403);
  assert.equal((await f.json('/api/files/preview?engine=dsh',{projectId:dsh,path:'keep.txt'})).text,'kept');
  assert.equal(await (await f.request('/api/files/download?engine=dsh',{projectId:dsh,path:'keep.txt'})).text(),'kept');
  assert.equal(await (await f.request('/api/files/download',{projectId:dsh,path:'keep.txt'})).text(),'kept');
  assert.equal((await f.request('/api/files/download?engine=dsh',{projectId:codex,path:'keep.txt'})).status,403);
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF1sAAAAASUVORK5CYII=','base64');
  await fs.writeFile(path.join(f.cwd,'image.png'),png);
  const image=await f.request('/api/artifacts/preview?engine=dsh',{projectId:dsh,path:'image.png'});
  assert.equal(image.status,200);assert.deepEqual(Buffer.from(await image.arrayBuffer()),png);
  assert.equal((await f.request('/api/artifacts/preview?engine=codex',{projectId:dsh,path:'image.png'})).status,403);
  assert.equal((await f.request(p('update','dsh'),{id:codex,name:'wrong engine'})).status,400);
  assert.equal((await f.request('/api/projects?engine=unknown')).status,400);
  assert.equal((await f.request('/api/projects?engine=codex&engine=dsh')).status,400);
  await f.start();
  const left=await f.json(p()),right=await f.json(p('','dsh'));
  assert.equal(left.selectedId,null);assert.equal(left.draftCwd,'');assert.deepEqual(left.navigationOrder,['@saved:'+codex,'@other']);
  assert.equal(left.projects[0].pinned,undefined);assert.equal(left.navigationDepth,80);
  assert.equal(right.selectedId,dsh);assert.equal(right.draftCwd,f.cwd);assert.equal(right.projects[0].name,'DSH workspace');assert.equal(right.projects[0].pinned,true);
  assert.deepEqual(right.navigationOrder,['@projectless','@saved:'+dsh]);assert.equal(right.navigationDepth,120);
  await f.json(p('remove','dsh'),{id:dsh});
  assert.equal((await f.json(p())).projects.length,1);assert.equal((await f.json(p('','dsh'))).projects.length,0);
  assert.equal(await fs.readFile(path.join(f.cwd,'keep.txt'),'utf8'),'kept');
});

test('thread/list selects the real source before search, sorting and cursor pagination, including offline DSH history from before registry separation',async t=>{
  const f=await fixture(t),native=new DemoClient(),calls=[];
  const nativeRows=['common codex a','common codex b','other codex'].map((name,i)=>({id:'codex-'+i,cwd:f.cwd,name,createdAt:100+i,updatedAt:101-i}));
  const original=native.call.bind(native);
  native.call=async(method,p,...rest)=>{
    if(method!=='thread/list')return original(method,p,...rest);
    calls.push({...p});const key=p.sortKey==='created_at'?'createdAt':'updatedAt',direction=p.sortDirection==='asc'?1:-1;
    const sorted=nativeRows.filter(r=>!p.archived&&(!p.searchTerm||r.name.includes(p.searchTerm))).sort((a,b)=>direction*(a[key]-b[key]));
    return native.page(sorted,p);
  };
  const history=new DshMainHistory(path.join(f.root,'dsh-main'));
  const roots=['common dsh a','common dsh b','archived dsh'].map((name,i)=>({id:randomUUID(),cwd:f.cwd,turnIds:[],name,preview:'',archived:i===2,createdAt:20-i,updatedAt:60+i}));
  delete roots[0].archived;
  roots.forEach(t=>history.saveThread(t));
  await f.start({client:native});await f.app.projectStore.recordSubmission(roots[1].id,1234567);
  const read=(engine,params)=>f.json('/api/rpc',{method:'thread/list',params,...(engine&&{engine})});
  const query={searchTerm:'common',sortKey:'created_at',sortDirection:'asc',limit:1};
  const d1=await read('dsh',query);assert.deepEqual(d1.data.map(r=>r.id),[roots[1].id]);assert.equal(d1.data[0].submittedAt,1234567);
  assert.equal(d1.data[0].cwd,f.cwd);assert.equal(d1.data[0].engine,'dsh');assert.ok(d1.nextCursor);
  const d2=await read('dsh',{...query,cursor:d1.nextCursor});assert.deepEqual(d2.data.map(r=>r.id),[roots[0].id]);assert.equal(d2.nextCursor,null);
  assert.equal(calls.length,0);
  const c1=await read('codex',query),c2=await read('codex',{...query,cursor:c1.nextCursor});
  assert.deepEqual([...c1.data,...c2.data].map(r=>[r.id,r.engine]),[['codex-0','codex'],['codex-1','codex']]);
  const mixed=await read(null,{searchTerm:'common',limit:10});assert.equal(mixed.data.length,4);
  assert.equal((await f.request('/api/rpc',{method:'thread/list',engine:'dsh',params:{...query,cursor:c1.nextCursor}})).status,409);
  assert.equal((await f.request('/api/rpc',{method:'thread/list',engine:'codex',params:{...query,cursor:d1.nextCursor}})).status,409);
  assert.equal((await f.request('/api/rpc',{method:'thread/list',params:{...query,cursor:d1.nextCursor}})).status,409);
  native.connected=false;
  const count=calls.length;const archived=await read('dsh',{archived:true});assert.deepEqual(archived.data.map(r=>r.id),[roots[2].id]);assert.equal(calls.length,count);
  const failed=await f.request('/api/rpc',{method:'thread/list',engine:'codex',params:{}});assert.equal((await failed.json()).code,'NOT_CONNECTED');
});
