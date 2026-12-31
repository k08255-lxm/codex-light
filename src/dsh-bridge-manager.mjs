import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DSH_BUNDLE_FORMAT, bundleFiles, hashBytes, safeBundlePath, verifyDshBundle } from './dsh-bundle-integrity.mjs';
import { compareVersions } from './update-manifest.mjs';
import { outboundFetch } from './outbound-fetch.mjs';
import { setActiveBridgeRoot } from './dsh-host/yaml.mjs';

export const DSH_BRIDGE_CONTRACT_VERSION = 1;
export const DEFAULT_BRIDGE_REPO = 'k08255-lxm/codecang-dsh-bridge';
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRIDGE_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-light\.(0|[1-9]\d*))?$/;
const APP_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ARCHIVE_PREFIX = 'codex-light-dsh-bridge-';
const ARCHIVE_SUFFIX = '.tar.gz';
const SUMS_ASSET = 'SHA256SUMS.txt';
const RELEASE_META_ASSET = 'dsh-bridge-release.json';
const MAX_ARCHIVE_BYTES = 24 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 48 * 1024 * 1024;
const MAX_TAR_ENTRIES = 2000;

const fail = (message, code = 'DSH_BRIDGE_UPDATE_FAILED', status = 400, outcome = 'notExecuted') =>
  Object.assign(new Error(message), { code, status, outcome });

function resolveRepo(env = process.env) {
  const custom = typeof env?.CODECANG_DSH_BRIDGE_REPO === 'string' ? env.CODECANG_DSH_BRIDGE_REPO.trim() : '';
  if (custom && REPO_PATTERN.test(custom)) return custom;
  return DEFAULT_BRIDGE_REPO;
}

export function isValidBridgeVersion(value) {
  return typeof value === 'string' && BRIDGE_VERSION_PATTERN.test(value);
}

export function compareBridgeVersions(left, right) {
  const a = BRIDGE_VERSION_PATTERN.exec(String(left || ''));
  const b = BRIDGE_VERSION_PATTERN.exec(String(right || ''));
  if (!a || !b) return String(left || '').localeCompare(String(right || ''));
  for (let i = 1; i <= 3; i++) {
    const diff = Number(a[i]) - Number(b[i]);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  // Standard SemVer: a release without a -light.N suffix is newer than the same base with -light.N.
  const aPre = a[4] !== undefined;
  const bPre = b[4] !== undefined;
  if (!aPre && !bPre) return 0;
  if (!aPre && bPre) return 1;
  if (aPre && !bPre) return -1;
  const diff = Number(a[4]) - Number(b[4]);
  return diff === 0 ? 0 : diff < 0 ? -1 : 1;
}

export function bridgeArchiveName(version) {
  if (!isValidBridgeVersion(version)) throw fail('DSH 桥版本号格式无效', 'DSH_BRIDGE_VERSION_INVALID');
  return `${ARCHIVE_PREFIX}${version}${ARCHIVE_SUFFIX}`;
}

function defaultStoreRoot(env = process.env, home = os.homedir(), platform = process.platform) {
  return platform === 'win32'
    ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'CodexLight', 'components', 'dsh-bridge')
    : path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'codex-light', 'components', 'dsh-bridge');
}

function readAppVersion(fallback = '1.0.1') {
  try {
    const pkg = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
    if (APP_VERSION_PATTERN.test(pkg?.version || '')) return pkg.version;
  } catch {}
  return fallback;
}

