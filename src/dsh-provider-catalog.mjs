import { modelCapabilities } from './model-capabilities.mjs';
import { providerBalance } from './provider-balance.mjs';
import { modelPublisher } from '../public/token-pricing.js';

const KNOWN_APIS = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'];
const DSH_EFFORT_KEYS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

function normalizeBaseUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048 || /[\x00-\x1f\x7f]/.test(raw)) {
    throw new Error('请填写有效的 HTTP(S) API 基础地址。');
  }
  let url;
  try { url = new URL(raw.trim()); } catch { throw new Error('API 基础地址无效。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('API 基础地址不能包含认证信息、查询参数或片段。');
  }
  return url.href.replace(/\/+$/, '');
}

function authHeaders(api, apiKey) {
  const headers = { Accept: 'application/json' };
  if (!apiKey) return headers;
  if (api === 'anthropic-messages') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (api === 'google-generative-ai') {
    headers['x-goog-api-key'] = apiKey;
  } else {
    headers.Authorization = 'Bearer ' + apiKey;
  }
  return headers;
}

function toDshCapabilities(raw, id) {
  const cap = modelCapabilities(raw);
  const out = {};
  if (cap.displayName && cap.displayName !== id && cap.displayName !== 'models/' + id) out.name = cap.displayName;
  if (Array.isArray(cap.inputModalities)) {
    const filtered = cap.inputModalities.filter(x => x === 'text' || x === 'image');
    if (filtered.length) out.input = [...new Set(filtered)];
  }
  if (Array.isArray(cap.reasoningEfforts)) {
    const valid = cap.reasoningEfforts.filter(level => DSH_EFFORT_KEYS.includes(level) && level !== 'off');
    if (cap.reasoningEfforts.length === 0) out.reasoningEfforts = false;
    else if (valid.length) out.reasoningEfforts = Object.fromEntries(valid.map(k => [k, k]));
  }
  if (Number.isSafeInteger(cap.contextWindow) && cap.contextWindow > 0) out.contextWindow = cap.contextWindow;
  const maxOut = raw?.limit?.output ?? raw?.max_output_tokens ?? raw?.outputTokenLimit ?? raw?.max_tokens;
  if (Number.isSafeInteger(maxOut) && maxOut > 0) out.maxTokens = maxOut;
  return out;
}

function matchModelsDev(catalog, id, baseURL) {
  const candidates = Object.entries(catalog || {}).filter(([, row]) => Object.hasOwn(row?.models || {}, id));
  if (!candidates.length) return {};
  const exact = candidates.filter(([, row]) => row.api?.replace(/\/+$/, '') === baseURL);
  const origin = candidates.find(([provider]) => provider === modelPublisher(id));
  const entries = (exact.length ? exact : origin ? [origin] : candidates).map(([, row]) => toDshCapabilities(row.models[id], id));
  const merged = {};
  for (const field of ['name', 'input', 'reasoningEfforts', 'contextWindow', 'maxTokens']) {
    const val = entries[0]?.[field];
    if (val !== undefined && entries.every(e => JSON.stringify(e?.[field]) === JSON.stringify(val))) {
      merged[field] = val;
    }
  }
  return merged;
}

async function readBoundedJson(response, maxBytes = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('响应体过大'), { oversize: true });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function fetchModelList(api, baseURL, apiKey, fetcher = fetch) {
  const headers = authHeaders(api, apiKey);
  const timeout = AbortSignal.timeout(12000);
  const url = baseURL + '/models';
  let response, body;
  try {
    response = await fetcher(url, { headers, redirect: 'error', signal: timeout });
    if (response.ok) body = await readBoundedJson(response);
    else await response.body?.cancel();
  } catch (error) {
    throw new Error(error?.oversize ? '模型列表超过 8 MiB。' : timeout.aborted ? '读取模型列表超时。' : '无法读取模型列表，请检查地址和网络，或手动填写模型 ID。');
  }
  if (!response.ok) throw new Error(`读取模型列表失败（HTTP ${response.status}），请检查协议、地址和 API 密钥。`);
  const items = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : null;
  if (!items) throw new Error('接口未返回可识别的模型列表。');
  const rows = new Map();
  for (const row of items) {
    let id = row?.id ?? row?.slug ?? row?.name;
    if (typeof id !== 'string') continue;
    if (api === 'google-generative-ai' && id.startsWith('models/')) id = id.slice('models/'.length);
    if (!id || id.length > 256 || /[\x00-\x20\x7f]/.test(id) || id === 'prototype' || Object.hasOwn(Object.prototype, id) || rows.has(id)) continue;
    if (['image-generation', 'openai-video', 'embeddings', 'jina-rerank'].includes(row?.supported_endpoint_types?.[0])) continue;
    rows.set(id, row);
    if (rows.size > 10000) throw new Error('接口返回超过 10000 个模型，请手动填写需要使用的模型。');
  }
  if (!rows.size) throw new Error('接口没有返回可用的模型 ID。');
  return rows;
}

