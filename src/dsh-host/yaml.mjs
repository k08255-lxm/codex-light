import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const BASELINE_BRIDGE_PKG = fileURLToPath(new URL('../../components/dsh-bridge/package.json', import.meta.url));
let activeBridgeRoot = null;
const yamlModuleCache = new Map();

export function setActiveBridgeRoot(root) {
  const next = typeof root === 'string' && root ? path.resolve(root) : null;
  if (next !== activeBridgeRoot) {
    activeBridgeRoot = next;
    yamlModuleCache.clear();
  }
}

export function getActiveBridgeRoot() {
  return activeBridgeRoot;
}

export function loadYaml({ bridgeRoot = activeBridgeRoot, home = os.homedir(), cli } = {}) {
  const cacheKey = JSON.stringify([bridgeRoot ? path.resolve(bridgeRoot) : null, home || null, cli || null]);
  if (yamlModuleCache.has(cacheKey)) return yamlModuleCache.get(cacheKey);
  const candidates = [
    ...(bridgeRoot ? [path.join(path.resolve(bridgeRoot), 'package.json')] : []),
    fileURLToPath(import.meta.url),
    BASELINE_BRIDGE_PKG,
    ...(cli ? [cli] : []),
    path.join(home, 'profiles', 'package.json'),
    path.join(home, 'profiles', 'node_modules', 'yaml', 'package.json'),
  ];
  for (const file of candidates) {
    try {
      const req = createRequire(file);
      const mod = file.endsWith(path.join('yaml', 'package.json'))
        ? req(file.replace(/package\.json$/, 'dist/index.js'))
        : req('yaml');
      if (typeof mod?.parseDocument === 'function') {
        if (yamlModuleCache.size >= 16) yamlModuleCache.delete(yamlModuleCache.keys().next().value);
        yamlModuleCache.set(cacheKey, mod);
        return mod;
      }
    } catch {}
  }
  return null;
}
