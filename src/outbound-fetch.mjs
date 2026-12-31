// Zero-dependency outbound HTTP/HTTPS fetch with env + Windows system proxy support,
// fresh connections (no stale pooled sockets), bounded transient retry, and clear errors.
import { execFile } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import tls from 'node:tls';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'ECONNABORTED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'OUTBOUND_PROXY_TIMEOUT',
  'OUTBOUND_CONNECT_TIMEOUT',
]);
const NON_RETRYABLE_TLS_PREFIXES = ['CERT_', 'UNABLE_TO_VERIFY_', 'DEPTH_ZERO_', 'SELF_SIGNED_', 'ERR_TLS_'];
const WIN_PROXY_CACHE_MS = 5000;
const DEFAULT_ATTEMPT_TIMEOUT_MS = 6000;

let winProxyCache = { checkedAt: 0, value: null, pending: null };

function isAbortError(error) {
  return !!error && (error.name === 'AbortError' || error.name === 'TimeoutError' || error.code === 'ABORT_ERR');
}

function rootErrorCode(error) {
  let current = error;
  for (let depth = 0; depth < 6 && current; depth++) {
    if (typeof current.code === 'string' && current.code) return current.code;
    current = current.cause;
  }
  return '';
}

function isTlsVerificationError(code) {
  return !!code && NON_RETRYABLE_TLS_PREFIXES.some(prefix => code.startsWith(prefix));
}

export function isTransientNetworkError(error) {
  if (!error || isAbortError(error)) return false;
  if (typeof error.code === 'string' && (error.code.startsWith('APP_UPDATE_') || error.code.startsWith('DSH_BRIDGE_'))) return false;
  const code = rootErrorCode(error);
  if (isTlsVerificationError(code)) return false;
  if (RETRYABLE_CODES.has(code)) return true;
  if (error instanceof TypeError && /fetch failed/i.test(error.message)) return true;
  return false;
}

export function formatNetworkError(error, { target = '更新服务', viaProxy = false } = {}) {
  if (!error || isAbortError(error)) return error;
  const code = rootErrorCode(error);
  const proxyHint = viaProxy ? '（已使用系统/环境代理）' : '';
  let message;
  if (code === 'OUTBOUND_PROXY_STATUS') {
    message = `通过代理连接${target}失败（HTTP ${error.proxyStatus || '错误'}），请检查系统代理或认证设置`;
  } else if (isTlsVerificationError(code)) {
    message = `与${target}的 TLS 证书校验失败（${code}），请检查系统时间或代理证书设置`;
  } else if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT' || code === 'OUTBOUND_CONNECT_TIMEOUT' || code === 'OUTBOUND_PROXY_TIMEOUT') {
    message = `连接${target}超时${proxyHint}（${code}），请检查网络或代理设置后重试`;
  } else if (code === 'ECONNREFUSED') {
    message = viaProxy
      ? `无法连接代理服务器（ECONNREFUSED），请确认代理软件正在运行`
      : `无法连接${target}（ECONNREFUSED），请检查网络或代理设置后重试`;
  } else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    message = `无法解析${target}域名${proxyHint}（${code}），请检查 DNS 或代理设置后重试`;
  } else if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNABORTED' || code === 'UND_ERR_SOCKET') {
    message = `与${target}的连接意外中断${proxyHint}（${code}），请检查网络或代理设置后重试`;
  } else if (error instanceof TypeError && /fetch failed/i.test(error.message)) {
    message = `连接${target}失败${proxyHint}${code ? `（${code}）` : ''}，请检查网络或代理设置后重试`;
  } else {
    return error;
  }
  return Object.assign(new Error(message, { cause: error }), { code: code || 'OUTBOUND_NETWORK_FAILED' });
}

function normalizeProxyUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed;
  try { parsed = new URL(candidate); } catch { return null; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  return parsed;
}

function isLocalHost(hostname) {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || !host.includes('.');
}

