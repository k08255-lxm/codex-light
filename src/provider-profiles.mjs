import {createHash, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {chmod, lstat, mkdir, open, rename, unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {windowsDpapi,windowsUserEnvironment,DPAPI_OVERHEAD_LIMIT} from './windows-dpapi.mjs';

const FORMAT = 'codecang-provider-profiles';
const LIMIT = 8 * 1024 * 1024;
const VAULT_HEADER=Buffer.from('CodeCang.ProviderProfiles.DPAPI.CurrentUser.v1\n','ascii');
const VAULT_LIMIT=LIMIT+DPAPI_OVERHEAD_LIMIT+VAULT_HEADER.length;
const MAX_PROFILES = 256;
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const initial = () => ({format:FORMAT, version:1, activeId:null, profiles:[], ignored:[], sourceFingerprint:null});
const fail = (message, status=400) => Object.assign(new Error(message), {code:'PROVIDER_PROFILES', status});
const has = (v, key) => Object.hasOwn(v, key);
const validId = id => typeof id === 'string' && /^(?:official-[a-f0-9]{32}|api-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(id);
function string(v, max) { return typeof v === 'string' && !!v.trim() && v.length <= max && !/[\x00-\x1f\x7f]/.test(v); }
function label(value) {
  if (!string(value, 160)) throw fail('供应商名称须为 1 到 160 个字符');
  return value.trim();
}
function modelList(value, required) {
  if (!Array.isArray(value) || value.length > 500 || value.some(v => !string(v, 256)) || (required && !value.length))
    throw fail('请提供有效的模型 ID 列表，自定义API 至少需要一个模型');
  return [...new Set(value.map(v => v.trim()))];
}
const plainMap=value=>object(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
const safeName=key=>key!=='prototype'&&!Object.hasOwn(Object.prototype,key);
const effort=value=>typeof value==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(value)&&safeName(value);
const metadataFields=['displayName','reasoningEfforts','defaultReasoningEffort','inputModalities','contextWindow'];
function modelMetadata(value,models,prune) {
  const invalid=()=>fail('模型能力格式无效，请检查模型 ID、思考档位和输入类型');
  if(!plainMap(value) || Object.keys(value).length>500)throw invalid();
  const selected=new Set(models);
  for(const key of Object.keys(value))if(!safeName(key)||(!prune&&!selected.has(key)))throw invalid();
  const entries=[];
  for(const model of models){
    if(!has(value,model))continue;
    const info=value[model],result={};
    if(!plainMap(info)||Object.keys(info).some(key=>!metadataFields.includes(key)))throw invalid();
    if(has(info,'displayName')){
      if(!string(info.displayName,256))throw invalid();
      result.displayName=info.displayName.trim();
    }
    if(has(info,'reasoningEfforts')){
      if(!Array.isArray(info.reasoningEfforts)||info.reasoningEfforts.length>16||!info.reasoningEfforts.every(effort))throw invalid();
      result.reasoningEfforts=[...new Set(info.reasoningEfforts)];
    }
    if(has(info,'defaultReasoningEffort')){
      const level=info.defaultReasoningEffort;
      if(level!==null&&(!effort(level)||(result.reasoningEfforts&&!result.reasoningEfforts.includes(level))))throw invalid();
      result.defaultReasoningEffort=level;
    }
    if(has(info,'inputModalities')){
      if(!Array.isArray(info.inputModalities)||info.inputModalities.length>3||info.inputModalities.some(v=>!['text','image','audio'].includes(v)))throw invalid();
      result.inputModalities=[...new Set(info.inputModalities)];
    }
    if(has(info,'contextWindow')){
      if(!Number.isSafeInteger(info.contextWindow)||info.contextWindow<=0)throw invalid();
      result.contextWindow=info.contextWindow;
    }
    entries.push([model,result]);
  }
  const clean=Object.fromEntries(entries);
  if(Buffer.byteLength(JSON.stringify(clean))>512*1024)throw fail('模型能力配置超过大小上限');
  return clean;
}
function metadataOverrides(value,models,prune){
  const selected=new Set(models);
  const invalid=()=>fail('手动覆盖字段须属于已选择的模型及支持的模型能力');
  if(!plainMap(value)||Object.keys(value).length>500)throw invalid();
  const entries=[];
  for(const [key,fields] of Object.entries(value)){
    if(!safeName(key)||(!prune&&!selected.has(key)))throw invalid();
    if(!selected.has(key))continue;
    if(!Array.isArray(fields)||fields.length>metadataFields.length||fields.some(f=>!metadataFields.includes(f)))throw invalid();
    entries.push([key,[...new Set(fields)]]);
  }
  return Object.fromEntries(entries);
}
function enrichModels(target,incoming){
  const remote=modelMetadata(incoming,target.models,true);
  const metadata={...target.modelMetadata};
  for(const [model,info] of Object.entries(remote)){
    if(!Object.keys(info).length)continue;
    const old=metadata[model]??{},pinned=new Set(target.modelMetadataOverrides?.[model]??[]);
    const merged={...old};
    for(const [field,value] of Object.entries(info))if(!pinned.has(field))merged[field]=value;
    if(merged.defaultReasoningEffort!=null && merged.reasoningEfforts && !merged.reasoningEfforts.includes(merged.defaultReasoningEffort)){
      // New capabilities may invalidate an old default. Retain a manual default
      // with its previously compatible levels, or drop only the stale default.
      if(pinned.has('defaultReasoningEffort')){
        if(has(old,'reasoningEfforts'))merged.reasoningEfforts=old.reasoningEfforts;
        else delete merged.reasoningEfforts;
      }else if(merged.reasoningEfforts.includes(old.defaultReasoningEffort))merged.defaultReasoningEffort=old.defaultReasoningEffort;
      else delete merged.defaultReasoningEffort;
    }
    metadata[model]=merged;
  }
  if(Object.keys(metadata).length){
    target.modelMetadata=modelMetadata(metadata,target.models,false);
    target.modelMetadataOverrides??={};
  }
}
export function apiEndpoint(input) {
  let url;
  if (string(input.baseUrl, 2048)) {
    try { url = new URL(input.baseUrl); } catch { /* handled below without echoing input */ }
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw fail('请输入 HTTP 或 HTTPS 基础地址，地址中不能包含认证信息、查询参数或片段');
  const apiKey = has(input, 'apiKey') ? input.apiKey : '';
  if (typeof apiKey !== 'string' || apiKey.length > 16384 || /[\x00-\x20\x7f]/.test(apiKey)) throw fail('API 密钥格式无效');
  return {baseUrl:url.href.replace(/\/+$/, ''), apiKey};
}
export function apiConfig(input,pruneMetadata=false,pruneOverrides=false) {
  const models=modelList(input.models,true);
  if(models.some(model=>!safeName(model)))throw fail('模型 ID 不能使用保留的对象属性名');
  const config={...apiEndpoint(input),name:label(input.name),models};
  if (has(input,'autoReviewModel')) {
    if (input.autoReviewModel !== null && !models.includes(input.autoReviewModel)) throw fail('请从此供应商的模型菜单中选择自动审批模型。');
    config.autoReviewModel=input.autoReviewModel;
  }
  if(has(input,'modelMetadata'))config.modelMetadata=modelMetadata(input.modelMetadata,models,pruneMetadata);
  if(has(input,'modelMetadataOverrides'))config.modelMetadataOverrides=metadataOverrides(input.modelMetadataOverrides,models,pruneOverrides);
  else if(config.modelMetadata){
    // Metadata saved before per-field provenance was supported is retained as
    // an intentional setting. Explicit {} marks an entirely automatic catalog.
    config.modelMetadataOverrides=Object.fromEntries(Object.entries(config.modelMetadata).map(([id,info])=>[id,Object.keys(info)]));
  }
  return config;
}
function claims(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(p => !/^[a-zA-Z0-9_-]+$/.test(p))) return null;
  try {
    const value = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return object(value) ? value : null;
  } catch { return null; }
}
function official(input) {
  const invalid = () => fail('请提供 Codex 或 CLIProxyAPI 的完整 ChatGPT OAuth 认证 JSON');
  if (!object(input) || (input.auth_mode && input.auth_mode !== 'chatgpt') || (input.type && input.type !== 'codex')) throw invalid();
  const source = input.tokens ?? input;
  if (!object(source) || !['id_token','access_token','refresh_token'].every(k => string(source[k], 128*1024) && !/\s/.test(source[k]))) throw invalid();
  const identity = claims(source.id_token);
  if (!identity) throw invalid();
  const membership = identity['https://api.openai.com/auth'] ?? {};
  const email = [identity.email, identity['https://api.openai.com/profile']?.email, input.email]
    .find(v => string(v, 320) && /^[^\s@]+@[^\s@]+$/.test(v))?.trim() ?? null;
  const account = source.account_id || membership.chatgpt_account_id || null;
  const user = membership.chatgpt_user_id || membership.user_id || identity.sub || email?.toLowerCase() || null;
  if ((!user && !account) || (user !== null && !string(user, 512)) || (account !== null && !string(account, 512))) throw invalid();
  const tokens = {id_token:source.id_token, access_token:source.access_token, refresh_token:source.refresh_token, account_id:account};
  if (source.login_owner_id != null) {
    if (!string(source.login_owner_id, 512)) throw invalid();
    tokens.login_owner_id = source.login_owner_id;
  }
  if (source.oauth_provenance != null) {
    const p = source.oauth_provenance;
    // Newer Codex versions use this value as the destination for token refresh.
    if (!object(p) || !/^https:\/\/auth\.openai\.com\/?$/.test(p.issuer) || !string(p.client_id, 512)) throw invalid();
    tokens.oauth_provenance = {issuer:p.issuer, client_id:p.client_id};
  }
  const auth = {auth_mode:'chatgpt', tokens};
  if (input.last_refresh) {
    const ms = typeof input.last_refresh === 'string' ? Date.parse(input.last_refresh) : NaN;
    if (!Number.isFinite(ms)) throw invalid();
    auth.last_refresh = new Date(ms).toISOString();
  }
  return {id:'official-'+hash([account, user]).slice(0,32), kind:'official', name:email || 'ChatGPT 账号', email, models:[], auth};
}
function freshness(auth) {
  const refreshed=Date.parse(auth.last_refresh);
  if(Number.isFinite(refreshed))return refreshed;
  const issued=claims(auth.tokens.access_token)?.iat;
  return Number.isSafeInteger(issued)&&issued>0?issued*1000:null;
}
function upsertOfficial(state, row, explicit=false) {
  const existing = state.profiles.find(p => p.id === row.id);
  if (!existing) { state.profiles.push(row); return row; }
  const incoming=freshness(row.auth),saved=freshness(existing.auth);
  const ordered=incoming!==null && saved!==null;
  const sameRefresh=row.auth.tokens.refresh_token===existing.auth.tokens.refresh_token;
  if ((ordered && incoming>saved) || ((explicit || sameRefresh) && (!ordered || incoming===saved))) {
    existing.auth = row.auth;
    if (row.email) existing.email = row.email;
  }
  return existing;
}
function privateProfile(row) {
  if (!row) return null;
  return structuredClone(row.kind === 'official' ? {...row, credentialVersion:hash(row.auth)} : row);
}
function runtimeSignature(row){
  if(!row)return null;
  if(row.kind==='official')return JSON.stringify([row.id,row.auth]);
  return JSON.stringify([row.id,row.baseUrl,row.apiKey,row.models,row.modelMetadata,row.autoReviewModel]);
}
function backupProfile(entry) {
  if (!object(entry) || !validId(entry.id)) throw fail('供应商备份记录无效');
  if (entry.kind === 'api' && entry.id.startsWith('api-')) return {id:entry.id, kind:'api', ...apiConfig(entry)};
  if (entry.kind !== 'official') throw fail('供应商备份记录类型无效');
  const row = official({...entry.auth, email:entry.email});
  if (entry.id !== row.id) throw fail('官方账号备份标识无效');
  // Older versions let users filter an official account's native model menu.
  return {...row, name:label(entry.name)};
}
function subscriptionInfo(auth) {
  const info = claims(auth?.tokens?.id_token)?.['https://api.openai.com/auth'];
  if (!info || typeof info !== 'object') return {};
  const details = {};
  if (string(info.chatgpt_plan_type, 64)) details.planType = info.chatgpt_plan_type;
  for (const [field, key] of [['subscriptionStart','chatgpt_subscription_active_start'],
    ['subscriptionUntil','chatgpt_subscription_active_until'], ['subscriptionCheckedAt','chatgpt_subscription_last_checked']]) {
    const date = info[key];
    if (typeof date === 'string' && Number.isFinite(Date.parse(date))) details[field] = new Date(date).toISOString();
  }
  return details;
}
function snapshot(state, current) {
  return {activeId:state.activeId, profiles:state.profiles.map(row => {
    const {id, name, kind, models} = row;
    return {id, name, kind, models:[...models], ...(kind === 'api'
      ? {baseUrl:row.baseUrl, hasApiKey:!!row.apiKey,...(row.autoReviewModel?{autoReviewModel:row.autoReviewModel}:{}),
        ...(row.modelMetadata?{modelMetadata:structuredClone(row.modelMetadata)}:{}),
        ...(row.modelMetadataOverrides?{modelMetadataOverrides:structuredClone(row.modelMetadataOverrides)}:{})}
      : {email:row.email, currentLogin:id === current.id, ...subscriptionInfo(row.auth)})};
  }), ...(current.warning ? {warning:current.warning} : {})};
}

async function noLinks(file) {
  for (let p = path.resolve(file);;) {
    try { if ((await lstat(p)).isSymbolicLink()) throw fail('供应商存储路径不可为链接', 500); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    const parent = path.dirname(p);
    if (parent === p) return;
    p = parent;
  }
}
// Windows mode bits do not restrict access. New files must inherit a private DACL.
const directoryAcl = `
$ErrorActionPreference='Stop'
$dir=$env:CODECANG_PROVIDER_DIRECTORY
$user=[Security.Principal.WindowsIdentity]::GetCurrent().User
$owner=(Get-Acl -LiteralPath $dir).GetOwner([Security.Principal.SecurityIdentifier]).Value
if ($owner -ne $user.Value -and $owner -ne 'S-1-5-32-544') { throw 'Unexpected directory owner' }
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
foreach ($sid in @($user.Value,'S-1-5-18','S-1-5-32-544')) {
  $principal=[Security.Principal.SecurityIdentifier]::new($sid)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($principal,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
}
[IO.Directory]::SetAccessControl($dir,$acl)
`;
export async function prepareProviderDirectory(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw fail('供应商存储目录无效', 500);
  try {
    await noLinks(dir);
    await mkdir(dir, {recursive:true, mode:0o700});
    const stat = await lstat(dir);
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw fail('供应商存储目录所有者无效', 500);
    if (process.platform === 'win32') {
      const exe = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      await promisify(execFile)(exe, ['-NoLogo','-NoProfile','-NonInteractive','-Command',directoryAcl], {
        windowsHide:true, timeout:15000, env:{...windowsUserEnvironment(), CODECANG_PROVIDER_DIRECTORY:dir},
      });
    } else if ((stat.mode & 0o777) !== 0o700) await chmod(dir, 0o700);
  } catch { throw fail('无法保护供应商存储目录，请检查本机目录权限', 500); }
}
async function readBytes(file, max) {
  let stat;
  try { stat = await lstat(file); } catch (e) { if (e.code === 'ENOENT') return undefined; throw e; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > max) throw fail('认证或供应商文件无效');
  const handle=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
  try{
    const current=await handle.stat();
    if(!current.isFile()||current.nlink!==1||current.size>max)throw fail('认证或供应商文件无效');
    const bytes=Buffer.alloc(current.size+1);
    let count=0;
    while(count<bytes.length){
      const {bytesRead}=await handle.read(bytes,count,bytes.length-count,count);
      if(!bytesRead)break;
      count+=bytesRead;
    }
    if(count!==current.size)throw fail('认证或供应商文件在读取期间发生变化');
    return bytes.subarray(0,count);
  }finally{await handle.close();}
}
function jsonBytes(bytes){
  try{return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));}
  catch{throw fail('认证或供应商文件不是有效的 JSON');}
}
async function readJson(file,max){
  const bytes=await readBytes(file,max);
  if(bytes===undefined)return undefined;
  try{return jsonBytes(bytes);}finally{bytes.fill(0);}
}
export const readProviderAuthFile=file=>readJson(file,1024*1024);
async function atomic(file, data) {
  if (Buffer.byteLength(data) > VAULT_LIMIT) throw fail('供应商配置超过大小上限');
  const temp = file+'.'+randomUUID()+'.tmp';
  const handle = await open(temp, 'wx', 0o600);
  try {
    try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
    // Windows can temporarily deny replacement while another handle closes.
    // Retry the atomic rename only; the account refresh has already run.
    for (let attempt=0;;attempt++) {
      try { await rename(temp, file); break; }
      catch (error) {
        if (process.platform!=='win32' || !['EPERM','EBUSY','EACCES'].includes(error.code) || attempt>=5) throw error;
        await delay(25 * 2**attempt);
      }
    }
  } finally { await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
}
// The Windows pipe / Linux abstract socket is released by the kernel even after
// a crashed backend. Both desktop and browser launches can point at one store.
async function withStoreLock(dir, fn) {
  const key = hash(process.platform === 'win32' ? dir.toLowerCase() : dir).slice(0, 32);
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\codecang-providers-'+key
    : process.platform === 'linux' ? '\0codecang-providers-'+key : path.join(dir, 'writer.sock');
  const lock = net.createServer(s => s.destroy());
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      await new Promise((resolve, reject) => {
        const failed = e => { lock.off('listening', ready); reject(e); };
        const ready = () => { lock.off('error', failed); resolve(); };
        lock.once('error', failed).once('listening', ready).listen(address);
      });
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' || Date.now() >= deadline) throw fail('供应商存储暂时无法锁定，请稍后重试', 409);
      await delay(25);
    }
  }
  try { return await fn(); } finally { await new Promise(resolve => lock.close(resolve)); }
}

export class ProviderProfiles {
  constructor({root=null, authPath=null, applyActive=null, runtimeId=null}={}) {
    this.dir = root ? path.resolve(root, 'providers') : null;
    this.file = this.dir && path.join(this.dir, 'profiles.json');
    this.authPath = authPath;
    this.applyActive = applyActive;
    this.runtimeId = runtimeId;
    this.memory = initial();
    this.queue = Promise.resolve();
    this.prepared = false;
  }
  validate(state) {
    if (state?.format !== FORMAT || state.version !== 1 || !Array.isArray(state.profiles) || state.profiles.length > MAX_PROFILES
        || !Array.isArray(state.ignored) || !state.ignored.every(validId)) throw fail('供应商存储格式无效', 500);
    state.profiles = state.profiles.map(backupProfile);
    const ids = new Set(state.profiles.map(p => p.id));
    if (ids.size !== state.profiles.length || (state.activeId !== null && !ids.has(state.activeId))) throw fail('供应商存储标识无效', 500);
    return state;
  }
  async persist(state,serialized) {
    const plaintext=Buffer.from(serialized);
    try{
      if(plaintext.length>LIMIT)throw fail('供应商配置超过大小上限');
      if(process.platform!=='win32'){await atomic(this.file,plaintext);return;}
      let ciphertext;
      try{ciphertext=await windowsDpapi(plaintext,'protect','providers');}
      catch{throw fail('Windows 当前用户无法加密供应商凭据，请检查本机用户配置',500);}
      await atomic(this.file,Buffer.concat([VAULT_HEADER,ciphertext]));
      this.pendingVault=null;
      this.cachedVault={digest:createHash('sha256').update(ciphertext).digest('hex'),state:structuredClone(state)};
    }finally{plaintext.fill(0);}
  }
  async read({locked=false}={}) {
    if(!this.file)return structuredClone(this.memory);
    await noLinks(this.file);
    const bytes=await readBytes(this.file,VAULT_LIMIT);
    if(bytes===undefined){this.cachedVault=null;return initial();}
    if(bytes.subarray(0,VAULT_HEADER.length).equals(VAULT_HEADER)){
      const cipher=bytes.subarray(VAULT_HEADER.length);
      const digest=createHash('sha256').update(cipher).digest('hex');
      if(this.cachedVault?.digest===digest)return structuredClone(this.cachedVault.state);
      if(this.pendingVault?.digest===digest)return structuredClone(await this.pendingVault.job);
      const job=(async()=>{
        let plain;
        try{
          plain=await windowsDpapi(cipher,'unprotect','providers');
          return this.validate(jsonBytes(plain));
        }catch{throw fail('供应商凭据无法使用当前 Windows 用户解密或校验，请检查账户及存储文件',500);}
        finally{plain?.fill(0);}
      })();
      this.pendingVault={digest,job};
      try{
        const state=await job;
        if(this.pendingVault?.job===job)this.cachedVault={digest,state};
        return structuredClone(state);
      }finally{if(this.pendingVault?.job===job)this.pendingVault=null;}
    }
    let state;
    try{
      if(bytes.length>LIMIT)throw fail('供应商配置超过大小上限');
      state=this.validate(jsonBytes(bytes));
    }finally{bytes.fill(0);}
    if(process.platform!=='win32')return state;
    // An older installation may have saved v1 JSON. Re-read it under the
    // writer lock before replacing it so a concurrent edit always survives.
    if(!locked){
      if(!this.prepared){await prepareProviderDirectory(this.dir);this.prepared=true;}
      return withStoreLock(this.dir,()=>this.read({locked:true}));
    }
    await this.persist(state,JSON.stringify(state));
    return state;
  }
  async syncCurrent(state) {
    try {
      const file = typeof this.authPath === 'function' ? await this.authPath() : this.authPath;
      if (!file) return {};
      if (!path.isAbsolute(file)) throw fail('认证路径无效');
      const data = await readProviderAuthFile(file);
      if (!data || (data.auth_mode && data.auth_mode !== 'chatgpt') || (!data.tokens && data.OPENAI_API_KEY)) return {};
      const row = official(data);
      const fingerprint = hash(row.auth);
      if (state.sourceFingerprint !== fingerprint && !state.ignored.includes(row.id)) upsertOfficial(state, row);
      state.sourceFingerprint = fingerprint;
      const saved=state.profiles.find(p=>p.id===row.id);
      const different=saved && saved.auth.tokens.refresh_token!==row.auth.tokens.refresh_token;
      const ambiguous=different&&(freshness(row.auth)===null||freshness(saved.auth)===null||freshness(row.auth)===freshness(saved.auth));
      return {id:row.id, authPath:file, credentialVersion:fingerprint,
        ...(ambiguous?{warning:'当前登录与已保存账号的凭据更新时间无法区分。已保留保存的凭据，可手动导入当前认证文件或重新登录。'}:{})};
    } catch { return {warning:'当前 Codex 认证文件无法识别，已保存的供应商仍可使用。'}; }
  }
  async active() {
    try {
      const selected = state => privateProfile(state.profiles.find(p => p.id === state.activeId));
      // Capture a file-backed native login even if no settings page has been opened.
      return this.authPath ? await this.transaction(selected) : selected(await this.read());
    } catch(e) { if(e.code==='PROVIDER_PROFILES')throw e;throw fail('无法读取当前供应商，请检查本地配置', 500); }
  }
  async apiModelIds() {
    const state=await this.read();
    return [...new Set(state.profiles.filter(p=>p.kind==='api').flatMap(p=>p.models))];
  }
  async apiProfileNames() {
    const state=await this.read();
    return state.profiles.filter(p=>p.kind==='api').map(({id,name,kind})=>({id,name,kind}));
  }
  transaction(change, {sync=true, switchRuntime=false,select=false}={}) {
    const execute = async () => {
      const state = await this.read({locked:true});
      const before = JSON.stringify(state);
      const current = sync ? await this.syncCurrent(state) : {};
      // A separate running GUI can have a different selection. Its persisted
      // preference controls the next launch, while this instance owns its engine.
      const runningId=this.runtimeId?this.runtimeId():state.activeId;
      const selected = (id=runningId) => state.profiles.find(p => p.id === id);
      const oldActive = runtimeSignature(selected());
      const result = await change(state, current);
      if (state.profiles.length > MAX_PROFILES) throw fail('供应商数量已达上限');
      const after = JSON.stringify(state);
      const nextId=select?state.activeId:runningId;
      const next=selected(nextId);
      const switchNeeded=switchRuntime && this.applyActive && (nextId!==runningId || oldActive!==runtimeSignature(next));
      if (after !== before || switchNeeded) {
        let committed = false;
        const commit = async () => {
          if (committed) throw fail('供应商更改已保存', 409);
          if (this.file) { if(after !== before)await this.persist(state,after); }
          else this.memory = state;
          committed = true;
        };
        if (switchNeeded) {
          await this.applyActive(privateProfile(next), commit);
          if (!committed) throw fail('供应商切换未保存', 500);
        } else await commit();
      }
      if(this.runtimeId && result && Object.hasOwn(result,'activeId') && !result.format) result.activeId=nextId;
      return result;
    };
    const run = this.queue.then(async () => {
      if (!this.dir) return execute();
      if (!this.prepared) { await prepareProviderDirectory(this.dir); this.prepared = true; }
      return withStoreLock(this.dir, execute);
    });
    this.queue = run.catch(() => {});
    return run;
  }
  list() { return this.transaction(snapshot); }
  resolve(id) {
    if (id === null) return Promise.resolve(null);
    return this.transaction(state => {
      const profile = state.profiles.find(p => p.id === id);
      if (!profile) throw fail('供应商不存在', 404);
      return privateProfile(profile);
    });
  }
  save(input) {
    return this.transaction((state, current) => {
      if (!object(input)) throw fail('供应商设置无效');
      const old = input.id === undefined ? null : state.profiles.find(p => p.id === input.id);
      if (input.id !== undefined && !old) throw fail('供应商不存在', 404);
      const kind = input.kind ?? old?.kind;
      const keys = ['id','name','kind','models', ...(kind === 'api' ? ['baseUrl','apiKey','modelMetadata','modelMetadataOverrides','autoReviewModel'] : [])];
      if ((old && kind !== old.kind) || Object.keys(input).some(k => !keys.includes(k))) throw fail('供应商设置字段无效');
      if (kind === 'api') {
        const merged={...old,...input};
        if(has(input,'modelMetadata')&&!has(input,'modelMetadataOverrides'))delete merged.modelMetadataOverrides;
        const validated = apiConfig(merged,!has(input,'modelMetadata'),!has(input,'modelMetadataOverrides'));
        if(old?.apiKey && !has(input,'apiKey') && new URL(old.baseUrl).origin!==new URL(validated.baseUrl).origin)
          throw fail('API 地址已更换来源，请为新地址重新填写密钥。无需密钥的服务可单独添加。');
        if (old) Object.assign(old, validated);
        else state.profiles.push({id:'api-'+randomUUID(), kind, ...validated});
      } else if (kind === 'official' && old) {
        if (has(input, 'name')) old.name = label(input.name);
        if (has(input,'models') && (!Array.isArray(input.models)||input.models.length))throw fail('官方账号使用 Codex 引擎提供的模型列表');
      } else throw fail('请使用认证文件导入官方账号');
      return snapshot(state, current);
    }, {switchRuntime:true});
  }
  remove(id) {
    return this.transaction((state, current) => {
      if (id === state.activeId || (this.runtimeId && id === this.runtimeId())) throw fail('请先切换到其他供应商，再删除当前供应商', 409);
      const index = state.profiles.findIndex(p => p.id === id);
      if (index < 0) throw fail('供应商不存在', 404);
      if (current.id === id && !state.ignored.includes(id)) state.ignored.push(id);
      state.profiles.splice(index, 1);
      return snapshot(state, current);
    });
  }
  activate(id,{enrichment}={}) {
    return this.transaction((state, current) => {
      const target=state.profiles.find(p=>p.id===id);
      if(id!==null&&!target)throw fail('供应商不存在',404);
      let warning=null;
      if(enrichment && target?.kind==='api'){
        const previous=enrichment.profile;
        if(previous?.id!==target.id||previous.kind!=='api'||previous.baseUrl!==target.baseUrl||
            previous.apiKey!==target.apiKey||JSON.stringify(previous.models)!==JSON.stringify(target.models)||
            JSON.stringify(previous.modelMetadata)!==JSON.stringify(target.modelMetadata)||
            JSON.stringify(previous.modelMetadataOverrides)!==JSON.stringify(target.modelMetadataOverrides)){
          warning='供应商资料已变化，本次读取的模型能力未应用。';
        }else{
          try{
            enrichModels(target,enrichment.modelMetadata);
          }catch(e){if(e.code!=='PROVIDER_PROFILES')throw e;warning='服务返回的模型能力格式无效，已使用保存的模型列表。';}
        }
      }
      state.activeId = id;
      const result=snapshot(state,current);
      if(warning)result.warning=[result.warning,warning].filter(Boolean).join(' ');
      return result;
    }, {switchRuntime:true,select:true});
  }
  captureAuth(id, data, credentialVersion) {
    return this.transaction(state => {
      const row = state.profiles.find(p => p.id === id && p.kind === 'official');
      if (!row || !credentialVersion || hash(row.auth) !== credentialVersion) return false;
      const next = official({...data, email:row.email});
      if (next.id !== id) throw fail('刷新的凭据与供应商账号不匹配');
      row.auth = next.auth;
      return true;
    }, {sync:false});
  }
  refreshAuth(id, credentialVersion, refresh) {
    return this.transaction(async (state,current) => {
      const row = state.profiles.find(p => p.id===id && p.kind==='official');
      if (!row) throw fail('官方账号不存在',404);
      if (hash(row.auth)!==credentialVersion) return privateProfile(row);
      const currentLogin=current.id===id && current.credentialVersion===credentialVersion;
      const updated=await refresh(structuredClone(row.auth),{currentLogin,authPath:currentLogin?current.authPath:null,
        readCurrentAuth:currentLogin?()=>readProviderAuthFile(current.authPath):null});
      const next=official({...updated,email:row.email});
      if (next.id!==id) throw fail('刷新的凭据与供应商账号不匹配');
      row.auth=next.auth;
      return privateProfile(row);
    });
  }
  importData(data, type) {
    return this.transaction((state, current) => {
      if (type==='backup' && data?.format!==FORMAT) throw fail('请选择码舱导出的供应商备份 JSON。');
      const inputs=Array.isArray(data)?data:[data];
      if(!inputs.length || inputs.length>MAX_PROFILES) throw fail('导入的供应商数量无效');
      const rows=[];
      for(const entry of inputs){
        if(type==='official') rows.push({row:official(entry),backup:false});
        else if(entry?.format===FORMAT){
          if(entry.version!==1 || !Array.isArray(entry.profiles) || entry.profiles.length+rows.length>MAX_PROFILES) throw fail('供应商备份版本或内容无效');
          for(const profile of entry.profiles) rows.push({row:backupProfile(profile),backup:true});
        }else if(entry?.kind==='api'){
          const config=apiConfig(entry);
          // Repeat imports of the same named endpoint update its key and models.
          const hex=hash([config.name,config.baseUrl]).slice(0,32);
          const id='api-'+[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
          rows.push({row:{id,kind:'api',...config},backup:false});
        }else rows.push({row:official(entry),backup:false});
      }
      if(rows.length>MAX_PROFILES)throw fail('导入的供应商数量无效');
      for (const {row,backup} of rows) {
        if (row.kind === 'api') {
          const existing = state.profiles.find(p => p.id === row.id);
          if (existing) {
            if (!has(row,'autoReviewModel') && (backup || !row.models.includes(existing.autoReviewModel))) delete existing.autoReviewModel;
            if(!has(row,'modelMetadata') && existing.modelMetadata) {
              if(backup)delete existing.modelMetadata;
              else row.modelMetadata=modelMetadata(existing.modelMetadata,row.models,true);
            }
            if(!has(row,'modelMetadataOverrides')&&existing.modelMetadataOverrides){
              if(backup)delete existing.modelMetadataOverrides;
              else row.modelMetadataOverrides=metadataOverrides(existing.modelMetadataOverrides,row.models,true);
            }
            Object.assign(existing, row);
          }
          else state.profiles.push(row);
        } else {
          const saved = upsertOfficial(state, row, true);
          if (backup) { saved.name = row.name; saved.models = row.models; }
          state.ignored = state.ignored.filter(id => id !== row.id);
        }
      }
      return snapshot(state, current);
    }, {switchRuntime:true});
  }
  exportData() {
    return this.transaction(state => structuredClone({format:FORMAT, version:1, activeId:state.activeId, profiles:state.profiles}));
  }
}
