import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const busy=()=>Object.assign(new Error('另一进程正在使用此 DSH 对话，请在原窗口结束任务后再试。'),{code:'DSH_SESSION_BUSY',status:409,outcome:'notExecuted'});
function alive(pid){
  if(!Number.isSafeInteger(pid)||pid<1)return true;
  try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}
}
function save(file,value){
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const temp=file+'.'+randomUUID()+'.tmp';
  try{fs.writeFileSync(temp,JSON.stringify(value),{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
  finally{fs.rmSync(temp,{force:true});}
}
export function page(rows,params){
  const cursor=params.cursor??'0',limit=params.limit??50;
  if(!/^\d{1,12}$/.test(cursor))throw Error('DSH 分页游标无效');
  const start=Number(cursor),end=start+limit;
  return {data:rows.slice(start,end),nextCursor:end<rows.length?String(end):null};
}
export function publicTurn(turn,items=true){
  const {receipts,children,...out}=turn;
  return {...out,items:items?turn.items:[],itemsView:items?'full':'notLoaded'};
}
export class DshMainHistory {
  constructor(root){
    this.root=root;this.threads=new Map();this.invalid=new Set();this.timestamps=new Map();
    this.turnCache=new Map();this.turnMeta=new Map();
    if(!fs.existsSync(root))return;
    for(const id of fs.readdirSync(root).filter(id=>uuid.test(id))){
      const file=path.join(root,id,'thread.json');
      if(!fs.existsSync(file))continue;
      try{
        const t=this.reload(id);
        if(t.activeTurnId){
          let unlock;
          try{unlock=this.lease(id);this.recoverTurn(t);}catch(error){if(error.code!=='DSH_SESSION_BUSY')throw error;}
          finally{unlock?.();}
        }
      }catch{this.threads.delete(id);this.invalid.add(id);}
    }
  }
  reload(id){
    const t=read(path.join(this.root,id,'thread.json'));
    if(t.id!==id||!Array.isArray(t.turnIds)||!t.turnIds.every(id=>uuid.test(id)))throw Error('DSH 对话索引无效');
    this.threads.set(id,t);return t;
  }
  refresh(id,owned){
    if(!id){
      if(fs.existsSync(this.root))for(const key of fs.readdirSync(this.root))if(uuid.test(key))this.refresh(key,owned);
      return;
    }
    if(!uuid.test(id)||owned.has(id))return;
    const file=path.join(this.root,id,'thread.json'),stat=fs.statSync(file,{throwIfNoEntry:false,bigint:true});
    if(!stat||this.timestamps.get(id)===stat.mtimeNs)return;
    try{this.reload(id);this.invalid.delete(id);}
    catch{this.threads.delete(id);this.invalid.add(id);}
    this.timestamps.set(id,stat.mtimeNs);
  }
  lease(id){
    const folder=path.join(this.root,id),lock=path.join(folder,'runtime.lock');
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    const token=randomUUID(),ticket=path.join(folder,token+'.owner');
    fs.writeFileSync(ticket,JSON.stringify({pid:process.pid,token}),{flag:'wx',mode:0o600});
    try{
      try{fs.linkSync(ticket,lock);}
      catch(error){
        if(error.code!=='EEXIST')throw error;
        const owner=read(lock);
        if(alive(owner.pid)||!uuid.test(owner.token))throw busy();
        // A unique recovery marker admits only one remover of this specific stale lease.
        const recovering=path.join(folder,owner.token+'.recovering');
        try{fs.linkSync(ticket,recovering);}catch(error){if(error.code==='EEXIST')throw busy();throw error;}
        try{
          if(read(lock).token!==owner.token)throw busy();
          fs.unlinkSync(lock);fs.linkSync(ticket,lock);
        }finally{fs.unlinkSync(recovering);}
      }
      return ()=>{if(fs.existsSync(lock)&&read(lock).token===token)fs.unlinkSync(lock);};
    }finally{fs.unlinkSync(ticket);}
  }
  recoverTurn(t){
    const latest=t.turnIds.at(-1);
    if(!latest)return;
    const turn=this.turn(t,latest);
    if(turn.status!=='inProgress'){
      if(t.activeTurnId){delete t.activeTurnId;this.saveThread(t);}
      return;
    }
    turn.status='failed';turn.error={message:'上次主引擎连接已结束，无法确认该轮的最终结果。'};
    turn.completedAt=Date.now()/1000;this.saveTurn(t,turn);
    delete t.activeTurnId;this.saveThread(t);
  }
  _summarizeTurn(t,turn){
    const timestamp=new Date(turn.startedAt*1000).toISOString();
    const valid=turn.receipts.filter(r=>r.tokens);
    const totals=valid.length?{...valid[0].tokens}:{};
    for(const r of valid.slice(1))for(const k of Object.keys(totals))totals[k]=totals[k]!=null&&r.tokens[k]!=null?totals[k]+r.tokens[k]:null;
    const statsBase={
      id:JSON.stringify([t.id,turn.id]),kind:'turn',timestamp,startedAt:timestamp,
      completedAt:turn.completedAt?new Date(turn.completedAt*1000).toISOString():null,status:turn.status,
      submissionCount:turn.items.filter(i=>i.type==='userMessage').length,performance:{},tokens:totals,
      tokensComplete:valid.length>0&&valid.length===turn.receipts.length,
      outputTokensComplete:valid.length>0&&valid.length===turn.receipts.length&&totals.outputTokens!=null,
    };
    const statsRequests=valid.map(r=>({
      responseId:r.id,timestamp:r.timestamp,tokens:r.tokens,agentId:t.id,sessionSeq:r.sessionSeq,
      model:r.model??null,provider:r.provider??null,performance:r.performance??{},
    }));
    return {
      itemCount:turn.items.length,
      publicMeta:publicTurn(turn,false),
      statsBase,
      statsRequests,
    };
  }
  _loadTurnEntry(t,id,{needFull=true}={}){
    const key=t.id+':'+id,file=path.join(this.root,t.id,id+'.json');
    const info=fs.statSync(file,{bigint:true});
    const sig=`${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    if(!needFull){
      const cachedMeta=this.turnMeta.get(key);
      if(cachedMeta&&cachedMeta.sig===sig){
        this.turnMeta.delete(key);this.turnMeta.set(key,cachedMeta);
        return {meta:cachedMeta.value};
      }
    }
    const cachedFull=this.turnCache.get(key);
    if(cachedFull&&cachedFull.sig===sig){
      this.turnCache.delete(key);this.turnCache.set(key,cachedFull);
      let meta=this.turnMeta.get(key);
      if(!meta||meta.sig!==sig){
        meta={sig,value:this._summarizeTurn(t,cachedFull.turn)};
        this.turnMeta.set(key,meta);
      }
      return {turn:cachedFull.turn,meta:meta.value};
    }
    const turn=read(file);
    const summary=this._summarizeTurn(t,turn);
    this.turnMeta.delete(key);this.turnMeta.set(key,{sig,value:summary});
    if(this.turnMeta.size>4096)this.turnMeta.delete(this.turnMeta.keys().next().value);
    this.turnCache.delete(key);this.turnCache.set(key,{sig,turn});
    if(this.turnCache.size>256)this.turnCache.delete(this.turnCache.keys().next().value);
    return {turn,meta:summary};
  }
  saveThread(t){save(path.join(this.root,t.id,'thread.json'),t);this.threads.set(t.id,t);}
  turn(t,id){return this._loadTurnEntry(t,id,{needFull:true}).turn;}
  saveTurn(t,turn){
    const key=t.id+':'+turn.id;
    this.turnCache.delete(key);this.turnMeta.delete(key);
    save(path.join(this.root,t.id,turn.id+'.json'),turn);
  }
  describe(t,active,turns=false){
    const {id,cwd,name,preview,createdAt,updatedAt,model,modelProvider}=t;
    return {id,cwd,name,preview,createdAt,updatedAt,model,modelProvider,engine:'dsh',source:'appServer',
      status:active||t.activeTurnId?{type:'active',activeFlags:[]}:{type:'idle'},turns:turns?t.turnIds.map(id=>publicTurn(this.turn(t,id))):[]};
  }
  readPage(t,method,params){
    let ids=params.turnId?t.turnIds.filter(id=>id===params.turnId):[...t.turnIds];
    const desc=params.sortDirection!=='asc';
    if(desc)ids.reverse();
    if(method==='thread/turns/list'){
      const result=page(ids,params);
      const includeItems=params.itemsView!=='notLoaded';
      return {...result,data:result.data.map(id=>includeItems?publicTurn(this.turn(t,id),true):this._loadTurnEntry(t,id,{needFull:false}).meta.publicMeta)};
    }
    const cursor=params.cursor??'0';
    if(!/^\d{1,12}$/.test(cursor))throw Error('DSH 分页游标无效');
    let skip=Number(cursor);const limit=params.limit??50,rows=[];
    for(const turnId of ids){
      const {meta}=this._loadTurnEntry(t,turnId,{needFull:false});
      if(skip>=meta.itemCount){skip-=meta.itemCount;continue;}
      const turn=this.turn(t,turnId),items=desc?[...turn.items].reverse():turn.items;
      for(const item of items.slice(skip)){
        if(rows.length===limit)return {data:rows,nextCursor:String(Number(cursor)+limit)};
        rows.push({turnId,item,startedAtMs:turn.startedAt*1000,completedAtMs:turn.completedAt?turn.completedAt*1000:null});
      }
      skip=0;
    }
    return {data:rows,nextCursor:null};
  }
  statistics(threadId){
    const turns=[],requests=[];
    for(const t of this.threads.values()){
      if(threadId&&threadId!==t.id)continue;
      for(const id of t.turnIds){
        const {meta}=this._loadTurnEntry(t,id,{needFull:false});
        const scope={source:'dsh',engine:'dsh',role:'root',threadId:t.id,turnId:id,model:t.model,provider:t.modelProvider,account:null};
        turns.push({...scope,...meta.statsBase});
        for(const r of meta.statsRequests)requests.push({...scope,...r,model:r.model??t.model,provider:r.provider??t.modelProvider});
      }
    }
    return {turns,requests};
  }
}