function wildcardToRegex(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

export function shouldBypassNoProxy(targetUrl, noProxy) {
  if (typeof noProxy !== 'string' || !noProxy.trim()) return false;
  const host = targetUrl.hostname.toLowerCase();
  const port = targetUrl.port || (targetUrl.protocol === 'https:' ? '443' : '80');
  for (const entry of noProxy.split(/[,;\s]+/)) {
    const token = entry.trim().toLowerCase();
    if (!token) continue;
    if (token === '*') return true;
    if (token === '<local>') {
      if (isLocalHost(host)) return true;
      continue;
    }
    if (token.includes('*')) {
      if (wildcardToRegex(token).test(host) || wildcardToRegex(token).test(`${host}:${port}`)) return true;
      continue;
    }
    const [ruleHostRaw, rulePort] = token.startsWith('[') ? [token, ''] : token.split(':');
    if (rulePort && rulePort !== port) continue;
    const ruleHost = ruleHostRaw.replace(/^\./, '');
    if (host === ruleHost || host.endsWith('.' + ruleHost)) return true;
  }
  return false;
}

export function parseWindowsProxyServer(proxyServer, protocol = 'https:') {
  if (typeof proxyServer !== 'string') return null;
  const trimmed = proxyServer.trim();
  if (!trimmed) return null;
  const scheme = protocol.replace(/:$/, '').toLowerCase();
  if (!trimmed.includes('=')) {
    return normalizeProxyUrl(trimmed);
  }
  const map = new Map();
  for (const part of trimmed.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key && val) map.set(key, val);
  }
  // Prefer matching scheme, then http (standard HTTP CONNECT tunnel for https).
  // Skip socks-only entries cleanly because Node built-ins do not speak SOCKS.
  const picked = map.get(scheme) || (scheme === 'https' ? map.get('http') : null);
  return picked ? normalizeProxyUrl(picked) : null;
}

function queryWindowsInternetSettings() {
  return new Promise(resolve => {
    execFile(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\CurrentVersion\\Internet Settings'],
      { windowsHide: true, timeout: 1500, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error || !stdout) { resolve(null); return; }
        const enabledMatch = /^\s*ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)\s*$/mi.exec(stdout);
        const enabled = enabledMatch ? Number.parseInt(enabledMatch[1], 16) !== 0 : false;
        if (!enabled) { resolve(null); return; }
        const serverMatch = /^\s*ProxyServer\s+REG_SZ\s+(.+?)\s*$/mi.exec(stdout);
        const overrideMatch = /^\s*ProxyOverride\s+REG_SZ\s+(.+?)\s*$/mi.exec(stdout);
        resolve({
          proxyServer: serverMatch ? serverMatch[1].trim() : '',
          proxyOverride: overrideMatch ? overrideMatch[1].trim() : '',
        });
      },
    );
  });
}

async function getWindowsProxySettings(now = Date.now) {
  if (process.platform !== 'win32') return null;
  const ts = now();
  if (winProxyCache.checkedAt && ts - winProxyCache.checkedAt < WIN_PROXY_CACHE_MS) {
    return winProxyCache.value;
  }
  if (!winProxyCache.pending) {
    winProxyCache.pending = queryWindowsInternetSettings()
      .then(value => {
        winProxyCache = { checkedAt: now(), value, pending: null };
        return value;
      })
      .catch(() => {
        winProxyCache = { checkedAt: now(), value: null, pending: null };
        return null;
      });
  }
  return winProxyCache.pending;
}

export async function resolveProxyForUrl(targetUrl, { env = process.env, windowsSettings } = {}) {
  const url = targetUrl instanceof URL ? targetUrl : new URL(targetUrl);
  const noProxy = env.NO_PROXY || env.no_proxy || '';
  if (shouldBypassNoProxy(url, noProxy)) return null;

  const envProxy = url.protocol === 'https:'
    ? (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy)
    : (env.HTTP_PROXY || env.http_proxy);
  if (envProxy) return normalizeProxyUrl(envProxy);

  const win = windowsSettings !== undefined ? windowsSettings : await getWindowsProxySettings();
  if (!win?.proxyServer) return null;
  if (shouldBypassNoProxy(url, win.proxyOverride || '')) return null;
  return parseWindowsProxyServer(win.proxyServer, url.protocol);
}

function formatHostForAuthority(hostname) {
  return hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
}

function openConnectTunnel(proxyUrl, targetUrl, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' })); return; }
    const targetPort = targetUrl.port || '443';
    const authority = `${formatHostForAuthority(targetUrl.hostname)}:${targetPort}`;
    const headers = { Host: authority };
    if (proxyUrl.username || proxyUrl.password) {
      const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
      headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(creds, 'utf8').toString('base64');
    }
    const transport = proxyUrl.protocol === 'https:' ? https : http;
    const req = transport.request({
      host: proxyUrl.hostname,
      port: Number(proxyUrl.port) || (proxyUrl.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: authority,
      headers,
      agent: false,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 500,
    });
    let settled = false;
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const fail = err => {
      if (settled) return;
      settled = true;
      cleanup();
      req.destroy();
      reject(err);
    };
    const onAbort = () => fail(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    signal?.addEventListener('abort', onAbort, { once: true });

    req.on('connect', (res, socket, head) => {
      if (settled) { socket.destroy(); return; }
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(Object.assign(new Error(`Proxy CONNECT failed (${res.statusCode})`), { code: 'OUTBOUND_PROXY_STATUS', proxyStatus: res.statusCode }));
        return;
      }
      if (head && head.length) socket.unshift(head);
      settled = true;
      cleanup();
      resolve(socket);
    });
    req.on('error', fail);
    req.end();
  });
}

