import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {APP_SERVER_ARGS} from './rpc.mjs';
import {providerModelList} from './provider-models.mjs';
import {installProviderCatalog} from './provider-engine-catalog.mjs';

const refreshMethod = 'account/chatgptAuthTokens/refresh';
const threadConfig = new Set(['thread/start','thread/resume','thread/fork']);
const modelSettings = new Set(['turn/start','turn/settings/update','thread/settings/update']);
const inheritedAuth = ['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN','OPENAI_BASE_URL',
  'CODEX_APP_SERVER_CHATGPT_BASE_URL','CODEX_AUTHAPI_BASE_URL','CODEX_REFRESH_TOKEN_URL_OVERRIDE',
  'CODEX_REVOKE_TOKEN_URL_OVERRIDE','OPENAI_FEDERATION_RULE_ID','OPENAI_IDENTITY_TOKEN_FILE',
  'OPENAI_IDENTITY_TOKEN_SOURCE','CODEX_APP_SERVER_LOGIN_ISSUER','CODEX_CLOUD_TASKS_BASE_URL',
  'CODEX_AGENT_IDENTITY_AUTHAPI_BASE_URL','CODEX_AGENT_IDENTITY_JWKS_BASE_URL'];
export const officialBackend='https://chatgpt.com/backend-api/';
const failure = (message, code='PROVIDER_BUSY') => Object.assign(new Error(message), {code,status:409,outcome:'notExecuted'});
const incompatible=()=>failure('此对话原供应商有独立的认证或路由配置。请创建对话分支，保留历史并使用当前供应商。','PROVIDER_FORK_REQUIRED');
const safeDefinitionKeys=new Set(['name','base_url','wire_api','requires_openai_auth','supports_websockets',
  'request_max_retries','stream_max_retries','stream_idle_timeout_ms','websocket_connect_timeout_ms','supports_standalone_web_search']);
// config/read serializes absent optional fields as null. Passing those straight
// back as TOML overrides can turn an absent env_key into an empty variable name.
const presentDefinition=definition=>Object.fromEntries(Object.entries(definition || {}).filter(([,value])=>value!=null));
function checkDefinition(definition,extra=[],invalid=incompatible) {
  const active=presentDefinition(definition);
  if(Object.keys(active).some(key=>!safeDefinitionKeys.has(key) && !extra.includes(key))) throw invalid();
  return active;
}
function validateManagedConfig(config,profile) {
  const conflict=()=>failure('引擎或项目配置为所选供应商添加了其他认证信息或请求地址，请移除冲突项。','PROVIDER_ROUTE');
  const target=providerEngineId(profile);
  const base=profile.kind==='official'?officialBackend+'codex':profile.baseUrl;
  if(config?.model_provider!==target || config.cli_auth_credentials_store!=='ephemeral' ||
    config.openai_base_url!==base || config.chatgpt_base_url!==officialBackend)
    throw failure('项目或引擎配置未应用所选供应商的地址和凭据隔离。','PROVIDER_ROUTE');
  if(profile.kind==='api') {
    const definition=checkDefinition(config.model_providers?.[target],[],conflict);
    if(definition.base_url!==base || definition.requires_openai_auth!==!!profile.apiKey ||
        definition.wire_api!=='responses' || definition.supports_websockets!==false)
      throw failure('引擎未应用所选 API 的配置。','PROVIDER_ROUTE');
  }
  const builtin=checkDefinition(config.model_providers?.openai,['model_catalog_url'],conflict);
  if(builtin.base_url && builtin.base_url!==base) throw conflict();
  if(builtin.model_catalog_url) {
    if(!URL.canParse(builtin.model_catalog_url)) throw conflict();
    const catalog=new URL(builtin.model_catalog_url);
    if(catalog.origin!==new URL(base).origin || catalog.username || catalog.password) throw conflict();
  }
}

export function providerEngineId(profile) {
  if (!profile) return undefined;
  return profile.kind === 'official' ? 'openai' : 'codecang_'+createHash('sha256').update(profile.id).digest('hex').slice(0,16);
}

function apiDefinition(profile) {
  return {name:profile.name,base_url:profile.baseUrl,wire_api:'responses',
    requires_openai_auth:!!profile.apiKey,supports_websockets:false};
}

function modelMetadata(profile,id) {
  return Object.hasOwn(profile?.modelMetadata || {},id)?profile.modelMetadata[id]:null;
}