export async function discoverDshModels({ api = 'openai-completions', baseURL, apiKey = '' }, { fetcher = fetch, readCatalog } = {}) {
  if (!KNOWN_APIS.includes(api)) throw new Error('不支持的 DSH 供应商协议。');
  const cleanUrl = normalizeBaseUrl(baseURL);
  const rows = await fetchModelList(api, cleanUrl, apiKey, fetcher);
  const models = [...rows.keys()];
  const modelMetadata = {};
  const modelMetadataSources = {};
  const warnings = [];

  for (const [id, row] of rows) {
    const info = toDshCapabilities(row, id);
    modelMetadata[id] = { ...info };
    modelMetadataSources[id] = Object.fromEntries(Object.keys(info).map(k => [k, 'upstream']));
  }

  const needsMore = id => ['input', 'reasoningEfforts', 'contextWindow', 'maxTokens'].some(k => !Object.hasOwn(modelMetadata[id], k));
  if (readCatalog && models.some(needsMore)) {
    try {
      const catalog = await readCatalog();
      if (catalog) {
        for (const id of models.filter(needsMore)) {
          const matched = matchModelsDev(catalog, id, cleanUrl);
          for (const [k, v] of Object.entries(matched)) {
            if (!Object.hasOwn(modelMetadata[id], k)) {
              modelMetadata[id][k] = v;
              modelMetadataSources[id][k] = 'models.dev';
            }
          }
        }
      }
    } catch {
      warnings.push('公开模型目录暂不可用，缺失的能力可手动填写。');
    }
  }

  return { models, modelMetadata, modelMetadataSources, ...(warnings.length ? { warnings } : {}) };
}

export async function testDshProviderConnection({ api = 'openai-completions', baseURL, apiKey = '', mode = 'models', model = '' }, { fetcher = fetch } = {}) {
  if (!KNOWN_APIS.includes(api)) throw new Error('不支持的 DSH 供应商协议。');
  if (!['models', 'response'].includes(mode)) throw new Error('连接测试方式无效。');
  const cleanUrl = normalizeBaseUrl(baseURL);
  if (mode === 'models') {
    const rows = await fetchModelList(api, cleanUrl, apiKey, fetcher);
    const models = [...rows.keys()];
    return { count: models.length, models };
  }
  if (typeof model !== 'string' || !model.trim() || model.length > 256 || /[\x00-\x20\x7f]/.test(model)) {
    throw new Error('请输入有效的测试模型 ID。');
  }
  const modelId = model.trim();
  const headers = { ...authHeaders(api, apiKey), 'Content-Type': 'application/json' };
  const timeout = AbortSignal.timeout(45000);

  let endpoint, payload;
  if (api === 'openai-completions') {
    endpoint = cleanUrl + '/chat/completions';
    payload = { model: modelId, messages: [{ role: 'user', content: 'Reply with OK.' }], max_tokens: 16, stream: false };
  } else if (api === 'openai-responses') {
    endpoint = cleanUrl + '/responses';
    payload = { model: modelId, instructions: 'Reply with OK.', input: [{ role: 'user', content: 'Ping' }], store: false, stream: false };
  } else if (api === 'anthropic-messages') {
    endpoint = cleanUrl + '/messages';
    payload = { model: modelId, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK.' }] };
  } else {
    endpoint = `${cleanUrl}/models/${encodeURIComponent(modelId)}:generateContent`;
    payload = { contents: [{ parts: [{ text: 'Reply with OK.' }] }] };
  }

  let response, textBody = '';
  try {
    response = await fetcher(endpoint, { method: 'POST', headers, redirect: 'error', signal: timeout, body: JSON.stringify(payload) });
    if (response.ok) {
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 1024 * 1024) throw new Error();
        chunks.push(chunk);
      }
      textBody = Buffer.concat(chunks).toString('utf8');
    } else {
      await response.body?.cancel();
    }
  } catch {
    throw new Error(timeout.aborted ? '模型测试超时。' : '无法读取模型响应，请检查服务地址、协议或网络。');
  }
  if (!response.ok) throw new Error(`模型测试失败（HTTP ${response.status}）。`);

  let parsed;
  try { parsed = JSON.parse(textBody); } catch { throw new Error('接口返回了无法识别的响应数据。'); }

  let ok = false;
  if (api === 'openai-completions') {
    ok = Array.isArray(parsed?.choices) && parsed.choices.some(c => {
      const content = c?.message?.content;
      return (typeof content === 'string' && content.trim().length > 0) || (typeof c?.message?.reasoning_content === 'string' && c.message.reasoning_content.trim().length > 0);
    });
  } else if (api === 'openai-responses') {
    ok = parsed?.status === 'completed' && Array.isArray(parsed.output) && parsed.output.some(
      item => item?.type === 'message' && item.content?.some?.(p => p?.type === 'output_text' && typeof p.text === 'string' && p.text.trim())
    );
  } else if (api === 'anthropic-messages') {
    ok = Array.isArray(parsed?.content) && parsed.content.some(b => b?.type === 'text' && typeof b.text === 'string' && b.text.trim().length > 0);
  } else {
    ok = Array.isArray(parsed?.candidates) && parsed.candidates.some(c => c?.content?.parts?.some?.(p => typeof p?.text === 'string' && p.text.trim().length > 0));
  }
  if (!ok) throw new Error('模型未返回有效的文本回复。');
  return { model: modelId };
}

export async function queryDshProviderBalance({ baseURL, apiKey }, fetcher = fetch) {
  if (!baseURL || !apiKey) throw new Error('请选择已配置基础地址和 API 密钥的 DSH 供应商。');
  const fakeStore = {
    async resolve() {
      return { kind: 'api', baseUrl: normalizeBaseUrl(baseURL), apiKey };
    },
  };
  return providerBalance(fakeStore, 'dsh', fetcher);
}