// ---------- Deterministic Pure-Node POSIX ustar .tar.gz Pack & Safe Extract ----------
function writeOctal(buf, offset, length, value) {
  const str = Math.max(0, Number(value) || 0).toString(8).padStart(length - 1, '0');
  if (str.length > length - 1) throw fail('Tar 字段超出 ustar 限制', 'DSH_BRIDGE_ARCHIVE_INVALID');
  buf.write(str, offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function makeTarHeader(relPath, size, typeFlag = '0', mode = 0o644) {
  const header = Buffer.alloc(512, 0);
  const nameBytes = Buffer.from(relPath, 'utf8');
  let namePart = nameBytes;
  let prefixPart = Buffer.alloc(0);
  if (nameBytes.length > 100) {
    const slash = relPath.lastIndexOf('/');
    if (slash > 0) {
      const p = Buffer.from(relPath.slice(0, slash), 'utf8');
      const n = Buffer.from(relPath.slice(slash + 1), 'utf8');
      if (p.length <= 155 && n.length <= 100) {
        prefixPart = p;
        namePart = n;
      }
    }
  }
  if (namePart.length > 100) return null; // caller emits PAX header
  namePart.copy(header, 0);
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0); // deterministic mtime = 0
  header.fill(0x20, 148, 156); // checksum placeholder spaces
  header.write(typeFlag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (prefixPart.length) prefixPart.copy(header, 345);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  const sumStr = sum.toString(8).padStart(6, '0');
  header.write(sumStr, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function makePaxBlock(relPath) {
  const body = ` path=${relPath}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (true) {
    const rec = `${len}${body}`;
    const actual = Buffer.byteLength(rec);
    if (actual === len) {
      const data = Buffer.from(rec, 'utf8');
      const paxHeader = makeTarHeader(`PaxHeaders/${hashBytes(relPath).slice(0, 16)}`, data.length, 'x', 0o644);
      const pad = (512 - (data.length % 512)) % 512;
      return Buffer.concat([paxHeader, data, Buffer.alloc(pad)]);
    }
    len = actual;
  }
}

export function packTarGz(rootDir) {
  const files = bundleFiles(rootDir);
  const chunks = [];
  for (const rel of Object.keys(files).sort()) {
    const data = fs.readFileSync(path.join(rootDir, rel));
    let header = makeTarHeader(rel, data.length, '0', 0o644);
    if (!header) {
      chunks.push(makePaxBlock(rel));
      header = makeTarHeader(`entry-${hashBytes(rel).slice(0, 24)}`, data.length, '0', 0o644);
    }
    chunks.push(header, data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(chunks), { level: 9, mtime: 0 });
}

function parseOctal(buf, offset, length) {
  const raw = buf.subarray(offset, offset + length).toString('ascii').replace(/\0.*$/, '').trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw fail('Tar 头部八进制字段无效', 'DSH_BRIDGE_ARCHIVE_INVALID');
  return parseInt(raw, 8);
}

function verifyTarChecksum(header) {
  const expected = parseOctal(header, 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += (i >= 148 && i < 156) ? 0x20 : header[i];
  if (sum !== expected) throw fail('Tar 头部校验失败', 'DSH_BRIDGE_ARCHIVE_INVALID');
}

function parsePaxPath(data) {
  const text = data.toString('utf8');
  let pos = 0;
  while (pos < text.length) {
    const space = text.indexOf(' ', pos);
    if (space <= pos) break;
    const recLen = Number(text.slice(pos, space));
    if (!Number.isSafeInteger(recLen) || recLen <= 0) break;
    const record = Buffer.from(text, 'utf8').subarray(pos, pos + recLen).toString('utf8');
    const body = record.slice(space - pos + 1).replace(/\n$/, '');
    const eq = body.indexOf('=');
    if (eq > 0 && body.slice(0, eq) === 'path') return body.slice(eq + 1);
    pos += recLen;
  }
  return null;
}

export function extractTarGzSafely(gzipBytes, destDir) {
  if (!Buffer.isBuffer(gzipBytes) || !gzipBytes.length || gzipBytes.length > MAX_ARCHIVE_BYTES) {
    throw fail('DSH 桥压缩包大小无效或超过 24 MiB 限制', 'DSH_BRIDGE_ARCHIVE_INVALID');
  }
  let tar;
  try {
    tar = zlib.gunzipSync(gzipBytes, { maxOutputLength: MAX_EXTRACTED_BYTES });
  } catch {
    throw fail('无法解压 DSH 桥压缩包（格式损坏或超出大小限制）', 'DSH_BRIDGE_ARCHIVE_INVALID');
  }
  if (tar.length < 512 || tar.length % 512 !== 0) {
    throw fail('DSH 桥压缩包 tar 结构无效', 'DSH_BRIDGE_ARCHIVE_INVALID');
  }
  fs.mkdirSync(destDir, { recursive: true });
  const realDest = fs.realpathSync(destDir);
  const seen = new Set();
  let entries = 0;
  let totalBytes = 0;
  let paxPath = null;

  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (header.every(b => b === 0)) break;
    verifyTarChecksum(header);
    const typeFlag = String.fromCharCode(header[156]);
    const size = parseOctal(header, 124, 12);
    const blocks = Math.ceil(size / 512) * 512;
    if (offset + blocks > tar.length) throw fail('DSH 桥压缩包内容截断', 'DSH_BRIDGE_ARCHIVE_INVALID');
    const payload = tar.subarray(offset, offset + size);
    offset += blocks;

    if (typeFlag === 'x') {
      paxPath = parsePaxPath(payload);
      continue;
    }
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    let rel = paxPath ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    paxPath = null;
    if (rel.startsWith('./')) rel = rel.slice(2);
    rel = rel.replace(/\/+$/, '');
    if (typeFlag === '5') {
      if (!rel) continue;
      if (!safeBundlePath(rel)) throw fail(`DSH 桥压缩包包含不安全目录路径：${rel}`, 'DSH_BRIDGE_ARCHIVE_UNSAFE');
      fs.mkdirSync(path.join(realDest, ...rel.split('/')), { recursive: true });
      continue;
    }
    if (typeFlag !== '0' && typeFlag !== '\0') {
      throw fail(`DSH 桥压缩包禁止包含链接或特殊文件（类型 ${typeFlag}）`, 'DSH_BRIDGE_ARCHIVE_UNSAFE');
    }
    if (++entries > MAX_TAR_ENTRIES) throw fail('DSH 桥压缩包文件数量超过限制', 'DSH_BRIDGE_ARCHIVE_UNSAFE');
    totalBytes += size;
    if (totalBytes > MAX_EXTRACTED_BYTES) throw fail('DSH 桥解压后体积超过限制', 'DSH_BRIDGE_ARCHIVE_UNSAFE');
    if (!safeBundlePath(rel)) throw fail(`DSH 桥压缩包包含不安全文件路径：${rel}`, 'DSH_BRIDGE_ARCHIVE_UNSAFE');
    const folded = rel.toLowerCase();
    if (seen.has(folded)) throw fail(`DSH 桥压缩包包含冲突文件路径：${rel}`, 'DSH_BRIDGE_ARCHIVE_UNSAFE');
    seen.add(folded);

    const outPath = path.join(realDest, ...rel.split('/'));
    const parentDir = path.dirname(outPath);
    fs.mkdirSync(parentDir, { recursive: true });
    if (!fs.realpathSync(parentDir).startsWith(realDest)) {
      throw fail(`DSH 桥压缩包路径越界：${rel}`, 'DSH_BRIDGE_ARCHIVE_UNSAFE');
    }
    fs.writeFileSync(outPath, payload, { flag: 'wx', mode: 0o600 });
  }
  if (!entries) throw fail('DSH 桥压缩包为空', 'DSH_BRIDGE_ARCHIVE_INVALID');
  return { entries, totalBytes };
}

// ---------- Trusted GitHub Release Parsing ----------
function trustedBridgeUrl(value, repo, { api = false } = {}) {
  let url;
  try { url = new URL(value); } catch { throw fail('DSH 桥更新地址无效', 'DSH_BRIDGE_SOURCE_INVALID'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) {
    throw fail('DSH 桥更新仅允许可信 HTTPS 来源', 'DSH_BRIDGE_SOURCE_INVALID');
  }
  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const downloadPrefix = `/${repo}/releases/download/`;
  if (api) {
    if (url.href !== apiUrl) throw fail('DSH 桥更新 API 来源不匹配', 'DSH_BRIDGE_SOURCE_INVALID');
  } else if (
    !(url.hostname === 'github.com' && url.pathname.startsWith(downloadPrefix)) &&
    !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname)
  ) {
    throw fail('DSH 桥更新附件来源不属于 GitHub Release', 'DSH_BRIDGE_SOURCE_INVALID');
  }
  return url;
}

function findUniqueAsset(release, repo, name, maxSize) {
  const matches = Array.isArray(release.assets) ? release.assets.filter(item => item?.name === name) : [];
  if (matches.length !== 1) throw fail(`DSH 桥发布缺少唯一的 ${name}`, 'DSH_BRIDGE_ASSET_MISSING');
  const item = matches[0];
  const url = trustedBridgeUrl(item.browser_download_url, repo);
  const expected = `https://github.com/${repo}/releases/download/${encodeURIComponent(release.tag_name)}/${encodeURIComponent(name)}`;
  if (item.browser_download_url !== expected) throw fail(`DSH 桥附件 ${name} 地址与发布标签不匹配`, 'DSH_BRIDGE_SOURCE_INVALID');
  if (!Number.isSafeInteger(item.size) || item.size < 1 || item.size > maxSize) {
    throw fail(`DSH 桥附件 ${name} 大小无效`, 'DSH_BRIDGE_TOO_LARGE');
  }
  return { name, url: url.href, size: item.size };
}

export function parseBridgeRelease(release, repo = DEFAULT_BRIDGE_REPO) {
  if (!release || typeof release !== 'object' || release.draft === true || release.prerelease === true) {
    throw fail('没有可安装的稳定 DSH 桥发布版本', 'DSH_BRIDGE_RELEASE_INVALID');
  }
  const rawTag = typeof release.tag_name === 'string' ? release.tag_name.trim() : '';
  const version = rawTag.replace(/^(?:dsh-bridge-v|v)/, '');
  if (!isValidBridgeVersion(version)) {
    throw fail(`DSH 桥发布标签版本无效：${rawTag}`, 'DSH_BRIDGE_RELEASE_INVALID');
  }
  const expectedHtml = `https://github.com/${repo}/releases/tag/${encodeURIComponent(rawTag)}`;
  if (release.html_url !== expectedHtml) throw fail('DSH 桥发布页面来源无效', 'DSH_BRIDGE_SOURCE_INVALID');
  const archive = findUniqueAsset(release, repo, bridgeArchiveName(version), MAX_ARCHIVE_BYTES);
  const sums = findUniqueAsset(release, repo, SUMS_ASSET, 128 * 1024);
  const meta = findUniqueAsset(release, repo, RELEASE_META_ASSET, 64 * 1024);
  return {
    version,
    tag: rawTag,
    releaseUrl: release.html_url,
    publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
    notes: typeof release.body === 'string' ? release.body.slice(0, 12000) : '',
    archive,
    sums,
    meta,
  };
}

export function publishedBridgeHash(text, archiveName) {
  const matches = String(text)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(line => /^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line))
    .filter(match => match && match[2] === archiveName);
  if (matches.length !== 1) throw fail(`校验文件缺少唯一的 ${archiveName} SHA256`, 'DSH_BRIDGE_CHECKSUM_INVALID');
  return matches[0][1].toLowerCase();
}

function readBaselineVersionQuick(baselineRoot) {
  try {
    const manifestPath = path.join(baselineRoot, 'manifest.json');
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (raw?.component === 'codex-light-dsh-bridge' && typeof raw.version === 'string') return raw.version;
  } catch {}
  return null;
}

function readBaselineInfo(baselineRoot) {
  try {
    const manifestPath = path.join(baselineRoot, 'manifest.json');
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (Object.hasOwn(raw, 'format')) {
      const verified = verifyDshBundle(baselineRoot);
      return {
        available: true,
        version: verified.version || null,
        dshRuntime: verified.dshRuntime || null,
        contractVersion: verified.bridgeContractVersion ?? 1,
        minAppVersion: verified.minAppVersion ?? null,
        format: verified.format,
      };
    }
    if (raw?.component === 'codex-light-dsh-bridge') {
      return {
        available: true,
        version: raw.version || null,
        dshRuntime: raw.dshRuntime || null,
        contractVersion: raw.bridgeContractVersion ?? 1,
        minAppVersion: raw.minAppVersion ?? null,
        format: 'development',
      };
    }
  } catch {}
  return { available: false, version: null, dshRuntime: null, contractVersion: null, minAppVersion: null, format: null };
}

function checkManifestCompatibility(manifest, appVersion) {
  const contract = manifest.bridgeContractVersion ?? 1;
  if (contract !== DSH_BRIDGE_CONTRACT_VERSION) {
    throw fail(
      `此 DSH 桥契约版本为 v${contract}，当前码舱支持 v${DSH_BRIDGE_CONTRACT_VERSION}，请先更新码舱主程序。`,
      'DSH_BRIDGE_CONTRACT_INCOMPATIBLE',
      409,
    );
  }
  if (manifest.minAppVersion && APP_VERSION_PATTERN.test(appVersion) && compareVersions(appVersion, manifest.minAppVersion) < 0) {
    throw fail(
      `此 DSH 桥要求码舱 v${manifest.minAppVersion} 或更高版本（当前 v${appVersion}）。`,
      'DSH_BRIDGE_APP_TOO_OLD',
      409,
    );
  }
}

async function readBoundedBytes(response, max) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) throw fail('DSH 桥更新响应过大', 'DSH_BRIDGE_TOO_LARGE');
  if (!response.body) throw fail('DSH 桥更新响应为空', 'DSH_BRIDGE_EMPTY');
  const chunks = [];
  let count = 0;
  for await (const chunk of response.body) {
    const buf = Buffer.from(chunk);
    count += buf.length;
    if (count > max) throw fail('DSH 桥更新响应过大', 'DSH_BRIDGE_TOO_LARGE');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function writeAtomicJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, filePath);
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch {}
  }
}

