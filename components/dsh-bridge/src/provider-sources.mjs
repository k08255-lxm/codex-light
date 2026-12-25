// Shared source manager, also deployed beside the installed bridge. No credentials or runtime boot.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

export const DSH_PROVIDER_SOURCES_VERSION=1;
const MAX_BYTES=512*1024,MAX_SOURCES=8;
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
const fail=(code,message,status=400)=>Object.assign(new Error(message),{code,status,outcome:'notExecuted'});
const digest=value=>createHash('sha256').update(value).digest('hex');
const canonical=value=>JSON.stringify(value,(_,v)=>plain(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const own=(o,k)=>Object.hasOwn(o,k);
const PROVIDER_KEYS=new Set(['apiKeyEnv','displayName','api','baseURL','models','modelOverrides','compat','defaultContextWindow','defaultMaxTokens','defaultInput','reasoning','thinkingBudgets','cacheRetention','transport','timeoutMs','websocketConnectTimeoutMs','streamIdleTimeoutMs','maxRequestImageBytes','maxRequestImages','imageOffloadCountQuantum','requestImageBudgetCount','requestImagePixelBudget','requestImageMaxDimension','requestImageMaxBytes','retryPolicy']);
function keys(value,allowed){if(!plain(value)||Object.keys(value).some(key=>!allowed.includes(key)))throw fail('INVALID_INPUT','配置来源参数无效');}
function atomic(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';try{fs.writeFileSync(temp,value,{flag:'wx',mode:0o600});fs.renameSync(temp,file);}finally{try{fs.unlinkSync(temp);}catch(error){if(error.code!=='ENOENT')throw error;}}}
function readJson(file){const info=fs.lstatSync(file);if(!info.isFile()||info.isSymbolicLink()||info.size>4*1024*1024)throw fail('INVALID_STATE','配置来源状态文件无效');return JSON.parse(fs.readFileSync(file,'utf8'));}
function sourcePath(value){if(typeof value!=='string'||value.length>4096||/[\x00-\x1f\x7f]/.test(value)||!path.isAbsolute(value)||path.basename(value).toLowerCase()!=='cordis.patch.yml')throw fail('INVALID_SOURCE_PATH','请选择绝对路径的 cordis.patch.yml 配置文件');return path.normalize(value);}
function safeError(error){return {code:error.code||'SOURCE_UNAVAILABLE',message:({ENOENT:'配置文件不存在',EACCES:'无权读取配置文件',EPERM:'无权读取配置文件'})[error.code]||error.message||'配置文件无法读取'};}
function safeData(value,depth=0){if(depth>16)throw fail('INVALID_PROVIDER','提供商配置层级过深');if(typeof value==='string'){if(value.length>32768||/[\x00]/.test(value))throw fail('INVALID_PROVIDER','提供商配置字段过大');return;}if(value===null||['number','boolean'].includes(typeof value))return;if(Array.isArray(value)){if(value.length>2000)throw fail('INVALID_PROVIDER','提供商配置数组过大');for(const row of value)safeData(row,depth+1);return;}if(!plain(value))throw fail('INVALID_PROVIDER','提供商配置必须是纯数据');for(const [key,entry] of Object.entries(value)){if(/^(?:apiKey|api_key|authorization|headers|token|password|secret|credentials|__proto__|prototype|constructor)$/i.test(key))throw fail('INLINE_SECRET_REJECTED','配置包含内联秘密、headers 或不安全字段；请保留凭据引用');safeData(entry,depth+1);}}
function validateProfile(provider){
 const invalid=()=>{throw fail('INVALID_PROVIDER','提供商或模型字段类型、取值无效');};
 const modalities=value=>Array.isArray(value)&&value.every(row=>['text','image'].includes(row));
 const efforts=value=>value===false||(plain(value)&&Object.entries(value).every(([key,row])=>['off','minimal','low','medium','high','xhigh','max'].includes(key)&&(row===null||typeof row==='string')));
 function model(row,override=false){const allowed=['name','contextWindow','maxTokens','input','reasoningEfforts','compat',...(override?[]:['id'])];if(!plain(row)||Object.keys(row).some(key=>!allowed.includes(key)))invalid();for(const key of ['contextWindow','maxTokens'])if(own(row,key)&&(!Number.isSafeInteger(row[key])||row[key]<=0))invalid();if(own(row,'name')&&typeof row.name!=='string')invalid();if(own(row,'input')&&!modalities(row.input))invalid();if(own(row,'reasoningEfforts')&&!efforts(row.reasoningEfforts))invalid();if(own(row,'compat')&&!plain(row.compat))invalid();}
 for(const key of ['defaultContextWindow','defaultMaxTokens','streamIdleTimeoutMs','maxRequestImageBytes','maxRequestImages','imageOffloadCountQuantum','requestImageBudgetCount','requestImagePixelBudget','requestImageMaxDimension','requestImageMaxBytes'])if(own(provider,key)&&(!Number.isSafeInteger(provider[key])||provider[key]<=0))invalid();
 for(const key of ['timeoutMs','websocketConnectTimeoutMs'])if(own(provider,key)&&(!Number.isSafeInteger(provider[key])||provider[key]<0))invalid();
 if(own(provider,'displayName')&&typeof provider.displayName!=='string')invalid();if(own(provider,'defaultInput')&&!modalities(provider.defaultInput))invalid();if(own(provider,'compat')&&!plain(provider.compat))invalid();if(own(provider,'cacheRetention')&&!['none','short','long'].includes(provider.cacheRetention))invalid();if(own(provider,'transport')&&!['sse','websocket','websocket-cached','auto'].includes(provider.transport))invalid();if(provider.models)for(const row of provider.models)model(row);if(own(provider,'modelOverrides')){if(!plain(provider.modelOverrides))invalid();for(const row of Object.values(provider.modelOverrides))model(row,true);}
}
function providersFrom(document){
 if(document===null)document=[];
 if(!Array.isArray(document)||document.some(row=>!plain(row)))throw fail('INVALID_PROVIDER_DOCUMENT','配置须为 Cordis 条目数组');
 const providers=Object.create(null);
 let adapterSeen=false;
 function visit(rows,depth=0){
  if(!Array.isArray(rows)||depth>3)return;
  for(const row of rows){
   if(!plain(row)||row.disabled===true)continue;
   if(row.id==='llm-pi-ai'){
    if(adapterSeen||row.name!==undefined&&row.name!=='@deepseek-ai/dsh-llm-pi-ai')throw fail('INVALID_PROVIDER_DOCUMENT','配置须包含唯一 llm-pi-ai 的 providers 声明');
    adapterSeen=true;
    if(row.config?.providers!==undefined){
     validateProviders(row.config.providers);
     Object.assign(providers,row.config.providers);
    }
   }else if(row.name==='@deepseek-ai/dsh-llm-pi-ai/provider'){
    if(!plain(row.config)||typeof row.config.provider!=='string')throw fail('INVALID_PROVIDER_DOCUMENT','独立提供商缺少路由名称');
    const {provider,...profile}=row.config;
    validateProviders({[provider]:profile});
    providers[provider]=profile;
   }
   visit(row.insert,depth+1);
  }
 }
 visit(document);
 if(Object.keys(providers).length>128)throw fail('INVALID_PROVIDER','提供商数量无效');
 return providers;
}
function validateProviders(providers){
 if(!plain(providers))throw fail('INVALID_PROVIDER_DOCUMENT','提供商声明无效');
 safeData(providers);
 if(Object.keys(providers).length>128)throw fail('INVALID_PROVIDER','提供商数量无效');
 for(const [id,provider] of Object.entries(providers)){
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(id)||!plain(provider)||Object.keys(provider).some(key=>!PROVIDER_KEYS.has(key)))throw fail('INVALID_PROVIDER','提供商声明含无效或未支持字段');
  if(own(provider,'apiKeyEnv')&&(typeof provider.apiKeyEnv!=='string'||! /^[A-Za-z_][A-Za-z0-9_]{0,199}$/.test(provider.apiKeyEnv)))throw fail('INVALID_CREDENTIAL_REFERENCE','凭据引用须为环境变量名称');
  if(own(provider,'api')&&(typeof provider.api!=='string'||!['openai-completions','openai-responses','anthropic-messages','google-generative-ai'].includes(provider.api)))throw fail('UNSUPPORTED_PROVIDER_API','不支持此 DSH 供应商协议');
  if(own(provider,'baseURL')){let url;try{url=new URL(provider.baseURL);}catch{throw fail('INVALID_PROVIDER_URL','提供商地址无效');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw fail('INVALID_PROVIDER_URL','提供商地址须为不含认证或查询参数的 HTTP(S) 地址');}
  if(own(provider,'models')&&(!Array.isArray(provider.models)||provider.models.some(model=>!plain(model)||typeof model.id!=='string'||!model.id||model.id.length>256)))throw fail('INVALID_PROVIDER','模型声明无效');
  validateProfile(provider);
 }
}
function publicProviders(providers){return Object.entries(providers).map(([id,row])=>({id,api:row.api??null,baseURL:row.baseURL??null,modelCount:Array.isArray(row.models)?row.models.length:null}));}

export function yamlParser({home=os.homedir(),cli}={}){
 const candidates=[fileURLToPath(import.meta.url),fileURLToPath(new URL('../components/dsh-bridge/package.json',import.meta.url)),...(cli?[cli]:[]),path.join(home,'profiles','package.json'),path.join(home,'profiles','node_modules','yaml','package.json')];
 let YAML;for(const file of candidates){try{const req=createRequire(file);YAML=file.endsWith(path.join('yaml','package.json'))?req(file.replace(/package\.json$/,'dist/index.js')):req('yaml');if(typeof YAML.parseDocument==='function')break;}catch{}}
 if(!YAML)throw fail('DSH_PARSER_UNAVAILABLE','找不到已安装 DSH 的 YAML 解析器',503);
 return text=>{try{const doc=YAML.parseDocument(text,{version:'1.2',uniqueKeys:true});if(doc.errors.length||doc.warnings.length)throw Error();return doc.toJS({maxAliasCount:0});}catch{throw fail('INVALID_YAML','配置 YAML 无效，或含重复键、别名、自定义标签');}};
}

export class ProviderSources {
 constructor({configDir,stateDir,home,sourcePath:defaultSource,parseYaml,cli}={}){this.configDir=configDir;this.stateDir=stateDir;this.home=home||path.join(os.homedir(),'.dsh');this.defaultSource=defaultSource?sourcePath(defaultSource):path.join(this.home,'profiles','desktop','cordis.patch.yml');this.parseYaml=parseYaml;this.cli=cli;this.settingsFile=path.join(configDir,'provider-sources.json');this.effectiveFile=path.join(stateDir,'provider-sources-effective.json');}
 mutate(run){fs.mkdirSync(this.configDir,{recursive:true});const file=this.settingsFile+'.lock';let fd;for(let attempt=0;attempt<2;attempt++){try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({pid:process.pid}));break;}catch(error){if(error.code!=='EEXIST')throw error;let alive=true;try{const lock=readJson(file);if(Number.isSafeInteger(lock.pid)&&lock.pid>0){try{process.kill(lock.pid,0);}catch(e){if(e.code==='ESRCH')alive=false;}}}catch{}if(alive||attempt)throw fail('SOURCE_BUSY','另一个配置写入正在进行，请稍后重新读取',409);try{fs.unlinkSync(file);}catch(e){if(e.code!=='ENOENT')throw e;}}}try{return run();}finally{fs.closeSync(fd);fs.unlinkSync(file);}}
 settings(){if(!fs.existsSync(this.settingsFile)){const standard=path.join(this.home,'profiles','desktop','cordis.patch.yml'),selectedSourceIds=!fs.existsSync(this.defaultSource)&&path.resolve(this.defaultSource)===path.resolve(standard)?[]:['default'];return {version:1,revision:digest(canonical({source:this.defaultSource,selectedSourceIds})),autoFollow:true,selectedSourceIds,custom:[]};}let value;try{value=readJson(this.settingsFile);}catch{throw fail('INVALID_STATE','配置来源设置文件无效');}keys(value,['version','revision','autoFollow','selectedSourceIds','custom']);if(value.version!==1||typeof value.revision!=='string'||typeof value.autoFollow!=='boolean'||!Array.isArray(value.selectedSourceIds)||value.selectedSourceIds.length>MAX_SOURCES||value.selectedSourceIds.some(id=>typeof id!=='string')||!Array.isArray(value.custom)||value.custom.length>32)throw fail('INVALID_STATE','配置来源设置文件无效');for(const row of value.custom){keys(row,['id','path']);sourcePath(row.path);if(typeof row.id!=='string'||!/^custom:[a-f0-9]{24}$/.test(row.id))throw fail('INVALID_STATE','配置来源设置文件无效');}return value;}
 catalog(settings=this.settings()){const rows=[{id:'default',kind:'default',label:'安装时配置来源',path:this.defaultSource}];const dir=path.join(this.home,'profiles');if(fs.existsSync(dir)){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){if(!entry.isDirectory()||entry.name==='node_modules'||! /^[a-zA-Z0-9._-]+$/.test(entry.name))continue;const file=path.join(dir,entry.name,'cordis.patch.yml');if(fs.existsSync(file))rows.push({id:'profile:'+entry.name,kind:'profile',label:entry.name,path:file});}}rows.push(...settings.custom.map(row=>({...row,kind:'custom',label:path.basename(path.dirname(row.path))})));return rows;}
 readSource(row){try{const file=sourcePath(row.path),stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_BYTES)throw fail('INVALID_SOURCE_FILE','配置须为不超过 512 KiB 的普通文件');const canonicalPath=fs.realpathSync(file);if(path.basename(canonicalPath).toLowerCase()!=='cordis.patch.yml')throw fail('INVALID_SOURCE_FILE','配置真实路径不是 cordis.patch.yml');const bytes=fs.readFileSync(file);if(bytes.length>MAX_BYTES)throw fail('INVALID_SOURCE_FILE','配置文件过大');const after=fs.statSync(file);if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw fail('SOURCE_CHANGED','配置正在更新，请稍后重试',409);const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),providers=providersFrom((this.parseYaml||=yamlParser({home:this.home,cli:this.cli}))(text));return {...row,valid:true,hash:digest(bytes),modifiedAt:after.mtime.toISOString(),providers:publicProviders(providers),_providers:providers,error:null};}catch(error){return {...row,valid:false,hash:null,modifiedAt:null,providers:[],error:safeError(error)};}}
 selected(settings){const catalog=this.catalog(settings),sources=settings.selectedSourceIds.map(id=>{const row=catalog.find(row=>row.id===id);if(!row)throw fail('SOURCE_MISSING','所选配置来源不存在');const source=this.readSource(row);if(!source.valid)throw fail(source.error.code,source.error.message);return source;});const providers=Object.create(null),owners=new Map();for(const source of sources)for(const [id,row] of Object.entries(source._providers)){if(own(providers,id)&&canonical(providers[id])!==canonical(row))throw fail('SOURCE_CONFLICT','多个已选配置文件声明了不同的同名提供商，请只选一个来源',409);providers[id]=row;const list=owners.get(id)||[];list.push(source.id);owners.set(id,list);}return {providers,sources,owners};}
 snapshotFile(settings){return path.join(this.stateDir,'provider-source-revisions',digest(settings.revision)+'.json');}
 snapshot(settings,{force=false,persist=true}={}){const file=this.snapshotFile(settings);let effective;if(fs.existsSync(file)){try{effective=readJson(file);}catch{throw fail('INVALID_STATE','有效配置快照无效');}}if(!settings.autoFollow&&!force&&effective?.settingsRevision===settings.revision)return effective;const selected=this.selected(settings),sourceHashes=Object.fromEntries(selected.sources.map(row=>[row.id,row.hash])),revision=digest(canonical({sourceHashes,providers:selected.providers}));if(effective?.revision===revision&&effective.settingsRevision===settings.revision)return effective;const next={version:1,revision,settingsRevision:settings.revision,generatedAt:new Date().toISOString(),sourceIds:[...settings.selectedSourceIds],sourceHashes,providers:selected.providers,providerSources:Object.fromEntries(selected.owners)};if(persist)atomic(file,JSON.stringify(next));return next;}
 modelProviders(){return this.snapshot(this.settings(),{persist:false}).providers;}
 publicEffective(value){if(!value)return null;return {revision:value.revision,generatedAt:value.generatedAt,sourceIds:value.sourceIds,sourceHashes:value.sourceHashes,providerCount:Object.keys(value.providers||{}).length,mode:Object.keys(value.providers||{}).length?'imports':'builtin'};}
 activation(){try{const lock=readJson(path.join(this.stateDir,'daemon.lock')),active=readJson(path.join(this.stateDir,'provider-sources-active.json'));if(active.version===1&&lock.pid===active.pid)return {state:'active',restartRequired:false};}catch{}return {state:'pendingRestart',restartRequired:true};}
 status(){const settings=this.settings(),sources=this.catalog(settings).map(row=>{const {_providers,...source}=this.readSource(row);return {...source,selected:settings.selectedSourceIds.includes(row.id)};});let effective=null,error=null;try{const file=this.snapshotFile(settings);if(fs.existsSync(file))effective=readJson(file);this.selected(settings);}catch(e){error=safeError(e);}const drift=!effective||settings.revision!==effective.settingsRevision||settings.selectedSourceIds.some(id=>sources.find(row=>row.id===id)?.hash!==effective.sourceHashes[id]);return {available:true,revision:settings.revision,autoFollow:settings.autoFollow,selectedSourceIds:settings.selectedSourceIds,sources,effective:this.publicEffective(effective),drift,error,activation:this.activation(),policy:'new-runtime-only',validation:'provider-import-schema'};}
 register(input){return this.mutate(()=>{keys(input,['path']);const file=sourcePath(input.path),settings=this.settings(),catalog=this.catalog(settings);if(catalog.some(row=>path.resolve(row.path).toLowerCase()===path.resolve(file).toLowerCase()))return this.status();const row={id:'custom:'+digest(file).slice(0,24),path:file},source=this.readSource(row);if(!source.valid)throw fail(source.error.code,source.error.message);if(settings.custom.length>=32)throw fail('SOURCE_LIMIT','自定义配置来源已达上限');const next={...settings,revision:randomUUID(),custom:[...settings.custom,row]},frozen=this.snapshotFile(settings);if(!settings.autoFollow&&fs.existsSync(frozen)){const saved=readJson(frozen);atomic(this.snapshotFile(next),JSON.stringify({...saved,settingsRevision:next.revision}));}atomic(this.settingsFile,JSON.stringify(next));return this.status();});}
 configure(input){return this.mutate(()=>{keys(input,['sourceIds','autoFollow','expectedRevision']);const settings=this.settings();if(input.expectedRevision!==settings.revision)throw fail('REVISION_CONFLICT','来源设置已变化，请重新读取后再保存',409);if(!Array.isArray(input.sourceIds)||input.sourceIds.length>MAX_SOURCES||input.sourceIds.some(id=>typeof id!=='string')||new Set(input.sourceIds).size!==input.sourceIds.length||typeof input.autoFollow!=='boolean')throw fail('INVALID_INPUT','来源选择参数无效');const next={...settings,revision:randomUUID(),selectedSourceIds:input.sourceIds,autoFollow:input.autoFollow};this.selected(next);this.snapshot(next,{force:true});atomic(this.settingsFile,JSON.stringify(next));return this.status();});}
 refresh(input={}){return this.mutate(()=>{keys(input,[]);this.snapshot(this.settings(),{force:true});return this.status();});}
 prepare(config){if(!fs.existsSync(this.settingsFile))this.mutate(()=>{if(!fs.existsSync(this.settingsFile))atomic(this.settingsFile,JSON.stringify(this.settings()));});const settings=this.settings(),snapshot=this.snapshot(settings),out={...config,providerRevision:snapshot.revision};const providerPatch=Object.keys(snapshot.providers).length?'\n- insert:\n    - id: llm-pi-ai\n      name: "@deepseek-ai/dsh-llm-pi-ai"\n      config:\n        providers: '+JSON.stringify(snapshot.providers)+'\n':'';const dir=path.join(this.stateDir,'provider-snapshots');for(const field of ['patch','legacyPatch']){const base=fs.readFileSync(config[field],'utf8'),text=base+providerPatch,file=path.join(dir,digest(text)+'.patch.yml');if(!fs.existsSync(file))atomic(file,text);out[field]=file;}return out;}
 markActive(pid=process.pid){atomic(path.join(this.stateDir,'provider-sources-active.json'),JSON.stringify({version:1,pid,startedAt:new Date().toISOString()}));}
}
