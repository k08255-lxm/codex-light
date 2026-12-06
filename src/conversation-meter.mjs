import {Worker} from 'node:worker_threads';

// The HTTP process also delivers approvals, streaming deltas and navigation.
// Keep synchronous JSON reconciliation and SQLite queries on a separate loop.
export class ConversationMeter {
  constructor(){this.pending=new Map();this.nextId=0;}
  request(method,params){
    if(!this.worker){
      const worker=new Worker(new URL('./conversation-meter-worker.mjs',import.meta.url),{execArgv:[]});
      this.worker=worker;
      worker.on('message',({id,value,error})=>{
        const pending=this.pending.get(id);
        if(!pending)return;
        this.pending.delete(id);
        if(error)pending.reject(new Error(error));else pending.resolve(value);
      });
      const stopped=()=>{if(this.worker===worker)this.clear();};
      worker.once('error',stopped);worker.once('exit',stopped);
    }
    const id=++this.nextId;
    const pending=Promise.withResolvers();
    this.pending.set(id,pending);
    try{this.worker.postMessage({id,method,params});}
    catch(error){this.pending.delete(id);pending.reject(error);}
    return pending.promise;
  }
  async history({onTimings,...options}){
    const {snapshot,timings}=await this.request('history',options);
    if(timings)onTimings?.(timings);
    return snapshot;
  }
  clear(){
    for(const pending of this.pending.values())pending.reject(new Error('会话统计来源已改变'));
    this.pending.clear();
    const worker=this.worker;this.worker=null;return worker?.terminate();
  }
}
