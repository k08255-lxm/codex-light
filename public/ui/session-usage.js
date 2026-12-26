import {showTokens,percent} from './format.js';
import {createCostCurrency} from './cost-currency.js';
import {mountStatPopover} from './stat-popover.js';

function knownSum(a,b) {
  if (a==null) return b??null;
  return a+(b??0);
}
function showCount(node,value,partial,unknown){
  showTokens(node,value,{suffix:' tok',unknown});
  if(value!=null && partial){
    node.textContent='≥ '+node.textContent;
    node.title='已知部分 · '+node.title;
  }
}

export function mountSessionUsage(document,readCost,currency=createCostCurrency()){
  const get=id=>document.getElementById(id);
  const button=get('session-usage'),panel=get('session-usage-details');
  let threadId=null,total=null,cost=null,request=0,pending=false,queued=null,error='',fetched=false;
  const popover=mountStatPopover(button,panel,{onOpen:()=>{currency.ensure();refresh();}});
  currency.watch(()=>{draw();popover.position();});

  function draw(){
    const child=cost?.childUsage,childTotal=child?.total;
    const missingChildren=child && child.count>child.measuredCount;
    const incompleteUsage=missingChildren || child?.tokenPartial===true;
    // Keep counters and price from the same observation while a newer live
    // notification is waiting for its HTTP result.
    const main=cost?cost.mainTotal:total;
    const missingMain=main?.totalTokens==null;
    const count=knownSum(main?.totalTokens,childTotal?.totalTokens);
    const partialCount=!child||missingMain||incompleteUsage||cost?.tokenPartial===true;
    const sources=[main,...(child?.breakdowns??(childTotal?[childTotal]:[]))];
    // Subtraction and the hit rate require paired counters from each source.
    const paired=sources.filter(s=>s?.inputTokens!=null&&s.cachedInputTokens!=null&&s.cachedInputTokens<=s.inputTokens);
    const sum=(rows,key)=>rows.reduce((n,row)=>knownSum(n,row?.[key]),null);
    const pairedInput=sum(paired,'inputTokens'),pairedCache=sum(paired,'cachedInputTokens');
    const partialPair=partialCount||paired.length!==sources.length;
    const hit=pairedInput>0?(partialPair?'已知记录 ':'')+percent(pairedCache/pairedInput,1):null;
    showCount(get('session-token-label'),count,partialCount,'Token 用量');
    get('session-hit-label').textContent=hit?'· 缓存命中 '+hit:'';
    showCount(get('session-token-total'),count,partialCount);
    showCount(get('session-main-tokens'),main?.totalTokens,cost?.tokenPartial);
    get('session-child-label').textContent=child?.count ? '子代理（'+child.count+'）' : '子代理';
    const childTokens=get('session-child-tokens');
    showCount(childTokens,childTotal?.totalTokens,incompleteUsage,child?.count===0&&!incompleteUsage?'暂无记录':'—');
    const coverage=[];
    if (missingChildren) coverage.push(child.missingDsh===child.count-child.measuredCount?'DSH 尚未返回累计用量。':'已取得 '+child.measuredCount+' / '+child.count+' 个子代理的用量。');
    if (child?.measuredPartial || incompleteUsage&&!missingChildren&&!child?.discoveryPartial) coverage.push('部分子代理用量尚未完整记录。');
    if (child?.discoveryReason) coverage.push(child.discoveryReason);
    if (missingMain && childTotal?.totalTokens!=null) coverage.push('主对话用量尚未取得。');
    get('session-child-status').textContent=coverage.join('');
    get('session-cache-hit').textContent=hit??'—';
    showCount(get('session-input'),paired.length?pairedInput-pairedCache:null,partialPair);
    for(const [id,key] of [['session-cached','cachedInputTokens'],['session-output','outputTokens']])
      showCount(get(id),sum(sources,key),partialCount||sources.some(s=>s?.[key]==null));
    const partial=cost&&(cost.partial||missingMain||incompleteUsage||cost.coveredTokens!==count);
    const amount=currency.format(cost?.usd);
    get('session-cost-unit').textContent='预估费用（'+currency.unit+'）';
    get('session-cost').textContent=cost?.usd==null?'—':(partial?'已知部分 ':'')+amount;
    const caption=cost?.usd==null?'费用 —':(partial?'已知部分 ':'≈')+amount;
    const missingTokens=count!=null&&Number.isSafeInteger(cost?.coveredTokens)?count-cost.coveredTokens:0;
    const details=[...new Set([cost?.reason,child?.reason].filter(Boolean))];
    if(missingTokens>0)details.push(missingTokens.toLocaleString('zh-CN')+' 个 token 尚未完整计价。');
    const status=error||(cost?.usd!=null
      ? partial?details.filter(Boolean).join(' ')||'部分请求缺少完整的用量或参考单价。':'按各模型的参考单价估算。'
      : cost?details.filter(Boolean).join(' ')||'暂无可计价的模型用量记录。':'正在读取费用…');
    get('session-cost-label').textContent='· '+caption;
    get('session-cost-label').title='本次对话预估费用（'+currency.unit+'） · '+[status,...coverage,currency.note].filter(Boolean).join(' ');
    get('session-cost-status').textContent=[status,currency.note].filter(Boolean).join(' ');
    button.setAttribute('aria-label',[get('session-token-label').textContent,hit&&'缓存命中 '+hit,'预估费用 '+(cost?.usd==null?'未知':(partial?'已知部分 ':'')+amount),'查看用量明细'].filter(Boolean).join('，'));
  }
  async function refresh(history=true){
    if(!threadId)return;
    if(pending){queued=Boolean(queued||history);return;}
    pending=true;
    const ticket=++request,mainAtRequest=total;error='';draw();
    try{const result=await readCost(threadId,history);if(ticket===request)cost={...result,mainTotal:result.mainTotal??mainAtRequest};}
    catch{if(ticket===request)error=cost?'用量和费用更新失败，仍显示上次读数。':'子代理用量和费用暂时无法读取。';}
    if(ticket===request){pending=false;draw();if(queued!==null){const next=queued;queued=null;void refresh(next);}}
  }
  return {close:popover.close,get open(){return popover.open;},refresh,
    refreshFor(id){if(threadId && id===threadId)void refresh(false);},
    update(id,next,{deferFetch=false}={}){
    const selected=id!==threadId;
    if(selected){request++;pending=false;queued=null;popover.close();cost=null;error='';threadId=id;fetched=false;}
    const changed=total?.totalTokens!==next?.totalTokens;total=next;button.classList.toggle('hidden',!id);draw();
    if(id&&!deferFetch&&(selected||changed||!fetched)){const needHistory=selected||!fetched;fetched=true;void refresh(needHistory);}
  }};
}
