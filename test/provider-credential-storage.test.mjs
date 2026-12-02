import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {ProviderProfiles} from '../src/provider-profiles.mjs';

async function directory(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'codecang-vault-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
const api=apiKey=>({kind:'api',name:'Synthetic relay',apiKey,models:['fixture'],baseUrl:'https://relay.example.test/v1'});
function oauth(secret,time){
  const claims={sub:'one',email:'fixture@example.test'};
  return {auth_mode:'chatgpt',...(time?{last_refresh:time}:{}),tokens:{
    account_id:'workspace',id_token:'test.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.test',
    access_token:'access-'+secret,refresh_token:'refresh-'+secret,
  }};
}
const win={skip:process.platform!=='win32'};

test('Windows DPAPI protects keys and OAuth material, reopens under this user, and preserves tampered ciphertext',win,async t=>{
  const root=await directory(t),store=new ProviderProfiles({root});
  const secret=randomUUID(),official=oauth(randomUUID(),'2030-01-01T00:00:00Z');
  assert.equal(await store.active(),null);assert.deepEqual(await store.apiModelIds(),[]);
  assert.deepEqual(await readdir(root),[]);
  const {profiles:[relay]}=await store.save(api(secret));
  await store.importData(official);await store.activate(relay.id);
  const bytes=await readFile(store.file);
  for(const marker of [secret,...Object.values(official.tokens),'fixture@example.test'])assert.equal(bytes.includes(Buffer.from(marker)),false);
  assert.deepEqual(await readdir(store.dir),['profiles.json']);
  const reopened=new ProviderProfiles({root});
  const [selected,models]=await Promise.all([reopened.active(),reopened.apiModelIds()]);
  assert.equal(selected.apiKey,secret);assert.deepEqual(models,['fixture']);
  const backup=await reopened.exportData();
  assert.equal(backup.profiles[1].auth.tokens.refresh_token,official.tokens.refresh_token);
  assert.doesNotMatch(JSON.stringify(await reopened.list()),new RegExp(secret));
  const damaged=Buffer.from(bytes);damaged[damaged.length-1]^=1;
  await writeFile(store.file,damaged);
  await assert.rejects(reopened.active(),/解密|校验/);
  await assert.rejects(reopened.save(api('unused-secret')),/解密|校验/);
  assert.deepEqual(await readFile(store.file),damaged);
  assert.deepEqual(await readdir(store.dir),['profiles.json']);
});

test('Windows migrates a validated legacy state at startup without losing selection or retaining a plaintext backup',win,async t=>{
  const root=await directory(t),secret=randomUUID();
  const source=new ProviderProfiles(),{profiles:[row]}=await source.save(api(secret));
  await source.activate(row.id);
  const backup=await source.exportData(),store=new ProviderProfiles({root});
  await mkdir(store.dir);
  await writeFile(store.file,JSON.stringify({...backup,ignored:[],sourceFingerprint:null}));
  assert.ok((await readFile(store.file)).includes(Buffer.from(secret)));
  assert.equal((await store.active()).id,row.id);
  assert.equal((await readFile(store.file)).includes(Buffer.from(secret)),false);
  assert.deepEqual(await readdir(store.dir),['profiles.json']);
  assert.deepEqual(await new ProviderProfiles({root}).exportData(),backup);
  const invalid=Buffer.from('{"format":"unrecognized","secret":"'+secret+'"}');
  await writeFile(store.file,invalid);
  await assert.rejects(store.list());
  assert.deepEqual(await readFile(store.file),invalid);
});

test('automatic discovery cannot replace a different refresh token without a provably later generation',async t=>{
  const root=await directory(t),authPath=path.join(root,'synthetic-auth.json');
  const store=new ProviderProfiles({authPath});
  const time='2030-01-01T00:00:00Z';
  const {profiles:[row]}=await store.importData(oauth('saved',time));
  for(const timestamp of [time,undefined,'2029-01-01T00:00:00Z']){
    await writeFile(authPath,JSON.stringify(oauth('ambiguous',timestamp)));
    assert.equal((await store.resolve(row.id)).auth.tokens.refresh_token,'refresh-saved');
  }
  await store.importData(oauth('accepted',time));
  assert.equal((await store.resolve(row.id)).auth.tokens.refresh_token,'refresh-accepted');
  await writeFile(authPath,JSON.stringify(oauth('later','2031-01-01T00:00:00Z')));
  assert.equal((await store.resolve(row.id)).auth.tokens.refresh_token,'refresh-later');
});

test('changing the API origin requires an explicit replacement or clear, while same-origin edits keep the key',async ()=>{
  const store=new ProviderProfiles(),{profiles:[row]}=await store.save(api('fixture-key'));
  await store.save({id:row.id,baseUrl:'https://relay.example.test:443/v2'});
  assert.equal((await store.resolve(row.id)).apiKey,'fixture-key');
  const baseUrl='https://other.example.test/v1';
  await assert.rejects(store.save({id:row.id,baseUrl}),/重新填写/);
  assert.equal((await store.resolve(row.id)).baseUrl,'https://relay.example.test/v2');
  await store.save({id:row.id,baseUrl,apiKey:''});assert.equal((await store.resolve(row.id)).apiKey,'');
  await store.save({id:row.id,baseUrl:'https://third.example.test/v1',apiKey:'replacement'});
  assert.equal((await store.resolve(row.id)).apiKey,'replacement');
});
