import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const dshReviewSource='dsh-guardian-review';
const registries=new WeakMap();
export function dshReviewThreads(rpc,root) {
  let registry=registries.get(rpc);
  if (!registry) {
    registry=new DshReviewThreads();
    registries.set(rpc,registry);
  }
  if (root && !registry.root) registry.useRoot(path.join(root,'private-guardian-threads'));
  return registry;
}
const hidden=()=>Object.assign(Error('未找到此对话。'),{code:'THREAD_NOT_FOUND',status:404,outcome:'notExecuted'});
class DshReviewThreads {
  constructor(){this.ids=new Set();this.recent=new Set();this.durable=new Set();}
  useRoot(root) {
    this.root=root;
    try {this.durable=new Set(fs.readdirSync(root).filter(name=>/^[a-f0-9]{64}$/.test(name)));}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  hash(id){return createHash('sha256').update(id).digest('hex');}
  remember(thread) {
    if (typeof thread?.id==='string' && (thread.threadSource===dshReviewSource || this.has(thread.parentThreadId))) {
      this.ids.add(thread.id);
      return true;
    }
    return this.has(thread?.id);
  }
  has(id) {
    if (typeof id!=='string' || !id || id.length>256) return false;
    if (this.ids.has(id)||this.recent.has(id)) return true;
    return this.durable.size>0 && this.durable.has(this.hash(id));
  }
  register(thread) {
    this.remember(thread);
    if (!thread.ephemeral && this.root) {
      // Record ownership before injecting private text. A restarted GUI can then
      // refuse direct reads of an interrupted V3 review without reading its transcript.
      fs.mkdirSync(this.root,{recursive:true,mode:0o700});
      const key=this.hash(thread.id);
      fs.writeFileSync(path.join(this.root,key),'',{flag:'wx',mode:0o600});
      this.durable.add(key);
    }
  }
  closed(id,deleted) {
    if (deleted && this.root) {
      const key=this.hash(id);
      fs.rmSync(path.join(this.root,key),{force:true});
      this.durable.delete(key);
    }
    this.ids.delete(id);this.recent.add(id);
    if (this.recent.size>512) this.recent.delete(this.recent.values().next().value);
  }
  guard(...ids) {
    for (const id of ids) {
      if (this.has(id)) throw hidden();
      // Independent GUI instances share durable review ownership. Disk checks
      // belong at the public request boundary, never in streamed token events.
      if (this.root && typeof id==='string' && id.length>0 && id.length<=256) {
        const key=this.hash(id);
        if (fs.existsSync(path.join(this.root,key))) {this.durable.add(key);throw hidden();}
      }
    }
  }
  guardResult(result) {if(this.remember(result?.thread))throw hidden();return result;}
  async page(read,params) {
    let cursor=params.cursor;
    const seen=new Set();
    for (;;) {
      const result=await read({...params,...(cursor?{cursor}:{})});
      if (!Array.isArray(result?.data)) return result;
      const data=result.data.filter(row=>typeof row==='string'?!this.has(row):!this.remember(row));
      if (data.length || data.length===result.data.length || !result.nextCursor) return {...result,data};
      if (cursor===result.nextCursor || seen.has(result.nextCursor)) throw Error('Codex 对话列表游标未前进。');
      cursor=result.nextCursor;seen.add(cursor);
    }
  }
}
