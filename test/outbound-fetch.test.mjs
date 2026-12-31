import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  createOutboundFetch,
  formatNetworkError,
  isTransientNetworkError,
  parseWindowsProxyServer,
  resolveProxyForUrl,
  shouldBypassNoProxy,
} from '../src/outbound-fetch.mjs';

test('parseWindowsProxyServer handles flat and per-protocol Windows proxy strings', () => {
  assert.equal(parseWindowsProxyServer('127.0.0.1:7890', 'https:')?.href, 'http://127.0.0.1:7890/');
  assert.equal(parseWindowsProxyServer('http=127.0.0.1:7890;https=127.0.0.1:7891', 'https:')?.href, 'http://127.0.0.1:7891/');
  assert.equal(parseWindowsProxyServer('http=127.0.0.1:7890', 'https:')?.href, 'http://127.0.0.1:7890/');
  assert.equal(parseWindowsProxyServer('socks=127.0.0.1:7891', 'https:'), null);
  assert.equal(parseWindowsProxyServer('', 'https:'), null);
});

test('shouldBypassNoProxy honors wildcards, domain suffixes, <local>, and star', () => {
  const github = new URL('https://api.github.com/repos/a/b');
  const local = new URL('http://localhost:3000/');
  const intranet = new URL('http://fileserver/path');
  assert.equal(shouldBypassNoProxy(github, '*'), true);
  assert.equal(shouldBypassNoProxy(github, 'github.com'), true);
  assert.equal(shouldBypassNoProxy(github, '.github.com'), true);
  assert.equal(shouldBypassNoProxy(github, '*.github.com'), true);
  assert.equal(shouldBypassNoProxy(github, 'example.com,localhost'), false);
  assert.equal(shouldBypassNoProxy(local, '<local>'), true);
  assert.equal(shouldBypassNoProxy(intranet, '<local>'), true);
  assert.equal(shouldBypassNoProxy(github, '<local>'), false);
});

test('resolveProxyForUrl prefers env proxy over Windows settings and respects NO_PROXY / ProxyOverride', async () => {
  const url = 'https://api.github.com/repos/k08255-lxm/codex-light/releases/latest';
  const fromEnv = await resolveProxyForUrl(url, {
    env: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
    windowsSettings: { proxyServer: '127.0.0.1:8080', proxyOverride: '' },
  });
  assert.equal(fromEnv?.href, 'http://127.0.0.1:7890/');

  const bypassedEnv = await resolveProxyForUrl(url, {
    env: { HTTPS_PROXY: 'http://127.0.0.1:7890', NO_PROXY: 'github.com' },
    windowsSettings: { proxyServer: '127.0.0.1:8080', proxyOverride: '' },
  });
  assert.equal(bypassedEnv, null);

  const fromWin = await resolveProxyForUrl(url, {
    env: {},
    windowsSettings: { proxyServer: 'http=127.0.0.1:7890;https=127.0.0.1:7897', proxyOverride: '<local>;*.internal' },
  });
  assert.equal(fromWin?.href, 'http://127.0.0.1:7897/');

  const bypassedWin = await resolveProxyForUrl(url, {
    env: {},
    windowsSettings: { proxyServer: '127.0.0.1:7897', proxyOverride: '*.github.com' },
  });
  assert.equal(bypassedWin, null);
});

test('isTransientNetworkError retries transient transport failures but never aborts or TLS cert errors', () => {
  assert.equal(isTransientNetworkError(new TypeError('fetch failed')), true);
  assert.equal(isTransientNetworkError(Object.assign(new Error('reset'), { code: 'ECONNRESET' })), true);
  assert.equal(isTransientNetworkError(Object.assign(new Error('timeout'), { cause: Object.assign(new Error('x'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) })), true);
  assert.equal(isTransientNetworkError(Object.assign(new Error('aborted'), { name: 'AbortError' })), false);
  assert.equal(isTransientNetworkError(Object.assign(new Error('cert'), { code: 'CERT_HAS_EXPIRED' })), false);
  assert.equal(isTransientNetworkError(Object.assign(new Error('source'), { code: 'APP_UPDATE_SOURCE_INVALID' })), false);
});

test('formatNetworkError replaces cryptic fetch failed with actionable Chinese diagnostics', () => {
  const timeout = new TypeError('fetch failed', { cause: Object.assign(new Error('Connect Timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
  assert.match(formatNetworkError(timeout).message, /连接更新服务超时.*UND_ERR_CONNECT_TIMEOUT/);

  const proxyRefused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  assert.match(formatNetworkError(proxyRefused, { viaProxy: true }).message, /无法连接代理服务器.*ECONNREFUSED/);

  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  assert.equal(formatNetworkError(abort), abort);
});

test('outboundFetch retries transient socket reset and succeeds on second attempt, preserving redirect policy', async t => {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    if (req.url === '/flaky' && requests === 1) {
      req.socket.destroy();
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: 'https://example.com/target' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, requests }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = server.address();

  const fetchFn = createOutboundFetch({ retries: 2, retryDelayMs: 20, env: {}, windowsSettings: null });
  const res = await fetchFn(`http://127.0.0.1:${port}/flaky`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { ok: true, requests: 2 });

  const manualRedirect = await fetchFn(`http://127.0.0.1:${port}/redirect`, { redirect: 'manual' });
  assert.equal(manualRedirect.status, 302);
  assert.equal(manualRedirect.headers.get('location'), 'https://example.com/target');

  await assert.rejects(() => fetchFn(`http://127.0.0.1:${port}/redirect`, { redirect: 'error' }), TypeError);
});

test('outboundFetch forwards HTTP requests through configured HTTP proxy', async t => {
  const seen = [];
  const proxy = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers['proxy-authorization'] || '' });
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('via-proxy');
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => proxy.close(resolve)));
  const { port } = proxy.address();

  const fetchFn = createOutboundFetch({
    retries: 0,
    env: {},
    windowsSettings: { proxyServer: `127.0.0.1:${port}`, proxyOverride: '' },
  });
  const res = await fetchFn('http://example.invalid/releases/latest');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'via-proxy');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'http://example.invalid/releases/latest');
});

test('outboundFetch retries when attempt 1 times out waiting for headers and stops immediately on caller abort', async t => {
  let count = 0;
  const server = http.createServer((req, res) => {
    count++;
    if (count === 1) {
      // Stall attempt 1 so headersTimeoutMs fires
      setTimeout(() => { if (!res.destroyed) res.end(); }, 2000).unref();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('recovered');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = server.address();

  const fetchFn = createOutboundFetch({ retries: 1, retryDelayMs: 10, attemptTimeoutMs: 150, env: {}, windowsSettings: null });
  const res = await fetchFn(`http://127.0.0.1:${port}/slow-first`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'recovered');
  assert.equal(count, 2);

  const ac = new AbortController();
  ac.abort(Object.assign(new Error('user aborted'), { name: 'AbortError' }));
  await assert.rejects(() => fetchFn(`http://127.0.0.1:${port}/slow-first`, { signal: ac.signal }), { name: 'AbortError' });
});