function normalizeHeaders(input) {
  const out = {};
  if (!input) return out;
  if (input instanceof Headers) {
    for (const [k, v] of input.entries()) out[k] = v;
    return out;
  }
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  return out;
}

function nodeHeadersToWebHeaders(rawHeaders) {
  const headers = new Headers();
  if (!Array.isArray(rawHeaders)) return headers;
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    try { headers.append(rawHeaders[i], rawHeaders[i + 1]); } catch { /* ignore malformed upstream header names */ }
  }
  return headers;
}

async function singleRequest(targetUrl, options, proxyUrl) {
  const { method = 'GET', headers: rawHeaders, redirect = 'manual', signal, headersTimeoutMs = 0 } = options;
  if (signal?.aborted) throw signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' });

  // Timeout only governs connecting and receiving response headers, never truncating a large streaming download.
  const headersController = headersTimeoutMs > 0 ? new AbortController() : null;
  const headersTimer = headersController
    ? setTimeout(() => headersController.abort(Object.assign(new Error('Connect timeout'), { code: 'OUTBOUND_CONNECT_TIMEOUT' })), headersTimeoutMs)
    : null;
  headersTimer?.unref?.();
  const clearHeadersTimer = () => { if (headersTimer !== null) clearTimeout(headersTimer); };
  const connectSignal = headersController
    ? (signal ? AbortSignal.any([signal, headersController.signal]) : headersController.signal)
    : signal;

  const headers = normalizeHeaders(rawHeaders);
  let tunnelSocket = null;
  let tlsSocket = null;
  try {
    if (proxyUrl && targetUrl.protocol === 'https:') {
      tunnelSocket = await openConnectTunnel(proxyUrl, targetUrl, connectSignal);
      tlsSocket = tls.connect({
        socket: tunnelSocket,
        servername: net.isIP(targetUrl.hostname) ? undefined : targetUrl.hostname,
        rejectUnauthorized: true,
      });
      await new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => connectSignal?.removeEventListener('abort', onAbort);
        const fail = err => {
          if (settled) return;
          settled = true;
          cleanup();
          tlsSocket.destroy();
          reject(err);
        };
        const onAbort = () => fail(connectSignal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        connectSignal?.addEventListener('abort', onAbort, { once: true });
        tlsSocket.once('secureConnect', () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        });
        tlsSocket.once('error', fail);
      });
    }

    return await new Promise((resolve, reject) => {
      if (connectSignal?.aborted) {
        tlsSocket?.destroy();
        reject(connectSignal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        return;
      }

      const useHttpProxyForward = !!proxyUrl && targetUrl.protocol === 'http:';
      const transport = targetUrl.protocol === 'https:' ? https : (useHttpProxyForward && proxyUrl.protocol === 'https:' ? https : http);
      const reqOptions = useHttpProxyForward
        ? {
            host: proxyUrl.hostname,
            port: Number(proxyUrl.port) || (proxyUrl.protocol === 'https:' ? 443 : 80),
            method,
            path: targetUrl.href,
            headers: {
              Host: targetUrl.host,
              ...headers,
              ...(proxyUrl.username || proxyUrl.password
                ? { 'Proxy-Authorization': 'Basic ' + Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`, 'utf8').toString('base64') }
                : {}),
            },
            agent: false,
            autoSelectFamily: true,
            autoSelectFamilyAttemptTimeout: 500,
          }
        : {
            hostname: targetUrl.hostname,
            port: Number(targetUrl.port) || (targetUrl.protocol === 'https:' ? 443 : 80),
            method,
            path: `${targetUrl.pathname}${targetUrl.search}`,
            headers,
            agent: false,
            autoSelectFamily: true,
            autoSelectFamilyAttemptTimeout: 500,
            ...(tlsSocket ? { createConnection: () => tlsSocket } : {}),
          };

      const req = transport.request(reqOptions);
      let settled = false;
      const cleanup = () => {
        clearHeadersTimer();
        connectSignal?.removeEventListener('abort', onAbort);
      };
      const fail = err => {
        if (settled) return;
        settled = true;
        cleanup();
        req.destroy();
        tlsSocket?.destroy();
        reject(err);
      };
      const onAbort = () => fail(connectSignal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      connectSignal?.addEventListener('abort', onAbort, { once: true });

      req.once('response', res => {
        if (settled) { res.destroy(); return; }
        settled = true;
        cleanup();
        const status = res.statusCode || 500;
        const webHeaders = nodeHeadersToWebHeaders(res.rawHeaders);

        if (REDIRECT_STATUSES.has(status)) {
          res.resume();
          res.destroy();
          if (redirect === 'error') {
            reject(new TypeError('Redirect is not allowed'));
            return;
          }
          resolve(new Response(null, { status, statusText: res.statusMessage || '', headers: webHeaders }));
          return;
        }

        if (NULL_BODY_STATUSES.has(status) || method === 'HEAD') {
          res.resume();
          resolve(new Response(null, { status, statusText: res.statusMessage || '', headers: webHeaders }));
          return;
        }

        // Only callerSignal (not headersTimer) governs the streaming body lifetime.
        const onBodyAbort = () => {
          res.destroy(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          req.destroy();
        };
        if (signal) {
          if (signal.aborted) { onBodyAbort(); return; }
          signal.addEventListener('abort', onBodyAbort, { once: true });
          res.once('close', () => signal.removeEventListener('abort', onBodyAbort));
        }
        const body = Readable.toWeb(res);
        resolve(new Response(body, { status, statusText: res.statusMessage || '', headers: webHeaders }));
      });

      req.once('error', fail);
      req.end();
    });
  } catch (error) {
    clearHeadersTimer();
    throw error;
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' })); return; }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    timer.unref?.();
    const onAbort = () => { clearTimeout(timer); reject(signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' })); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function createOutboundFetch({
  retries = 2,
  retryDelayMs = 300,
  attemptTimeoutMs = DEFAULT_ATTEMPT_TIMEOUT_MS,
  targetLabel = '更新服务',
  env,
  windowsSettings,
} = {}) {
  return async function outboundFetch(input, options = {}) {
    const targetUrl = input instanceof URL ? input : new URL(String(input));
    if (targetUrl.protocol !== 'https:' && targetUrl.protocol !== 'http:') {
      throw new TypeError(`Unsupported protocol: ${targetUrl.protocol}`);
    }
    const method = String(options.method || 'GET').toUpperCase();
    const callerSignal = options.signal;
    const isIdempotent = method === 'GET' || method === 'HEAD';
    const maxAttempts = isIdempotent ? Math.max(1, retries + 1) : 1;

    let lastError;
    let usedProxy = false;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      callerSignal?.throwIfAborted?.();
      const proxyUrl = await resolveProxyForUrl(targetUrl, {
        ...(env ? { env } : {}),
        ...(windowsSettings !== undefined ? { windowsSettings } : {}),
      });
      usedProxy = !!proxyUrl;
      const headersTimeoutMs = attemptTimeoutMs > 0 && attempt + 1 < maxAttempts ? attemptTimeoutMs : 0;
      try {
        return await singleRequest(targetUrl, { ...options, method, signal: callerSignal, headersTimeoutMs }, proxyUrl);
      } catch (error) {
        if (callerSignal?.aborted) throw callerSignal.reason || error;
        const timedOutAttempt = (error?.code === 'OUTBOUND_CONNECT_TIMEOUT' || isAbortError(error)) && !callerSignal?.aborted;
        const normalized = timedOutAttempt
          ? (error?.code === 'OUTBOUND_CONNECT_TIMEOUT' ? error : Object.assign(new Error('Connect timeout', { cause: error }), { code: 'OUTBOUND_CONNECT_TIMEOUT' }))
          : error;
        lastError = normalized;
        if (attempt + 1 < maxAttempts && (timedOutAttempt || isTransientNetworkError(normalized))) {
          await sleep(retryDelayMs * (attempt + 1), callerSignal);
          continue;
        }
        throw formatNetworkError(normalized, { target: targetLabel, viaProxy: usedProxy });
      }
    }
    throw formatNetworkError(lastError, { target: targetLabel, viaProxy: usedProxy });
  };
}

export const outboundFetch = createOutboundFetch();
