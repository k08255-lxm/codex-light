import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {currencies} from '../public/preferences.js';
import {noLinks} from './pricing.mjs';

const quotes=Object.keys(currencies).filter(code=>code!=='USD');
const endpoint='https://api.frankfurter.dev/v2/rates?base=USD&quotes='+quotes.join(',')+'&providers=ECB';
const maxBytes=16*1024;
function verified(rows){
  if(!Array.isArray(rows)||rows.length!==quotes.length)throw new Error('汇率数据不完整');
  const rates={};
  for(const r of rows){
    if(r?.base!=='USD'||!quotes.includes(r.quote)||rates[r.quote]||!Number.isFinite(r.rate)||r.rate<=0||
       !/^\d{4}-\d{2}-\d{2}$/.test(r.date)||!Number.isFinite(Date.parse(r.date))||
       new Date(r.date).toISOString().slice(0,10)!==r.date)throw new Error('汇率数据无效');
    rates[r.quote]={date:r.date,rate:r.rate};
  }
  return rates;
}
export class ExchangeRates {
  constructor({root,fetchImpl=globalThis.fetch,now=Date.now}={}){
    this.file=root&&path.join(root,'exchange-rates.json');this.fetch=fetchImpl;this.now=now;
    this.rates={};this.updatedAt=null;this.failedAt=null;
  }
  async load(){
    if(!this.file)return;
    try{
      await noLinks(this.file);
      const handle=await fs.open(this.file,'r');
      try{
        const stat=await handle.stat();
        if(!stat.isFile()||stat.size>maxBytes)throw new Error('汇率缓存无效');
        const bytes=Buffer.alloc(maxBytes+1),{bytesRead}=await handle.read(bytes,0,bytes.length,0);
        if(bytesRead!==stat.size)throw new Error('汇率缓存已变化');
        const data=JSON.parse(bytes.subarray(0,bytesRead));
        if(data.version!==1||!Number.isSafeInteger(data.fetchedAt))throw new Error('汇率缓存无效');
        this.rates=verified(data.rows);this.updatedAt=data.fetchedAt;
      }finally{await handle.close();}
    }catch(error){if(error.code!=='ENOENT')this.warning='汇率缓存无法读取。';}
  }
  async save(rows){
    if(!this.file)return;
    const tmp=this.file+'.'+randomUUID()+'.tmp';
    try{
      await noLinks(this.file);await fs.mkdir(path.dirname(this.file),{recursive:true});
      await fs.writeFile(tmp,JSON.stringify({version:1,fetchedAt:this.updatedAt,rows}),{flag:'wx',mode:0o600});
      await fs.rename(tmp,this.file);this.warning=null;
    }catch{this.warning='汇率缓存保存失败，本次仍可使用。';}
    finally{await fs.rm(tmp,{force:true}).catch(()=>{});}
  }
  async refresh(){
    try{
      const result=await this.fetch(endpoint,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});
      if(!result.ok||!result.body)throw new Error('汇率服务暂不可用');
      let bytes=0;const chunks=[];
      for await(const chunk of result.body){
        if((bytes+=chunk.length)>maxBytes)throw new Error('汇率数据过大');
        chunks.push(chunk);
      }
      const rows=JSON.parse(Buffer.concat(chunks));
      this.rates=verified(rows);this.updatedAt=this.now();this.failedAt=null;
      await this.save(rows);
    }catch{this.failedAt=this.now();}
  }
  async read(){
    const now=this.now(),fresh=this.updatedAt!==null&&now>=this.updatedAt&&now-this.updatedAt<6*3600_000;
    if(!fresh&&(this.failedAt===null||now-this.failedAt>=60_000)){
      this.pending??=this.refresh().finally(()=>{this.pending=null;});
      await this.pending;
    }
    return {base:'USD',rates:this.rates,stale:this.failedAt!==null,warning:this.warning??null};
  }
}
