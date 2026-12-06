// Explicit headless browser check for the independently mounted provider/model cascade.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';

const {chromium}=createRequire(new URL('../scripts/companion-models/resolve.js',import.meta.url))('playwright-core');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
const options={requestCount:12,models:[{model:'shared',requestCount:9},{model:'alt',requestCount:3}],providers:[
  {provider:'a',label:'甲',requestCount:4,models:[{model:'shared',requestCount:1},{model:'alt',requestCount:3}]},
  {provider:'b',label:'乙',requestCount:8,models:[{model:'shared',requestCount:8}]}
]};
async function fixture(settings){
  const page=await browser.newPage(settings);
  await page.route('http://usage-filter.test/**',async route=>{
    const file=new URL(route.request().url()).pathname;
    if(file==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/ui/usage-filter.css"><header style="padding:40px;display:flex"></header>'});
    const type=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'';
    if(!type)return route.fulfill({status:404});
    await route.fulfill({contentType:type,body:await readFile(new URL('../public'+file,import.meta.url))});
  });
  await page.goto('http://usage-filter.test/');
  await page.evaluate(async options=>{
    const {mountUsageFilter}=await import('/ui/usage-filter.js');
    const boundary=document.querySelector('header');
    window.picks=[];window.filter=mountUsageFilter(document,{boundary,onPick:(provider,model)=>window.picks.push([provider,model])});
    window.filter.update(options,{});boundary.append(window.filter.trigger,window.filter.panel);
  },options);
  return page;
}
const item=(menu,name)=>menu.getByRole('menuitemradio',{name,exact:true});
try{
  const page=await fixture({viewport:{width:900,height:640}});
  const trigger=page.locator('.usage-filter-trigger'),providers=page.getByRole('menu',{name:'供应商'}),models=page.getByRole('menu',{name:'模型'});
  await trigger.click();
  assert.deepEqual(await providers.getByRole('menuitemradio').evaluateAll(nodes=>nodes.map(n=>[n.ariaLabel,n.querySelector('.usage-filter-count').textContent])),[['全部供应商','12'],['乙','8'],['甲','4']]);
  await item(providers,'甲').hover();
  assert.equal(await item(models,'shared').getAttribute('aria-description'),'1 次请求');
  let parent=await providers.boundingBox(),child=await models.boundingBox();
  assert.ok(child.x>=parent.x+parent.width-1&&child.x+child.width<=900);
  await item(providers,'甲').click();
  assert.deepEqual(await page.evaluate(()=>picks),[['a','']]);
  await page.locator('header').evaluate(n=>n.style.justifyContent='flex-end');
  await trigger.click();await item(providers,'全部供应商').hover();
  parent=await providers.boundingBox();child=await models.boundingBox();
  assert.ok(child.x>=0&&child.x+child.width<=parent.x+1);
  assert.equal(await item(models,'shared').getAttribute('aria-description'),'9 次请求');
  await item(models,'shared').click();assert.equal(await trigger.innerText(),'供应商 / shared');
  await trigger.focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowRight');
  assert.ok(await item(models,'shared').evaluate(n=>n===document.activeElement&&n.ariaChecked==='true'));
  await page.evaluate(options=>{
    window.focusedBeforeUpdate=document.activeElement;filter.update(options,{provider:'',model:'shared'});
  },options);
  assert.ok(await page.evaluate(()=>document.activeElement===focusedBeforeUpdate));
  await page.evaluate(options=>{
    options.models[0].requestCount=10;filter.update(options,{provider:'',model:'shared'});
  },options);
  assert.ok(await item(models,'shared').evaluate(n=>n===document.activeElement&&n.getAttribute('aria-description')==='10 次请求'));
  await page.keyboard.press('Escape');assert.ok(await item(providers,'全部供应商').evaluate(n=>n===document.activeElement));assert.ok(!await models.isVisible());
  await page.keyboard.press('End');await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(()=>picks.at(-1)),['a','alt']);
  await page.evaluate(()=>filter.update({requestCount:null,models:[],providers:[]},{provider:'a',model:'alt'}));
  await trigger.click();await item(providers,'a').hover();
  assert.equal(await item(providers,'全部供应商').locator('.usage-filter-count').innerText(),'—');
  assert.equal(await item(models,'alt').locator('.usage-filter-count').innerText(),'—');
  await page.evaluate(()=>filter.update({requestCount:0,models:[],providers:[]},{provider:'a',model:'alt'}));
  assert.equal(await item(models,'alt').getAttribute('aria-description'),'0 次请求');assert.equal(await item(models,'alt').getAttribute('aria-checked'),'true');
  await item(models,'全部模型').click();await trigger.click();await item(providers,'全部供应商').click();assert.deepEqual(await page.evaluate(()=>picks.at(-1)),['','']);
  console.log('PASS desktop counts, left/right placement, provider and global model picks, keyboard return and clearing a missing selection');

  await page.setViewportSize({width:680,height:300});
  const long='源'.repeat(70);
  await page.evaluate(long=>{
    const models=Array.from({length:24},(_,i)=>({model:long+i,requestCount:1}));
    filter.update({requestCount:24,models,providers:[{provider:'long',label:long,requestCount:24,models}]},{});
  },long);
  await trigger.click();await item(providers,long).hover();
  parent=await providers.boundingBox();child=await models.boundingBox();
  assert.ok(parent.width<=320&&child.width<=320&&child.x>=0&&child.x+child.width<=680);
  assert.ok(child.y>=0&&child.y+child.height<=300);assert.ok(await models.evaluate(n=>n.scrollHeight>n.clientHeight&&n.scrollWidth===n.clientWidth));
  console.log('PASS long names and scrollable model list fit a short viewport');

  const phone=await fixture({isMobile:true,hasTouch:true,deviceScaleFactor:3.05,viewport:{width:400,height:871}});
  const mobileTrigger=phone.locator('.usage-filter-trigger'),first=phone.getByRole('menu',{name:'供应商'}),second=phone.getByRole('menu',{name:'模型'});
  await mobileTrigger.tap();await item(first,'乙').tap();assert.ok(!await first.isVisible());
  const box=await second.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=400);assert.deepEqual(await phone.evaluate(()=>picks),[]);
  await second.getByRole('menuitem',{name:'返回供应商'}).tap();assert.ok(await first.isVisible());
  await item(first,'甲').tap();await item(second,'全部模型').tap();assert.deepEqual(await phone.evaluate(()=>picks),[['a','']]);
  await mobileTrigger.tap();await item(first,'乙').tap();await item(second,'shared').tap();assert.deepEqual(await phone.evaluate(()=>picks.at(-1)),['b','shared']);
  console.log('PASS phone drill-down, return and provider/model selection');
}finally{await browser.close();}
