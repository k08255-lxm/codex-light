import {readFileSync, createWriteStream} from 'node:fs';
import {join} from 'node:path';
import {privateDirectory, providerEnvironment} from './platform.mjs';

const config = process.argv[process.argv.indexOf('--config') + 1];
try {
  const record = JSON.parse(readFileSync(config, 'utf8'));
  Object.assign(process.env, record.env, {DSH_CLI: record.dsh, DSH_SUBAGENT_STATE: record.state});
  privateDirectory(record.state);
  const log = createWriteStream(join(record.state, 'daemon.log'), {flags: 'a', mode: 0o600});
  process.stderr.write = log.write.bind(log);
  // An imported desktop bridge can reuse credentials from its original
  // private config directory without copying them into a migration record.
  if(record.owner==='codex-light'&&record.env?.CODECANG_LEGACY_PROVIDER_DIR)
    Object.assign(process.env,providerEnvironment(record.env.CODECANG_LEGACY_PROVIDER_DIR));
  Object.assign(process.env, providerEnvironment(join(config, '..')));
  await (await import('./server.mjs')).main();
} catch (error) {console.error(error); process.exitCode = 1;}
