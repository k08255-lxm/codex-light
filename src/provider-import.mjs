import toml from './vendor/smol-toml-1.9.1/index.cjs';

const limit = 8 * 1024 * 1024;
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const fail = text => Object.assign(new Error(text), {code:'PROVIDER_IMPORT',status:400});
const text = value => typeof value === 'string' ? value.trim() : '';
function parseToml(source) {
  try { return toml.parse(source); }
  catch { throw fail('Codex 配置不是有效的 TOML'); }
}
function parseJson(source) {
  try { return JSON.parse(source); }
  catch { throw fail('导入内容不是有效的 JSON'); }
}
function decodeConfig(encoded, format) {
  // CC Switch accepts padded/unpadded standard and URL-safe Base64.
  if (!/^[\w+/-]+={0,2}$/.test(encoded) || encoded.length % 4 === 1) throw fail('分享链接中的 Base64 配置无效');
  const bytes = Buffer.from(encoded,'base64');
  if (bytes.toString('base64url') !== encoded.replace(/=+$/, '').replace(/\+/g,'-').replace(/\//g,'_')) throw fail('分享链接中的 Base64 配置无效');
  let source;
  try { source = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch { throw fail('分享链接的配置须使用 UTF-8'); }
  if (format === 'toml') return parseToml(source);
  if (format && format !== 'json') throw fail('Codex 分享链接仅支持 JSON 或 TOML 配置');
  return parseJson(source);
}
function selectedRoute(config) {
  const routes = config.model_providers;
  if (!plain(routes)) return null;
  const names = Object.keys(routes);
  const selected = text(config.model_provider) || (names.length===1 ? names[0] : '');
  if (selected==='openai' && !Object.hasOwn(routes, selected)) return null;
  if (!selected || !Object.hasOwn(routes,selected) || !plain(routes[selected])) throw fail('Codex 配置未指定可识别的模型供应商');
  return routes[selected];
}
function mappedModels(settings) {
  const models=[],infoByModel=new Map();
  const entries=settings.modelCatalog?.models;
  if(entries===undefined)return {models};
  if(!Array.isArray(entries)||entries.length>500)throw fail('CC Switch 模型映射列表无效');
  const seen=new Set();
  for(const row of entries){
    const id=text(row?.model);
    if(!id||seen.has(id))continue;
    seen.add(id);models.push(id);
    const info={},name=text(row.displayName??row.display_name);
    if(name)info.displayName=name;
    const window=row.contextWindow??row.context_window;
    const count=typeof window==='string'&&/^\d+$/.test(window.trim())?Number(window):window;
    if(Number.isSafeInteger(count)&&count>0)info.contextWindow=count;
    const modalities=row.inputModalities??row.input_modalities;
    if(Array.isArray(modalities)&&modalities.length)info.inputModalities=[...new Set(modalities.filter(v=>v==='text'||v==='image'||v==='audio'))];
    const levels=row.reasoningLevels??row.reasoning_levels;
    if(Array.isArray(levels)&&levels.length){
      info.reasoningEfforts=[...new Set(levels.map(text).filter(Boolean))];
      const selected=text(row.defaultReasoningLevel??row.default_reasoning_level);
      if(selected&&info.reasoningEfforts.includes(selected))info.defaultReasoningEffort=selected;
    }
    if(Object.keys(info).length)infoByModel.set(id,info);
  }
  return {models,...(infoByModel.size?{modelMetadata:Object.fromEntries(infoByModel)}:{})};
}
function convert(settings, fields={}, link=false) {
  if (!plain(settings)) throw fail('CC Switch Codex 配置格式无效');
  const raw = settings.config ?? settings, config = typeof raw === 'string' ? parseToml(raw) : raw;
  if (!plain(config)) throw fail('Codex 配置格式无效');
  const route = selectedRoute(config) ?? {};
  const auth = settings.auth;
  const nativeOpenAI = !link && (!config.model_provider || config.model_provider==='openai') &&
    (auth?.auth_mode==='apikey'||!auth?.tokens) && text(auth?.OPENAI_API_KEY);
  const baseUrl = text(fields.endpoint) || text(route.base_url) || text(config.base_url) || text(config.openai_base_url) || (nativeOpenAI?'https://api.openai.com/v1':'');
  // A mixed auth.json can hold both official tokens and an API key. Never
  // transfer the official access/refresh token to a custom Responses endpoint.
  if (!baseUrl && !link && auth?.tokens && (!config.model_provider || config.model_provider==='openai')) return auth;
  if (route.wire_api && route.wire_api!=='responses') throw fail('此配置使用的 API 协议不兼容 Responses');
  if (route.auth || Object.keys(route.env_http_headers??{}).length || Object.keys(route.query_params??{}).length) throw fail('此供应商依赖额外认证、动态请求头或查询参数，请手动配置兼容的 Responses 地址');
  const headers=Object.entries(route.http_headers??{});
  let headerKey='';
  if(headers.length){
    const [name,value]=headers[0];
    if(headers.length!==1||name.toLowerCase()!=='authorization'||typeof value!=='string'||!/^Bearer [^\s]+$/i.test(value))
      throw fail('此配置包含额外的固定请求头，请提供兼容的 Responses API 地址和密钥。');
    headerKey=value.slice(7);
  }
  const apiKey = text(fields.apiKey) || text(auth?.OPENAI_API_KEY) || text(route.experimental_bearer_token) || text(config.experimental_bearer_token) || headerKey;
  if (!apiKey && auth?.tokens && route.requires_openai_auth===true) throw fail('此自定义地址要求使用官方账号凭据。请单独导入官方账号，或为该地址提供 API 密钥');
  if (!apiKey && route.env_key) throw fail('配置引用本机环境变量，请在供应商设置中手动填写 API 密钥');
  let endpoint;
  try { endpoint = new URL(baseUrl); } catch { throw fail('配置缺少有效的 Responses API 基础地址'); }
  if (!['http:','https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw fail('API 基础地址须为 HTTP 或 HTTPS，且不含用户名、密码、查询参数或片段');
  const mapped=mappedModels(settings);
  const model = text(fields.model) || text(config.model) || mapped.models[0] || (link?'gpt-5-codex':'');
  if (!model) throw fail('Codex 配置缺少模型 ID，请填写 model 再导入');
  return {kind:'api', name:text(fields.name)||text(route.name)||endpoint.host,baseUrl:endpoint.href.replace(/\/+$/,''),
    apiKey,...mapped,models:[model,...mapped.models.filter(id=>id!==model)]};
}
function parseLink(source) {
  let url;
  try { url = new URL(source); } catch { throw fail('CC Switch 分享链接无效'); }
  const p = url.searchParams;
  if (url.protocol!=='ccswitch:' || url.host!=='v1' || url.pathname!=='/import' || url.username || url.password ||
      p.get('resource')!=='provider' || p.get('app')!=='codex') throw fail('请选择 CC Switch 的 Codex 供应商分享链接');
  if (p.has('configUrl')) throw fail('请使用带内嵌配置的分享链接');
  const config = p.has('config') ? decodeConfig(p.get('config'), p.get('configFormat')) : {};
  const endpoint = text(p.get('endpoint')).split(',').map(text).find(Boolean);
  return convert(config,{endpoint,model:p.get('model'),name:p.get('name'),apiKey:p.get('apiKey')},true);
}
// These are data conversions only. Imported scripts, local paths, environment
// variables and remote model catalogs are never evaluated.
export function parseProviderImport(input) {
  const convertValue = (value, depth) => {
    if (depth>5) throw fail('导入配置嵌套过深');
    if (typeof value === 'string') {
      if (Buffer.byteLength(value)>limit) throw fail('导入内容超过大小上限');
      const source=value.trim();
      if (/^ccswitch:/i.test(source)) return parseLink(source);
      if (/^\s*(?:#|[A-Za-z_]+\s*=)/.test(source)) return convert(parseToml(source));
      if(source.startsWith('[')){
        let json;
        try { json=JSON.parse(source); } catch { return convert(parseToml(source)); }
        return convertValue(json,depth+1);
      }
      return convertValue(parseJson(source),depth+1);
    }
    if (Array.isArray(value)) return value.flatMap(entry=>convertValue(entry,depth+1));
    if (!plain(value)) throw fail('请选择供应商 JSON、Codex 配置或 CC Switch 分享链接');
    if (value.format==='codecang-provider-profiles' || value.tokens || value.id_token || value.kind==='api') return value;
    const wrapped = value.settingsConfig ?? value.settings_config;
    if (wrapped !== undefined){
      if(value.meta?.apiFormat && value.meta.apiFormat!=='openai_responses')throw fail('此 CC Switch 供应商需要本地协议转换，请选择兼容 Responses 的上游地址');
      return convert(typeof wrapped === 'string'?parseJson(wrapped):wrapped,{name:value.name});
    }
    if (value.config!==undefined || value.model_providers || value.auth) return convert(value);
    if (value.accounts && Object.values(value.accounts).some(a=>a?.refresh_token && !a?.access_token))
      throw fail('CC Switch 管理库缺少访问令牌。请导入目标账号的 Codex auth.json，或使用网页登录或设备码重新授权。');
    return value;
  };
  return convertValue(input,0);
}
