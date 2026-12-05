import {apiConfig,apiEndpoint} from './provider-profiles.mjs';
import {modelCapabilities,metadataFields} from './model-capabilities.mjs';
import {readCodexModelCache} from './model-context-windows.mjs';
import {modelPublisher} from '../public/token-pricing.js';

function publicMatch(catalog,id,endpoint) {
 const candidates=Object.entries(catalog||{}).filter(([,row])=>Object.hasOwn(row?.models||{},id));
 if(!candidates.length)return {};
 const exact=candidates.filter(([,row])=>row.api?.replace(/\/+$/,'')===endpoint);
 const origin=candidates.find(([provider])=>provider===modelPublisher(id));
 const entries=(exact.length?exact:origin?[origin]:candidates).map(([,row])=>modelCapabilities(row.models[id]));
 const result={};
 for(const field of metadataFields){
  const value=entries[0][field];
  if(value!==undefined && entries.every(entry=>JSON.stringify(entry[field])===JSON.stringify(value)))result[field]=value;
 }
 return result;
}

async function discoverCapabilities(rows,endpoint,{readNativePage,readCatalog,codexHome,modelMetadata={},modelMetadataOverrides={}}) {
 const models=[...rows.keys()],metadata=new Map(),sources=new Map(),warnings=[];
 function fill(id,info,source){
  const data=metadata.get(id),from=sources.get(id);
  if(!data)return;
  for(const [key,value] of Object.entries(info))if(!Object.hasOwn(data,key)&&!modelMetadataOverrides[id]?.includes(key)){
   if(key==='defaultReasoningEffort'&&value!==null&&data.reasoningEfforts&&!data.reasoningEfforts.includes(value))continue;
   if(key==='reasoningEfforts'&&data.defaultReasoningEffort&&!value.includes(data.defaultReasoningEffort))continue;
   data[key]=value;from[key]=source;
  }
 }
 const missing=(id)=>metadataFields.some(k=>!Object.hasOwn(metadata.get(id),k)&&!modelMetadataOverrides[id]?.includes(k)&&
  !(k==='defaultReasoningEffort'&&metadata.get(id).reasoningEfforts?.length===0));
 for(const [id,row] of rows){
  metadata.set(id,{...modelMetadata[id]});sources.set(id,{});
  fill(id,modelCapabilities(row),'upstream');
 }
 if(models.some(missing)&&readNativePage){
  try{
   let cursor;const seen=new Set();
   do{
    const result=await readNativePage({limit:100,...(cursor?{cursor}:{})});
    if(!Array.isArray(result?.data))throw Error();
    for(const row of result.data)fill(row?.model,modelCapabilities(row),'codex');
    cursor=result.nextCursor;
    if(cursor&&(seen.has(cursor)||seen.size>=19))throw Error();
    seen.add(cursor);
   }while(cursor&&models.some(missing));
  }catch{warnings.push('暂时无法读取 Codex 模型目录。');}
 }
 if(codexHome&&models.some(missing)){
  const cache=await readCodexModelCache(codexHome);
  if(cache.status==='ready')for(const row of cache.models)fill(row?.slug,modelCapabilities(row),'codex');
 }
 if(readCatalog&&models.some(missing)){
  try {
   const catalog=await readCatalog();
   if(!catalog)throw Error();
   for(const id of models.filter(missing))fill(id,publicMatch(catalog,id,endpoint),'models.dev');
  }catch{warnings.push('公开模型目录暂不可用，缺失的能力可手动填写。');}
 }
 return {models,modelMetadata:Object.fromEntries(metadata),modelMetadataSources:Object.fromEntries(sources),...(warnings.length?{warnings}:{})};
}

export function matchProviderModelIds(models,baseUrl,options={}) {
 const config=apiConfig({name:'模型目录',baseUrl,models,modelMetadata:options.modelMetadata??{},modelMetadataOverrides:options.modelMetadataOverrides??{}});
 return discoverCapabilities(new Map(config.models.map(id=>[id,{}])),config.baseUrl,{
  ...options,modelMetadata:config.modelMetadata,modelMetadataOverrides:config.modelMetadataOverrides,
 });
}

export async function prepareProviderSave(store,input,options={}) {
 const has=key=>Object.hasOwn(input,key);
 if(!input || typeof input!=='object' || Array.isArray(input))throw new Error('供应商设置参数无效');
 if(input.kind==='official'||!['models','modelMetadata','modelMetadataOverrides'].some(has))return input;
 const old=input.id===undefined?null:await store.resolve(input.id);
 if((input.kind??old?.kind)!=='api')return input;
 const allowed=['id','kind','name','models','modelMetadata','modelMetadataOverrides','autoReviewModel','baseUrl','apiKey'];
 if(Object.keys(input).some(k=>!allowed.includes(k)))throw new Error('供应商设置字段无效');
 const merged={...old,...input};
 if(has('modelMetadata')&&!has('modelMetadataOverrides'))delete merged.modelMetadataOverrides;
 const config=apiConfig(merged,!has('modelMetadata'),!has('modelMetadataOverrides'));
 const {models,modelMetadata={},modelMetadataOverrides={}}=config;
 if(old&&old.baseUrl===config.baseUrl&&JSON.stringify(old.models)===JSON.stringify(models)&&
    JSON.stringify(old.modelMetadata??{})===JSON.stringify(modelMetadata)&&
    JSON.stringify(old.modelMetadataOverrides??{})===JSON.stringify(modelMetadataOverrides))return input;
 const matched=await discoverCapabilities(new Map(models.map(id=>[id,{}])),config.baseUrl,{...options,modelMetadata,modelMetadataOverrides});
 return {...input,modelMetadata:matched.modelMetadata,modelMetadataOverrides};
}

