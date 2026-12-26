import {createRequire} from 'node:module';
import {verifyDshBundle} from './dsh-bundle-integrity.mjs';
import {ProviderSources} from './dsh-provider-sources.mjs';
import {promisify} from 'node:util';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {execFile,spawnSync} from 'node:child_process';import {createHash,randomUUID} from 'node:crypto';import {fileURLToPath} from 'node:url';
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const error=(code,message,status=400,outcome='notExecuted')=>Object.assign(new Error(message),{code,status,outcome});
const strict=(input,allowed)=>{if(!plain(input)||Object.keys(input).some(key=>!allowed.includes(key)))throw error('INVALID_INPUT','DSH 连接参数无效');};
const json=file=>{const stat=fs.statSync(file);if(!stat.isFile()||stat.size>128*1024)throw error('INVALID_INSTALLATION','组件配置文件无效');return JSON.parse(fs.readFileSync(file,'utf8'));};
const managed=new Set(['mdm','system','enterpriseManaged','legacyManagedConfigTomlFromFile','legacyManagedConfigTomlFromMdm']);
const SERVER='dsh_subagent',PROFILE='codex-light-bridge';
const modelSettings=()=>import('./dsh-host/model-defaults.mjs').catch(()=>{throw error('DSH_COMPONENT_UNAVAILABLE','随包 DSH 桥缺少模型设置组件',503);});
const runCatalog = promisify(execFile);