function sessionModelDefaults(params,profile,saved) {
  const meta=modelMetadata(profile,params.model);
  if(!meta?.defaultReasoningEffort || params.config?.model_reasoning_effort!=null) return params;
  const keep=saved?.model===params.model && saved.reasoningEffort &&
    (!meta.reasoningEfforts || meta.reasoningEfforts.includes(saved.reasoningEffort));
  return {...params,config:{...params.config,model_reasoning_effort:keep?saved.reasoningEffort:meta.defaultReasoningEffort}};
}

export function isolateProviderLaunch(base,{wsl=false,clear=[]}={}) {
  const args = [...(base.args || APP_SERVER_ARGS)];
  const env = {...(base.env || process.env)};
  const remove=[...inheritedAuth,...clear];
  for (const name of Object.keys(env)) if (remove.includes(name.toUpperCase())) delete env[name];
  if (wsl) {
    // The WSL login shell can set its own keys and URLs independently of Windows.
    const cliIndex = args.lastIndexOf('app-server')-1;
    if (cliIndex < 0) throw failure('无法确定 WSL 引擎入口','PROVIDER_WSL');
    args.splice(cliIndex,0,'/usr/bin/env',...remove.flatMap(name=>['-u',name]));
  }
  return {...base,args,env};
}
export function providerLaunchOptions(base, profile, {wsl=false}={}) {
  if (!profile) return base;
  const {args,env}=isolateProviderLaunch(base,{wsl});
  const override = (key,value) => args.push('-c',key+'='+JSON.stringify(value));
  const provider = providerEngineId(profile);
  override('cli_auth_credentials_store','ephemeral');
  override('model_provider',provider);
  override('chatgpt_base_url',officialBackend);
  if (profile.kind === 'api') {
    override('model',profile.models[0]);
    for(const [key,value] of Object.entries(apiDefinition(profile))) override('model_providers.'+provider+'.'+key,value);
    // An existing openai thread keeps that immutable engine ID on resume.
    override('openai_base_url',profile.baseUrl);
    if(profile.apiKey) override('forced_login_method','api');
  } else {
    override('openai_base_url',officialBackend+'codex');
    override('forced_login_method','chatgpt');
  }
  return {...base,args,env};
}

function externalTokens(profile) {
  const tokens = profile.auth.tokens;
  if (!tokens.account_id || !tokens.access_token) throw failure('此认证文件缺少账号标识或访问令牌，请重新登录。','PROVIDER_AUTH');
  return {accessToken:tokens.access_token, chatgptAccountId:tokens.account_id};
}

function publicError(value,profile) {
  if (!profile || !value) return value;
  if (typeof value==='object')
    return Array.isArray(value)?value.map(item=>publicError(item,profile)):Object.fromEntries(Object.entries(value).map(([key,item])=>[key,publicError(item,profile)]));
  if (typeof value!=='string') return value;
  const tokens=profile.auth?.tokens;
  let text=value;
  for (const secret of [profile.apiKey,tokens?.access_token,tokens?.id_token,tokens?.refresh_token]) {
    if (secret && text.includes(secret)) text=text.replaceAll(secret,'[凭据已隐藏]');
  }
  return text;
}
const diagnosticKeys=new Set(['error','errors','warning','warnings','lastError','errorMessage','additionalDetails']);
const containers=['thread','threads','turn','turns','item','items','data'];
function publicDiagnostics(value,profile) {
  if(!value || typeof value!=='object') return value;
  if(Array.isArray(value)) {
    let copy;
    value.forEach((item,index)=>{
      const projected=publicDiagnostics(item,profile);
      if(projected!==item) {copy??=value.slice();copy[index]=projected;}
    });
    return copy || value;
  }
  let copy;
  for(const key of Object.keys(value)) {
    const field=value[key];
    const projected=diagnosticKeys.has(key)?publicError(field,profile):containers.includes(key)?publicDiagnostics(field,profile):field;
    if(projected!==field) {copy??={...value};copy[key]=projected;}
  }
  return copy || value;
}

