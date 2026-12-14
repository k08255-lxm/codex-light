import assert from 'node:assert/strict';
import {lstat, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {ProviderProfiles} from '../src/provider-profiles.mjs';

function credentials(user, generation = 1) {
  const payload = {
    sub:user, email:user+'@example.test', iat:generation,
    'https://api.openai.com/auth':{chatgpt_account_id:'shared-workspace'},
  };
  return {auth_mode:'chatgpt', last_refresh:new Date(generation*1000).toISOString(), tokens:{
    id_token:'test.'+Buffer.from(JSON.stringify(payload)).toString('base64url')+'.test',
    access_token:'synthetic-access-'+generation, refresh_token:'synthetic-refresh-'+generation, account_id:'shared-workspace',
  }};
}
const api = name => ({kind:'api', name, models:['example/model','example/model'], baseUrl:'https://api.example.test/v1/', apiKey:'synthetic-secret'});
test('account imports and backup restores keep their scope and round-trip explicit review model choices',async()=>{
 const applied=[];
 const store=new ProviderProfiles({applyActive:async(profile,commit)=>{applied.push(profile);await commit();}});
 const {profiles:[row]}=await store.save({...api('Review'),models:['main','review']});
 const original=await store.exportData();
 assert.ok(!Object.hasOwn(original.profiles[0],'autoReviewModel'));
 await assert.rejects(store.importData(credentials('one'),'backup'),/备份/);
 await assert.rejects(store.importData([credentials('one'),original],'official'),/认证/);
 assert.deepEqual(await store.exportData(),original);
 await store.activate(row.id);
 await store.save({id:row.id,autoReviewModel:'review'});
 assert.equal(applied.at(-1).autoReviewModel,'review');
 const backup=await store.exportData();
 const second=new ProviderProfiles();
 await second.importData(credentials('one'),'official');
 const {profiles}=await second.importData(backup,'backup');
 assert.equal(profiles.length,2);
 assert.equal(profiles.find(p=>p.id===row.id).autoReviewModel,'review');
 await assert.rejects(store.save({id:row.id,models:['main']}),/自动审批模型/);
 await store.save({id:row.id,autoReviewModel:null});
 assert.equal(applied.at(-1).autoReviewModel,null);
 await second.importData(original,'backup');
 assert.equal((await second.resolve(row.id)).autoReviewModel,undefined);
});
test('official cards expose subscription dates from the account record independently of token expiration',async()=>{
 const auth=credentials('member');
 const payload=JSON.parse(Buffer.from(auth.tokens.id_token.split('.')[1],'base64url'));
 payload.exp=1;
 Object.assign(payload['https://api.openai.com/auth'],{chatgpt_plan_type:'prolite',chatgpt_subscription_active_until:'2026-12-08T09:36:16Z'});
 auth.tokens.id_token='test.'+Buffer.from(JSON.stringify(payload)).toString('base64url')+'.test';
 const store=new ProviderProfiles();const snapshot=await store.importData(auth);
 assert.equal(snapshot.profiles[0].subscriptionUntil,'2026-12-08T09:36:16.000Z');assert.equal(snapshot.profiles[0].planType,'prolite');
 assert.ok(!JSON.stringify(snapshot).includes(auth.tokens.id_token));
});
async function directory(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codecang-profile-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
}

test('discovers the supplied auth file, preserves rotated tokens and separates users of a shared workspace', async t => {
  const dir = await directory(t), authPath = path.join(dir, 'auth.json');
  const store = new ProviderProfiles({authPath:() => authPath});
  const original = credentials('one');
  await writeFile(authPath, JSON.stringify(original));
  assert.equal(await store.active(), null);
  await writeFile(authPath, JSON.stringify(credentials('two')));
  const {profiles:[saved, current]} = await store.list();
  assert.equal(saved.email, 'one@example.test');
  assert.equal(saved.currentLogin, false);
  assert.equal(current.currentLogin, true);
  await store.remove(current.id);
  await writeFile(authPath, JSON.stringify(original));
  const {profiles:[one]} = await store.list();
  assert.equal(one.currentLogin, true);
  assert.equal(one.email, 'one@example.test');
  const newer = credentials('one', 2);
  await store.importData({type:'codex', ...newer.tokens, last_refresh:newer.last_refresh, email:one.email});
  await store.importData(original);
  const privateOne = await store.resolve(one.id);
  assert.deepEqual(privateOne.auth, newer);
  assert.equal(await store.captureAuth(one.id, credentials('one', 3), privateOne.credentialVersion), true);
  assert.equal(await store.captureAuth(one.id, credentials('one', 4), privateOne.credentialVersion), false);
  assert.equal((await store.resolve(one.id)).auth.tokens.refresh_token, 'synthetic-refresh-3');
  await store.importData(credentials('two'));
  await writeFile(authPath, JSON.stringify(credentials('two')));
  const both = await store.list();
  assert.deepEqual(both.profiles.map(p => p.currentLogin), [false,true]);
  assert.doesNotMatch(JSON.stringify(both), /synthetic|id_token|refresh_token|shared-workspace/);
  await store.remove(both.profiles[1].id);
  await writeFile(authPath, JSON.stringify(credentials('two', 2)));
  assert.equal((await store.list()).profiles.length, 1);
  assert.equal((await store.importData(credentials('two', 2))).profiles.length, 2);
});

test('edits API profiles, exports secrets only in the backup and atomically merges valid entries', async () => {
  const store = new ProviderProfiles();
  let {profiles:[row]} = await store.save(api('Relay'));
  assert.deepEqual(row.models, ['example/model']);
  assert.equal(row.baseUrl, 'https://api.example.test/v1');
  assert.doesNotMatch(JSON.stringify(row), /synthetic-secret/);
  await store.save({id:row.id, name:'My relay'});
  const backup = await store.exportData();
  assert.equal(backup.profiles[0].apiKey, 'synthetic-secret');
  const second = new ProviderProfiles();
  await second.importData(backup);
  await second.importData(backup);
  assert.deepEqual(await second.exportData(), backup);
  await second.save({id:row.id, apiKey:''});
  assert.equal((await second.list()).profiles[0].hasApiKey, false);
  const leak = 'accidental-secret';
  await assert.rejects(second.save({...api('bad'), baseUrl:'https://example.test?key='+leak}), e => !e.message.includes(leak));
  await assert.rejects(second.importData([credentials('first'), {type:leak}]), e => !e.message.includes(leak));
  assert.equal((await second.list()).profiles.length, 1);
  await assert.rejects(second.save({...api('bad'), models:[]}));
});

test('API capability metadata preserves unknown versus empty, manual fields, selected IDs and existing backups',async t=>{
  const root=await directory(t),store=new ProviderProfiles({root});
  const metadata={vision:{displayName:'Vision',inputModalities:['image','text'],reasoningEfforts:['low','high'],defaultReasoningEffort:'high',contextWindow:250000},
    plain:{inputModalities:[],reasoningEfforts:[],defaultReasoningEffort:null}};
  const {profiles:[row]}=await store.save({...api('Models'),models:['plain','vision'],modelMetadata:metadata,modelMetadataOverrides:{vision:['displayName']}});
  assert.deepEqual(row.modelMetadata,metadata);
  const restored=new ProviderProfiles({root});
  assert.deepEqual((await restored.resolve(row.id)).modelMetadata,metadata);
  const b=await restored.exportData(),second=new ProviderProfiles();
  const {profiles:[copy]}=await second.importData(b);
  assert.deepEqual(copy.modelMetadataOverrides,{vision:['displayName']});
  const {profiles:[trimmed]}=await second.save({id:row.id,models:['vision']});
  assert.deepEqual(Object.keys(trimmed.modelMetadata),['vision']);
  assert.deepEqual(trimmed.modelMetadataOverrides,{vision:['displayName']});
  delete b.profiles[0].modelMetadataOverrides;
  const {profiles:[legacy]}=await second.importData(b);
  assert.deepEqual(new Set(legacy.modelMetadataOverrides.vision),new Set(Object.keys(metadata.vision)));
  for(const bad of [{unselected:{}},{vision:{inputModalities:['video']}},{vision:{contextWindow:0}},{vision:{reasoningEfforts:[],defaultReasoningEffort:'low'}},
    JSON.parse('{"__proto__":{"displayName":"unsafe"}}'),{vision:{data:'synthetic-secret'}}])
    await assert.rejects(second.save({id:row.id,modelMetadata:bad}),e=>!e.message.includes('synthetic-secret'));
  await assert.rejects(second.save({id:row.id,modelMetadataOverrides:{vision:['auth']}}));
  assert.equal({}.displayName,undefined);
});

test('official profiles always use native models, including an imported older official profile',async ()=>{
  const store=new ProviderProfiles();
  const {profiles:[row]}=await store.importData(credentials('one'));
  const b=await store.exportData();
  b.profiles[0].name='Personal';b.profiles[0].models=['old-override'];
  const {profiles:[restored]}=await store.importData(b);
  assert.deepEqual(restored.models,[]);assert.equal(restored.name,'Personal');
  assert.deepEqual((await store.resolve(row.id)).models,[]);
  await assert.rejects(store.save({id:row.id,models:['unwanted']}));
  await assert.rejects(store.save({id:row.id,modelMetadata:{}}));
});

test('activation enriches only the exact API snapshot, and an invalid catalog does not block manual activation',async ()=>{
  const store=new ProviderProfiles();
  const {profiles:[row]}=await store.save(api('Auto')),id=row.id;
  const snapshot=await store.resolve(id),modelMetadata={'example/model':{inputModalities:['text','image']}};
  await store.save({id,apiKey:'replacement'});
  const changed=await store.activate(id,{enrichment:{profile:snapshot,modelMetadata}});
  assert.equal(changed.activeId,id);assert.ok(changed.warning);assert.equal(changed.profiles[0].modelMetadata,undefined);
  const current=await store.resolve(id);
  const malformed=await store.activate(id,{enrichment:{profile:current,modelMetadata:{'example/model':{reasoningEfforts:['bad level']}}}});
  assert.equal(malformed.activeId,id);assert.ok(malformed.warning);
  const good=await store.activate(id,{enrichment:{profile:current,modelMetadata}});
  assert.deepEqual(good.profiles[0].modelMetadata,modelMetadata);assert.deepEqual(good.profiles[0].modelMetadataOverrides,{});
  await store.activate(id,{enrichment:{profile:current,modelMetadata:{'example/model':{inputModalities:[]}}}});
  assert.deepEqual((await store.resolve(id)).modelMetadata,modelMetadata);
  await store.save({id,modelMetadata:{'example/model':{displayName:'Mine',contextWindow:123}},
    modelMetadataOverrides:{'example/model':['displayName']}});
  const partial=await store.resolve(id);
  await store.activate(id,{enrichment:{profile:partial,modelMetadata:{'example/model':{displayName:'Upstream',inputModalities:['text'],reasoningEfforts:['low','medium']}}}});
  const merged=(await store.resolve(id)).modelMetadata['example/model'];
  assert.deepEqual(merged,{displayName:'Mine',contextWindow:123,inputModalities:['text'],reasoningEfforts:['low','medium']});
  const stale=await store.activate(id,{enrichment:{profile:partial,modelMetadata:{'example/model':{inputModalities:[]}}}});
  assert.ok(stale.warning);assert.deepEqual(stale.profiles[0].modelMetadata['example/model'],merged);
});

test('concurrent refreshers consume one credential generation and preserve the shared file owner', async t=>{
  const root=await directory(t),authPath=path.join(root,'auth.json');
  await writeFile(authPath,JSON.stringify(credentials('one')));
  const a=new ProviderProfiles({root,authPath}),b=new ProviderProfiles({root,authPath});
  const {profiles:[row]}=await a.list(),initial=await a.resolve(row.id);let calls=0;
  const refresh=async(auth,source)=>{
    calls++;
    assert.equal(source.currentLogin,true);assert.equal(source.authPath,authPath);
    assert.deepEqual(auth,initial.auth);
    const next=credentials('one',2);await writeFile(authPath,JSON.stringify(next));return next;
  };
  const [left,right]=await Promise.all([a.refreshAuth(row.id,initial.credentialVersion,refresh),b.refreshAuth(row.id,initial.credentialVersion,refresh)]);
  assert.equal(calls,1);assert.deepEqual(left,right);
  assert.equal(left.auth.tokens.refresh_token,'synthetic-refresh-2');
});

test('switches only after engine validation, handles active edits and preserves the old selection on failure', async () => {
  const applied = [];
  const store = new ProviderProfiles({applyActive:async (profile, commit) => {
    if (profile?.models.includes('unavailable')) throw new Error('engine unavailable');
    await commit();
    applied.push(profile?.id ?? null);
  }});
  const {profiles:[one]} = await store.save(api('one'));
  await store.activate(one.id);
  await assert.rejects(store.remove(one.id));
  await store.save({id:one.id,name:'Renamed'});
  assert.deepEqual(applied,[one.id]);
  await assert.rejects(store.save({id:one.id,name:'unavailable',models:['unavailable']}));
  assert.equal((await store.active()).name,'Renamed');
  await store.save({id:one.id, models:['new']});
  const backup = await store.exportData();
  backup.profiles[0].apiKey = 'replacement';
  await store.importData(backup);
  assert.equal((await store.active()).apiKey, 'replacement');
  await store.activate(null);
  assert.deepEqual(applied, [one.id,one.id,one.id,null]);
  assert.equal(await store.active(), null);
});

test('independent stores serialize disk writes, survive reopening and leave corrupt JSON intact', async t => {
  const root = await directory(t);
  const first = new ProviderProfiles({root}), second = new ProviderProfiles({root});
  assert.equal(await first.active(), null);
  await assert.rejects(lstat(path.join(root, 'providers')), {code:'ENOENT'});
  await Promise.all([...Array(12)].map((_, n) => (n % 2 ? first : second).save(api('p'+n))));
  const list = await new ProviderProfiles({root}).list();
  assert.equal(new Set(list.profiles.map(p => p.name)).size, 12);
  const file = path.join(root, 'providers','profiles.json');
  if (process.platform !== 'win32') {
    assert.equal((await lstat(file)).mode & 0o777, 0o600);
    assert.equal((await lstat(path.dirname(file))).mode & 0o777, 0o700);
  }
  await writeFile(file, '{"accidental-secret"');
  await assert.rejects(first.save(api('bad')), e => !e.message.includes('accidental-secret'));
  assert.equal(await readFile(file, 'utf8'), '{"accidental-secret"');
});
test('a second running window can select a provider already persisted by another window',async()=>{
 let running=null;
 const store=new ProviderProfiles({runtimeId:()=>running,applyActive:async(profile,commit)=>{await commit();running=profile?.id??null;}});
 const saved=await store.save({kind:'api',name:'Local',baseUrl:'http://127.0.0.1:8080/v1',models:['fixture']});
 const id=saved.profiles[0].id;
 await store.activate(id);
 running=null;
 assert.equal((await store.list()).activeId,null);
 assert.equal((await store.activate(id)).activeId,id);
 assert.equal(running,id);
});