/** Both startup and manual connection use this verified installation and registration. */
export class BundledDshBridge {
 async permissionStatus(){return (await modelSettings()).readPermissionDefault(this.configDir);}
 async reviewerStatus(){return (await modelSettings()).readReviewerDefault(this.configDir);}
 async saveReviewer(value){return (await modelSettings()).saveReviewerDefault(this.configDir,value);}
 async savePermission(value){return (await modelSettings()).savePermissionDefault(this.configDir,value);}
 async modelStatus(){return (await modelSettings()).readModelDefaults(this.configDir);}
 async saveModel(value){return (await modelSettings()).saveModelDefaults(this.configDir,value);}
 async dismissModelReminder(){return (await modelSettings()).dismissModelReminder(this.configDir);}
 constructor({componentRoot=fileURLToPath(new URL('../components/dsh-bridge/',import.meta.url)),bridgeManager=null,env=process.env,home=os.homedir(),stateRoot,spawnSyncFn=spawnSync,runCatalogFn=runCatalog}={}){this.bridgeManager=bridgeManager;this._staticRoot=path.resolve(componentRoot);this.env=env;this.home=home;this.dshHome=env.DSH_HOME&&path.isAbsolute(env.DSH_HOME)?env.DSH_HOME:path.join(home,'.dsh');this.stateRoot=stateRoot||(process.platform==='win32'?path.join(env.LOCALAPPDATA||path.join(home,'AppData','Local'),'CodexLight','dsh'):path.join(env.XDG_DATA_HOME||path.join(home,'.local','share'),'codex-light','dsh'));this.configDir=path.join(this.stateRoot,'config');this.stateDir=path.join(this.stateRoot,'state');this.spawnSync=spawnSyncFn;this.runCatalog=runCatalogFn;this._catalogCache=null;this._catalogPending=new Map();}
 get root(){return this.bridgeManager?this.bridgeManager.activeRoot():this._staticRoot;}
 set root(value){this._staticRoot=path.resolve(value);}
 ownsRoot(candidate){if(typeof candidate!=='string'||!candidate)return false;const resolved=path.resolve(candidate);return this.bridgeManager?this.bridgeManager.ownsRoot(resolved):resolved===this._staticRoot;}
 async modelCatalog(){
  const {modelChoices}=await modelSettings();
  let providers={},catalog={},catalogError=null,installation=null;
  const file=path.join(this.configDir,'installation.json');
  if(fs.existsSync(file)){
   try{const installed=json(file);if(installed.owner==='codex-light'&&this.ownsRoot(installed.root))installation=installed;}catch{}
  }
  try{
   const sources=new ProviderSources({configDir:this.configDir,stateDir:this.stateDir,home:installation?.env?.DSH_HOME||this.dshHome,sourcePath:installation?.env?.DSH_DESKTOP_PROVIDER_CONFIG});
   providers=sources.modelProviders();
  }catch{
   catalogError='无法读取已启用的 DSH 模型来源。请检查下方配置。';
  }
  const executable=this.executable(installation?.node)??this.detect().executablePath;
  if(executable&&this.bundled().available){
   try{
    const providerIds=Object.keys(providers).filter(id=>!providers[id].models?.length);
    const activeRoot=this.root;
    let cacheKey=null;
    try{
     const asar=fs.statSync(path.join(path.dirname(executable),'resources','app.asar'));
     cacheKey=JSON.stringify([executable,asar.size,asar.mtimeMs,activeRoot,providerIds]);
    }catch{}
    if(cacheKey&&this._catalogCache?.key===cacheKey){
     catalog=this._catalogCache.catalog;
     catalogError??=catalog.error??null;
    }else{
     const load=async()=>{
      const env={SystemRoot:process.env.SystemRoot,ELECTRON_RUN_AS_NODE:'1'};
      const args=['--expose-internals','--conditions=import',path.join(activeRoot,'src','model-catalog.mjs'),JSON.stringify(providerIds)];
      const {stdout}=await this.runCatalog(executable,args,{env,windowsHide:true,timeout:8000,maxBuffer:1024*1024});
      const parsed=JSON.parse(stdout);
      if(!plain(parsed))throw new Error('Invalid DSH model catalog');
      if(cacheKey&&!parsed.error)this._catalogCache={key:cacheKey,catalog:parsed};
      return parsed;
     };
     let installed;
     if(cacheKey){
      let pending=this._catalogPending.get(cacheKey);
      if(!pending){
       pending=load().finally(()=>{if(this._catalogPending.get(cacheKey)===pending)this._catalogPending.delete(cacheKey);});
       this._catalogPending.set(cacheKey,pending);
      }
      installed=await pending;
     }else installed=await load();
     catalog=installed;
     catalogError??=catalog.error??null;
    }
   }catch{
    catalogError??='无法读取已安装 DSH 的模型目录。';
   }
  }
  return {models:modelChoices(providers,{catalog}),catalogError};
 }
 bundled(){
  try {
   const resolved=this.bridgeManager?this.bridgeManager.resolve():null;
   const activeRoot=resolved?resolved.root:this._staticRoot;
   const extra=resolved?{source:resolved.source,baselineVersion:resolved.baselineVersion,dshRuntime:resolved.dshRuntime,contractVersion:resolved.contractVersion}:{};
   if(resolved?.format==='codex-light-dsh-bundle-v1'){
    return {available:true,version:resolved.version,dependenciesReady:true,...extra};
   }
   const manifest=json(path.join(activeRoot,'manifest.json'));
   if(Object.hasOwn(manifest,'format')) {
    // A damaged release must never fall back to whatever dependencies happen to be installed.
    const verified=verifyDshBundle(activeRoot);
    return {available:true,version:verified.version,dependenciesReady:true,...extra};
   }
   // Source checkouts remain usable after a real dependency install. Package metadata
   // alone is not evidence that the executable dependency graph exists.
   const entry=path.join(activeRoot,'src','light-entry.mjs');
   if(manifest.component!=='codex-light-dsh-bridge'||manifest.entry!=='src/light-entry.mjs'||!fs.statSync(entry).isFile())throw Error('Invalid development entry');
   const require=createRequire(path.join(activeRoot,'package.json'));
   const modules=fs.realpathSync(path.join(activeRoot,'node_modules'));
   const ready=['@modelcontextprotocol/sdk/server/mcp.js','ws','zod','yaml'].every(name=>{
    const file=fs.realpathSync(require.resolve(name)),relative=path.relative(modules,file);
    return relative&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)&&fs.statSync(file).isFile();
   });
   return {available:true,version:manifest.version,dependenciesReady:ready,...extra};
  }catch{return {available:false,version:null,dependenciesReady:false};}
 }
 executable(value){if(typeof value!=='string'||!path.isAbsolute(value)||value.length>4096||/[\x00-\x1f\x7f]/.test(value)||path.basename(value).toLowerCase()!=='deepseek harness.exe')return null;try{const full=fs.realpathSync(value);if(!fs.statSync(full).isFile()||!fs.statSync(path.join(path.dirname(full),'resources','app.asar')).isFile())return null;return full;}catch{return null;}}
 detect(){const candidates=[this.env.CODEX_LIGHT_DSH_EXECUTABLE,this.env.DSH_DESKTOP_EXECUTABLE,...(process.platform==='win32'?[path.join(this.env.LOCALAPPDATA||path.join(this.home,'AppData','Local'),'Programs','DeepSeek Harness','DeepSeek Harness.exe'),path.join(this.env.ProgramFiles||'C:\\Program Files','DeepSeek Harness','DeepSeek Harness.exe')]:[])];for(const candidate of candidates){const value=this.executable(candidate);if(value)return {installed:true,executablePath:value};}return {installed:false,executablePath:null};}
 probe(value){
  const executablePath=this.executable(value);
  if(!executablePath)throw error('DSH_NOT_FOUND','请选择已安装的 DeepSeek Harness.exe');
  const result=this.spawnSync(executablePath,['--expose-internals',path.join(this.root,'src','probe-desktop.cjs')],{env:{...this.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,encoding:'utf8',timeout:10000,maxBuffer:8192,shell:false});
  return this.probeResult(executablePath,result);
 }
 async probeForDefault(value){
  const executablePath=this.executable(value);
  if(!executablePath)throw error('DSH_NOT_FOUND','未检测到 DSH 桌面版');
  const result=await this.runCatalog(executablePath,['--expose-internals',path.join(this.root,'src','probe-desktop.cjs')],{env:{...this.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,timeout:10000,maxBuffer:8192});
  return this.probeResult(executablePath,{...result,status:0});
 }
 probeResult(executablePath,result){
  let info;try{info=JSON.parse(result.stdout.trim());}catch{}
  if(result.error||result.status!==0||info?.name!=='@deepseek-ai/dsh-desktop-host'||info.sqlite!==true)throw error('DSH_RUNTIME_UNSUPPORTED','未检测到 DSH 桌面版的 Node/SQLite 运行环境');
  const req=createRequire(import.meta.url),versionsPath=path.join(this.root,'src','runtime-versions.cjs');
  try{delete req.cache[req.resolve(versionsPath)];}catch{}
  const {supported,nodeRequirement,supportsNode}=req(versionsPath);
  const requirement=nodeRequirement(info.version);
  if(!requirement)throw error('DSH_RUNTIME_UNSUPPORTED',`当前桥支持 DSH ${supported}`);
  if(!supportsNode(info.version,info.node))throw error('DSH_RUNTIME_UNSUPPORTED',`DSH ${info.version} 需要 Node ${requirement}，检测到 ${info.node}`);
  const stat=fs.statSync(executablePath);
  return {executablePath,version:info.version,node:info.node,identity:{size:stat.size,mtimeMs:stat.mtimeMs}};
 }
 registration(executablePath){return {command:executablePath,args:['--expose-internals',path.join(this.root,'src','light-entry.mjs'),'mcp','--desktop'],env:{ELECTRON_RUN_AS_NODE:'1',CODEX_LIGHT_DSH_BRIDGE:'1',DSH_SUBAGENT_CONFIG:this.configDir,DSH_SUBAGENT_STATE:this.stateDir,DSH_SUBAGENT_DATA:this.stateRoot},startup_timeout_sec:30,tool_timeout_sec:3600,enabled:true};}
 owns(value){
  if(typeof value?.command!=='string'||path.basename(value.command).toLowerCase()!=='deepseek harness.exe')return false;
  const expected=this.registration(value.command).args;
  if(!Array.isArray(value.args)||value.args.length!==expected.length||value.args[0]!==expected[0]||value.args[2]!==expected[2]||value.args[3]!==expected[3])return false;
  const script=value.args[1];
  if(typeof script!=='string')return false;
  const srcDir=path.dirname(script),candidateRoot=path.basename(srcDir)==='src'&&path.basename(script)==='light-entry.mjs'?path.dirname(srcDir):'';
  return this.ownsRoot(candidateRoot)&&
   value.env?.CODEX_LIGHT_DSH_BRIDGE==='1'&&value.env.DSH_SUBAGENT_CONFIG===this.configDir&&value.env.DSH_SUBAGENT_STATE===this.stateDir;
 }
 prepare(probe,defaults={},migrationSource){
  const executablePath=this.executable(probe.executablePath),stat=executablePath&&fs.statSync(executablePath);
  if(!stat||stat.size!==probe.identity.size||stat.mtimeMs!==probe.identity.mtimeMs)throw error('DSH_CHANGED','DSH 程序已变化，请重新检查连接');
  const installationFile=path.join(this.configDir,'installation.json');
  let existing=null,refresh=false;
  const envHash=env=>createHash('sha256').update(JSON.stringify(env)).digest('hex');
  if(fs.existsSync(installationFile)){
   existing=json(installationFile);
   if(existing.owner!=='codex-light'||!this.ownsRoot(existing.root))throw error('DSH_STATE_CONFLICT','Light 桥状态目录已被其他安装占用，未覆盖');
   if(path.resolve(existing.root)!==this.root)refresh=true;
   const imported=existing.migratedFrom;
   if(migrationSource&&imported?.source===migrationSource&&envHash(existing.env)===imported.envHash)refresh=true;
   else if(Object.entries(defaults).some(([key,value])=>existing.env?.[key]!==value))
    throw error('DSH_SETTINGS_CONFLICT','两套桥接设置不同，已保留原配置');
  }
  const dshHome=defaults.DSH_HOME||(!refresh&&existing?.env?.DSH_HOME)||this.dshHome;
  const profile=path.join(dshHome,'profiles',PROFILE),packageFile=path.join(profile,'package.json');
  if(fs.existsSync(packageFile)&&json(packageFile).codexLightBridgeProfile!==1)throw error('DSH_PROFILE_CONFLICT','Light 专用 profile 已被其他配置占用，未修改');
  if(fs.existsSync(profile)&&!fs.existsSync(packageFile)&&fs.readdirSync(profile).length)throw error('DSH_PROFILE_CONFLICT','Light 专用 profile 目录已存在，未修改');
  for(const dir of [this.configDir,this.stateDir,profile])fs.mkdirSync(dir,{recursive:true});
  if(!fs.existsSync(packageFile))fs.writeFileSync(packageFile,JSON.stringify({name:'codex-light-dsh-profile',private:true,codexLightBridgeProfile:1,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-sdk-app'],patchReload:'startup'}}},null,2),{flag:'wx',mode:0o600});
  for(const name of ['cordis.yml','cordis.patch.yml'])if(!fs.existsSync(path.join(profile,name)))fs.writeFileSync(path.join(profile,name),'[]\n',{flag:'wx',mode:0o600});
  if(existing&&!refresh)return;
  const env={...this.registration(executablePath).env,DSH_HOME:dshHome,DSH_BRIDGE_PROFILE:PROFILE,DSH_DESKTOP_EXECUTABLE:executablePath,DSH_DESKTOP_PROVIDER_CONFIG:path.join(dshHome,'profiles','desktop','cordis.patch.yml'),...defaults};
  const record={version:1,owner:'codex-light',root:this.root,node:executablePath,nodeArgs:['--expose-internals'],backend:'background',dsh:path.join(path.dirname(executablePath),'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js'),state:this.stateDir,env,...(migrationSource?{migratedFrom:{source:migrationSource,envHash:envHash(env)}}:{})};
  if(existing&&JSON.stringify(existing)===JSON.stringify(record))return;
  const temp=installationFile+'.'+randomUUID()+'.tmp';
  try{
   fs.writeFileSync(temp,JSON.stringify(record,null,2),{flag:'wx',mode:0o600});
   if(!existing)fs.linkSync(temp,installationFile);
   else if(JSON.stringify(json(installationFile))===JSON.stringify(existing))fs.renameSync(temp,installationFile);
   else throw error('DSH_SETTINGS_CONFLICT','桥接安装设置已变化，请重新检查');
  }finally{fs.rmSync(temp,{force:true});}
 }
}

export class DshConnectionService {
 async permissionStatus(input={}){
  strict(input,['mode']);
  if(this.demo)return {available:false,error:'演示模式不读取子代理默认权限'};
  const bundle=this.selectBundle(input.mode);
  return {available:true,permission:await bundle.permissionStatus(),scope:'bundled-only'};
 }
 async reviewerStatus(input={}){
  strict(input,['mode']);
  if(this.demo)return {available:false,error:'演示模式不读取 DSH 审批方式'};
  return {available:true,reviewer:await this.selectBundle(input.mode).reviewerStatus()};
 }
 async saveReviewer(input={}){
  strict(input,['mode','reviewer']);
  if(this.demo)throw error('DSH_DEMO_DISABLED','演示模式无法保存审批方式');
  const reviewer=(await modelSettings()).reviewerSelection(input.reviewer);
  return {available:true,reviewer:await this.selectBundle(input.mode).saveReviewer(reviewer)};
 }
 async savePermission(input={}){
  strict(input,['mode','permission']);
  if(this.demo)throw error('DSH_DEMO_DISABLED','演示模式无法保存默认权限');
  const permission=(await modelSettings()).permissionSelection(input.permission);
  return {available:true,permission:await this.selectBundle(input.mode).savePermission(permission),scope:'bundled-only'};
 }
 async modelStatus(input={}) {
  strict(input,['mode']);
  if(this.demo)return {available:false};
  let bundle;
  if(this.bundles&&input.mode===undefined){
   const preferred=Object.hasOwn(this.bundles,'native-wsl')?'native-wsl':Object.keys(this.bundles)[0];
   bundle=this.bundles[preferred];
  }else bundle=this.selectBundle(input.mode);
  const [settings,catalog]=await Promise.all([bundle.modelStatus(),bundle.modelCatalog?.()]);
  return {available:true,...settings,...catalog};
 }
 async saveModel(input={}) {
  strict(input,['mode','selection']);
  if(this.demo)throw error('DSH_DEMO_DISABLED','演示模式无法保存模型设置');
  const selection=(await modelSettings()).modelSelection(input.selection);
  const bundle=this.selectBundle(input.mode);
  const saved=await bundle.saveModel(selection);
  if(input.mode==='native-wsl')await this.modelReminder({dismiss:true});
  return {available:true,...saved};
 }
 async modelReminder(input={}) {
  strict(input,['dismiss']);
  if(input.dismiss!==undefined&&input.dismiss!==true)throw error('INVALID_INPUT','提醒选项无效');
  if(this.demo)return {needed:false};
  if(input.dismiss){await this.bundle.dismissModelReminder();return {needed:false};}
  return {needed:!(await this.bundle.modelStatus()).acknowledged};
 }
 constructor({rpc,probeConnection,bundle=new BundledDshBridge(),bundles=null,callbackStatus=()=>null,clock=()=>Date.now(),demo=false}={}){this.rpc=rpc;this.probeConnection=probeConnection;this.bundle=bundle;this.bundles=bundles;this.callbackStatus=callbackStatus;this.clock=clock;this.demo=demo;this.plans=new Map();this.pending=false;this.connectionTests=new Map();this._readingConfig=null;this._testCache=new Map();}
 invalidateCache(){this._testCache.clear();}
 selectBundle(mode){if(!this.bundles){if(mode!==undefined)throw error('INVALID_INPUT','Bridge mode is only available with WSL');return this.bundle;}if(typeof mode!=='string'||!Object.hasOwn(this.bundles,mode))throw error('DSH_MODE_REQUIRED','Select the Windows or WSL DSH bridge explicitly');return this.bundles[mode];}
 async read({fresh=false}={}){
  if(!fresh&&this._readingConfig)return this._readingConfig;
  const run=(async()=>{
   let result;try{result=await this.rpc.call('config/read',{includeLayers:true});}catch{throw error('CODEX_CONFIG_UNAVAILABLE','无法读取 Codex MCP 配置',503);}if(!plain(result?.config))throw error('CODEX_CONFIG_UNAVAILABLE','无法读取 Codex MCP 配置',503);const user=result.layers?.find(layer=>layer?.name?.type==='user'),table=result.config.mcp_servers,exists=plain(table)&&Object.hasOwn(table,SERVER),value=exists?table[SERVER]:null,origin=result.origins?.['mcp_servers.'+SERVER]?.name?.type;
   const prefix='mcp_servers.'+SERVER;
   const foreignOrigin=Object.entries(result.origins??{}).some(([key,info])=>(key===prefix||key.startsWith(prefix+'.'))&&info?.name?.type&&info.name.type!=='user');
   const userRegistration=!exists||(!foreignOrigin&&(!plain(user?.config)||Object.hasOwn(user.config.mcp_servers??{},SERVER)));
   return {exists,value,userRegistration,version:user?.version,writable:typeof user?.version==='string'&&user.version.length>0&&user.disabledReason==null&&!managed.has(origin)};
  })();
  if(fresh)return run;
  const tracked=run.finally(()=>{if(this._readingConfig===tracked)this._readingConfig=null;});
  this._readingConfig=tracked;
  return tracked;
 }
 async runtime(){
  try{
   let cursor;
   for(let page=0;page<8;page++){
    const result=await this.rpc.call('mcpServerStatus/list',{detail:'toolsAndAuthOnly',limit:100,...(cursor?{cursor}:{})});
    if(!Array.isArray(result?.data))return {state:null,observation:'unavailable'};
    const row=result.data.find(row=>row?.name===SERVER);
    if(row){
     const state=['notStarted','starting','connected','authenticationRequired','failed','cancelled','disabled'].includes(row.runtimeStatus)?row.runtimeStatus:null;
     const toolNames=Array.isArray(row.tools)?row.tools.map(tool=>tool?.name):plain(row.tools)?Object.keys(row.tools):null;
     const tools=toolNames?{count:toolNames.length,subagent:toolNames.includes('dsh_start')&&toolNames.includes('dsh_wait')}:null;
     if(state!=='connected')return state?{state}:{state:null,observation:'listed',...(tools?{tools}:{})};
     const version=row.serverInfo?.version;
     const metadata={state,...(tools?{tools}:{}),...(typeof row.toolsError==='string'&&row.toolsError?{toolsUnavailable:true}:{})};
     if(typeof version!=='string'||!version.length||version.length>128||/[\x00-\x1f\x7f]/.test(version))return metadata;
     // Older daemons re-read the on-disk package at handshake time, even after an in-place upgrade.
     const loadedVersion=row.serverCapabilities?.experimental?.codecangBridge?.version;
     if(row.serverCapabilities)metadata.childApprovals=row.serverCapabilities.experimental?.codecangChildApprovals?.version===1;
     return {...metadata,reportedVersion:version,loadedVersion:loadedVersion===version?version:null};
    }
    if(!result.nextCursor)return {state:null,observation:'missing'};
    if(result.nextCursor===cursor)break;
    cursor=result.nextCursor;
   }
  }catch{}
  return {state:null,observation:'unavailable'};
 }
 async status(input={}){
  strict(input,['mode']);
  if(this.bundles&&input.mode===undefined)return {selectionRequired:true,modes:Object.keys(this.bundles),canConnect:false};
  const bundle=this.selectBundle(input.mode);
  if(this.demo)return {bundled:{available:false,version:null,dependenciesReady:false},dsh:{installed:false,executablePath:null},registration:{state:'none',serverName:SERVER},runtime:{state:null},canConnect:false,error:{code:'DSH_DEMO_DISABLED',message:'演示模式不读取或修改真实 DSH 连接'}};
  // Start the engine RPC before local verification or WSL process discovery.
  const [connection,bundled,dsh,capabilities]=await Promise.all([
   this.registrationStatus(bundle,input.mode),
   bundle.bundled(),
   Promise.resolve().then(()=>bundle.detect()).catch(()=>({installed:false,executablePath:null,diagnostic:{code:'DSH_DETECTION_UNAVAILABLE',message:'无法检查所选环境中的 DSH 程序，请确认环境可访问后重新检查。'}})),
   bundle.capabilities?.(),
  ]);
  return {...connection,mode:input.mode,capabilities:capabilities??null,callbackStatus:this.callbackStatus(),bundled,dsh,checkedAt:this.clock(),canConnect:connection.canConnect&&bundled.available&&bundled.dependenciesReady};
 }
 async registrationStatus(bundle,selectedMode){
  try{
   const config=await this.read();
   let state='none',configuredMode;
   if(config.exists){
    if(await bundle.owns(config.value)){
     state='bundled';
     configuredMode=selectedMode??'desktop';
    }else{
     state='external';
     for(const [mode,other] of Object.entries(this.bundles??{})){
      if(mode!==selectedMode&&await other.owns(config.value)){
       state='otherMode';
       configuredMode=mode;
       break;
      }
     }
    }
   }
   let runtime={state:null};
   if(config.exists){
    runtime=await this.runtime();
    if(runtime.state!=='connected'&&config.value?.enabled===false)runtime={state:'disabled'};
   }
   return {registration:{state,serverName:SERVER,...(configuredMode?{mode:configuredMode}:{})},runtime,canConnect:config.writable&&!config.exists,error:null};
  }catch{
   return {registration:{state:'unknown',serverName:SERVER},runtime:{state:null},canConnect:false,error:{code:'CODEX_CONFIG_UNAVAILABLE',message:'无法读取 Codex MCP 配置'}};
  }
 }
 // Page entry and manual rechecks share one in-flight read-only probe per environment.
 testConnection(input={}){
  strict(input,['mode','ifFresh']);
  if(input.ifFresh!==undefined&&typeof input.ifFresh!=='boolean')throw error('INVALID_INPUT','DSH 连接参数无效');
  const bundle=this.selectBundle(input.mode);
  const key=input.mode??'desktop';
  if(input.ifFresh===true&&this.rpc?.connected!==false){
   const cached=this._testCache.get(key);
   if(cached&&cached.result?.outcome==='passed'&&this.clock()-cached.at<30000)return Promise.resolve(cached.result);
  }
  if(this.connectionTests.has(key))return this.connectionTests.get(key);
  const pending=this._testConnection(bundle,input.mode).then(result=>{
   if(result?.outcome==='passed')this._testCache.set(key,{at:this.clock(),result});
   else this._testCache.delete(key);
   return result;
  }).finally(()=>this.connectionTests.delete(key));
  this.connectionTests.set(key,pending);
  return pending;
 }
 async _testConnection(bundle,selectedMode){
  const checked=(outcome,reason,runtime={state:null})=>({outcome,reason,runtime,checkedAt:this.clock()});
  if(this.demo)return checked('inconclusive','demo');
  if(this.rpc?.connected===false)return checked('inconclusive','codexDisconnected');
  let config;
  try{config=await this.read();}catch{return checked('inconclusive','configUnavailable');}
  if(!config.exists)return checked('failed','notConfigured');
  if(config.value?.enabled===false)return checked('failed','disabled',{state:'disabled'});
  try{
   if(this.bundles&&!(await bundle.owns(config.value))){
    for(const [mode,other] of Object.entries(this.bundles)){
     if(mode!==selectedMode&&await other.owns(config.value))return checked('inconclusive','otherMode');
    }
   }
  }catch{return checked('inconclusive','unavailable');}
  try{
   if(await this.probeConnection())return checked('passed','toolReply',{state:'connected'});
   return checked('failed','invalidReply');
  }catch(cause){
   if(cause?.code==='RPC_TIMEOUT')return checked('failed','timeout');
   if(cause?.code==='DSH_READER_START_UNKNOWN')return checked('inconclusive','readerStartTimeout');
   if(cause?.code===-32601)return checked('inconclusive','unsupported');
   if(cause?.code==='NOT_CONNECTED'||cause?.code==='DSH_READER_STALE')return checked('inconclusive','codexDisconnected');
   const runtime=await this.runtime();
   const reason=['failed','cancelled','authenticationRequired','disabled'].includes(runtime.state)?runtime.state:'callFailed';
   return checked('failed',reason,runtime);
  }
 }
 async plan(input={}){strict(input,['executablePath','mode']);const bundle=this.selectBundle(input.mode);if(this.demo)throw error('DSH_DEMO_DISABLED','演示模式不注册 MCP');const bundled=await bundle.bundled();if(!bundled.available||!bundled.dependenciesReady)throw error('DSH_COMPONENT_UNAVAILABLE','随包 DSH 桥或依赖未就绪',503);const config=await this.read({fresh:true});if(config.exists)throw error('MCP_ALREADY_CONFIGURED','已存在 DSH MCP 配置，已保留，不会覆盖',409);if(!config.writable)throw error('CODEX_CONFIG_READONLY','Codex 用户配置不可写',409);const candidate=input.executablePath??(await bundle.detect()).executablePath,probe=await bundle.probe(candidate),id=randomUUID(),expiresAt=this.clock()+300000;for(const [key,plan] of this.plans)if(plan.expiresAt<this.clock())this.plans.delete(key);if(this.plans.size>=8)throw error('TOO_MANY_PLANS','已有过多连接计划，请稍后再试',429);this.plans.set(id,{mode:input.mode,version:config.version,probe,expiresAt,state:'prepared'});return {planId:id,mode:input.mode,capabilities:await bundle.capabilities?.()??null,expiresAt,serverName:SERVER,dsh:{executablePath:probe.executablePath,version:probe.version},scope:'user',preservesExisting:true};}
  async connect(input){strict(input,['planId','confirmed']);if(input.confirmed!==true||typeof input.planId!=='string')throw error('CONFIRMATION_REQUIRED','请明确确认连接操作');const plan=this.plans.get(input.planId);if(!plan||plan.expiresAt<this.clock())throw error('PLAN_EXPIRED','连接计划已失效，请重新检查',409);if(plan.state!=='prepared')throw error('CONNECTION_ALREADY_ATTEMPTED','这次连接请求已经处理，请刷新连接状态',409);if(this.pending)throw error('CONNECTION_BUSY','已有 DSH 连接操作正在处理',409);this.pending=true;const bundle=this.selectBundle(plan.mode);let writeStarted=false;try{const fresh=await this.read({fresh:true});if(fresh.exists)throw error('MCP_ALREADY_CONFIGURED','已有 DSH MCP 配置，已保留，不会覆盖',409);if(!fresh.writable||fresh.version!==plan.version)throw error('REVISION_CONFLICT','Codex 配置已变化，请重新检查连接',409);const bundled=await bundle.bundled();if(!bundled.available||!bundled.dependenciesReady)throw error('DSH_COMPONENT_UNAVAILABLE','Bundled DSH component verification failed',503);await bundle.prepare(plan.probe);plan.state='attempted';writeStarted=true;const written=await this.rpc.call('config/batchWrite',{edits:[{keyPath:'mcp_servers.'+SERVER,value:await bundle.registration(plan.probe.executablePath,plan.probe),mergeStrategy:'replace'}],expectedVersion:fresh.version,reloadUserConfig:false});this.invalidateCache();if(!['ok','okOverridden'].includes(written?.status))throw Error('unknown write status');if(written.status==='okOverridden')return {registered:true,registration:{state:'unknown',serverName:SERVER},reload:{queued:false,error:{code:'MCP_CONFIG_OVERRIDDEN',message:'用户配置已写入，但被更高优先级配置覆盖'}},runtime:{state:null},warning:'已保存但未生效，请检查 Codex 管理配置'};let queued=false;try{await this.rpc.call('config/mcpServer/reload');queued=true;}catch{}return {registered:true,registration:{state:'bundled',serverName:SERVER},reload:{queued,error:queued?null:{code:'MCP_RELOAD_PENDING',message:'已注册；此客户端暂未完成 MCP 刷新，请重新打开会话'}},runtime:{state:null},warning:queued?null:'配置已写入，尚未确认运行时连接'};}catch(e){if(writeStarted)throw error('CONNECTION_OUTCOME_UNKNOWN','未收到配置写入结果，请刷新连接状态',500,'unknown');throw e;}finally{this.pending=false;}}
 async syncManagedRegistration(){
  if(this.demo||!this.rpc?.connected)return {synced:false,reason:'notConnected'};
  try{
   const config=await this.read({fresh:true});
   if(!config.exists||!config.writable||!(await this.bundle.owns(config.value)))return {synced:false,reason:'notManaged'};
   const executablePath=this.bundle.executable(config.value?.command);
   if(!executablePath)return {synced:false,reason:'executableMissing'};
   const nextReg=this.bundle.registration(executablePath);
   if(JSON.stringify(config.value?.args)===JSON.stringify(nextReg.args))return {synced:true,unchanged:true};
   const probe=await this.bundle.probeForDefault(executablePath);
   this.bundle.prepare(probe);
   const written=await this.rpc.call('config/batchWrite',{edits:[{keyPath:'mcp_servers.'+SERVER,value:{...config.value,args:nextReg.args},mergeStrategy:'replace'}],expectedVersion:config.version,reloadUserConfig:false});
   this.invalidateCache();
   if(!['ok','okOverridden'].includes(written?.status))return {synced:false,reason:'writeFailed'};
   let reloadQueued=false;
   try{await this.rpc.call('config/mcpServer/reload');reloadQueued=true;}catch{}
   return {synced:true,reloadQueued};
  }catch{return {synced:false,reason:'failed'};}
 }
}