export class ProviderRuntime extends EventEmitter {
  constructor({store,createClient,assertIdle=()=>{},createAuthSession}) {
    super();
    Object.assign(this,{store,createClient,assertIdle,createAuthSession});
    this.current=null;
    this.inflight=0;
    this.lastError=null;
    this.closed=false;
  }
  get activeProfile() { return this.current?.profile || null; }
  statisticsProvider(threadId) {
    const profile=this.activeProfile;
    if(profile)return {route:providerEngineId(profile),name:profile.kind==='api'?profile.name:null};
    const route=this.current?.nativeRoutes.get(threadId);
    return route?{route,native:true}:null;
  }
  get connected() { return !!this.current?.rpc.connected; }
  get version() { return this.current?.rpc.version; }
  get codexHome() { return this.current?.rpc.codexHome; }
  get requests() {
    const requests=this.current?.rpc.requests;
    if (!requests || !this.current.hidden.size) return requests || new Map();
    return new Map([...requests].filter(([,r])=>!this.current.hidden.has(r.id)));
  }
  start() {
    if (this.transition || this.current || this.closed) return Promise.reject(failure('引擎无法重复启动'));
    return this.transition=(async()=>{
      const entry=await this.prepare(await this.store.active());
      if (this.closed) {await this.retire(entry); throw failure('码舱正在关闭');}
      this.publish(entry,false);
      return entry.initialized;
    })().finally(()=>{this.transition=null;});
  }
  async prepare(profile) {
    const rpc=this.createClient(profile);
    const entry={profile,rpc,hidden:new Set(),refresh:null,settings:new Map(),nativeRoutes:new Map()};
    entry.observe=event=>this.observe(entry,event);
    rpc.on('event',entry.observe);
    try {
      entry.closeCatalog=await installProviderCatalog(rpc,profile);
      entry.initialized=await rpc.start();
      if(profile) await this.checkRoute(entry);
      if (profile?.kind==='official' || profile?.apiKey) {
        try {
          const login=profile.kind==='official' ? {type:'chatgptAuthTokens',...externalTokens(profile)} : {type:'apiKey',apiKey:profile.apiKey};
          const result=await rpc.call('account/login/start',login);
          if (result?.type!==login.type) throw new Error();
        } catch {throw failure('当前引擎无法载入此供应商的凭据，请检查认证信息和引擎版本。','PROVIDER_AUTH');}
      }
      if (!rpc.connected) throw failure('供应商引擎已断开','PROVIDER_DISCONNECTED');
      return entry;
    } catch(error) {
      await this.retire(entry);
      throw error;
    }
  }
  async checkRoute(entry,cwd) {
    const {config}=await entry.rpc.call('config/read',{includeLayers:false,...(cwd?{cwd}:{})});
    validateManagedConfig(config,entry.profile);
    return config;
  }
  publish(entry,changed) {
    if (changed) {
      this.current=null;
      this.emit('event',{method:'bridge/status',params:{connected:false}});
    }
    this.current=entry;
    this.lastError=null;
    if (changed) this.emit('event',{method:'bridge/providerChanged',params:{activeId:entry.profile?.id??null}});
    this.emit('event',{method:'bridge/status',params:{connected:true}});
  }
  checkIdle() {
    this.assertIdle();
    if (this.inflight || this.current?.rpc.requests?.size || this.current?.refresh)
      throw failure('当前引擎仍有请求进行中，请在完成后切换供应商。');
  }
  async switchProvider(profile,commit) {
    if (this.closed || this.transition || this.switching) throw failure('引擎正在启动、关闭或切换。');
    this.checkIdle();
    this.switching=true;
    return this.transition=this.replace(profile,commit).finally(()=>{this.transition=null;this.switching=false;});
  }
  async replace(profile,commit) {
    const previous=this.current;
    let candidate;
    try {
      candidate=await this.prepare(profile);
      this.checkIdle();
      if (this.closed || !candidate.rpc.connected) throw failure('供应商引擎已断开','PROVIDER_DISCONNECTED');
      await commit();
      this.switching=false;
      this.publish(candidate,true);
      candidate=null;
      if (previous) await this.retire(previous);
    } finally {
      if (candidate) await this.retire(candidate);
    }
  }
  async retire(entry,options) {
    entry.rpc.off('event',entry.observe);
    try {await entry.rpc.close(options);} finally {await entry.closeCatalog?.();}
  }
  async refresh(entry,previousAccountId) {
    const profile=entry.profile;
    if (!profile || profile.kind!=='official' || (previousAccountId && previousAccountId!==profile.auth.tokens.account_id))
      throw failure('账号已变更，请重新选择供应商。','PROVIDER_AUTH');
    entry.profile=await this.refreshProfile(profile);
    return externalTokens(entry.profile);
  }
  async refreshProfile(profile) {
    if (this.closed || profile?.kind!=='official') throw failure('当前无法刷新此官方账号。','PROVIDER_AUTH');
    return this.store.refreshAuth(profile.id,profile.credentialVersion,async(auth,source)=>{
      let session;
      if(source.currentLogin) {
        // Let native Codex coordinate rotation with other clients using this same
        // login. Rotating a copy would leave their shared refresh token consumed.
        const rpc=this.createClient(profile);
        rpc.args=[...rpc.args,'-c','cli_auth_credentials_store="file"'];
        try {await rpc.start();} catch(error) {await rpc.close();throw error;}
        session={rpc,readAuth:source.readCurrentAuth,close:()=>rpc.close()};
      } else session=await this.createAuthSession(auth);
      try {
        if(source.currentLogin) {
          const current=(await session.readAuth())?.tokens;
          if(!current || current.id_token!==auth.tokens.id_token || current.access_token!==auth.tokens.access_token ||
             current.refresh_token!==auth.tokens.refresh_token || current.oauth_provenance?.issuer!==auth.tokens.oauth_provenance?.issuer ||
             current.oauth_provenance?.client_id!==auth.tokens.oauth_provenance?.client_id)
            throw failure('本机登录在刷新期间发生变化，请重新读取账号。','PROVIDER_AUTH');
        }
        let readError;
        try {await session.rpc.call('account/read',{refreshToken:true});} catch(error){readError=error;}
        // Workspace metadata lookup can fail after native Codex already rotated
        // the token. Persist the rotation before removing the helper's auth file.
        const updated=await session.readAuth();
        if (!updated?.tokens?.access_token || updated.tokens.access_token===auth.tokens.access_token)
          throw readError || failure('引擎未更新访问令牌。','PROVIDER_AUTH');
        return updated;
      } finally {await session.close();}
    });
  }
  observe(entry,event) {
    if (event.method===refreshMethod && event.id!==undefined) {
      entry.hidden.add(event.id);
      const respond=(result,error)=>{try{entry.rpc.respond(event.id,result,error);}catch{/* Engine may close before the refresh returns. */}finally{entry.hidden.delete(event.id);}};
      if (entry!==this.current || this.switching || this.closed) {
        respond(null,{code:-32000,message:'Provider is changing'}); return;
      }
      entry.refresh??=this.refresh(entry,event.params?.previousAccountId).finally(()=>{entry.refresh=null;});
      entry.refresh.then(result=>respond(result),()=>respond(null,{code:-32000,message:'账号续期失败，请重新登录此供应商。'}));
      return;
    }
    if (event.method==='serverRequest/resolved' && entry.hidden.has(event.params?.requestId)) return;
    if (entry!==this.current) return;
    if(event.method==='thread/closed') {entry.settings.delete(event.params?.threadId);entry.nativeRoutes.delete(event.params?.threadId);}
    if(entry.profile?.kind==='api' && event.method==='thread/settings/updated') {
      const {threadId,threadSettings}=event.params;
      const previous=entry.settings.get(threadId);
      const explicit=previous?.model===threadSettings.model && previous?.effort===threadSettings.effort && previous.explicit;
      entry.settings.set(threadId,{model:threadSettings.model,effort:threadSettings.effort,mode:threadSettings.collaborationMode,explicit});
    }
    if (event.method==='bridge/status' && event.params?.connected===false) this.lastError=publicError(entry.rpc.lastError,entry.profile);
    if (entry.profile) {
      const params=publicDiagnostics(event.params,entry.profile);
      if(params!==event.params) event={...event,params};
      if(['error','warning','bridge/warning'].includes(event.method) && typeof params?.message==='string')
        event={...event,params:{...params,message:publicError(params.message,entry.profile)}};
    }
    this.emit('event',event);
  }
  async call(method,params={},options={}) {
    if (this.switching) throw failure('正在切换供应商，请稍后再试。');
    const entry=this.current;
    if (!entry || this.closed) throw failure('Codex 尚未连接','NOT_CONNECTED');
    this.inflight++;
    try {
      const {rpc,profile}=entry;
      if (method==='model/list') return await providerModelList(profile,params,p=>rpc.call(method,p,options));
      if (method==='thread/list') params={...params,modelProviders:[]};
      if (profile && ['account/login/start','account/logout','account/login/cancel'].includes(method)) throw failure('请在供应商管理中更改当前账号。','PROVIDER_MANAGED');
      let nativeRoute;
      if (threadConfig.has(method) || modelSettings.has(method)) params=await this.route(entry,method,params,route=>{nativeRoute=route;});
      if(profile?.kind==='api' && (modelSettings.has(method) || method==='turn/steer'))
        params=this.applyCapabilities(entry,method,params);
      const result=await rpc.call(method,params,options);
      if(nativeRoute&&result?.thread?.id)entry.nativeRoutes.set(result.thread.id,nativeRoute);
      if(method==='thread/unsubscribe')entry.nativeRoutes.delete(params.threadId);
      if(profile?.kind==='api') {
        if(threadConfig.has(method) && result?.thread?.id)
          entry.settings.set(result.thread.id,{model:result.model || params.model,effort:result.reasoningEffort,
            mode:result.collaborationMode || entry.settings.get(result.thread.id)?.mode,explicit:method==='thread/resume' && !!result.reasoningEffort});
        else if(modelSettings.has(method) && result?.status!=='targetUnavailable') {
          const settings=entry.settings.get(params.threadId);
          if(settings) {
            if(params.model) settings.model=params.model;
            if(params.collaborationMode) {
              settings.mode=params.collaborationMode;
              settings.effort=params.collaborationMode.settings.reasoning_effort;
              settings.explicit=false;
            } else if(params.effort) {settings.effort=params.effort;settings.explicit=true;}
          }
        } else if(method==='thread/unsubscribe') entry.settings.delete(params.threadId);
      }
      return profile?publicDiagnostics(result,profile):result;
    } catch(error) {
      if(error?.message) error.message=publicError(error.message,entry.profile);
      throw error;
    } finally {this.inflight--;}
  }
  applyCapabilities(entry,method,params) {
    const profile=entry.profile, previous=entry.settings.get(params.threadId);
    const id=params.model || previous?.model || profile.models[0];
    const data=modelMetadata(profile,id);
    if(!data) return params;
    if(data.inputModalities && !data.inputModalities.includes('image') &&
       params.input?.some(item=>item.type==='image' || item.type==='localImage'))
      throw failure('当前模型不支持图片，请移除图片或切换支持识图的模型。','MODEL_IMAGE_UNSUPPORTED');
    if(params.effort && data.reasoningEfforts && !data.reasoningEfforts.includes(params.effort))
      throw failure('当前模型不支持所选思考强度，请更换强度或使用自动设置。','MODEL_EFFORT_UNSUPPORTED');
    const empty=data.reasoningEfforts?.length===0;
    const mismatch=previous?.effort && data.reasoningEfforts && !data.reasoningEfforts.includes(previous.effort);
    const savedChoice=previous?.model===id && previous?.explicit;
    const clear=empty || (!params.effort && !data.defaultReasoningEffort && (mismatch || (data.defaultReasoningEffort===null && !savedChoice)));
    if(clear) {
      // Omitting turn.effort (or passing null) preserves the old setting. A
      // complete collaboration-mode update can clear it while retaining the
      // effective mode and its developer instructions.
      if(method==='turn/settings/update' && params.model && previous?.effort)
        throw failure('运行中的任务仍使用思考强度，请在本轮结束后切换到此模型。','MODEL_EFFORT_ACTIVE');
      if(method==='turn/start' || method==='thread/settings/update') {
        const mode=previous?.mode || {mode:'default',settings:{}};
        return {...params,collaborationMode:{...mode,settings:{...mode.settings,model:id,reasoning_effort:null}}};
      }
    }
    if(method!=='turn/start' || params.effort || !data.defaultReasoningEffort) return params;
    if(previous?.model===id && previous.effort && (!data.reasoningEfforts || data.reasoningEfforts.includes(previous.effort))) return params;
    return {...params,effort:data.defaultReasoningEffort};
  }
  async route(entry,method,params,recordNativeRoute) {
    const {rpc,profile}=entry;
    const thread=threadConfig.has(method);
    const models=profile?.kind==='api'?profile.models:[];
    let model=params.model;
    if (models.length && (model || method==='thread/start' || method==='turn/start')) {
      model??=entry.settings.get(params.threadId)?.model;
      if(!models.includes(model)) model=models[0];
    }
    if (!models.length && model) model=await this.compatibleModel(entry,model,params.cwd);
    let result=model?{...params,model}:params;
    if (!thread) return result;
    let target=providerEngineId(profile);
    if (method==='thread/start') {
      if(!profile) return result;
      await this.checkRoute(entry,params.cwd);
      return sessionModelDefaults({...result,modelProvider:target},profile);
    }
    const {thread:saved}=await rpc.call('thread/read',{threadId:params.threadId,includeTurns:false});
    const pinned=saved?.modelProvider;
    if(models.length && !model) {
      model=models.includes(saved?.model)?saved.model:models[0];
      result={...result,model};
    }
    result=sessionModelDefaults(result,profile,saved);
    if (!models.length && !model && saved?.model) {
      const compatible=await this.compatibleModel(entry,saved.model,saved.cwd);
      if(compatible!==saved.model) {model=compatible;result={...result,model};}
    }
    if (!profile && !pinned?.startsWith('codecang_')) return result;
    const cwd=params.cwd || saved?.cwd;
    const config=profile?await this.checkRoute(entry,cwd):(await rpc.call('config/read',{includeLayers:false,...(cwd?{cwd}:{})})).config;
    target??=config.model_provider || 'openai';
    if(!profile)recordNativeRoute(target);
    if(!model && pinned!==target) result={...result,model:config.model || await this.defaultModel(rpc)};
    if (pinned===target || method==='thread/fork') return {...result,modelProvider:target};
    if (!pinned || !/^[a-zA-Z0-9_-]{1,100}$/.test(pinned)) throw incompatible();
    // The native engine pins provider IDs at thread creation. Keep the ID on
    // resume, and map only that session to the selected transport and credentials.
    if (pinned==='openai' && profile) return {...result,modelProvider:pinned};
    const definitions=config.model_providers || {};
    const original=definitions[pinned];
    if (!original && !pinned.startsWith('codecang_')) throw incompatible();
    checkDefinition(original);
    let definition;
    if (profile?.kind==='api') definition=apiDefinition(profile);
    else if (target==='openai') {
      definition={name:'OpenAI',wire_api:'responses',requires_openai_auth:true,supports_websockets:false};
      if(config.openai_base_url) definition.base_url=config.openai_base_url;
      else if(original?.base_url) throw incompatible();
    } else {
      if(!definitions[target]) throw incompatible();
      definition=checkDefinition(definitions[target],['env_key']);
    }
    return {...result,modelProvider:pinned,config:{...result.config,['model_providers.'+pinned]:definition}};
  }
  async compatibleModel(entry,model,cwd) {
    // An openai-pinned thread retains the last API model after switching back.
    // Preserve original custom models unless they actually occur in a saved API menu.
    entry.apiModels??=Promise.resolve(this.store.apiModelIds()).then(ids=>new Set(ids)).catch(error=>{delete entry.apiModels;throw error;});
    if(!(await entry.apiModels).has(model)) return model;
    const {config}=await entry.rpc.call('config/read',{includeLayers:false,...(cwd?{cwd}:{})});
    if(config.model===model) return model;
    const seen=new Set();
    let cursor,first;
    do {
      const page=await entry.rpc.call('model/list',{limit:100,...(cursor?{cursor}:{})});
      if(page.data.some(row=>row.model===model)) return model;
      first??=page.data.find(row=>row.isDefault)?.model;
      cursor=page.nextCursor;
      if(cursor && (seen.has(cursor) || seen.size>=99)) throw failure('引擎模型目录无法读取，请重新选择模型。','PROVIDER_MODEL');
      seen.add(cursor);
    }while(cursor);
    if(config.model || first) return config.model || first;
    throw failure('引擎未提供默认模型，请选择有效模型。','PROVIDER_MODEL');
  }
  async defaultModel(rpc) {
    const models=await rpc.call('model/list',{limit:100});
    const model=models?.data?.find(item=>item.isDefault)?.model;
    if (!model) throw failure('引擎未提供默认模型，请在供应商中选择模型。','PROVIDER_MODEL');
    return model;
  }
  respond(...args) {
    if (!this.current || this.current.hidden.has(args[0])) throw failure('该审批已结束或不存在','STALE_APPROVAL');
    return this.current.rpc.respond(...args);
  }
  supportsTurnFork(...args) { return this.current?.rpc.supportsTurnFork?.(...args); }
  async close(options) {
    this.closed=true;
    try {await this.transition;} catch{/* A failed transition keeps its prior client. */}
    const entry=this.current;
    this.current=null;
    if(entry?.refresh) await entry.refresh.catch(()=>{});
    if (entry) await this.retire(entry,options);
  }
}
