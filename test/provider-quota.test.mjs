import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ProviderQuota } from '../src/provider-quota.mjs';

function account(id) {
  return { id, kind:'official', email:id+'@example.invalid', credentialVersion:'v1',
    auth:{tokens:{account_id:id, access_token:'fixture-access-'+id, refresh_token:'fixture-refresh-'+id}} };
}
function engine(profile, used, credits) {
  const rpc = new EventEmitter();
  rpc.calls = [];
  rpc.activeProfile = profile;
  rpc.call = async (method, params) => {
    rpc.calls.push([method, params]);
    if (method === 'account/login/start') return { type: params.type };
    if (method === 'account/read') return { account: { type:'chatgpt', email:profile.email, planType:'plus' } };
    if (method === 'account/rateLimits/read') return { rateLimitsByLimitId:{
      unrelated:{primary:{usedPercent:99,windowDurationMins:300}},
      codex:{primary:{usedPercent:used,windowDurationMins:10080,resetsAt:2_000_000_000}}},
      rateLimitResetCredits:{availableCount:credits,credits:[{id:'private-credit-id'}]} };
    assert.fail(method);
  };
  return rpc;
}

test('managed and inactive accounts get isolated quota, cache and helpers; no refresh credential is forwarded', async t => {
  const first = account('first'), second = account('second'), third = account('third');
  const live = engine(first, 28, 1);
  let count = 0, helpers = 0, now = Date.now();
  const inactive = [engine(second, 90, 0), engine(third, 80, null)];
  const service = new ProviderQuota({rpc:live, now:()=>now, store:{resolve:id=>[first,second,third].find(p=>p.id===id)}, openSession: async (...args) => {
    assert.equal(helpers++, 0);
    assert.equal(args.length, 0);
    const rpc = inactive[count++];
    return {rpc,close:async()=>{helpers--;}};
  }});
  t.after(()=>service.close());
  const [a,b,b2,c] = await Promise.all([first,second,second,third].map(p=>service.read(p.id)));
  assert.deepEqual([a.windows[0].remaining,b.windows[0].remaining,c.windows[0].remaining], [72,10,20]);
  assert.deepEqual([a.resetCredits,b.resetCredits,c.resetCredits], [1,0,null]);
  assert.deepEqual(b2,b);
  assert.equal(helpers,0);
  assert.equal(live.activeProfile,first);
  assert.deepEqual(inactive[0].calls[0],[ 'account/login/start', {type:'chatgptAuthTokens',accessToken:'fixture-access-second',chatgptAccountId:'second'} ]);
  assert.ok(!JSON.stringify([a,b,c]).includes('private-credit-id'));
  assert.deepEqual(await service.read(second.id), b);
  assert.equal(count,2);
  now += 301_000;
  const refreshed = await service.read(first.id);
  assert.ok(refreshed.checkedAt>a.checkedAt);
  assert.equal(live.calls.filter(([method])=>method==='account/rateLimits/read').length,2);
});

test('keyring accounts use live identity, and an empty quota or unavailable account cannot become zero', async t => {
  const profile=account('keyring'), rpc=engine(profile,23,1);
  rpc.activeProfile=null;
  const call=rpc.call;
  rpc.call=(method,params)=>method==='account/rateLimits/read'?{}:call(method,params);
  const service=new ProviderQuota({rpc,store:{resolve:()=>null}, openSession:()=>assert.fail('unexpected helper')});
  t.after(()=>service.close());
  const result=await service.read(null);
  assert.equal(result.email,profile.email);
  assert.equal(result.plan,'plus');
  assert.deepEqual(result.windows,[]);
  assert.equal(result.resetCredits,null);
  rpc.activeProfile=profile;
  await assert.rejects(service.read(null),/未启用/);
  await assert.rejects(service.read('missing'),/官方账号/);
});

test('a rejected access token gets one serialized renewal; unrelated errors do not rotate credentials', async t => {
  const initial=account('inactive'), stored=structuredClone(initial), active=engine(account('active'),20,0);
  const renewed={ ...stored, credentialVersion:'v2', auth:{tokens:{...stored.auth.tokens,access_token:'new-access'}} };
  let renewals=0, reads=0, status=401;
  active.refreshProfile=async profile=>{assert.equal(profile.id,stored.id);renewals++;return renewed;};
  const service=new ProviderQuota({rpc:active,store:{resolve:()=>stored},openSession:async()=>{
    const rpc=engine(stored,10,1), original=rpc.call;
    rpc.call=async (method,p)=>{
      if(method==='account/rateLimits/read'&&++reads===1)throw Object.assign(new Error('HTTP error '+status),{httpStatus:status});
      return original(method,p);
    };
    return {rpc,close:async()=>{}};
  }});
  t.after(()=>service.close());
  assert.equal((await service.read(stored.id)).windows[0].remaining,90);
  assert.equal(renewals,1);
  reads=0;status=429;
  await assert.rejects(service.read(stored.id),/暂时无法读取/);
  assert.equal(renewals,1);
});

test('matching emails in different native workspaces cannot share quota results', async t => {
  const saved=account('personal'),rpc=engine(saved,28,1),nativeCall=rpc.call;
  let routing='wrong',lookups=0;
  rpc.call=async (method,p)=>{
    const result=await nativeCall(method,p);
    if(method==='account/read')return {...result,workspaceRouting:{chatgptAccountId:routing}};
    if(method==='account/rateLimits/read')lookups++;
    return result;
  };
  const service=new ProviderQuota({rpc,store:{resolve:id=>id===null?null:saved}});
  t.after(()=>service.close());
  await assert.rejects(service.read(saved.id),/暂时无法读取/);
  assert.equal(lookups,0);
  rpc.activeProfile=null;
  await service.read(null);
  routing='personal';
  await service.read(null);
  assert.equal(lookups,2);
});
