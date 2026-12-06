// This process runs inside the selected Linux login environment. Keys and
// provider snapshots stay there for the entire lifetime of the SDK runtime.
import {pathToFileURL} from 'node:url';
import {runtimeConfig} from './config.mjs';
import {runtimeLaunch} from './runtime-launch.mjs';
import {providerEnvironment} from './platform.mjs';

const base=runtimeConfig();
const config=base.providerSources?.prepare(base)??base;
Object.assign(process.env,providerEnvironment());
const launch=runtimeLaunch(config,{preset:'standard'},process.env);
Object.assign(process.env,launch.env);
process.argv=[process.execPath,...launch.args];
await import(pathToFileURL(config.cli).href);
