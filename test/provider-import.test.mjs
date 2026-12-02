import test from 'node:test';
import assert from 'node:assert/strict';
import {parseProviderImport} from '../src/provider-import.mjs';
import {ProviderProfiles} from '../src/provider-profiles.mjs';

const config=`model_provider = 'relay'
model = 'relay-model'
[model_providers.other]
base_url = 'https://other.example.test/v1'
[model_providers.relay]
name = "Relay #1" # comment
base_url = "https://relay.example.test/v1/"
wire_api = "responses"
experimental_bearer_token = 'embedded-test-key'
`;
const link=params=>'ccswitch://v1/import?'+new URLSearchParams({resource:'provider',app:'codex',...params});

test('reads CC Switch provider wrappers, native TOML and inline JSON/TOML sharing formats',()=>{
 const expected={kind:'api',name:'Relay #1',models:['relay-model'],baseUrl:'https://relay.example.test/v1',apiKey:'embedded-test-key'};
 assert.deepEqual(parseProviderImport(config),expected);
 const settings={auth:{OPENAI_API_KEY:'native-test-key'},config};
 assert.deepEqual(parseProviderImport(JSON.stringify({name:'Named',settingsConfig:settings})),{...expected,name:'Named',apiKey:'native-test-key'});
 for(const [format,source] of [['json',JSON.stringify(settings)],['toml',config]]){
  assert.deepEqual(parseProviderImport(link({configFormat:format,config:Buffer.from(source).toString('base64url'),apiKey:'link-test-key',
   endpoint:'https://primary.example.test/v1,https://backup.example.test/v1',model:'override',name:'named'})),
   {...expected,baseUrl:'https://primary.example.test/v1',models:['override'],apiKey:'link-test-key',name:'named'});
 }
 const plain=parseProviderImport(link({name:'Minimal',endpoint:'https://simple.example.test/v1',apiKey:'fixture'}));
 assert.deepEqual(plain.models,['gpt-5-codex']);
});

test('link input remains data, refuses incompatible routes, and never includes secrets in conversion errors',async ()=>{
 const secret='sensitive-fixture';
 for(const input of [link({app:'claude',apiKey:secret}),link({configUrl:'https://example.test/'+secret}),
  {config:config.replace('"responses"', '"chat"')},
  {config:'model = "'+secret+'\n'},
  {config:config.replace("experimental_bearer_token = 'embedded-test-key'","env_key = 'CODECANG_TEST_SECRET'")},
  {config:config.replace('https://relay.example.test/v1/', 'https://u:'+secret+'@relay.example.test/v1/')}])
  assert.throws(()=>parseProviderImport(input),e=>!e.message.includes(secret));
 const store=new ProviderProfiles();
 const records=parseProviderImport([config,link({name:'Second',endpoint:'https://second.example.test/v1',apiKey:'fixture'})]);
 await store.importData(records);await store.importData(records);
 assert.equal((await store.list()).profiles.length,2);
 const backup=await store.exportData();
 assert.equal((await store.importData(parseProviderImport([backup,config]))).profiles.length,2);
 await assert.rejects(store.importData([...records,{kind:'api',name:'bad',models:[],baseUrl:'bad'}]));
 assert.deepEqual(await store.exportData(),backup);
});

test('imports CC Switch model mappings using request IDs and explicit metadata, without resolving a catalog path',async ()=>{
 const rows=[{model:'vision',displayName:'My vision',contextWindow:'250000',inputModalities:['text','image'],reasoningLevels:['low','max'],defaultReasoningLevel:'max'},
  {model:'relay-model',display_name:'Default',context_window:8192},{model:'vision',displayName:'duplicate'},{model:'other'}];
 const settings={config,auth:{OPENAI_API_KEY:'fixture'},modelCatalog:{models:rows}};
 const result=parseProviderImport({settingsConfig:settings});
 assert.deepEqual(result.models,['relay-model','vision','other']);
 assert.deepEqual(result.modelMetadata.vision,{displayName:'My vision',contextWindow:250000,inputModalities:['text','image'],reasoningEfforts:['low','max'],defaultReasoningEffort:'max'});
 assert.equal(result.modelMetadata['relay-model'].contextWindow,8192);
 const {profiles:[imported]}=await new ProviderProfiles().importData(result);
 assert.equal(imported.modelMetadata.vision.defaultReasoningEffort,'max');
 const noDefault={...settings,config:config.replace("model = 'relay-model'",'')};
 assert.deepEqual(parseProviderImport(noDefault).models,['vision','relay-model','other']);
 assert.deepEqual(parseProviderImport({config:"model_catalog_json = '/nonexistent/synthetic.json'\n"+config}).models,['relay-model']);
 assert.throws(()=>parseProviderImport({meta:{apiFormat:'openai_chat'},settingsConfig:settings}),/协议转换/);
});
