import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import * as zlib from 'node:zlib';
import {DshSessionStatistics,mergeDshStatistics} from '../src/dsh-session-statistics.mjs';

test('native DSH journals use actual request routes, time packed deltas and resume past an incomplete tail', {skip:!zlib.zstdCompressSync}, async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dsh-source-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const dir=path.join(root,'project','agent');await fs.mkdir(dir,{recursive:true});
  const filename=path.join(dir,'session.v4.jsonl.zstd'),reader=new DshSessionStatistics();
  const frame=rows=>zlib.zstdCompressSync(rows.map(o=>JSON.stringify(o)+'\n').join(''));
  const message=(seq,source)=>({seq,time:2000,type:'assistant/message',data:{turn:1,step:seq,
    message:{source:{kind:'model',model:'actual',provider:source}},usage:{inputTokens:4,outputTokens:2,cacheReadTokens:2,totalTokens:8},
    stream:[{type:'reasoning-chunks',time0:1300},{type:'text-chunks',time0:1500}]}});
  const next=frame([{seq:3,time:1000,type:'step/start',data:{turn:1,step:4}},message(4,'second')]);
  await fs.writeFile(filename,Buffer.concat([frame([{type:'session',id:'agent'}, {seq:0,time:900,type:'turn/start',data:{turn:1}},
    {seq:1,time:1000,type:'step/start',data:{turn:1,step:2}},message(2,'routed')]),next.subarray(0,12)]));
  let snapshot=await reader.read(root,new Set(['agent']));assert.deepEqual(snapshot.warnings,[]);assert.equal(snapshot.sessions.get('agent').requests.size,1);
  await fs.appendFile(filename,next.subarray(12));
  snapshot=await reader.read(root,null);
  assert.equal(snapshot.sessions.get('agent').requests.size,2);
  const no={turns:[],requests:[]},local=mergeDshStatistics(no,no,snapshot,{includeStandalone:true});
  assert.deepEqual(local.requests.map(r=>r.provider),['routed','second']);assert.equal(local.turns[0].tokens.totalTokens,16);
  assert.deepEqual(local.requests[0].performance,{requestFirstTokenMs:300,requestTokensPerSecond:2/.7,firstTextLatencyMs:500});
  const bridge={turns:[],requests:[{agentId:'agent',sessionSeq:2,threadId:'parent',provider:'old',model:'old'}]};
  assert.equal(mergeDshStatistics(bridge,no,snapshot,{includeStandalone:true}).requests.length,1);
  assert.equal(bridge.requests[0].provider,'routed');
  assert.equal((await reader.read(root,new Set(['other']))).sessions.size,0);
});
