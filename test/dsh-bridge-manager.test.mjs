import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  DshBridgeManager,
  DSH_BRIDGE_CONTRACT_VERSION,
  bridgeArchiveName,
  compareBridgeVersions,
  extractTarGzSafely,
  packTarGz,
} from '../src/dsh-bridge-manager.mjs';
import { DSH_BUNDLE_FORMAT, bundleFiles, hashBytes, sourceDigest } from '../src/dsh-bundle-integrity.mjs';
import { BundledDshBridge } from '../src/dsh-connection.mjs';
import { createServer } from '../src/server.mjs';
import { createDocument } from './mini-dom.mjs';
import { mountDshConnection } from '../public/ui/dsh-connection-view.js';
import { mountDshBridgeView } from '../public/ui/dsh-bridge-view.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

function makeSyntheticBundle(t, { version = '0.8.0-light.9', contractVersion = 1, minAppVersion = '1.0.1', dshRuntime = '0.3.0-rc.4' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codecang-bridge-pkg-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, content) => {
    const full = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  for (const rel of [
    'src/light-entry.mjs', 'src/service-runner.mjs', 'src/server.mjs', 'src/probe-desktop.cjs',
    'src/dsh-plugin.mjs', 'src/config.mjs', 'src/manager.mjs', 'src/provider-sources.mjs',
    'LICENSE', 'THIRD-PARTY-NOTICES.md', 'assets/DeepSeek-MIT-LICENSE',
    'node_modules/yaml/dist/index.js', 'licenses/yaml-LICENSE',
  ]) {
    write(rel, `synthetic ${version} ${rel}\n`);
  }
  write('package.json', JSON.stringify({ name: 'dsh-subagent-mcp', version, codexLightUpstreamVersion: '0.8.0' }));
  write('node_modules/yaml/package.json', JSON.stringify({ name: 'yaml', version: '2.9.0' }));
  write('package-lock.json', JSON.stringify({ version, packages: { '': { version }, 'node_modules/yaml': { version: '2.9.0' } } }));
  write('build-provenance/tool-package-lock.json', '{}');
  write('licenses/manifest.json', JSON.stringify([{ name: 'yaml', version: '2.9.0', notices: ['licenses/yaml-LICENSE'] }]));
  write('src/provider-sources-adapter.json', JSON.stringify({
    version: 1,
    bridgeVersion: version,
    files: Object.fromEntries(['config.mjs', 'manager.mjs', 'server.mjs', 'provider-sources.mjs'].map(n => [n, hashBytes(fs.readFileSync(path.join(root, 'src', n)))])),
  }));
  const sourceFiles = { 'src/source.mjs': hashBytes(version) };
  const manifest = {
    format: DSH_BUNDLE_FORMAT,
    component: 'codex-light-dsh-bridge',
    version,
    upstreamVersion: '0.8.0',
    bridgeContractVersion: contractVersion,
    minAppVersion,
    dshRuntime,
    entry: 'src/light-entry.mjs',
    licenses: 'licenses/manifest.json',
    dependencyCount: 1,
    lockSha256: hashBytes(fs.readFileSync(path.join(root, 'package-lock.json'))),
    builder: { name: 'esbuild', version: '0.25.12', lockSha256: hashBytes('{}') },
    sourceFiles,
    sourceSha256: sourceDigest(sourceFiles),
    files: bundleFiles(root),
  };
  write('manifest.json', JSON.stringify(manifest, null, 2));
  return { root, manifest };
}

function makeRawTarEntry(name, typeFlag = '0', content = Buffer.alloc(0)) {
  const h = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(h, 0);
  h.write('0000644\0', 100, 8, 'ascii');
  h.write('0000000\0', 108, 8, 'ascii');
  h.write('0000000\0', 116, 8, 'ascii');
  h.write(content.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  h.write('00000000000\0', 136, 12, 'ascii');
  h.fill(0x20, 148, 156);
  h.write(typeFlag, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
  h[154] = 0;
  h[155] = 0x20;
  const pad = (512 - (content.length % 512)) % 512;
  return zlib.gzipSync(Buffer.concat([h, content, Buffer.alloc(pad), Buffer.alloc(1024)]));
}

test('host src/ has zero static imports into components/dsh-bridge/src and bridge bundle.mjs is self-contained', () => {
  const srcDir = path.join(REPO_ROOT, 'src');
  const violations = [];
  for (const file of fs.readdirSync(srcDir).filter(f => f.endsWith('.mjs'))) {
    const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
    if (/components\/dsh-bridge\/src\//.test(content)) violations.push(file);
  }
  assert.deepEqual(violations, [], 'src/ should import host helpers from ./dsh-host/ instead of ../components/dsh-bridge/src/');
  const bundleScript = fs.readFileSync(path.join(REPO_ROOT, 'components', 'dsh-bridge', 'bundle.mjs'), 'utf8');
  assert.doesNotMatch(bundleScript, /\.\.\/\.\.\/src\//, 'components/dsh-bridge/bundle.mjs must have zero parent-repo imports');
});

test('compareBridgeVersions orders SemVer and legacy light revisions accurately', () => {
  assert.equal(compareBridgeVersions('0.8.0-light.9', '0.8.0-light.10'), -1);
  assert.equal(compareBridgeVersions('0.8.0-light.10', '0.8.0-light.9'), 1);
  assert.equal(compareBridgeVersions('0.8.0-light.9', '0.8.0-light.9'), 0);
  assert.equal(compareBridgeVersions('0.8.0-light.9', '0.8.0'), -1);
  assert.equal(compareBridgeVersions('0.8.0-light.9', '1.0.0'), -1);
  assert.equal(compareBridgeVersions('1.0.0', '1.0.1'), -1);
  assert.equal(compareBridgeVersions('1.0.9', '1.0.10'), -1);
  assert.equal(compareBridgeVersions('1.0.1', '1.0.0'), 1);
});

test('extractTarGzSafely rejects symlinks and path traversal while roundtripping valid archives', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codecang-tar-safety-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => extractTarGzSafely(makeRawTarEntry('../evil.txt', '0', Buffer.from('x')), path.join(dir, 'a')), /不安全文件路径/);
  assert.throws(() => extractTarGzSafely(makeRawTarEntry('link', '2'), path.join(dir, 'b')), /禁止包含链接/);
  const { root } = makeSyntheticBundle(t, { version: '0.8.0-light.10' });
  const archive = packTarGz(root);
  const extracted = path.join(dir, 'ok');
  extractTarGzSafely(archive, extracted);
  assert.equal(JSON.parse(fs.readFileSync(path.join(extracted, 'manifest.json'), 'utf8')).version, '0.8.0-light.10');
});

test('DshBridgeManager supports remote check, verified install, BundledDshBridge dynamic root, tamper fallback, and rollback', async t => {
  const baseline = makeSyntheticBundle(t, { version: '0.8.0-light.9', dshRuntime: '0.3.0-rc.4' });
  const nextPkg = makeSyntheticBundle(t, { version: '0.8.0-light.10', dshRuntime: '0.3.0-rc.4 / 0.3.0' });
  const nextArchive = packTarGz(nextPkg.root);
  const nextName = bridgeArchiveName('0.8.0-light.10');
  const nextSha = hashBytes(nextArchive);
  const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codecang-bridge-store-'));
  t.after(() => fs.rmSync(storeRoot, { recursive: true, force: true }));

  const repo = 'k08255-lxm/codecang-dsh-bridge';
  const tag = 'v0.8.0-light.10';
  const dl = name => `https://github.com/${repo}/releases/download/${tag}/${name}`;
  const releaseMeta = {
    component: 'codex-light-dsh-bridge',
    version: '0.8.0-light.10',
    bridgeContractVersion: DSH_BRIDGE_CONTRACT_VERSION,
    minAppVersion: '1.0.1',
    dshRuntime: '0.3.0-rc.4 / 0.3.0',
    archive: nextName,
    sha256: nextSha,
    size: nextArchive.length,
  };
  const releaseJson = {
    tag_name: tag,
    html_url: `https://github.com/${repo}/releases/tag/${tag}`,
    draft: false,
    prerelease: false,
    body: 'Adapt DSH 0.3.0',
    published_at: '2026-12-18T14:00:00Z',
    assets: [
      { name: nextName, browser_download_url: dl(nextName), size: nextArchive.length },
      { name: 'SHA256SUMS.txt', browser_download_url: dl('SHA256SUMS.txt'), size: 120 },
      { name: 'dsh-bridge-release.json', browser_download_url: dl('dsh-bridge-release.json'), size: 400 },
    ],
  };
  const mockResponse = (body, status = 200) => {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: k => (k.toLowerCase() === 'content-length' ? String(bytes.length) : null) },
      body: (async function* () { yield bytes; })(),
    };
  };
  const fetchFn = async url => {
    if (url === `https://api.github.com/repos/${repo}/releases/latest`) return mockResponse(releaseJson);
    if (url === dl('dsh-bridge-release.json')) return mockResponse(releaseMeta);
    if (url === dl('SHA256SUMS.txt')) return mockResponse(`${nextSha}  ${nextName}\n`);
    if (url === dl(nextName)) return mockResponse(nextArchive);
    return mockResponse('not found', 404);
  };

  const manager = new DshBridgeManager({ baselineRoot: baseline.root, storeRoot, appVersion: '1.0.1', repo, fetchFn });
  const bundle = new BundledDshBridge({ bridgeManager: manager, stateRoot: path.join(storeRoot, 'dsh-state') });

  // Initially resolves to bundled baseline
  assert.equal(manager.status().active.version, '0.8.0-light.9');
  assert.equal(manager.status().active.source, 'bundled');
  assert.equal(bundle.root, baseline.root);
  const oldReg = bundle.registration('C:\\Apps\\DeepSeek Harness\\DeepSeek Harness.exe');

  // Check detects new version
  const checked = await manager.check();
  assert.equal(checked.latest.version, '0.8.0-light.10');
  assert.equal(checked.latest.available, true);
  assert.equal(checked.latest.compatible, true);

  // Install downloads, verifies SHA-256 + bundle manifest, and atomically switches active root
  const installed = await manager.install({ version: '0.8.0-light.10' });
  assert.equal(installed.active.version, '0.8.0-light.10');
  assert.equal(installed.active.source, 'standalone');
  assert.equal(installed.canRollback, true);
  assert.equal(bundle.root, path.join(storeRoot, 'versions', '0.8.0-light.10'));
  assert.equal(bundle.bundled().version, '0.8.0-light.10');
  assert.equal(bundle.bundled().source, 'standalone');
  // BundledDshBridge still recognizes previous baseline registration as CodeCang-owned
  assert.equal(bundle.owns(oldReg), true);
  assert.equal(bundle.owns(bundle.registration('C:\\Apps\\DeepSeek Harness\\DeepSeek Harness.exe')), true);

  // Tampering with standalone installed copy triggers fail-closed fallback to baseline
  fs.writeFileSync(path.join(storeRoot, 'versions', '0.8.0-light.10', 'src', 'server.mjs'), 'tampered');
  const afterTamper = manager.status();
  assert.equal(afterTamper.active.source, 'bundled');
  assert.equal(afterTamper.active.version, '0.8.0-light.9');
  assert.ok(afterTamper.fallbackReason);
  assert.equal(bundle.root, baseline.root);

  // Re-install offline via installLocal, then rollback cleanly
  const reLocal = manager.installLocal({ archiveBytes: nextArchive });
  assert.equal(reLocal.active.source, 'standalone');
  assert.equal(reLocal.active.version, '0.8.0-light.10');
  const rolled = manager.rollback();
  assert.equal(rolled.active.source, 'bundled');
  assert.equal(rolled.active.version, '0.8.0-light.9');
  assert.equal(rolled.canRollback, false);
});

test('DshBridgeManager rejects incompatible contract version or higher minAppVersion', t => {
  const baseline = makeSyntheticBundle(t, { version: '0.8.0-light.9' });
  const futureContract = makeSyntheticBundle(t, { version: '0.9.0-light.1', contractVersion: 99 });
  const futureApp = makeSyntheticBundle(t, { version: '0.8.0-light.11', minAppVersion: '9.0.0' });
  const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codecang-bridge-compat-'));
  t.after(() => fs.rmSync(storeRoot, { recursive: true, force: true }));
  const manager = new DshBridgeManager({ baselineRoot: baseline.root, storeRoot, appVersion: '1.0.1' });

  assert.throws(() => manager.installLocal({ archiveBytes: packTarGz(futureContract.root) }), { code: 'DSH_BRIDGE_CONTRACT_INCOMPATIBLE' });
  assert.throws(() => manager.installLocal({ archiveBytes: packTarGz(futureApp.root) }), { code: 'DSH_BRIDGE_APP_TOO_OLD' });
  assert.equal(manager.status().active.version, '0.8.0-light.9');
});

test('HTTP /api/dsh/bridge/* works locally (status + installLocal + rollback) and is blocked on LAN with 403', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codecang-bridge-http-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const baseline = makeSyntheticBundle(t, { version: '0.8.0-light.9' });
  const nextPkg = makeSyntheticBundle(t, { version: '0.8.0-light.10' });
  const manager = new DshBridgeManager({ baselineRoot: baseline.root, storeRoot: path.join(root, 'store'), appVersion: '1.0.1' });
  const factory = handler => {
    const server = http.createServer(handler), listen = server.listen.bind(server);
    server.listen = (options, ...rest) => listen({ ...options, host: '127.0.0.1' }, ...rest);
    return server;
  };
  const app = await createServer({
    demo: true,
    projectsRoot: path.join(root, 'projects'),
    dshBridgeManager: manager,
    lanOptions: { networkInterfaces: () => ({ fixture: [{ address: '192.168.77.19', family: 'IPv4', internal: false }] }), serverFactory: factory },
  });
  await app.started;
  t.after(() => app.close());

  const post = async (action, payload = {}) => {
    const r = await fetch(app.origin + '/api/dsh/bridge/' + action, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + app.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return [r.status, await r.json()];
  };

  const [stCode, st] = await post('status');
  assert.equal(stCode, 200);
  assert.equal(st.active.version, '0.8.0-light.9');
  assert.equal(st.active.source, 'bundled');

  const [insCode, ins] = await post('installLocal', { archiveBase64: packTarGz(nextPkg.root).toString('base64') });
  assert.equal(insCode, 200);
  assert.equal(ins.active.version, '0.8.0-light.10');
  assert.equal(ins.active.source, 'standalone');

  const [rbCode, rb] = await post('rollback');
  assert.equal(rbCode, 200);
  assert.equal(rb.active.source, 'bundled');

  const lan = await app.lan.enable({ address: '192.168.77.19' });
  const lanToken = new URL(lan.url).hash.slice(7);
  for (const action of ['status', 'check', 'install', 'installLocal', 'rollback']) {
    const r = await fetch(`http://127.0.0.1:${lan.port}/api/dsh/bridge/${action}`, {
      method: 'POST',
      headers: { Host: `192.168.77.19:${lan.port}`, Authorization: 'Bearer ' + lanToken },
      body: '{}',
    });
    assert.equal(r.status, 403);
  }
});

test('dsh-bridge-view renders the standalone bridge update card in Settings -> Engines and runs check/install/rollback', async () => {
  const document = createDocument();
  const engineHost = document.createElement('section');
  const dshHost = document.createElement('div');
  document.body.append(engineHost, dshHost);
  const calls = [];
  const baseBridge = {
    active: { version: '1.0.0', source: 'bundled', dshRuntime: '0.2.2 .. 0.3.0-rc.4', contractVersion: 1 },
    baseline: { version: '1.0.0' },
    repo: 'k08255-lxm/codecang-dsh-bridge',
    releasesUrl: 'https://github.com/k08255-lxm/codecang-dsh-bridge/releases',
    canRollback: false,
    latest: null,
  };
  const checkedBridge = {
    ...baseBridge,
    latest: { version: '1.0.1', available: true, compatible: true, downloadBytes: 470000, dshRuntime: '0.2.2 / 0.2.3-alpha.1 / 0.3.0-rc.5 / 0.4.0-rc.2 / 0.4.1-alpha.1' },
  };
  const installedBridge = {
    ...baseBridge,
    active: { version: '1.0.1', source: 'standalone', dshRuntime: '0.3.0', contractVersion: 1 },
    canRollback: true,
    registrationSync: { synced: true },
  };
  let currentBridge = baseBridge;
  let changed = 0;
  let jumpedToEngines = 0;
  const api = async (url, body) => {
    calls.push([url, body]);
    if (url === '/api/dsh/bridge/status') return currentBridge;
    if (url === '/api/dsh/bridge/check') { currentBridge = checkedBridge; return checkedBridge; }
    if (url === '/api/dsh/bridge/install') { currentBridge = installedBridge; return installedBridge; }
    if (url === '/api/dsh/bridge/rollback') { currentBridge = baseBridge; return { ...baseBridge, registrationSync: { synced: true } }; }
    if (url === '/api/dsh/connection/status') return { bundled: { available: true, version: currentBridge.active.version, dependenciesReady: true }, dsh: { installed: true, executablePath: 'C:/DSH.exe' }, registration: { state: 'none', serverName: 'dsh_subagent' }, runtime: { state: null }, canConnect: true, bridge: currentBridge };
    if (url === '/api/dsh/connection/permissionStatus') return { available: true, permission: 'workspace-write', scope: 'bundled-only' };
    if (url === '/api/dsh/connection/reviewerStatus') return { available: true, reviewer: { mode: 'human' } };
    throw new Error('Unexpected API ' + url);
  };

  const bridgeView = mountDshBridgeView(engineHost, { api, onChange: () => { changed++; } });
  await bridgeView.activate();
  assert.equal(engineHost.hidden, false);
  assert.match(engineHost.textContent, /1\.0\.0/);
  assert.match(engineHost.textContent, /k08255-lxm\/codecang-dsh-bridge/);

  const checkBtn = [...engineHost.querySelectorAll('button')].find(b => b.textContent === '检查桥更新');
  checkBtn.click();
  await new Promise(r => setTimeout(r, 10));
  const installBtn = [...engineHost.querySelectorAll('button')].find(b => b.textContent.includes('安装 1.0.1'));
  assert.ok(installBtn, 'shows install button after check finds update');
  assert.match(engineHost.textContent, /适配 DSH 0\.2\.2 – 0\.4\.1-alpha\.1/);
  assert.doesNotMatch(engineHost.textContent, /0\.2\.3-alpha\.1/);
  installBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.ok(calls.some(([u, b]) => u === '/api/dsh/bridge/install' && b?.version === '1.0.1'));
  assert.equal(changed, 1);

  const rollbackBtn = [...engineHost.querySelectorAll('button')].find(b => b.textContent === '回退到内置基线');
  assert.ok(rollbackBtn, 'shows rollback button when standalone bridge is active');
  rollbackBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.ok(calls.some(([u]) => u === '/api/dsh/bridge/rollback'));
  assert.equal(changed, 2);

  const dshView = mountDshConnection(dshHost, { api, onOpenEngineSettings: () => { jumpedToEngines++; } });
  await dshView.activate();
  assert.equal(dshHost.querySelector('.dsh-bridge-updates'), null, 'DSH settings page no longer duplicates the bridge update card');
  const jumpBtn = [...dshHost.querySelectorAll('button')].find(b => b.textContent.includes('引擎'));
  assert.ok(jumpBtn, 'DSH settings page provides a jump link to Settings -> Engines');
  jumpBtn.click();
  assert.equal(jumpedToEngines, 1);

  // Automatic background check push updates the card in place without clicking check.
  bridgeView.update(checkedBridge);
  assert.match(engineHost.textContent, /安装 1\.0\.1/);
  assert.match(engineHost.textContent, /适配 DSH 0\.2\.2 – 0\.4\.1-alpha\.1/);

  // When a newer bridge has been discovered automatically, the DSH connection card surfaces a direct update button.
  currentBridge = checkedBridge;
  dshView.deactivate();
  await dshView.activate();
  const updateJumpBtn = [...dshHost.querySelectorAll('button')].find(b => b.textContent.includes('更新桥'));
  assert.ok(updateJumpBtn, 'DSH settings page surfaces a direct update-bridge CTA when latest is available');
  updateJumpBtn.click();
  assert.equal(jumpedToEngines, 2);
});

test('DshBridgeManager.check({ automatic: true }) deduplicates recent checks and preserves state on transient failures', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codecang-bridge-auto-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const baseline = makeSyntheticBundle(t, { version: '1.0.2', dshRuntime: '0.2.2 – 0.4.0-alpha.1' });
  const nextPkg = makeSyntheticBundle(t, { version: '1.0.3', dshRuntime: '0.2.2 – 0.4.1-alpha.1' });
  const archive = packTarGz(nextPkg.root);
  const sha = hashBytes(archive);
  const metaJson = JSON.stringify({
    component: 'codex-light-dsh-bridge',
    version: '1.0.3',
    bridgeContractVersion: 1,
    minAppVersion: '1.0.1',
    dshRuntime: '0.2.2 – 0.4.1-alpha.1',
    archive: 'codex-light-dsh-bridge-1.0.3.tar.gz',
    sha256: sha,
    size: archive.length,
  });
  let clock = 1_700_000_000_000;
  let apiCalls = 0;
  let failNext = false;
  const fetchFn = async url => {
    if (url.includes('api.github.com')) {
      apiCalls++;
      if (failNext) return { ok: false, status: 503, headers: new Headers(), body: { cancel: async () => {} } };
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        body: (async function* () {
          yield Buffer.from(JSON.stringify({
            tag_name: 'v1.0.3',
            html_url: 'https://github.com/k08255-lxm/codecang-dsh-bridge/releases/tag/v1.0.3',
            assets: [
              { name: 'codex-light-dsh-bridge-1.0.3.tar.gz', size: archive.length, browser_download_url: 'https://github.com/k08255-lxm/codecang-dsh-bridge/releases/download/v1.0.3/codex-light-dsh-bridge-1.0.3.tar.gz' },
              { name: 'SHA256SUMS.txt', size: 100, browser_download_url: 'https://github.com/k08255-lxm/codecang-dsh-bridge/releases/download/v1.0.3/SHA256SUMS.txt' },
              { name: 'dsh-bridge-release.json', size: Buffer.byteLength(metaJson), browser_download_url: 'https://github.com/k08255-lxm/codecang-dsh-bridge/releases/download/v1.0.3/dsh-bridge-release.json' },
            ],
          }));
        })(),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: (async function* () { yield Buffer.from(metaJson); })(),
    };
  };
  const manager = new DshBridgeManager({
    baselineRoot: baseline.root,
    storeRoot: path.join(root, 'store'),
    appVersion: '1.0.5',
    fetchFn,
    now: () => clock,
  });

  const first = await manager.check({ automatic: true });
  assert.equal(apiCalls, 1);
  assert.equal(first.phase, 'available');
  assert.equal(first.latest?.version, '1.0.3');

  clock += 60 * 1000;
  const cached = await manager.check({ automatic: true });
  assert.equal(apiCalls, 1);
  assert.equal(cached.latest?.version, '1.0.3');

  clock += 5 * 60 * 1000;
  failNext = true;
  await assert.rejects(() => manager.check({ automatic: true }), /HTTP 503/);
  assert.equal(apiCalls, 2);
  const afterFail = manager.status();
  assert.equal(afterFail.phase, 'available');
  assert.equal(afterFail.error, undefined);
  assert.equal(afterFail.latest?.version, '1.0.3');
});
