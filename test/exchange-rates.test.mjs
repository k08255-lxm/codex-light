import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {ExchangeRates} from '../src/exchange-rates.mjs';
import {createCostCurrency} from '../public/ui/cost-currency.js';

const rows=['CNY','EUR','GBP','HKD','JPY'].map((quote,i)=>({quote,base:'USD',date:'2026-12-04',rate:i===0?7:2+i}));
test('public rates coalesce, persist across restart, and retain their original date offline',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'codecang-fx-'));t.after(()=>rm(root,{recursive:true,force:true}));
 let now=1e9,reads=0;
 const service=new ExchangeRates({root,now:()=>now,fetchImpl:async(url,opts)=>{
  reads++;assert.equal(url,'https://api.frankfurter.dev/v2/rates?base=USD&quotes=CNY,EUR,GBP,HKD,JPY&providers=ECB');
  assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');assert.deepEqual(opts.headers,{Accept:'application/json'});
  return Response.json(rows);
 }});
 const [first,second]=await Promise.all([service.read(),service.read()]);assert.equal(reads,1);assert.deepEqual(first,second);
 let attempts=0;
 const offline=new ExchangeRates({root,now:()=>now,fetchImpl:async()=>{attempts++;return Response.json([{quote:'CNY',rate:-9}]);}});
 await offline.load();assert.deepEqual(await offline.read(),first);assert.equal(attempts,0);
 now+=24*3600_000;const cached=await offline.read();assert.equal(attempts,1);assert.equal(cached.stale,true);
 assert.deepEqual(cached.rates.CNY,{date:'2026-12-04',rate:7});await offline.read();assert.equal(attempts,1);
});

test('USD stays offline, delayed rates update all views and unavailable rates identify the original currency',async()=>{
 let reads=0;const wait=Promise.withResolvers();
 const money=createCostCurrency(()=>{reads++;return wait.promise;});
 const updates=[];money.watch(()=>updates.push([money.selected,money.format(2)]));
 money.ensure();assert.equal(reads,0);assert.equal(money.format(null),'—');
 money.select('CNY');assert.equal(money.format(2),'USD $2.00');
 money.select('EUR');wait.resolve({rates:{EUR:{date:'2026-12-04',rate:.9},CNY:{date:'2026-12-04',rate:7}},stale:true});
 await money.ensure();assert.equal(reads,1);assert.equal(money.format(2),'€1.80');assert.match(money.note,/已缓存.*欧洲央行.*2026-12-04/);
 money.select('CNY');assert.deepEqual(updates.at(-1),['CNY','CN¥14.00']);
 money.select('USD');assert.equal(money.format(2),'$2.00');assert.equal(money.note,'');
 const unavailable=createCostCurrency(()=>Promise.reject(new Error('offline')));
 unavailable.select('JPY');await unavailable.ensure();assert.equal(unavailable.format(2),'USD $2.00');assert.equal(unavailable.unit,'USD');assert.match(unavailable.note,/汇率暂不可用/);
});
