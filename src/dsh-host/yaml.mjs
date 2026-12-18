import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const BASELINE_BRIDGE_PKG = fileURLToPath(new URL('../../components/dsh-bridge/package.json', import.meta.url));
let activeBridgeRoot = null;

export function setActiveBridgeRoot(root) {
  activeBridgeRoot = typeof root === 'string' && root ? path.resolve(root) : null;
}

export function getActiveBridgeRoot() {
  return activeBridgeRoot;
}

export function loadYaml({ bridgeRoot = activeBridgeRoot, home = os.homedir(), cli } = {}) {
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
      if (typeof mod?.parseDocument === 'function') return mod;
    } catch {}
  }
  return null;
}
