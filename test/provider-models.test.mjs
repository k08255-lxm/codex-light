import test from 'node:test';
import assert from 'node:assert/strict';
import { providerModelList, providerSessionDefaults } from '../src/provider-models.mjs';

test('official accounts always use the native list and defaults, including legacy profiles with stored models', async () => {
  const rows = [{ model: 'b', displayName: 'B', supportedReasoningEfforts: ['high'], serviceTiers: [{ id: 'priority' }] }];
  const read = async ({ cursor }) => cursor ? { data: rows, nextCursor: null } : { data: [{ model: 'a' }], nextCursor: 'native' };
  const profile = { kind: 'official', id: 'account', models: [] };
  assert.deepEqual(await providerModelList(null, {}, read), await read({}));
  assert.deepEqual(await providerModelList(profile, {}, read), { ...await read({}), providerId: 'account' });
  profile.models = ['b', 'future'];
  assert.deepEqual(await providerModelList(profile, {cursor:'native'}, read),{data:rows,nextCursor:null,providerId:'account'});
  const defaults={model:'native-default',reasoningEffort:'high'};
  assert.equal(providerSessionDefaults(profile,defaults),defaults);
});

test('saved API model metadata reaches the menu and automatic selection without importing billing tiers', async () => {
  const profile={kind:'api',id:'api',models:['alias','unknown'],modelMetadata:{alias:{displayName:'My model',reasoningEfforts:['low','xhigh'],defaultReasoningEffort:'xhigh',inputModalities:['text'],contextWindow:32000}}};
  const {data}=await providerModelList(profile,{},()=>assert.fail());
  assert.deepEqual(data[0],{model:'alias',id:'alias',displayName:'My model',serviceTiers:[],supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'xhigh'}],defaultReasoningEffort:'xhigh',inputModalities:['text'],contextWindow:32000,hidden:false,isDefault:true});
  assert.ok(!Object.hasOwn(data[1],'supportedReasoningEfforts')&&!Object.hasOwn(data[1],'inputModalities'));
  assert.deepEqual(providerSessionDefaults(profile,{reasoningEffort:'medium'}),{model:'alias',reasoningEffort:'xhigh'});
});

test('API menus are ordered, independent of official catalog, and their cursors expire after edits or switches', async () => {
  const profile = { kind: 'api', id: 'private-api', models: ['b', 'a', 'other'], apiKey: 'fixture-secret' };
  const read = () => assert.fail('custom API used native catalog');
  const page = await providerModelList(profile, { limit: 1 }, read);
  assert.equal(JSON.stringify(page).includes(profile.apiKey), false);
  assert.deepEqual(page.data.map(row => row.model), ['b']);
  const next = await providerModelList(profile, { cursor: page.nextCursor, limit: 2 }, read);
  assert.deepEqual(next.data.map(row => row.model), ['a', 'other']);
  assert.equal(next.nextCursor, null);
  for (const changed of [{ ...profile, id: 'other' }, { ...profile, models: ['a', 'other'] }]) {
    await assert.rejects(providerModelList(changed, { cursor: page.nextCursor }, read), /菜单已变化/);
  }
  const defaults = { model: 'engine', sandbox: 'read-only' };
  assert.deepEqual(providerSessionDefaults(profile, defaults), { ...defaults, model: 'b' });
  assert.equal(providerSessionDefaults(null, defaults), defaults);
});
