import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {costCompletenessReason} from '../public/ui/stats-view.js';
test('complete priced components with uncertain observation coverage are not called missing prices',()=>{const c={complete:false,pricingComplete:true,components:[{kind:'output',tokens:9955,usd:.09955,pricePerMillion:10}]};assert.match(costCompletenessReason(c),/观察记录/);assert.doesNotMatch(costCompletenessReason(c),/缺失/);});
test('missing cost explanation names actual missing dimension',()=>{assert.equal(costCompletenessReason({components:[{kind:'cacheRead',tokens:100,usd:null,pricePerMillion:null},{kind:'input',tokens:null,usd:null,pricePerMillion:2}]}),'缓存读取单价缺失、未缓存输入计数缺失');});
test('statistics uses shared loading feedback and retains a previous snapshot',async()=>{
 const js=await readFile(new URL('../public/ui/stats-view.js',import.meta.url),'utf8');
 const css=await readFile(new URL('../public/ui/loading.css',import.meta.url),'utf8');
 assert.match(js,/stats-loading-placeholder/);assert.match(js,/!value\|\|!!data/);assert.match(js,/先显示已有数据/);
 assert.match(css,/\.stats-loading > \.page-status::before/);assert.match(css,/animation:var\(--loading-motion\)/);
});

import {createDocument} from './mini-dom.mjs';import {mountStatistics} from '../public/ui/stats-view.js';import {StatisticsService} from '../src/statistics.mjs';import {PricingService} from '../src/pricing.mjs';
test('actual loading lifecycle exposes initial skeleton and clears on settle/deactivate',async()=>{const d=createDocument(),host=d.createElement('div');let release;const stats=new StatisticsService({pricing:new PricingService()});const view=mountStatistics(host,{api:route=>route==='/api/statistics/query'?new Promise(r=>release=r):Promise.reject(Error('no network'))});view.activate();assert.equal(host.getAttribute('aria-busy'),'true');assert.equal(host.querySelector('.stats-loading-placeholder').classList.contains('hidden'),false);release(stats.query({}));await new Promise(r=>setTimeout(r,0));assert.equal(host.querySelector('.stats-loading-placeholder').classList.contains('hidden'),true);view.deactivate();assert.equal(host.classList.contains('stats-loading'),false);});
