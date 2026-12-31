#!/usr/bin/env node
// Build compact DSH bridge release assets (.tar.gz + SHA256SUMS.txt + dsh-bridge-release.json)
// and optionally export a ready-to-push standalone repository (k08255-lxm/codecang-dsh-bridge).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyDshBundle, hashBytes } from '../src/dsh-bundle-integrity.mjs';
import { bridgeArchiveName, DSH_BRIDGE_CONTRACT_VERSION, packTarGz } from '../src/dsh-bridge-manager.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const BRIDGE_DIR = path.join(REPO_ROOT, 'components', 'dsh-bridge');
const DIST_DIR = path.join(BRIDGE_DIR, 'dist');
const RELEASE_OUT = path.join(REPO_ROOT, 'artifacts', 'dsh-bridge');
const STANDALONE_OUT = path.join(REPO_ROOT, 'artifacts', 'dsh-bridge-repo');

const STANDALONE_PACK_SCRIPT = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = path.join(root, 'dist');
const out = path.join(root, 'release-out');
const hash = b => createHash('sha256').update(b).digest('hex');

function walkFiles(dir, base = dir, acc = []) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, item.name);
    if (item.isSymbolicLink()) throw Error('Refusing symlink: ' + full);
    if (item.isDirectory()) walkFiles(full, base, acc);
    else if (item.isFile()) acc.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return acc;
}
function oct(buf, off, len, val) {
  buf.write(Math.max(0, Number(val) || 0).toString(8).padStart(len - 1, '0'), off, len - 1, 'ascii');
  buf[off + len - 1] = 0;
}
function headerFor(rel, size, type = '0') {
  const h = Buffer.alloc(512, 0);
  const nameBuf = Buffer.from(rel, 'utf8');
  let namePart = nameBuf, prefixPart = Buffer.alloc(0);
  if (nameBuf.length > 100) {
    const slash = rel.lastIndexOf('/');
    if (slash > 0) {
      const p = Buffer.from(rel.slice(0, slash), 'utf8'), n = Buffer.from(rel.slice(slash + 1), 'utf8');
      if (p.length <= 155 && n.length <= 100) { prefixPart = p; namePart = n; }
    }
  }
  if (namePart.length > 100) return null;
  namePart.copy(h, 0);
  oct(h, 100, 8, 0o644); oct(h, 108, 8, 0); oct(h, 116, 8, 0);
  oct(h, 124, 12, size); oct(h, 136, 12, 0);
  h.fill(0x20, 148, 156);
  h.write(type, 156, 1, 'ascii');
  h.write('ustar\\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  if (prefixPart.length) prefixPart.copy(h, 345);
  let sum = 0; for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
  h[154] = 0; h[155] = 0x20;
  return h;
}
function paxFor(rel) {
  const body = ' path=' + rel + '\\n';
  let len = Buffer.byteLength(body) + 1;
  while (Buffer.byteLength(len + body) !== len) len = Buffer.byteLength(len + body);
  const data = Buffer.from(len + body, 'utf8');
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([headerFor('PaxHeaders/' + hash(rel).slice(0, 16), data.length, 'x'), data, Buffer.alloc(pad)]);
}
function pack(dir) {
  const chunks = [];
  for (const rel of walkFiles(dir)) {
    const data = fs.readFileSync(path.join(dir, rel));
    let h = headerFor(rel, data.length);
    if (!h) { chunks.push(paxFor(rel)); h = headerFor('entry-' + hash(rel).slice(0, 24), data.length); }
    chunks.push(h, data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(chunks), { level: 9, mtime: 0 });
}

execFileSync(process.execPath, [path.join(root, 'build.mjs'), '--bundle'], { cwd: root, stdio: 'inherit' });
const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
const archiveName = 'codex-light-dsh-bridge-' + manifest.version + '.tar.gz';
const archiveBytes = pack(dist);
const sha256 = hash(archiveBytes);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, archiveName), archiveBytes);
fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'), sha256 + '  ' + archiveName + '\\n');
fs.writeFileSync(path.join(out, 'dsh-bridge-release.json'), JSON.stringify({
  component: manifest.component,
  version: manifest.version,
  upstreamVersion: manifest.upstreamVersion,
  bridgeContractVersion: manifest.bridgeContractVersion ?? 1,
  minAppVersion: manifest.minAppVersion ?? '1.0.1',
  dshRuntime: manifest.dshRuntime,
  archive: archiveName,
  sha256,
  size: archiveBytes.length,
  sourceSha256: manifest.sourceSha256,
  builtAt: new Date().toISOString(),
}, null, 2) + '\\n');
console.log(JSON.stringify({ out, archiveName, sha256, size: archiveBytes.length, version: manifest.version }, null, 2));
`;

const STANDALONE_WORKFLOW = `name: Release DSH Bridge

