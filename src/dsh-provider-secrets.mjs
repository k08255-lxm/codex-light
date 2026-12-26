import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { privateDirectory } from './dsh-host/platform.mjs';

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,199}$/;
const MAX_SECRET_FILE_BYTES = 512 * 1024;
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export function defaultApiKeyEnv(providerId) {
  const safe = String(providerId || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'PROVIDER';
  return `CODECANG_DSH_${safe}_API_KEY`;
}

export function isValidEnvName(value) {
  return typeof value === 'string' && ENV_NAME_RE.test(value);
}

function secretFile(configDir) {
  if (!configDir || !path.isAbsolute(configDir)) return null;
  return path.join(configDir, 'provider.json');
}

export function readDshSecrets(configDir) {
  const file = secretFile(configDir);
  if (!file || !fs.existsSync(file)) return {};
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SECRET_FILE_BYTES) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!plain(parsed)) return {};
    const out = Object.create(null);
    for (const [k, v] of Object.entries(parsed)) {
      if (isValidEnvName(k) && typeof v === 'string' && v.length <= 4096) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeDshSecret(configDir, envName, value) {
  const file = secretFile(configDir);
  if (!file) throw Object.assign(new Error('无法定位 DSH 私密配置目录'), { code: 'DSH_SECRET_DIR_MISSING', status: 409, outcome: 'notExecuted' });
  if (!isValidEnvName(envName)) throw Object.assign(new Error('环境变量名格式无效'), { code: 'INVALID_INPUT', status: 400, outcome: 'notExecuted' });
  if (value !== null && value !== undefined && (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value))) {
    throw Object.assign(new Error('API 密钥格式无效或包含控制字符'), { code: 'INVALID_INPUT', status: 400, outcome: 'notExecuted' });
  }
  try {
    privateDirectory(configDir);
  } catch {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  }
  const current = readDshSecrets(configDir);
  const next = { ...current };
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed) next[envName] = trimmed;
  else delete next[envName];

  const payload = JSON.stringify(next, null, 2) + '\n';
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, payload, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch {}
  }
  return next;
}

export function resolveDshApiKey(configDir, envName, env = process.env, savedSecrets = null) {
  if (!isValidEnvName(envName)) return { apiKey: '', source: null };
  const saved = savedSecrets ?? readDshSecrets(configDir);
  if (typeof saved[envName] === 'string' && saved[envName].trim()) {
    return { apiKey: saved[envName].trim(), source: 'saved' };
  }
  if (typeof env?.[envName] === 'string' && env[envName].trim()) {
    return { apiKey: env[envName].trim(), source: 'env' };
  }
  return { apiKey: '', source: null };
}
