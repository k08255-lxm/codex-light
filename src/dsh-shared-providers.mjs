import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {defaultApiKeyEnv, readDshSecrets, resolveDshApiKey, writeDshSecret} from './dsh-provider-secrets.mjs';
import {discoverDshModels, queryDshProviderBalance, testDshProviderConnection} from './dsh-provider-catalog.mjs';
import {readModelDefaults, saveModelDefaults} from './dsh-host/model-defaults.mjs';
import {loadYaml} from './dsh-host/yaml.mjs';
const maximumBytes = 512 * 1024;
const adapter = '@deepseek-ai/dsh-llm-pi-ai';
const knownApis = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'];
const hash = value => createHash('sha256').update(value).digest('hex');
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clean = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
const validId = value => clean(value,100) && /^[a-zA-Z0-9][\w.-]*$/.test(value) && !['constructor','prototype','__proto__'].includes(value);
const invalid = () => problem('INVALID_INPUT', 'DSH 供应商参数无效');
function problem(code,message,status=400) { return Object.assign(new Error(message),{code,status,outcome:'notExecuted'}); }
function safeError(error) {
  if (['notExecuted','unknown'].includes(error.outcome) && Number.isInteger(error.status)) return error;
  if (error.code === 'ENOENT') return problem('SOURCE_MISSING','找不到 DSH 配置目录或文件',404);
  return problem('DSH_PROVIDER_UNAVAILABLE','读取或保存 DSH 配置失败，请检查配置文件和目录权限',409);
}
function fields(input, allowed) {
  if (!plain(input) || Object.keys(input).some(key => !allowed.includes(key))) throw invalid();
}
const modelFields=['input','reasoningEfforts','contextWindow','maxTokens'];
function capabilities(model,editing=false) {
  const result={};
  for(const key of modelFields){
    if(!Object.hasOwn(model,key))continue;
    const value=model[key];
    if(value===null&&editing){result[key]=null;continue;}
    if(key==='input'){
      if(!Array.isArray(value)||!value.length||value.length>2||value.some(x=>!['text','image'].includes(x)))throw invalid();
    }else if(key==='reasoningEfforts'){
      if(value!==false&&(!plain(value)||!Object.keys(value).some(k=>k!=='off')||
        Object.entries(value).some(([level,wire])=>!['off','minimal','low','medium','high','xhigh','max'].includes(level)||
          !(level==='off'&&wire===null||clean(wire,80)&&wire.trim()))))throw invalid();
    }else if(!Number.isSafeInteger(value)||value<=0)throw invalid();
    result[key]=value;
  }
  return result;
}
export function validateProviderRequest(action,input) {
  const allowedByAction = {
    list: ['targetId'],
    remove: ['targetId','expectedRevision','id'],
    save: ['targetId','expectedRevision','id','displayName','api','baseURL','apiKeyEnv','apiKey','clearApiKey','models'],
    models: ['targetId','id','api','baseURL','apiKey','apiKeyEnv'],
    test: ['targetId','id','api','baseURL','apiKey','apiKeyEnv','mode','model'],
    balance: ['targetId','id'],
    activate: ['targetId','id','model'],
    export: ['targetId','confirmed'],
    import: ['targetId','expectedRevision','data'],
  };
  const allowed = allowedByAction[action];
  if (!allowed) throw invalid();
  fields(input,allowed);
  if (input.targetId!==undefined && !clean(input.targetId,160)) throw invalid();
  if (['list','models','test','balance','activate','export'].includes(action)) {
    if (action==='balance' && !validId(input.id)) throw invalid();
    if (action==='activate' && (!validId(input.id) || (input.model!==undefined && !clean(input.model,256)))) throw invalid();
    if (action==='export' && input.confirmed!==true) throw problem('CONFIRMATION_REQUIRED','导出 DSH 供应商备份需要明确确认',400);
    if (action==='models' || action==='test') {
      if (input.id!==undefined && !validId(input.id)) throw invalid();
      if (input.api!==undefined && !knownApis.includes(input.api)) throw invalid();
      if (input.baseURL!==undefined && input.baseURL!=='' && !validURL(input.baseURL)) throw invalid();
      if (input.apiKey!==undefined && !clean(input.apiKey,4096)) throw invalid();
      if (input.apiKeyEnv!==undefined && input.apiKeyEnv!=='' && (typeof input.apiKeyEnv!=='string' || !/^[A-Za-z_][A-Za-z0-9_]{0,199}$/.test(input.apiKeyEnv))) throw invalid();
      if (action==='test' && (!['models','response'].includes(input.mode) || (input.model!==undefined && !clean(input.model,256)))) throw invalid();
    }
    return;
  }
  if (action==='import') {
    if (!input.targetId || typeof input.expectedRevision!=='string' || !/^[a-f0-9]{64}$/.test(input.expectedRevision) || !plain(input.data)) throw invalid();
    return;
  }
  if (!input.targetId || !validId(input.id) || typeof input.expectedRevision!=='string' || !/^[a-f0-9]{64}$/.test(input.expectedRevision)) throw invalid();
  if (action==='save') {
    if (input.apiKey!==undefined && !clean(input.apiKey,4096)) throw invalid();
    if (input.clearApiKey!==undefined && typeof input.clearApiKey!=='boolean') throw invalid();
    if (!Array.isArray(input.models)) throw invalid();
    for (const model of input.models) fields(model,['id','name',...modelFields]);
    visible(input,input.id,true);
  }
}
function validURL(value) {
  if (!clean(value,2048) || value.trim() !== value) return false;
  try {
    const url = new URL(value);
    return ['https:','http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}
function visible(row, id, editing=false) {
  if (!validId(id) || !plain(row)) throw problem('INVALID_PROVIDER','供应商标识或配置无效');
  for (const [field,valid] of [
    ['displayName', v=>clean(v,256)], ['baseURL',validURL], ['api',v=>knownApis.includes(v)],
    ['apiKeyEnv',v=>typeof v==='string' && /^[A-Za-z_][A-Za-z0-9_]{0,199}$/.test(v)],
  ]) if (row[field] != null && row[field] !== '' && !valid(row[field])) throw problem('INVALID_PROVIDER','供应商包含无法安全显示或编辑的字段，请在 DSH 中检查配置');
  const models = row.models ?? [];
  if (!Array.isArray(models) || models.length>2000) throw invalid();
  const seen=new Set();
  for (const model of models) {
    if (!plain(model) || !clean(model.id,256) || !model.id.trim() || seen.has(model.id) ||
        (model.name != null && !clean(model.name,256))) throw invalid();
    seen.add(model.id);
  }
  return {id,displayName:row.displayName||'',api:row.api||'',baseURL:row.baseURL||'',apiKeyEnv:row.apiKeyEnv||'',
    models:models.map(model=>({id:model.id,...(model.name?{name:model.name}:{}),...capabilities(model,editing)}))};
}
function inspectPath(file) {
  if (!path.isAbsolute(file) || path.basename(file).toLowerCase()!=='cordis.patch.yml' ||
      /[\x00-\x1f\x7f]/.test(file) || (process.platform==='win32' && (!/^[A-Za-z]:[\\/]/.test(file) || file.slice(2).includes(':'))))
    throw problem('UNSAFE_SOURCE','配置必须是本地普通 cordis.patch.yml 文件');
  const dir=path.dirname(file), resolved=fs.realpathSync.native(dir);
  if (path.relative(dir,resolved)!=='') throw problem('UNSAFE_SOURCE','配置目录含链接，无法安全编辑');
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if (stat && (!stat.isFile() || stat.nlink!==1 || stat.size>maximumBytes)) throw problem('UNSAFE_SOURCE','配置必须是不超过 512 KiB 的普通单链接文件');
  return stat;
}
function readBytes(file) {
  const stat=inspectPath(file);
  if (!stat) return null;
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {
    const opened=fs.fstatSync(fd);
    if (!opened.isFile() || opened.nlink!==1 || opened.dev!==stat.dev || opened.ino!==stat.ino || opened.size>maximumBytes) throw problem('SOURCE_CHANGED','配置文件已变化，请重新读取',409);
    const bytes=Buffer.alloc(opened.size+1);
    let length=0;
    while (length<bytes.length) {
      const count=fs.readSync(fd,bytes,length,bytes.length-length,null);
      if (!count) break;
      length+=count;
    }
    if (length!==opened.size) throw problem('SOURCE_CHANGED','配置文件已变化，请重新读取',409);
    return bytes.subarray(0,length);
  } finally { fs.closeSync(fd); }
}
function sourceRevision(file,bytes) {
  return hash(path.resolve(file)+'\0'+(bytes===null?'missing':hash(bytes)));
}
function documentView(bytes) {
  const yaml = loadYaml();
  if (!yaml) throw problem('DSH_PARSER_UNAVAILABLE','DSH 桥缺少 YAML 解析器',503);
  let doc, text;
  try {
    text=bytes===null?'[]\n':new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    doc=yaml.parseDocument(text,{uniqueKeys:true,strict:true,keepSourceTokens:true});
    if (doc.errors.length || doc.warnings.length) throw Error();
    doc.toJS({maxAliasCount:0});
  } catch { throw problem('INVALID_YAML','配置 YAML 无法安全读取，请检查重复键、标签或别名'); }
  const broken=()=>problem('AMBIGUOUS_PROVIDER_DOCUMENT','供应商配置结构不明确，请在 DSH 中检查重复条目或声明');
  if (!yaml.isSeq(doc.contents)) throw broken();
  const profiles=new Map();
  let group,groupPath;
  function register(id,node,route,container,index,remove) {
    if (!yaml.isMap(node) || profiles.has(id)) throw broken();
    profiles.set(id,{node,route,container,index,remove,public:visible(node.toJSON(),id)});
  }
  function scan(seq,route=[],depth=0) {
    if (!yaml.isSeq(seq) || depth>3) throw broken();
    for (const [index,row] of seq.items.entries()) {
      if (!yaml.isMap(row)) throw broken();
      if (row.get('disabled')===true) continue;
      const rowPath=[...route,index];
      if (row.get('id')==='llm-pi-ai') {
        if (group || (row.has('name') && row.get('name')!==adapter)) throw broken();
        group=row;
        groupPath=rowPath;
        const providers=row.getIn(['config','providers'],true);
        if (row.has('config') && !yaml.isMap(row.get('config',true))) throw broken();
        if (providers!==undefined) {
          if (!yaml.isMap(providers)) throw broken();
          const container=[...rowPath,'config','providers'];
          for (const [i,pair] of providers.items.entries()) {
            const id=pair.key?.value;
            register(id,pair.value,[...container,id],container,i,()=>providers.delete(id));
          }
        }
      } else if (row.get('name')===adapter+'/provider') {
        const node=row.get('config',true);
        register(node?.get?.('provider'),node,[...rowPath,'config'],route,index,()=>seq.items.splice(index,1));
      }
      if (row.has('insert')) scan(row.get('insert',true),[...rowPath,'insert'],depth+1);
    }
  }
  scan(doc.contents);
  if (profiles.size>128) throw broken();
  function upsert(profile) {
    let node=profiles.get(profile.id)?.node;
    if (!node) {
      if (profiles.size===128) throw problem('SOURCE_LIMIT','供应商数量已达上限');
      if (!group) {
        group=doc.createNode({id:'llm-pi-ai',name:adapter});
        if (!doc.contents.items.length) doc.contents.flow=false;
        doc.contents.add(group);
      }
      node=doc.createNode({});
      group.setIn(['config','providers',profile.id],node);
    }
    for (const key of ['displayName','api','baseURL','apiKeyEnv']) {
      if (profile[key]) node.set(key,profile[key]);
      else node.delete(key);
    }
    let models=node.get('models',true);
    if (profile.models.length || models) {
      if (!models) { models=doc.createNode([]); node.set('models',models); }
      if (!yaml.isSeq(models)) throw broken();
      const previous=new Map(models.items.map(model=>[model.get('id'),model]));
      models.items=profile.models.map(model=>{
        const next=previous.get(model.id)??doc.createNode({id:model.id});
        if (model.name) next.set('name',model.name);
        else next.delete('name');
        // Omission preserves fields written by DSH or an older editor. Null explicitly restores inheritance.
        for(const key of modelFields)if(Object.hasOwn(model,key)){
          if(model[key]===null)next.delete(key);
          else if(!isDeepStrictEqual(model[key],next.get(key,true)?.toJSON()))next.set(key,doc.createNode(model[key]));
        }
        return next;
      });
    }
  }
  function editScope(action,id) {
    const existing=profiles.get(id);
    if (existing) return action==='remove'?{route:existing.container,remove:existing.index}:{route:existing.route};
    const route=groupPath?[...groupPath,'config','providers']:[];
    while (route.length && !doc.getIn(route,true)) route.pop();
    return {route,append:true};
  }
  return {doc,text,yaml,profiles,upsert,editScope};
}

// Keep the original document bytes around the changed entry, including unrelated
// plugin rows, credentials, comments and hand-formatted provider declarations.
function renderEdit(parsed, original, scope) {
  const {yaml,text,doc}=parsed;
  const normalized=doc.toString({lineWidth:0});
  const nextDoc=yaml.parseDocument(normalized,{keepSourceTokens:true});
  const next=nextDoc.getIn(scope.route,true);
  const newline=text.includes('\r\n')?'\r\n':'\n';
  const lineStart=(source,pos)=>source.lastIndexOf('\n',pos-1)+1;
  function itemRange(collection,index) {
    const item=collection.items[index];
    if (yaml.isMap(collection)) return [item.key.range[0],(item.value??item.key).range[2]];
    if (collection.flow) return [item.range[0],item.range[2]];
    const dash=collection.srcToken.items[index].start.find(token=>token.type==='seq-item-ind');
    return [dash.offset,item.range[2]];
  }
  function adjustIndent(fragment,delta,includeFirst=false) {
    return fragment.split(/\r?\n/).map((line,i)=>{
      if (!line || (!i && !includeFirst)) return line;
      return delta>=0?' '.repeat(delta)+line:line.slice(Math.min(-delta,line.match(/^ */)[0].length));
    }).join(newline);
  }
  let start=original.range[0],end=original.range[1],fragment;
  if (original.srcToken.type==='flow-collection' && next.flow && scope.remove!==undefined) {
    const items=original.srcToken.items;
    const row=items[scope.remove];
    const first=row.key??row.value;
    start=row.start.find(token=>token.type==='comma')?.offset??first.offset;
    const last=row.value??row.key;
    end=last.offset+yaml.CST.stringify(last).trimEnd().length;
    const following=items[scope.remove+1]?.start.find(token=>token.type==='comma');
    if (!scope.remove && following) end=following.offset+1;
    fragment='';
  } else if (original.srcToken.type==='flow-collection' && next.flow && scope.append) {
    const close=original.srcToken.end.find(token=>['flow-map-end','flow-seq-end'].includes(token.type));
    const previous=original.srcToken.items.at(-1);
    const [itemStart,itemEnd]=itemRange(next,next.items.length-1);
    start=end=close.offset;
    fragment=(previous?.value||previous?.key?', ':'')+normalized.slice(itemStart,itemEnd).trimEnd();
  } else if (!original.flow && !next.flow && scope.remove!==undefined && next.items.length>0) {
    // original's AST items were edited in place; its CST still describes the old bytes.
    const previous=yaml.parseDocument(text,{keepSourceTokens:true}).getIn(scope.route,true);
    const [itemStart,itemEnd]=itemRange(previous,scope.remove);
    start=lineStart(text,itemStart); end=itemEnd; fragment='';
  } else if (scope.append && !original.flow && !next.flow && original.srcToken?.items?.length &&
      next.items.length===original.srcToken.items.length+1) {
    const [itemStart,itemEnd]=itemRange(next,next.items.length-1);
    start=end;
    const indentDelta=original.srcToken.indent-next.srcToken.indent;
    fragment=(text[end-1]==='\n'?'':newline)+adjustIndent(normalized.slice(lineStart(normalized,itemStart),itemEnd),indentDelta,true);
  } else {
    const delta=original.srcToken.indent-next.srcToken.indent;
    fragment=adjustIndent(normalized.slice(next.range[0],next.range[1]),delta);
    if (/\n$/.test(text.slice(start,end)) && !fragment.endsWith('\n')) fragment+=newline;
  }
  const result=text.slice(0,start)+fragment+text.slice(end);
  const check=yaml.parseDocument(result,{uniqueKeys:true,strict:true});
  if (check.errors.length || check.warnings.length || !isDeepStrictEqual(check.toJS({maxAliasCount:0}),doc.toJS({maxAliasCount:0})))
    throw problem('UNSUPPORTED_YAML_LAYOUT','无法保留当前 YAML 布局，请在 DSH 中编辑此条目');
  return result;
}

// DSH coordinates dead PID takeover with a claim named for the exact original lock record.
function acquireProfileLock(lock) {
  const create=file=>fs.writeFileSync(file,process.pid+'\n',{flag:'wx',mode:0o600});
  const busy=()=>problem('SOURCE_BUSY','DSH 正在保存此配置，请稍后重试',409);
  const contend=error=>error.code==='EEXIST'||(error.code==='EPERM'&&fs.existsSync(lock));
  try { create(lock); return; }
  catch (cause) { if (!contend(cause)) throw cause; }
  function deadRecord() {
    const stat=fs.lstatSync(lock,{throwIfNoEntry:false});
    if (!stat?.isFile() || stat.nlink!==1 || stat.size>12) return;
    let record;
    try { record=fs.readFileSync(lock,'utf8'); }
    catch (cause) { if (cause.code==='ENOENT') return; throw cause; }
    const pid=Number(record.trim());
    if (!/^\d+\n$/.test(record) || pid<=0 || pid>2147483647) return;
    try { process.kill(pid,0); }
    catch (cause) { if (cause.code==='ESRCH') return record; }
  }
  const dead=deadRecord();
  if (dead) {
    const claim=lock+'.takeover-'+hash(dead).slice(0,16);
    try { create(claim); }
    catch (cause) { if (contend(cause)) throw busy(); throw cause; }
    try { if (deadRecord()===dead) fs.unlinkSync(lock); }
    finally { fs.unlinkSync(claim); }
  }
  try { create(lock); }
  catch (cause) { if (contend(cause)) throw busy(); throw cause; }
}

// Both the desktop config editor and its package manager serialize profile writes on package.json.lock.
function editFile(file, revision, action, id, mutate) {
  inspectPath(file);
  const lock=path.join(path.dirname(file),'package.json.lock');
  acquireProfileLock(lock);
  const temp=file+'.'+randomUUID()+'.tmp';
  let changed=false;
  try {
    const bytes=readBytes(file);
    const check=current=>{if (sourceRevision(file,current)!==revision) throw problem('REVISION_CONFLICT','此配置已变化，请重新读取后保存',409);};
    check(bytes);
    const parsed=documentView(bytes);
    const scope=parsed.editScope(action,id);
    const original=parsed.doc.getIn(scope.route,true);
    if (mutate(parsed)===false) return {revision,providers:[...parsed.profiles.values()].map(row=>row.public)};
    let text=renderEdit(parsed,original,scope);
    if (bytes?.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf]))) text='\uFEFF'+text;
    const output=Buffer.from(text);
    if (output.length>maximumBytes) throw problem('SOURCE_LIMIT','配置文件超过 512 KiB');
    const validated=documentView(output);
    fs.writeFileSync(temp,output,{flag:'wx',mode:0o600});
    check(readBytes(file));
    fs.renameSync(temp,file);
    changed=true;
    return {revision:sourceRevision(file,output),providers:[...validated.profiles.values()].map(row=>row.public)};
  } finally {
    try {
      try { fs.rmSync(temp,{force:true}); } finally { fs.unlinkSync(lock); }
    } catch (cause) {
      if (changed) throw Object.assign(problem('SOURCE_CLEANUP_FAILED','配置已替换，但写锁清理未完成，请重新读取配置',409),{outcome:'unknown'});
      throw cause;
    }
  }
}