export class DshBridgeManager {
  constructor({
    baselineRoot = fileURLToPath(new URL('../components/dsh-bridge/', import.meta.url)),
    storeRoot,
    appVersion = readAppVersion(),
    repo,
    env = process.env,
    home = os.homedir(),
    platform = process.platform,
    fetchFn = outboundFetch,
    now = Date.now,
    demo = false,
  } = {}) {
    this.baselineRoot = path.resolve(baselineRoot);
    this.storeRoot = path.resolve(storeRoot || defaultStoreRoot(env, home, platform));
    this.versionsDir = path.join(this.storeRoot, 'versions');
    this.pointerFile = path.join(this.storeRoot, 'current.json');
    this.appVersion = APP_VERSION_PATTERN.test(appVersion || '') ? appVersion : '1.0.1';
    this.repo = (typeof repo === 'string' && REPO_PATTERN.test(repo)) ? repo : resolveRepo(env);
    this.fetchFn = fetchFn;
    this.now = now;
    this.demo = demo;
    this.latest = null;
    this.checkedAt = null;
    this.phase = 'idle';
    this.error = null;
    this.busy = false;
    this.resolve();
  }

  get releasesUrl() {
    return `https://github.com/${this.repo}/releases`;
  }

  get releasesApiUrl() {
    return `https://api.github.com/repos/${this.repo}/releases/latest`;
  }