async function connectionEndpoint(store,input){
 const endpoint=apiEndpoint(input);
 if(input.id!==undefined){
  const saved=await store.resolve(input.id);
  if(saved?.kind!=='api')throw new Error('请选择自定义API。');
  if(!Object.hasOwn(input,'apiKey')){
   if(saved.apiKey&&saved.baseUrl!==endpoint.baseUrl)throw new Error('基础地址已变更，请为新地址输入密钥。无需密钥的服务可单独添加。');
   endpoint.apiKey=saved.apiKey;
  }
 }
 return endpoint;
}

async function readModelRows(endpoint,fetcher){
 const headers={Accept:'application/json'};
 if(endpoint.apiKey)headers.Authorization='Bearer '+endpoint.apiKey;
 const timeout=AbortSignal.timeout(12000);
 let response,body,oversize=false;
 try{
  response=await fetcher(endpoint.baseUrl+'/models',{headers,redirect:'error',signal:timeout});
  if(response.ok){
   const chunks=[];let size=0;
   for await(const chunk of response.body){
    size+=chunk.length;
    if(size>8*1024*1024){oversize=true;throw Error();}
    chunks.push(chunk);
   }
   body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }else await response.body?.cancel();
 }catch{throw new Error(oversize?'模型目录超过 8 MiB。':timeout.aborted?'读取模型列表超时。':'无法读取模型列表，请检查基础地址或手动输入模型。');}
 if(!response.ok)throw new Error('读取模型列表失败（HTTP '+response.status+'），可检查认证信息或手动输入模型。');
 const items=Array.isArray(body?.data)?body.data:body?.models;
 if(!Array.isArray(items))throw new Error('接口没有返回可识别的模型列表。');
 const rows=new Map();
 for(const row of items){
  const id=row?.id??row?.slug;
  if(typeof id!=='string'||!id||id.length>256||/[\x00-\x20\x7f]/.test(id)||id==='prototype'||Object.hasOwn(Object.prototype,id)||rows.has(id))continue;
  if(['image-generation','openai-video','embeddings','jina-rerank'].includes(row.supported_endpoint_types?.[0]))continue;
  rows.set(id,row);
  if(rows.size>10000)throw new Error('接口返回的模型超过 10000 个，请手动指定需要使用的模型。');
 }
 if(!rows.size)throw new Error('接口没有返回可用的模型 ID。');
 return rows;
}

export async function availableProviderModels(store,input,fetcher=fetch,options={}){
 if(!input||Array.isArray(input)||Object.keys(input).some(k=>!['id','baseUrl','apiKey'].includes(k)))throw new Error('读取模型的参数无效');
 const endpoint=await connectionEndpoint(store,input);
 return discoverCapabilities(await readModelRows(endpoint,fetcher),endpoint.baseUrl,options);
}

export async function testProviderConnection(store,input,fetcher=fetch) {
 const {mode,model,...connection}=input;
 if(!['models','response'].includes(mode)||Object.keys(connection).some(k=>!['id','baseUrl','apiKey'].includes(k)))throw new Error('连接测试参数无效。');
 const endpoint=await connectionEndpoint(store,connection);
 if(mode==='models'){
  const models=[...(await readModelRows(endpoint,fetcher)).keys()];
  return {count:models.length,models};
 }
 if(typeof model!=='string'||!model||model.length>256||/[\x00-\x20\x7f]/.test(model))throw new Error('请输入有效的测试模型 ID。');
 const timeout=AbortSignal.timeout(45000);
 const headers={'Content-Type':'application/json',Accept:'text/event-stream, application/json'};
 if(endpoint.apiKey)headers.Authorization='Bearer '+endpoint.apiKey;
 const payload={model,instructions:'Reply with OK.',input:[{role:'user',content:'Ping'}],store:false,stream:true};
 let response,body='';
 try {
  response=await fetcher(endpoint.baseUrl+'/responses',{method:'POST',headers,redirect:'error',signal:timeout,body:JSON.stringify(payload)});
  if(response.ok){
   let size=0;const chunks=[];
   for await(const chunk of response.body){
    size+=chunk.length;
    if(size>1024*1024)throw new Error();
    chunks.push(chunk);
   }
   body=Buffer.concat(chunks).toString('utf8');
  }else await response.body?.cancel();
 }catch{throw new Error(timeout.aborted?'模型测试超时。':'无法读取模型响应，请检查服务地址或网络。');}
 if(!response.ok)throw new Error('模型测试失败（HTTP '+response.status+'）。');
 const hasText=result=>result?.status==='completed' && Array.isArray(result.output) && result.output.some(
  item=>item?.type==='message' && item.content?.some?.(part=>part?.type==='output_text' && typeof part.text==='string' && part.text.trim()));
 let answered=false;
 try {
  if(body.trimStart().startsWith('{'))answered=hasText(JSON.parse(body));
  else {
   let text=false;
   for(const block of body.split(/\r?\n\r?\n/)){
    const data=block.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
    if(!data||data==='[DONE]')continue;
    const event=JSON.parse(data);
    if(event.type==='response.output_text.delta' && typeof event.delta==='string' && event.delta.trim())text=true;
    if(event.type==='response.completed')answered=hasText(event.response)||(text&&event.response?.status==='completed');
    if(['error','response.failed','response.incomplete'].includes(event.type)){answered=false;break;}
   }
  }
 }catch{throw new Error('接口返回了无法识别的 Responses 数据。');}
 if(!answered)throw new Error('模型未返回已完成的文本回复。');
 return {model};
}
