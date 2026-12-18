import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {EventEmitter} from 'node:events';
import {providerEnvironment} from './platform.mjs';
import {runtimeLaunch} from './runtime-launch.mjs';

export class Runtime extends EventEmitter {
  constructor(agent, config) {
    super();
    this.pending = new Map();
    this.seq = 0;
    this.stderr = '';
    const launch = config.transportLaunch ?? runtimeLaunch(config, agent, {...process.env, ...providerEnvironment(config.providerConfigDir), ...config.env});
    this.child = spawn(launch.command, launch.args, {
      cwd: launch.cwd??agent.cwd, env: launch.env, stdio: ['pipe','pipe','pipe'], windowsHide: true,
    });
    this.child.stderr.on('data', d => {this.stderr = (this.stderr + d).slice(-8000);});
    createInterface({input:this.child.stdout}).on('line', line => {
      let msg;
      try {msg = JSON.parse(line);} catch {this.emit('diagnostic', 'Invalid SDK JSON: ' + line.slice(0,200)); return;}
      if (msg.id !== undefined && typeof msg.method === 'string') {
        if (!this.emit('request', msg)) this.reply(msg.id, null, {code:-32601,message:'Unsupported SDK host request'});
      } else if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id); clearTimeout(p.timer);
        msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
      } else this.emit('notification', msg.method, msg.params);
    });
    this.child.on('error', e => this.fail(e));
    // close also fires on a failed spawn, where Node never emits exit.
    this.child.on('close', (code, signal) => {
      this.exited = true;
      const error = new Error(`DSH exited (${code ?? signal}): ${this.stderr}`);
      this.fail(error); this.emit('exit', error);
    });
    this.child.stdin.on('error', e => this.fail(e));
    this.exitPromise = new Promise(resolve => this.child.once('close', resolve));
  }
  fail(error) {
    for (const p of this.pending.values()) {clearTimeout(p.timer); p.reject(error);}
    this.pending.clear();
  }
  reply(id,result,error) {
    if(this.exited || this.child.stdin.destroyed)return;
    this.child.stdin.write(JSON.stringify(error?{jsonrpc:'2.0',id,error}:{jsonrpc:'2.0',id,result})+'\n');
  }
  request(method, params, timeout = 30000) {
    if (this.exited) return Promise.reject(new Error('DSH runtime has exited'));
    return new Promise((resolve,reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {this.pending.delete(id); reject(new Error(`${method} timed out: ${this.stderr}`));}, timeout);
      this.pending.set(id,{resolve,reject,timer});
      this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    });
  }
  close() {
    return this.closing??=(this.closeRuntime());
  }
  async closeRuntime() {
    if (this.exited) return;
    try {await this.request('shutdown', undefined, 2000);} finally {
      this.child.stdin.end();
      const timer=setTimeout(()=>this.child.kill('SIGKILL'),2000);
      await this.exitPromise;clearTimeout(timer);
    }
  }
}