  ownsRoot(candidateRoot) {
    if (typeof candidateRoot !== 'string' || !candidateRoot) return false;
    const resolved = path.resolve(candidateRoot);
    if (resolved === this.baselineRoot) return true;
    const parent = path.dirname(resolved);
    const leaf = path.basename(resolved);
    return parent === this.versionsDir && isValidBridgeVersion(leaf);
  }

  resolve() {
    let fallbackReason = null;
    if (fs.existsSync(this.pointerFile)) {
      try {
        const stat = fs.lstatSync(this.pointerFile);
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 64 * 1024) throw Error('指针文件无效');
        const pointer = JSON.parse(fs.readFileSync(this.pointerFile, 'utf8'));
        if (!isValidBridgeVersion(pointer?.version)) throw Error('独立桥版本号无效');
        const target = path.join(this.versionsDir, pointer.version);
        if (path.dirname(target) !== this.versionsDir || !fs.existsSync(target)) throw Error('独立桥目录缺失');
        const manifest = verifyDshBundle(target);
        if (manifest.version !== pointer.version) throw Error('独立桥清单版本与目录不匹配');
        checkManifestCompatibility(manifest, this.appVersion);
        setActiveBridgeRoot(target);
        return {
          root: target,
          source: 'standalone',
          format: manifest.format,
          version: manifest.version,
          dshRuntime: manifest.dshRuntime || null,
          contractVersion: manifest.bridgeContractVersion ?? 1,
          minAppVersion: manifest.minAppVersion ?? null,
          installedAt: typeof pointer.installedAt === 'string' ? pointer.installedAt : null,
          installOrigin: pointer.source || 'remote',
          baselineRoot: this.baselineRoot,
          baselineVersion: readBaselineVersionQuick(this.baselineRoot),
          fallbackReason: null,
        };
      } catch (err) {
        fallbackReason = err?.message || '独立更新的 DSH 桥校验失败，已自动回退到内置基线。';
      }
    }
    const baseline = readBaselineInfo(this.baselineRoot);
    setActiveBridgeRoot(this.baselineRoot);
    return {
      root: this.baselineRoot,
      source: 'bundled',
      format: baseline.format,
      version: baseline.version,
      dshRuntime: baseline.dshRuntime,
      contractVersion: baseline.contractVersion ?? DSH_BRIDGE_CONTRACT_VERSION,
      minAppVersion: baseline.minAppVersion,
      installedAt: null,
      installOrigin: 'bundled',
      baselineRoot: this.baselineRoot,
      baselineVersion: baseline.version,
      fallbackReason,
    };
  }

  activeRoot() {
    return this.resolve().root;
  }

  installedVersions() {
    if (!fs.existsSync(this.versionsDir)) return [];
    try {
      return fs.readdirSync(this.versionsDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && !e.isSymbolicLink() && isValidBridgeVersion(e.name))
        .map(e => e.name)
        .sort(compareBridgeVersions)
        .reverse();
    } catch {
      return [];
    }
  }

  status() {
    const active = this.resolve();
    const latest = this.latest
      ? {
          version: this.latest.version,
          tag: this.latest.tag,
          releaseUrl: this.latest.releaseUrl,
          publishedAt: this.latest.publishedAt,
          notes: this.latest.notes,
          dshRuntime: this.latest.dshRuntime || null,
          contractVersion: this.latest.contractVersion ?? 1,
          minAppVersion: this.latest.minAppVersion || null,
          downloadBytes: this.latest.archive.size,
          compatible: this.latest.compatible,
          incompatibilityReason: this.latest.incompatibilityReason || null,
          available: Boolean(
            this.latest.compatible &&
            (!active.version || compareBridgeVersions(active.version, this.latest.version) < 0),
          ),
        }
      : null;
    return {
      active: {
        version: active.version,
        source: active.source,
        installOrigin: active.installOrigin,
        dshRuntime: active.dshRuntime,
        contractVersion: active.contractVersion,
        minAppVersion: active.minAppVersion,
        installedAt: active.installedAt,
      },
      baseline: {
        version: active.baselineVersion,
      },
      appVersion: this.appVersion,
      supportedContractVersion: DSH_BRIDGE_CONTRACT_VERSION,
      repo: this.repo,
      releasesUrl: this.releasesUrl,
      canRollback: active.source === 'standalone',
      fallbackReason: active.fallbackReason,
      installedVersions: this.installedVersions(),
      phase: this.phase,
      checkedAt: this.checkedAt,
      latest,
      ...(this.error ? { error: this.error } : {}),
    };
  }

  async _fetch(url, signal, { api = false } = {}) {
    if (typeof this.fetchFn !== 'function') throw fail('当前环境不支持网络请求', 'DSH_BRIDGE_FETCH_UNAVAILABLE', 503);
    let target = trustedBridgeUrl(url, this.repo, { api });
    const headers = {
      Accept: api ? 'application/vnd.github+json' : 'application/octet-stream',
      'User-Agent': `CodeCang/${this.appVersion}`,
    };
    for (let redirects = 0; redirects <= 4; redirects++) {
      signal?.throwIfAborted?.();
      const response = await this.fetchFn(target.href, { redirect: 'manual', signal, headers });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel?.();
        if (api) throw fail('DSH 桥更新 API 不允许重定向', 'DSH_BRIDGE_SOURCE_INVALID');
        const next = new URL(response.headers.get('location') || '', target);
        target = trustedBridgeUrl(next.href, this.repo);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel?.();
        throw fail(
          response.status === 404
            ? `尚未在 ${this.repo} 发现已发布的独立 DSH 桥版本`
            : `检查 DSH 桥更新失败（HTTP ${response.status}）`,
          'DSH_BRIDGE_HTTP_FAILED',
          response.status === 404 ? 404 : 502,
        );
      }
      return response;
    }
    throw fail('DSH 桥更新重定向次数过多', 'DSH_BRIDGE_REDIRECT_LIMIT');
  }

  async check({ automatic = false } = {}) {
    if (this.demo) throw fail('演示模式不检查或安装独立 DSH 桥更新', 'DSH_DEMO_DISABLED', 403);
    if (this.busy) {
      if (automatic) return this.status();
      throw fail('正在处理 DSH 桥更新，请稍后再试', 'DSH_BRIDGE_BUSY', 409);
    }
    if (automatic && ['available', 'upToDate'].includes(this.phase) && this.checkedAt && this.now() - Date.parse(this.checkedAt) < 5 * 60 * 1000) {
      return this.status();
    }
    const previousPhase = this.phase;
    const previousError = this.error;
    this.busy = true;
    this.phase = 'checking';
    this.error = null;
    const signal = AbortSignal.timeout(25000);
    try {
      const apiRes = await this._fetch(this.releasesApiUrl, signal, { api: true });
      const rawRelease = JSON.parse((await readBoundedBytes(apiRes, 256 * 1024)).toString('utf8'));
      const parsed = parseBridgeRelease(rawRelease, this.repo);
      const metaRes = await this._fetch(parsed.meta.url, signal);
      const meta = JSON.parse((await readBoundedBytes(metaRes, 64 * 1024)).toString('utf8'));
      if (meta?.version !== parsed.version || meta?.archive !== parsed.archive.name) {
        throw fail('DSH 桥发布元数据与压缩包不匹配', 'DSH_BRIDGE_META_MISMATCH');
      }
      let compatible = true;
      let incompatibilityReason = null;
      try {
        checkManifestCompatibility(meta, this.appVersion);
      } catch (err) {
        compatible = false;
        incompatibilityReason = err.message;
      }
      this.latest = {
        ...parsed,
        dshRuntime: typeof meta.dshRuntime === 'string' ? meta.dshRuntime : null,
        contractVersion: meta.bridgeContractVersion ?? 1,
        minAppVersion: meta.minAppVersion ?? null,
        compatible,
        incompatibilityReason,
      };
      this.checkedAt = new Date(this.now()).toISOString();
      const active = this.resolve();
      this.phase = (compatible && (!active.version || compareBridgeVersions(active.version, parsed.version) < 0))
        ? 'available'
        : 'upToDate';
      return this.status();
    } catch (err) {
      this.phase = automatic ? previousPhase : 'error';
      this.error = automatic ? previousError : (err?.message || '检查 DSH 桥更新失败');
      throw err;
    } finally {
      this.busy = false;
    }
  }

  _installVerifiedArchive(archiveBytes, { expectedVersion = null, expectedSha256 = null, source = 'local', releaseTag = null } = {}) {
    const actualSha256 = hashBytes(archiveBytes);
    if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
      throw fail('DSH 桥压缩包 SHA-256 校验失败，已中止安装', 'DSH_BRIDGE_CHECKSUM_MISMATCH');
    }
    fs.mkdirSync(this.versionsDir, { recursive: true });
    const stage = path.join(this.storeRoot, `.stage-${randomUUID()}`);
    try {
      extractTarGzSafely(archiveBytes, stage);
      const manifest = verifyDshBundle(stage);
      if (manifest.format !== DSH_BUNDLE_FORMAT || !isValidBridgeVersion(manifest.version)) {
        throw fail('DSH 桥压缩包格式或版本号无效', 'DSH_BRIDGE_ARCHIVE_INVALID');
      }
      if (expectedVersion && manifest.version !== expectedVersion) {
        throw fail(`DSH 桥压缩包内部版本（${manifest.version}）与目标版本（${expectedVersion}）不一致`, 'DSH_BRIDGE_VERSION_MISMATCH');
      }
      checkManifestCompatibility(manifest, this.appVersion);

      const dest = path.join(this.versionsDir, manifest.version);
      if (fs.existsSync(dest)) {
        // Re-install of same version: replace cleanly via backup swap
        const backup = path.join(this.storeRoot, `.old-${manifest.version}-${randomUUID()}`);
        fs.renameSync(dest, backup);
        try {
          fs.renameSync(stage, dest);
        } catch (err) {
          fs.renameSync(backup, dest);
          throw err;
        }
        try { fs.rmSync(backup, { recursive: true, force: true }); } catch {}
      } else {
        fs.renameSync(stage, dest);
      }

      // Final verification at permanent location before moving current.json pointer
      verifyDshBundle(dest);
      writeAtomicJson(this.pointerFile, {
        version: manifest.version,
        source,
        installedAt: new Date(this.now()).toISOString(),
        archiveSha256: actualSha256,
        ...(releaseTag ? { releaseTag } : {}),
      });
      this._pruneOldVersions(manifest.version);
      this.resolve();
      this.phase = 'installed';
      this.error = null;
      return { manifest, status: this.status() };
    } finally {
      if (fs.existsSync(stage)) {
        try { fs.rmSync(stage, { recursive: true, force: true }); } catch {}
      }
    }
  }

  _pruneOldVersions(keepVersion) {
    try {
      const list = this.installedVersions();
      const keep = new Set([keepVersion, ...list.slice(0, 2)]);
      for (const ver of list) {
        if (!keep.has(ver)) {
          fs.rmSync(path.join(this.versionsDir, ver), { recursive: true, force: true });
        }
      }
    } catch {}
  }

  async install({ version } = {}) {
    if (this.demo) throw fail('演示模式不安装独立 DSH 桥更新', 'DSH_DEMO_DISABLED', 403);
    if (!this.latest || (version && this.latest.version !== version)) {
      await this.check();
    }
    const target = this.latest;
    if (!target) throw fail('尚未发现可安装的 DSH 桥发布版本', 'DSH_BRIDGE_RELEASE_INVALID');
    if (version && target.version !== version) {
      throw fail(`最新可用版本已变为 ${target.version}，请重新检查更新`, 'DSH_BRIDGE_VERSION_CHANGED', 409);
    }
    if (!target.compatible) {
      throw fail(target.incompatibilityReason || '该 DSH 桥版本与当前码舱不兼容', 'DSH_BRIDGE_CONTRACT_INCOMPATIBLE', 409);
    }
    if (this.busy) throw fail('正在处理 DSH 桥更新，请稍后再试', 'DSH_BRIDGE_BUSY', 409);
    this.busy = true;
    this.phase = 'installing';
    this.error = null;
    const signal = AbortSignal.timeout(120000);
    try {
      const sumsRes = await this._fetch(target.sums.url, signal);
      const sumsText = (await readBoundedBytes(sumsRes, 128 * 1024)).toString('utf8');
      const expectedSha256 = publishedBridgeHash(sumsText, target.archive.name);
      const archiveRes = await this._fetch(target.archive.url, signal);
      const archiveBytes = await readBoundedBytes(archiveRes, MAX_ARCHIVE_BYTES);
      return this._installVerifiedArchive(archiveBytes, {
        expectedVersion: target.version,
        expectedSha256,
        source: 'remote',
        releaseTag: target.tag,
      }).status;
    } catch (err) {
      this.phase = 'error';
      this.error = err?.message || '安装 DSH 桥更新失败';
      throw err;
    } finally {
      this.busy = false;
    }
  }

  installLocal({ archiveBytes, archiveBase64, archivePath } = {}) {
    if (this.demo) throw fail('演示模式不导入本地 DSH 桥包', 'DSH_DEMO_DISABLED', 403);
    if (this.busy) throw fail('正在处理 DSH 桥更新，请稍后再试', 'DSH_BRIDGE_BUSY', 409);
    this.busy = true;
    this.phase = 'installing';
    this.error = null;
    try {
      let bytes = null;
      if (Buffer.isBuffer(archiveBytes)) {
        bytes = archiveBytes;
      } else if (typeof archiveBase64 === 'string' && archiveBase64.trim()) {
        bytes = Buffer.from(archiveBase64.trim(), 'base64');
      } else if (typeof archivePath === 'string' && archivePath.trim()) {
        const clean = path.resolve(archivePath.trim());
        const stat = fs.lstatSync(clean);
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_ARCHIVE_BYTES) {
          throw fail('本地桥包文件无效或超过 24 MiB', 'DSH_BRIDGE_ARCHIVE_INVALID');
        }
        bytes = fs.readFileSync(clean);
      } else {
        throw fail('请提供有效的 .tar.gz DSH 桥组件包', 'INVALID_INPUT');
      }
      return this._installVerifiedArchive(bytes, { source: 'local' }).status;
    } catch (err) {
      this.phase = 'error';
      this.error = err?.message || '导入本地 DSH 桥包失败';
      throw err;
    } finally {
      this.busy = false;
    }
  }

  rollback() {
    if (this.demo) throw fail('演示模式不支持回退 DSH 桥', 'DSH_DEMO_DISABLED', 403);
    if (this.busy) throw fail('正在处理 DSH 桥更新，请稍后再试', 'DSH_BRIDGE_BUSY', 409);
    this.busy = true;
    try {
      if (fs.existsSync(this.pointerFile)) fs.rmSync(this.pointerFile, { force: true });
      this.resolve();
      this.phase = 'idle';
      this.error = null;
      return this.status();
    } finally {
      this.busy = false;
    }
  }
}