export class DshSharedProviders {
  constructor({sources, supportedApis, defaultProvider, desktopHome=sources?.home, configDir=sources?.configDir, readCatalog, fetcher=fetch, scope='host', standalone=false, builtinOnly=false, unknownSource=false, demo=false}={}) {
    Object.assign(this,{sources,supportedApis,defaultProvider,desktopHome,configDir,readCatalog,fetcher,scope,standalone,builtinOnly,unknownSource,demo});
  }
  decorateProviders(providers) {
    const saved = providers.some(row => row.apiKeyEnv) ? readDshSecrets(this.configDir) : null;
    return providers.map(row => {
      const resolved = row.apiKeyEnv ? resolveDshApiKey(this.configDir, row.apiKeyEnv, process.env, saved) : { apiKey: '', source: null };
      return { ...row, hasApiKey: Boolean(resolved.apiKey), apiKeySource: resolved.source };
    });
  }
  activeSelection() {
    try {
      const defaults = this.configDir ? readModelDefaults(this.configDir) : null;
      return {
        activeProviderId: defaults?.selection?.provider ?? null,
        activeModelId: defaults?.selection?.model ?? null,
      };
    } catch {
      return { activeProviderId: null, activeModelId: null };
    }
  }
  resolveConnection(target, input) {
    let savedRow = null;
    if (input.id && target?.path) {
      try {
        const parsed = documentView(readBytes(target.path));
        savedRow = parsed.profiles.get(input.id)?.public ?? null;
      } catch {}
    } else if (input.id && !target?.path) {
      try {
        const snapshot = this.builtinOnly ? { providers: {} } : this.sources.snapshot(this.sources.settings(), { persist: false });
        if (snapshot.providers?.[input.id]) savedRow = visible(snapshot.providers[input.id], input.id);
      } catch {}
    }
    const api = input.api || savedRow?.api || 'openai-completions';
    const baseURL = input.baseURL || savedRow?.baseURL || '';
    const envName = input.apiKeyEnv || savedRow?.apiKeyEnv || '';
    let apiKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : '';
    if (!apiKey && envName) {
      // If editing an existing provider and the user changed baseURL without providing a new key, do not send the old secret to a new host.
      if (savedRow?.baseURL && baseURL && savedRow.baseURL.replace(/\/+$/, '') !== baseURL.replace(/\/+$/, '')) {
        throw problem('KEY_REQUIRED_FOR_NEW_URL', '基础地址已变更，请为新地址输入 API 密钥。', 400);
      }
      apiKey = resolveDshApiKey(this.configDir, envName).apiKey;
    }
    return { api, baseURL, apiKey, savedRow };
  }
  async targets() {
    const settings=this.standalone||this.unknownSource?{autoFollow:true,selectedSourceIds:[],custom:[]}:this.sources.settings();
    const desktop=path.join(this.desktopHome,'profiles','desktop','cordis.patch.yml');
    const targets=[], byPath=new Map(), bySource=new Map();
    const key=file=>process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file);
    const add=(file,label,id)=>{
      const normalized=key(file);
      if (byPath.has(normalized)) return byPath.get(normalized);
      const target={id:this.scope+':'+id,label,path:file,writable:true,active:false};
      try { inspectPath(file); fs.accessSync(path.dirname(file),fs.constants.W_OK); }
      catch(error) { target.writable=false; target.reason=safeError(error).message; }
      targets.push(target); byPath.set(normalized,target); return target;
    };
    const desktopTarget=add(desktop,this.scope==='wsl'?'WSL 桌面配置':'DSH 桌面共享配置','desktop');
    if (this.unknownSource) {
      const unknown={id:this.scope+':unknown',label:'当前桥的供应商配置',writable:false,active:true,reason:'无法确认当前桥的配置位置，可明确选择桌面共享配置。'};
      return {targets:[unknown,desktopTarget],activeTargetId:unknown.id,bridgeFollowsDesktop:false};
    }
    for (const row of this.sources.catalog(settings)) {
      const label=row.kind==='profile'?'DSH 配置 · '+row.label:row.kind==='custom'?'自定义来源 · '+row.label:'桥接器默认来源';
      bySource.set(row.id,add(row.path,label,hash(key(row.path)).slice(0,24)));
    }
    const selected=this.builtinOnly?[]:[...new Set(settings.selectedSourceIds.map(id=>bySource.get(id)).filter(Boolean))];
    let current;
    if (this.standalone) current=desktopTarget;
    else if (settings.autoFollow && selected.length===1 && settings.selectedSourceIds.every(id=>bySource.has(id))) current=selected[0];
    else if (settings.autoFollow && selected.length>1) {
      // A failed composition must still allow selecting its individual sources to repair it.
      try {
        const provider=await this.defaultProvider?.();
        if (provider) {
          const owners=new Set((this.sources.selected(settings).owners.get(provider)||[]).map(id=>bySource.get(id)));
          if (owners.size===1) [current]=owners;
        }
      } catch {
        // Reading the effective view below reports the underlying composition error.
      }
    }
    if (!current) {
      const frozen=!this.builtinOnly&&!settings.autoFollow, composed=!this.builtinOnly&&settings.selectedSourceIds.length>0;
      current={id:this.scope+':effective',label:frozen?'当前冻结快照':composed?'当前合并配置':'DSH 内置供应商',writable:false,active:true,
        reason:frozen?'冻结快照只读。修改来源后，请在配置来源中刷新快照。':composed?'多个来源共同生效，请选择具体配置文件进行编辑。':'当前使用内置配置。可编辑其他配置，并在桥的配置来源中启用。'};
      targets.unshift(current);
    }
    current.active=true;
    if (!this.standalone && settings.autoFollow) for (const target of selected) target.active=true;
    return {targets,activeTargetId:current.id,bridgeFollowsDesktop:!this.standalone && settings.autoFollow && selected.includes(desktopTarget)};
  }
  async execute(action,input={}) {
    validateProviderRequest(action,input);
    let state={targets:[],activeTargetId:null,selectedTargetId:null,supportedApis:[],providers:[],revision:null};
    try {
      if (this.demo) throw problem('DSH_DEMO_DISABLED','演示模式不读取或修改本机 DSH 配置',409);
      const {targets,activeTargetId,bridgeFollowsDesktop}=await this.targets();
      const selectedTargetId=input.targetId??activeTargetId;
      const target=targets.find(row=>row.id===selectedTargetId);
      if (!target) throw problem('INVALID_TARGET','所选 DSH 配置已不存在，请刷新',400);
      state={...state,targets,activeTargetId,selectedTargetId,bridgeFollowsDesktop};
      if (this.unknownSource && target.active) throw problem('DSH_SOURCE_UNKNOWN',target.reason,409);
      const supportedApis=(await this.supportedApis()).filter(api=>knownApis.includes(api));
      if (!supportedApis.length) throw problem('DSH_ADAPTER_MISSING','无法读取已安装 DSH 的供应商协议',503);
      state.supportedApis=supportedApis;
      if (action==='list') {
        const selection = this.activeSelection();
        if (!target.path) {
          const snapshot=this.builtinOnly?{revision:'builtin',providers:{}}:this.sources.snapshot(this.sources.settings(),{persist:false});
          return {...state,...selection,available:true,revision:hash(target.id+'\0'+snapshot.revision),providers:this.decorateProviders(Object.entries(snapshot.providers).map(([id,row])=>visible(row,id)))};
        }
        const bytes=readBytes(target.path), parsed=documentView(bytes);
        return {...state,...selection,available:true,revision:sourceRevision(target.path,bytes),providers:this.decorateProviders([...parsed.profiles.values()].map(row=>row.public))};
      }
      if (action==='models') {
        const conn = this.resolveConnection(target, input);
        try { return await discoverDshModels(conn, { fetcher: this.fetcher, readCatalog: this.readCatalog }); }
        catch (err) { throw problem(err.code || 'DSH_MODEL_DISCOVERY_FAILED', err.message || '获取模型失败', err.status || 400); }
      }
      if (action==='test') {
        const conn = this.resolveConnection(target, input);
        try { return await testDshProviderConnection({ ...conn, mode: input.mode, model: input.model || '' }, { fetcher: this.fetcher }); }
        catch (err) { throw problem(err.code || 'DSH_TEST_FAILED', err.message || '连接测试失败', err.status || 400); }
      }
      if (action==='balance') {
        const conn = this.resolveConnection(target, input);
        try { return await queryDshProviderBalance(conn, this.fetcher); }
        catch (err) { throw problem(err.code || 'DSH_BALANCE_FAILED', err.message || '余额查询失败', err.status || 400); }
      }
      if (action==='activate') {
        const selection = this.activeSelection();
        let targetProvider = null;
        if (!target.path) {
          const snapshot=this.builtinOnly?{providers:{}}:this.sources.snapshot(this.sources.settings(),{persist:false});
          if (snapshot.providers?.[input.id]) targetProvider = visible(snapshot.providers[input.id], input.id);
        } else {
          const parsed = documentView(readBytes(target.path));
          targetProvider = parsed.profiles.get(input.id)?.public ?? null;
        }
        if (!targetProvider) throw problem('PROVIDER_MISSING','找不到要切换的 DSH 供应商，请刷新',404);
        const chosenModel = input.model || targetProvider.models?.[0]?.id || selection.activeModelId;
        if (!chosenModel) throw problem('INVALID_INPUT','该供应商没有可用模型，请先添加至少一个模型',400);
        if (!this.configDir) throw problem('DSH_CONFIG_UNAVAILABLE','无法写入 DSH 默认模型配置',409);
        saveModelDefaults(this.configDir, { provider: input.id, model: chosenModel });
        return await this.execute('list', { targetId: selectedTargetId });
      }
      if (action==='export') {
        const listed = await this.execute('list', { targetId: selectedTargetId });
        const secretsMap = this.configDir ? readDshSecrets(this.configDir) : {};
        const secrets = {};
        for (const row of listed.providers) {
          if (row.apiKeyEnv && typeof secretsMap[row.apiKeyEnv] === 'string' && secretsMap[row.apiKeyEnv]) {
            secrets[row.apiKeyEnv] = secretsMap[row.apiKeyEnv];
          }
        }
        return {
          format: 'codecang-dsh-providers',
          version: 1,
          exportedAt: new Date().toISOString(),
          providers: listed.providers.map(({ hasApiKey, apiKeySource, ...rest }) => rest),
          secrets,
        };
      }
      if (!target.writable) throw problem('TARGET_READ_ONLY',target.reason,409);
      if (action==='import') {
        const payload = input.data;
        if (payload?.format !== 'codecang-dsh-providers' || !Array.isArray(payload.providers) || !payload.providers.length) {
          throw problem('INVALID_INPUT','请选择包含供应商的码舱 DSH 备份 JSON。',400);
        }
        const incoming = payload.providers.map(row => {
          if (!plain(row) || !validId(row.id)) throw invalid();
          const p = visible(row, row.id, true);
          if (p.api && !supportedApis.includes(p.api)) throw problem('UNSUPPORTED_PROVIDER_API','已安装的 DSH 不支持所选协议：' + p.api);
          return p;
        });
        let rev = input.expectedRevision, lastResult = null;
        for (const profile of incoming) {
          lastResult = editFile(target.path, rev, 'save', profile.id, parsed => {
            parsed.upsert(profile);
          });
          rev = lastResult.revision;
        }
        if (plain(payload.secrets) && this.configDir) {
          for (const [envName, val] of Object.entries(payload.secrets)) {
            if (/^[A-Za-z_][A-Za-z0-9_]{0,199}$/.test(envName) && typeof val === 'string' && val.trim() && val.length <= 4096) {
              writeDshSecret(this.configDir, envName, val);
            }
          }
        }
        const finalList = lastResult ? lastResult : { revision: rev, providers: [] };
        const refreshed = await this.targets();
        return {...state,...refreshed,...this.activeSelection(),...finalList,providers:this.decorateProviders(finalList.providers),available:true};
      }
      const incomingKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
      let effectiveApiKeyEnv = typeof input.apiKeyEnv === 'string' ? input.apiKeyEnv.trim() : '';
      if (action === 'save' && incomingKey && !effectiveApiKeyEnv) {
        effectiveApiKeyEnv = defaultApiKeyEnv(input.id);
      }
      let previousEnv = '';
      let secretWritten = false;
      const result=editFile(target.path,input.expectedRevision,action,input.id,parsed=>{
        const previous=parsed.profiles.get(input.id);
        previousEnv = previous?.public?.apiKeyEnv || '';
        if (action==='remove') {
          if (!previous) throw problem('PROVIDER_MISSING','供应商已不存在，请刷新',409);
          previous.remove();
        } else {
          const profile=visible({...input, apiKeyEnv: effectiveApiKeyEnv},input.id,true);
          if (profile.api && !supportedApis.includes(profile.api)) throw problem('UNSUPPORTED_PROVIDER_API','已安装的 DSH 不支持所选协议');
          if (!previous && (!profile.api || !profile.baseURL || !profile.models.length)) throw problem('INVALID_PROVIDER','新供应商需要协议、地址和至少一个模型');
          if (previous && profile.models.length && previous.node.has('modelOverrides')) throw problem('INVALID_PROVIDER','此供应商继承 DSH 目录，不能同时声明模型列表和 modelOverrides');
          if (previous && previous.public.models.length && !profile.models.length) throw problem('INVALID_PROVIDER','请至少保留一个模型，或删除供应商');
          if (previous && isDeepStrictEqual(profile,previous.public)) return false;
          parsed.upsert(profile);
        }
      });
      if (action === 'save' && this.configDir) {
        if (incomingKey) {
          writeDshSecret(this.configDir, effectiveApiKeyEnv, incomingKey);
          secretWritten = true;
        } else if (input.clearApiKey === true && (effectiveApiKeyEnv || previousEnv)) {
          writeDshSecret(this.configDir, effectiveApiKeyEnv || previousEnv, null);
          secretWritten = true;
        } else if (previousEnv && effectiveApiKeyEnv && previousEnv !== effectiveApiKeyEnv) {
          const prevSecret = readDshSecrets(this.configDir)[previousEnv];
          if (prevSecret) {
            writeDshSecret(this.configDir, effectiveApiKeyEnv, prevSecret);
            secretWritten = true;
          }
        }
      }
      // Creating the first desktop patch or changing a default provider's owner can change the active target.
      let refreshed;
      try { refreshed=await this.targets(); }
      catch { throw Object.assign(problem('SOURCE_RESCAN_FAILED','供应商已保存，但配置来源已变化，请重新读取',409),{outcome:'unknown'}); }
      return {...state,...refreshed,...this.activeSelection(),...result,providers:this.decorateProviders(result.providers),available:true,...(secretWritten?{secretUpdated:true}:{})};
    } catch (cause) {
      const error=safeError(cause);
      if (action!=='list' || error.code==='INVALID_TARGET') throw error;
      return {...state,available:false,error:{code:error.code,message:error.message}};
    }
  }
}
