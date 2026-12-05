import {usd} from './format.js';
import {currencies} from '../preferences.js';
const marks={CNY:'CN¥',EUR:'€',GBP:'£',HKD:'HK$',JPY:'JP¥'};
export function createCostCurrency(readRates){
  const listeners=new Set();
  let selected='USD',rates={},pending=null,checked=0,failed=false,warning='';
  const notify=()=>{for(const fn of listeners)fn();};
  const quote=()=>selected==='USD'?null:rates[selected];
  function ensure(){
    if(selected==='USD'||!readRates||Date.now()-checked<(failed?60_000:3_600_000))return;
    if(pending)return pending;
    pending=Promise.resolve().then(readRates).then(data=>{
      if(!data?.rates||typeof data.rates!=='object')throw new Error('无汇率数据');
      if(Object.keys(data.rates).length)rates=data.rates;
      failed=data.stale===true;warning=data.warning??'';
    }).catch(()=>{failed=true;}).finally(()=>{checked=Date.now();pending=null;notify();});
    return pending;
  }
  return {
    get selected(){return selected;},
    get unit(){return quote()?selected:'USD';},
    get note(){
      if(selected==='USD')return '';
      const q=quote();
      if(!q)return (pending?'正在读取汇率':'汇率暂不可用')+'，当前显示美元原额。';
      return [(failed?'使用已缓存汇率 · ':'')+'欧洲央行（Frankfurter） · '+q.date+' · 1 USD = '+q.rate+' '+selected,warning].filter(Boolean).join(' ');
    },
    format(value){
      if(!Number.isFinite(value))return '—';
      const q=quote();
      if(!q)return (selected==='USD'?'':'USD ')+usd(value);
      return marks[selected]+usd(value*q.rate).slice(1);
    },
    select(value){
      if(!Object.hasOwn(currencies,value)||value===selected)return;
      selected=value;void ensure();notify();
    },
    ensure,
    watch(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
  };
}