on:
  push:
    tags:
      - 'v*'
  workflow_dispatch:

permissions:
  contents: write

jobs:
  build-and-release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '24'
      - name: Restore locked bridge dependencies
        run: |
          npm ci --ignore-scripts --omit=dev --registry=https://registry.npmjs.org --audit=false --fund=false
          npm ci --prefix tools --ignore-scripts --registry=https://registry.npmjs.org --audit=false --fund=false
      - name: Run standalone bridge tests
        run: node --test test/*.test.mjs
      - name: Build compact bundle & release assets
        run: node scripts/package-release.mjs
      - name: Publish GitHub Release
        if: startsWith(github.ref, 'refs/tags/v')
        uses: softprops/action-gh-release@v2
        with:
          files: |
            release-out/codex-light-dsh-bridge-*.tar.gz
            release-out/SHA256SUMS.txt
            release-out/dsh-bridge-release.json
`;

const STANDALONE_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import runtimeVersions from '../src/runtime-versions.cjs';
import { runtimeConfig } from '../src/config.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('supported DSH versions cover 0.2.2 through 0.4.0-rc.2 and 0.4.1-alpha.1 with strict Node floors', () => {
  const v04 = ['0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-alpha.3', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.1-alpha.1'];
  for (const v of ['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', ...v04]) {
    assert.equal(runtimeVersions.supportsNode(v, '24.22.3'), true, v);
    assert.equal(runtimeVersions.supportsNode(v, '26.13.1'), true, v);
    assert.equal(runtimeVersions.supportsNode(v, '24.22.2'), false, v);
    assert.equal(runtimeVersions.hasCordisInSdk(v), true, v);
  }
  assert.equal(runtimeVersions.hasProgressUpdatesInSdk('0.3.0-rc.5'), false);
  assert.equal(runtimeVersions.hasWorkflowInBase('0.3.0-rc.5'), true);
  for (const v of v04) {
    assert.equal(runtimeVersions.hasProgressUpdatesInSdk(v), true, v);
    assert.equal(runtimeVersions.hasWorkflowInBase(v), false, v);
    assert.equal(runtimeVersions.approvalRequiresSystemPromptInject(v), v === '0.4.1-alpha.1', v);
  }
  assert.equal(runtimeVersions.supportsNode('0.2.2-rc.5', '22.15.0'), true);
});

test('standalone CLI runs --version and --help without CodeCang', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const ver = execFileSync(process.execPath, [path.join(root, 'src/cli.mjs'), '--version'], { encoding: 'utf8' }).trim();
  assert.equal(ver, pkg.version);
  const help = execFileSync(process.execPath, [path.join(root, 'src/cli.mjs'), '--help'], { encoding: 'utf8' });
  assert.match(help, /DSH Subagent MCP/);
  assert.match(help, /mcp \[--desktop\]/);
});

test('runtimeConfig composes 0.3.0-rc.5, 0.4.0-rc.2, and 0.4.1-alpha.1 presets without legacy host rows', t => {
  for (const version of ['0.3.0-rc.5', '0.4.0-alpha.1', '0.4.0-rc.2', '0.4.1-alpha.1']) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bridge-standalone-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const pkgRoot = path.join(home, 'node_modules', '@deepseek-ai', 'dsh');
    const cli = path.join(pkgRoot, 'bin', 'dsh.mjs');
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, '');
    fs.writeFileSync(path.join(pkgRoot, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }));
    for (const mod of ['dsh-agent-preset', 'dsh-agent-preset-registry']) {
      const dir = path.join(home, 'node_modules', '@deepseek-ai', mod);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.js'), '');
    }
    const presets = path.join(home, 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets');
    fs.mkdirSync(presets, { recursive: true });
    fs.writeFileSync(path.join(presets, 'standard.patch.yml'), '[]\\n');
    fs.writeFileSync(path.join(presets, 'minimal.patch.yml'), '[]\\n');
    const cfg = runtimeConfig(path.join(home, 'state'), cli);
    const patch = fs.readFileSync(cfg.patch, 'utf8');
    assert.match(patch, /id: tool-cordis\\n  disabled: true/);
    assert.doesNotMatch(patch, /dsh-tool-cordis\\/host/);
    assert.doesNotMatch(patch, /id: workspace\\n|id: preset-standard/);
    if (version.startsWith('0.4.')) {
      assert.match(patch, /id: progress-updates\\n  disabled: true/);
      assert.doesNotMatch(patch, /id: workflow-ptc|id: tool-workflow/);
    } else {
      assert.doesNotMatch(patch, /id: progress-updates/);
    }
    if (version === '0.4.1-alpha.1') {
      assert.match(patch, /id: approval\\n  inject: \\[systemPrompt\\]/);
    } else {
      assert.doesNotMatch(patch, /id: approval\\n  inject: \\[systemPrompt\\]/);
    }
  }
});
`;

const STANDALONE_GITIGNORE = `node_modules/
tools/node_modules/
dist/
release-out/
.bundle-stage-*
`;

export function packageBridgeRelease({ skipBuild = false, exportRepo = true } = {}) {
  if (!skipBuild) {
    execFileSync(process.execPath, [path.join(BRIDGE_DIR, 'build.mjs'), '--bundle'], {
      cwd: BRIDGE_DIR,
      stdio: 'inherit',
    });
  }
  const manifest = verifyDshBundle(DIST_DIR);
  const archiveName = bridgeArchiveName(manifest.version);
  const archiveBytes = packTarGz(DIST_DIR);
  const sha256 = hashBytes(archiveBytes);

  fs.mkdirSync(RELEASE_OUT, { recursive: true });
  for (const existing of fs.readdirSync(RELEASE_OUT)) {
    if (existing.endsWith('.tar.gz') || existing === 'SHA256SUMS.txt' || existing === 'dsh-bridge-release.json') {
      fs.rmSync(path.join(RELEASE_OUT, existing), { force: true });
    }
  }
  const archivePath = path.join(RELEASE_OUT, archiveName);
  fs.writeFileSync(archivePath, archiveBytes);
  fs.writeFileSync(path.join(RELEASE_OUT, 'SHA256SUMS.txt'), `${sha256}  ${archiveName}\n`);
  const releaseMeta = {
    component: manifest.component,
    version: manifest.version,
    upstreamVersion: manifest.upstreamVersion,
    bridgeContractVersion: manifest.bridgeContractVersion ?? DSH_BRIDGE_CONTRACT_VERSION,
    minAppVersion: manifest.minAppVersion ?? '1.0.1',
    dshRuntime: manifest.dshRuntime,
    archive: archiveName,
    sha256,
    size: archiveBytes.length,
    sourceSha256: manifest.sourceSha256,
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(RELEASE_OUT, 'dsh-bridge-release.json'), JSON.stringify(releaseMeta, null, 2) + '\n');

  let exportedRepoDir = null;
  if (exportRepo) {
    fs.rmSync(STANDALONE_OUT, { recursive: true, force: true });
    fs.mkdirSync(STANDALONE_OUT, { recursive: true });
    for (const rel of ['src', 'assets', 'licenses', 'LICENSE', 'README.md', 'THIRD-PARTY-NOTICES.md', 'package.json', 'package-lock.json', 'manifest.json', 'build.mjs', 'bundle.mjs']) {
      fs.cpSync(path.join(BRIDGE_DIR, rel), path.join(STANDALONE_OUT, rel), { recursive: true });
    }
    fs.mkdirSync(path.join(STANDALONE_OUT, 'tools'), { recursive: true });
    for (const rel of ['package.json', 'package-lock.json']) {
      fs.copyFileSync(path.join(BRIDGE_DIR, 'tools', rel), path.join(STANDALONE_OUT, 'tools', rel));
    }
    // Enhance exported package.json with standalone test/pack scripts and publishable metadata
    const pkgPath = path.join(STANDALONE_OUT, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    delete pkg.private;
    pkg.scripts = {
      ...pkg.scripts,
      bundle: 'node build.mjs --bundle',
      'pack:release': 'node scripts/package-release.mjs',
      test: 'node --test test/*.test.mjs',
    };
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    fs.mkdirSync(path.join(STANDALONE_OUT, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(STANDALONE_OUT, 'scripts', 'package-release.mjs'), STANDALONE_PACK_SCRIPT);
    fs.mkdirSync(path.join(STANDALONE_OUT, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(STANDALONE_OUT, '.github', 'workflows', 'release.yml'), STANDALONE_WORKFLOW);
    fs.mkdirSync(path.join(STANDALONE_OUT, 'test'), { recursive: true });
    fs.writeFileSync(path.join(STANDALONE_OUT, 'test', 'smoke.test.mjs'), STANDALONE_TEST);
    fs.writeFileSync(path.join(STANDALONE_OUT, '.gitignore'), STANDALONE_GITIGNORE);
    exportedRepoDir = STANDALONE_OUT;
  }

  return {
    releaseOut: RELEASE_OUT,
    archivePath,
    releaseMeta,
    exportedRepoDir,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const skipBuild = process.argv.includes('--skip-build');
  const exportRepo = !process.argv.includes('--no-repo');
  const result = packageBridgeRelease({ skipBuild, exportRepo });
  console.log(JSON.stringify(result, null, 2));
}
