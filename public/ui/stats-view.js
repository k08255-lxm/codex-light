// Usage & performance analytics. Strictly follows STATISTICS-CONTRACT: POST /api/statistics/query|import.
// Light (observed by this app) and Local (imported Codex logs) are separate scopes and never summed.
import { el, compact, integer, percent, usd, seconds, rate, localTime, windowLabel, UNKNOWN } from './format.js';
import {formatBalance} from '../account-quota.js';
import { barChart } from './chart.js';
import {currencies} from '../preferences.js';
import {createCostCurrency} from './cost-currency.js';
import { icon } from '../icons.js';
import {initialRange,mountUsageRange,usageBounds} from './usage-range.js';
import {mountUsageFilter} from './usage-filter.js';
import {mountStatPopover} from './stat-popover.js';

/** Real consumption. `inputTokens` already contains cache read and cache write, so input + output is the whole volume. */
export function realTokens(row) {
  const source = row?.tokens ?? row;
  const input = source?.inputTokens, output = source?.outputTokens;
  return Number.isFinite(input) && Number.isFinite(output) ? input + output : null;
}
/** Fresh input excludes the cache read and cache write that `inputTokens` already contains. */
export function freshInput(row) {
  const source = row?.tokens ?? row;
  const input = source?.inputTokens, cached = source?.cachedInputTokens, written = source?.cacheWriteInputTokens;
  if (!Number.isFinite(input) || !Number.isFinite(cached) || !Number.isFinite(written)) return null;
  const fresh = input - cached - written;
  return fresh >= 0 ? fresh : null;
}
const METRICS = {
  cost: { label: '总成本', value: row => row.estimatedCost?.usd ?? null, format: usd },
  tokens: { label: '实际消耗 Token', value: realTokens, format: compact },
  hitRate: { label: '缓存命中率', value: row => row.cacheHitRate ?? null, format: value => percent(value, 1) },
};
const APPS = [['all', '全部'], ['codex', 'Codex'], ['dsh', 'DSH']];
const TABS = [['logs', '请求日志'], ['turns', '回合性能'], ['providers', '供应商'], ['models', '模型']];
const STATUS = { completed: '完成', failed: '失败', interrupted: '已停止', inProgress: '进行中', unknown: '未知' };

/**
 * Builds a query body from UI state. `to` is exclusive; `from` inclusive (contract).
 * The time window is anchored at `ui.anchor` (fixed per fresh query) because backend cursors
 * are bound to the exact filters: every page of one query must send identical from/to.
 */
export function statisticsQuery(ui, now = ui.anchor ?? Date.now()) {
  const {start,end,bucket}=usageBounds(ui,now);
  const body = { scope: ui.scope === 'local' ? 'local' : 'light', appType: ui.appType || 'all', bucket, limit: 30 };
  if(start!==null)body.from=new Date(start).toISOString();
  // Our query uses an exclusive upper bound. Include the selected instant.
  body.to=new Date(end+1).toISOString();
  if (ui.model) body.model = ui.model;
  if (ui.provider) body.provider = ui.provider;
  if (ui.account) body.account = ui.account;
  if (ui.cursor) body.cursor = ui.cursor;
  return body;
}

/** Short description of how much of the cost is actually priced. */
export function costCoverage(cost) {
  if (!cost?.totalRows || cost.complete) return '';
  const known=cost.pricedRows??0;
  if(!known)return '这些记录缺少用量或匹配的单价；展开明细中的费用可查看原因。';
  return `费用包含 ${integer(known)} / ${integer(cost.totalRows)} 条记录${cost.partialRows?'，其中 '+integer(cost.partialRows)+' 条仅包含部分用量':''}。`;
}

const COST_PARTS={input:'未缓存输入',inputIncludingCacheWrite:'输入（含缓存写入）',cacheRead:'缓存读取',cacheWrite:'缓存写入',output:'输出',reasoning:'推理输出'};
export function costCompletenessReason(cost){const missing=(cost?.components||[]).filter(p=>p.usd==null).map(p=>`${COST_PARTS[p.kind]||p.kind}${p.tokens==null?'计数缺失':p.pricePerMillion==null?'单价缺失':'无法计价'}`);return missing.length?missing.join('、'):(cost?.reason||(cost?.pricingComplete?'计价分项已齐全，但观察记录未确认覆盖整个回合。':'部分计数或参考单价尚未取得，当前仅显示已知分项小计。'));}

export function mountStatistics(host, { api, notice = () => {}, onPickFolder = null, readQuota = null, costCurrency=createCostCurrency(),saveCurrency=value=>costCurrency.select(value) }) {
  const document = host.ownerDocument;
  const ui = { scope: 'light', appType: 'all', range: initialRange(document.defaultView?.localStorage), metric: 'tokens', tab: 'logs', model: '', provider: '', account: '', cursor: null, history: [], sort: null, anchor: null };
  let data = null, dataBucket='day', detailLevel='request', loadedLevel=null, loading = false, generation = 0, active = false, importing = false, discovered = false, localImported = false, importingPrices=false;
  const providerLabels = new Map();
  // The real provider name comes from the account group label; a generic DSH marker never stands in for it.
  const providerLabelOf = route => providerLabels.get(route) || route;
  const providerName = row => (typeof row?.provider === 'string' && row.provider ? providerLabelOf(row.provider) : UNKNOWN);
  const appIcon = (source,size) => {
    const mark = icon(document,source === 'dsh' ? 'engine-dsh' : 'usage-codex',{size});
    if (source === 'dsh') mark.classList.add('stats-dsh-icon');
    return mark;
  };
  const appName = row => (row?.source === 'dsh' ? 'DSH' : 'Codex');
  const firstTokenMs = row => row?.performance?.requestFirstTokenMs ?? row?.performance?.firstVisibleMs;
  const speedTps = row => row?.performance?.requestTokensPerSecond ?? row?.performance?.replyTokensPerSecond;
  function syncOptionCaches() {
    if (!data) return;
    for (const option of data.accountOptions || []) {
      const id = option?.id, label = option?.label;
      if (typeof id !== 'string' || typeof label !== 'string' || !label) continue;
      if (id.startsWith('provider:')) providerLabels.set(id.slice('provider:'.length), label);
      else if (id.startsWith('dsh:')) { const route = id.slice('dsh:'.length); if (route && route !== 'unknown') providerLabels.set(route, label.replace(/^DSH · /, '')); }
    }
  }
  let rangeClock=null;
  let liveRefresh=null;
  let quotaGeneration=0;
  let quotaRead=null,quotaWindows=[];
  function latestResetStart(){
    const now=Date.now();
    const starts=quotaWindows.filter(w=>Number.isFinite(w.startsAt)&&w.startsAt*1000<=now&&now<w.resetsAt*1000).map(w=>w.startsAt*1000);
    return starts.length?Math.max(...starts):null;
  }
  function usageUpdated(){
    if(!active||ui.scope!=='light'||ui.cursor||liveRefresh!==null)return;
    liveRefresh=setTimeout(()=>{
      liveRefresh=null;
      if(!active||ui.scope!=='light'||ui.cursor||importing)return;
      if(loading){usageUpdated();return;}
      ui.anchor=null;void load('',true);
    },120);
  }
  function syncRangeClock(){
    clearInterval(rangeClock);rangeClock=null;
    if(active&&(ui.range==='reset'||ui.range==='custom'&&ui.liveEnd))rangeClock=setInterval(()=>{
      if(!ui.cursor&&!loading&&!importing&&document.visibilityState!=='hidden'){ui.anchor=null;void load('',true);}
    },60000);
  }

  host.classList.add('stats');
  const header = el(document, 'header', 'page-head');
  const titles = el(document, 'div', 'page-titles');
  titles.append(el(document, 'h1', '', '用量与性能'), el(document, 'p', 'page-sub', ''));
  const controls = el(document, 'div', 'page-controls');
  const app = segmented(APPS, ui.appType, value => {
    if (value === ui.appType) return;
    // Provider and model options cascade from the app; a stale pair would query nothing.
    ui.appType = value; ui.provider = ''; ui.model = ''; resetPaging(); load();
  });
  app.node.setAttribute('aria-label','按应用筛选');
  app.node.classList.add('stats-apps');
  for (const button of app.node.children) {
    const engine = button.dataset.value;
    if (engine === 'all') continue;
    const name = button.textContent;
    button.title = name;
    button.setAttribute('aria-label',name);
    button.replaceChildren(appIcon(engine,16),el(document,'span','sr-only',name));
  }
  const scope = segmented([['light', '本应用观测'], ['local', 'Codex 日志']], ui.scope, value => {
    ui.scope = value; ui.model = ''; ui.provider = ''; ui.account=''; resetPaging();
    if (value === 'local' && !localImported) discoverAndImport(); else load();
  });
  const range = mountUsageRange(document,ui,value=>{Object.assign(ui,value);resetPaging();syncRangeClock();load();},
    {boundary:header,readResetStart:latestResetStart,onOpen:refreshBalance});
  // A filter select is a button-shaped control with the native select on top of it, so it keeps the
  // shared button metrics (including the 44px touch target) without a new stylesheet.
  const filterControl = (label, allLabel) => {
    const wrap = el(document, 'label', 'btn small stats-currency-control');
    // The pair shares one row on a phone: both may shrink and the name truncates instead of wrapping.
    wrap.style.flex = '1 1 120px'; wrap.style.minWidth = '0';
    const text = el(document, 'span', '', allLabel); text.setAttribute('aria-hidden', 'true');
    text.style.maxWidth = '150px'; text.style.minWidth = '0'; text.style.overflow = 'hidden'; text.style.textOverflow = 'ellipsis';
    const select = el(document, 'select', 'stats-currency'); select.setAttribute('aria-label', label);
    wrap.append(text, icon(document, 'down', { size: 14 }), select);
    wrap.title = label;
    return { wrap, select, text, allLabel };
  };
  const filters = mountUsageFilter(document,{ boundary:header, onPick(provider,model) {
    if (provider === ui.provider && model === ui.model) return;
    ui.provider = provider; ui.model = model; resetPaging(); void load();
  } });
  const refresh = el(document, 'button', 'btn icon-only'); refresh.type = 'button'; refresh.title = '刷新'; refresh.setAttribute('aria-label', '刷新统计'); refresh.append(icon(document, 'refresh', { size: 16 }));
  refresh.addEventListener('click', () => { resetPaging(); void refreshBalance(); if (ui.scope === 'local' && importInput.value.trim()) importDirectory(); else load(); });
  const PRICE_IMPORT={full:'导入 models.dev 价格',short:'导入价格'};
  // The phone strip cannot hold the source name beside the other controls; the tooltip keeps it.
  const narrow=document.defaultView?.matchMedia?.('(max-width: 760px)')??null;
  const priceImport=el(document,'button','btn small',PRICE_IMPORT.full);priceImport.type='button';priceImport.title='导入 models.dev 价格：显式获取公共参考单价，不发送对话或账户信息';
  const syncPriceImportLabel=()=>{priceImport.textContent=narrow?.matches?PRICE_IMPORT.short:PRICE_IMPORT.full;};
  syncPriceImportLabel();narrow?.addEventListener?.('change',syncPriceImportLabel);
  priceImport.addEventListener('click',async()=>{
    if(importingPrices)return;importingPrices=true;priceImport.disabled=true;priceImport.setAttribute('aria-busy','true');
    try{const result=await api('/api/pricing/refresh',{});resetPaging();await load();setStatus(`已导入 ${integer(result.modelCount)} 个模型参考价格${result.persistenceWarning?'；'+result.persistenceWarning:''}`);}
    catch(error){setStatus('价格导入失败：'+error.message,true);}
    finally{importingPrices=false;priceImport.disabled=false;priceImport.removeAttribute('aria-busy');}
  });
  const currencyControl=el(document,'label','btn small stats-currency-control');
  const currencyCode=el(document,'span','',costCurrency.selected);
  currencyCode.setAttribute('aria-hidden','true');
  const currencySelect=el(document,'select','stats-currency');currencySelect.setAttribute('aria-label','费用显示币种');currencyControl.title='费用显示币种';
  for(const [code,name] of Object.entries(currencies)){
    const item=el(document,'option','',name+' · '+code);item.value=code;currencySelect.append(item);
  }
  currencySelect.addEventListener('change',async()=>{
    currencySelect.disabled=true;
    try{await saveCurrency(currencySelect.value);}finally{currencySelect.value=costCurrency.selected;currencySelect.disabled=false;}
  });
  currencyControl.append(currencyCode,icon(document,'down',{size:14}),currencySelect);
  // The strip keeps only what the page is about: time, app, provider, model and refresh.
  // Pricing tools live with the pricing panel and the data source with the scope note.
  controls.append(range.trigger, app.node, filters.trigger, refresh);
  header.append(titles, controls, range.panel, filters.panel);

  const importBar = el(document, 'form', 'import-bar hidden');
  const importInput = el(document, 'input'); importInput.placeholder = '选择或输入 Codex sessions 目录，例如 C:\\Users\\you\\.codex\\sessions'; importInput.setAttribute('aria-label', '日志目录');
  const importPick = el(document, 'button', 'btn', '选择文件夹…'); importPick.type = 'button';
  const importGo = el(document, 'button', 'btn primary', '导入'); importGo.type = 'submit';
  importBar.append(icon(document, 'folder', { size: 16 }), importInput, importPick, importGo);
  importPick.hidden = !onPickFolder;
  importPick.addEventListener('click', async () => { try { const path = await onPickFolder(); if (path) { importInput.value = path; await importDirectory(); } } catch (error) { setStatus(error.message, true); } });
  importBar.addEventListener('submit', event => { event.preventDefault(); importDirectory(); });
  async function discoverAndImport() {
    importBar.classList.remove('hidden');
    if (!discovered && !importInput.value.trim()) {
      setWaiting(true,'正在查找 Codex 日志…');
      try {
        const result = await api('/api/statistics/directories', {});
        discovered = true;
        if (!importInput.value.trim() && result.directory) importInput.value = result.directory;
      } catch (error) {setWaiting(false); setStatus('查找失败：' + error.message, true); return; }
    }
    if (!active || ui.scope !== 'local') return;
    if (importInput.value.trim()) await importDirectory();
    else { await load(); setStatus('未找到 Codex 日志，请选择 sessions 目录。'); }
  }
  async function importDirectory() {
    const directory = importInput.value.trim(); if (!directory || importing) return;
    const mine = ++generation;
    let importedStatus='';
    importing = true; loading = true; importGo.disabled = true; importPick.disabled = true; importInput.disabled = true; refresh.disabled = true;
    host.setAttribute('aria-busy', 'true');setWaiting(true,'正在读取本地日志并整理用量…');
    try {
      const result = await api('/api/statistics/import', { directory });
      localImported = true;
      if (mine !== generation || !active) return;
      resetPaging();
      const total = result.statistics?.details?.total || 0;
      importedStatus=total ? `已读取 ${integer(result.scan?.filesRead)} 份日志，导入 ${integer(total)} 条记录${result.scan?.partial?'；部分日志未计入':''}。` : '日志中没有可确认的回合或用量记录。';
    }
    catch (error) { if (mine === generation && active) setStatus('导入失败：' + error.message, true); }
    finally {
      importing = false; importGo.disabled = false; importPick.disabled = false; importInput.disabled = false;
      if (mine === generation) { loading = false; refresh.disabled = false; host.removeAttribute('aria-busy');setWaiting(false); renderPager(); }
    }
    if(importedStatus)await load(ui.scope==='local'?importedStatus:'');
  }

  const status = el(document, 'p', 'page-status'); status.setAttribute('role', 'status');
  const wait=el(document,'div','stats-loading-placeholder hidden');wait.setAttribute('aria-hidden','true');for(let i=0;i<6;i++)wait.append(el(document,'div','stats-skeleton'));
  const overview = el(document, 'section', 'stats-overview');
  const kpis = el(document, 'div', 'kpi-row'); kpis.setAttribute('role', 'tablist'); kpis.setAttribute('aria-label', '图表指标');
  const breakdown = el(document, 'dl', 'card-facts'); breakdown.setAttribute('aria-label', 'Token 构成');
  // Re-check the KPI subtitles whenever the row gets a new width (rotation, sidebar, first paint).
  const kpiObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fitKpiSubs()) : null;
  kpiObserver?.observe(kpis);
  const chartBox = el(document, 'div', 'chart-box');
  const chartHead = el(document, 'div', 'chart-head');
  const chartTitle = el(document, 'strong', 'chart-title');
  const chartNote = el(document, 'span', 'chart-note');
  chartHead.append(chartTitle, chartNote);
  const chartHost = el(document, 'div', 'chart-host');
  chartBox.append(chartHead, chartHost);
  const trend=el(document,'div','stats-trend');
  overview.append(kpis,breakdown,trend);

  const perf = el(document, 'section', 'perf-strip'); perf.setAttribute('aria-label', '性能');
  const balance=el(document,'section','subscription-balance');balance.hidden=true;
  const balanceTitle=el(document,'h2','','预估订阅总额'),balanceRows=el(document,'div','balance-windows'),balanceNote=el(document,'p','balance-note');
  balance.append(balanceTitle,balanceRows,balanceNote);
  balanceNote.textContent='正在读取订阅额度…';
  trend.append(chartBox,balance);
  function refreshBalance(){
    if(!active||!readQuota)return;
    if(quotaRead)return quotaRead;
    const generation=++quotaGeneration;
    quotaRead=loadBalance(generation).finally(()=>{if(generation===quotaGeneration)quotaRead=null;});
    return quotaRead;
  }
  function renderBalanceRows(windows){
    balanceRows.replaceChildren(...windows.map(w=>{
      const row=el(document,'div','balance-window');
      const reason=!w.usedPercent?'额度消耗尚为 0%':!w.count?'本周期没有已计量请求':w.unpriced?'有请求缺少单价':'';
      const meter=el(document,'div','balance-meter'),fill=el(document,'span');
      fill.style.width=w.usedPercent+'%';meter.append(fill);meter.setAttribute('aria-hidden','true');
      row.append(el(document,'span','balance-period',windowLabel(w.windowDurationMins)),el(document,'strong',w.estimatedTotalUsd==null?'pending':'',w.estimatedTotalUsd==null?'待估算':costCurrency.format(w.estimatedTotalUsd)),
        meter,el(document,'small','',w.estimatedTotalUsd==null?reason:`已用 ${w.usedPercent}% · 已记录 ${costCurrency.format(w.spentUsd)}`));
      row.title='下次额度重置 '+localTime(w.resetsAt*1000);
      return row;
    }));
  }
  async function loadBalance(generation){
    try{
      const result=await readQuota();
      if(generation!==quotaGeneration||!active)return;
      if(result.balances?.length){
        quotaWindows=[];balance.hidden=false;balanceTitle.textContent='API 余额';
        balanceRows.replaceChildren(...result.balances.map(row=>{
          const item=el(document,'div','balance-window balance-api-row');
          item.append(el(document,'span','balance-period',row.currency),el(document,'strong','',formatBalance([row])));
          return item;
        }));
        balanceNote.textContent='供应商返回 · '+localTime(result.checkedAt);
        range.updateReset();return;
      }
      balanceTitle.textContent='预估订阅总额';
      if(result.applicable===false){
        balance.hidden=true;quotaWindows=[];balanceRows.replaceChildren();balanceNote.textContent='';range.updateReset();return;
      }
      const windows=result.windows||[];
      quotaWindows=windows;
      renderBalanceRows(windows);
      balanceNote.textContent=windows.length?'总额按本周期已记录的参考费用除以已用比例估算。'+(windows.some(w=>w.customProvider)?'含自定义提供方，仅计入订阅的请求可用于估算。':''):(result.reason||'尚无当前订阅的额度数据。');
    }catch{
      if(!active||generation!==quotaGeneration)return;
      quotaWindows=[];balanceRows.replaceChildren();balanceNote.textContent='订阅额度暂时无法读取。';
    }
    balance.hidden=false;range.updateReset();
  }

  const table = el(document, 'section', 'stats-table');
  const tabs = el(document, 'div', 'table-tabs'); tabs.setAttribute('role', 'tablist');
  // Four tabs must wrap instead of overflowing the card on a narrow screen.
  tabs.style.flexWrap = 'wrap';
  const accountControl=filterControl('按账户或供应商筛选','全部账户与供应商');
  const accountFilter=accountControl.select;
  accountFilter.addEventListener('change',()=>{ui.account=accountFilter.value;resetPaging();load();});
  const tableHead = el(document, 'div', 'table-head'); tableHead.append(tabs);
  const scroller = el(document, 'div', 'table-scroll');
  const pager = el(document, 'div', 'table-pager');
  const costPanel=el(document,'section','stats-popover stats-cost');
  costPanel.id='stats-cost-panel';costPanel.tabIndex=-1;
  costPanel.setAttribute('role','dialog');costPanel.setAttribute('aria-label','费用明细');
  const costPopup=mountStatPopover(null,costPanel,{boundary:header,focusOnOpen:costPanel});
  table.append(tableHead, scroller, pager,costPanel);

  const scopeNote = el(document, 'details', 'scope-note');
  const scopeSummary = el(document, 'summary', '', '数据口径');
  const scopeBody = el(document, 'div', 'scope-body');
  // The data source and the account narrowing stay reachable here; the top strip keeps the
  // filters the page is about.
  const sourceRow = el(document, 'div', 'work-row');
  const accountRow = el(document, 'div', 'work-row');
  const scopeLines = el(document, 'div');
  for (const row of [sourceRow, accountRow]) { row.style.margin = '8px 0'; }
  sourceRow.append(el(document, 'span', 'fine', '数据来源'), scope.node);
  accountRow.append(el(document, 'span', 'fine', '账户'), accountControl.wrap);
  scopeBody.append(sourceRow, accountRow, scopeLines);
  scopeNote.append(scopeSummary, scopeBody);

  const pricePanel=el(document,'details','scope-note pricing-settings');pricePanel.append(el(document,'summary','','参考价格设置'));
  const priceTools=el(document,'div','work-row');priceTools.style.margin='10px 0';priceTools.append(currencyControl,priceImport);
  const priceForm=el(document,'form','pricing-form');
  const field=(label,node)=>{const wrap=el(document,'label','pricing-field');wrap.append(el(document,'span','',label),node);return wrap;};
  const priceModel=el(document,'input');priceModel.placeholder='精确模型 ID';priceModel.setAttribute('aria-label','价格对应模型');
  const lookup=el(document,'button','btn','查找价格源');lookup.type='button';
  const source=el(document,'select');source.setAttribute('aria-label','参考价格源');
  const option=(label,value)=>{const node=el(document,'option','',label);node.value=value;return node;};
  source.append(option('请选择价格源',''));
  const mode=el(document,'select');mode.setAttribute('aria-label','价格模式');mode.append(option('自动匹配原厂参考价','automatic'),option('手填参考单价','manual'),option('指定其他参考源（高级）','catalog'));
  const manual=el(document,'div','pricing-manual'),rates={};
  for(const [key,label]of [['input','输入'],['output','输出'],['cacheRead','缓存读取'],['cacheWrite','缓存写入'],['reasoning','推理输出']]){const input=el(document,'input');input.type='number';input.min='0';input.step='any';input.placeholder='未知';input.setAttribute('aria-label',label+'单价');rates[key]=input;manual.append(field(label,input));}
  const savePrice=el(document,'button','btn primary','保存参考价');savePrice.type='submit';
  const priceState=el(document,'p','page-status');priceState.setAttribute('role','status');
  const updateMode=()=>{manual.hidden=mode.value!=='manual';source.hidden=mode.value!=='catalog';if(source.parentElement)source.parentElement.hidden=mode.value!=='catalog';lookup.hidden=mode.value==='automatic';};mode.addEventListener('change',updateMode);updateMode();
  priceForm.append(field('模型',priceModel),lookup,field('计价方式',mode),field('价格源 / USD 每百万 tokens',source),manual,savePrice);
  updateMode();pricePanel.append(priceTools,priceForm,el(document,'p','page-sub','各速度档均使用基础上下文单价，不加收长上下文费用。空白单价保留未知。'),priceState);
  let priceLookupGeneration=0,candidates=[],candidateIdentity=null,legacyProvider=null;
  priceModel.addEventListener('input',()=>{legacyProvider=null;candidateIdentity=null;++priceLookupGeneration;lookup.disabled=false;savePrice.disabled=false;});
  async function lookupPrices(){
    const mine=++priceLookupGeneration;const model=priceModel.value.trim();lookup.disabled=true;savePrice.disabled=true;candidateIdentity=null;priceState.textContent='正在查找…';
    try{const result=await api('/api/pricing/model',{model,...(legacyProvider?{provider:legacyProvider}:{})});if(mine!==priceLookupGeneration)return;candidates=result.candidates||[];candidateIdentity=model;source.replaceChildren(option('请选择价格源',''),...candidates.map((row,index)=>option(`${row.catalogProvider} · ${row.input??'—'} / ${row.output??'—'}${row.segmented?' · 基础参考档':''}`,String(index))));
      for(const [key,input]of Object.entries(rates))input.value=result.matchedBy==='manual'?result[key]??'':'';
      if(result.matchedBy==='manual')mode.value='manual';
      else if(result.matchedBy==='explicit-alias'){mode.value='catalog';const selected=candidates.findIndex(row=>row.catalogProvider===result.catalogProvider&&row.catalogModel===result.catalogModel);source.value=selected<0?'':String(selected);}
      priceState.textContent=result.unsupportedReason||(result.catalogProvider?`当前参考：${result.catalogProvider}${result.referenceTier==='base'?' · 基础参考档':''}`:'手工参考单价');updateMode();
    }catch(error){if(mine===priceLookupGeneration)priceState.textContent=error.message;}
    finally{if(mine===priceLookupGeneration){lookup.disabled=false;savePrice.disabled=false;}}
  }
  lookup.addEventListener('click',lookupPrices);
  priceForm.addEventListener('submit',async event=>{
    event.preventDefault();if(savePrice.disabled)return;savePrice.disabled=true;
    try{const entry={mode:mode.value,model:priceModel.value.trim(),...(legacyProvider?{provider:legacyProvider}:{})};
      if(entry.mode==='catalog'){const selected=candidateIdentity===entry.model&&source.value!==''?candidates[Number(source.value)]:null;if(!selected)throw new Error('请先查找并选择价格源');Object.assign(entry,{catalogProvider:selected.catalogProvider,catalogModel:selected.catalogModel,referenceTier:selected.segmented?'base':'standard'});}
      if(entry.mode==='manual')for(const [key,input]of Object.entries(rates))entry[key]=input.value.trim()===''?null:Number(input.value);
      const result=await api('/api/pricing/configure',entry);resetPaging();await load();priceState.textContent=result.persistenceWarning||result.unsupportedReason||'已保存参考价';
    }catch(error){priceState.textContent=error.message;}finally{savePrice.disabled=false;}
  });
  function openPrice(row){pricePanel.open=true;legacyProvider=row.estimatedCost?.reference?.scope==='provider'?row.provider:null;priceModel.value=row.model||'';mode.value='automatic';updateMode();priceModel.focus();lookupPrices();}
  host.replaceChildren(header, importBar, status, pricePanel, wait, overview, perf, table, scopeNote);

  function segmented(options, value, onChange) {
    const node = el(document, 'div', 'segmented'); node.setAttribute('role', 'radiogroup');
    const buttons = options.map(([key, label]) => {
      const button = el(document, 'button', '', label); button.type = 'button'; button.dataset.value = key; button.setAttribute('role', 'radio');
      button.addEventListener('click', () => { if (importing || button.getAttribute('aria-checked') === 'true') return; set(key); onChange(key); });
      node.append(button); return button;
    });
    const set = key => { for (const button of buttons) button.setAttribute('aria-checked', String(button.dataset.value === key)); };
    set(value); return { node, set };
  }
  function setWaiting(value,label='正在读取统计…'){host.classList.toggle('stats-loading',value);wait.classList.toggle('hidden',!value||!!data);for(const section of [overview,perf,table,scopeNote])section.classList.toggle('hidden',value&&!data);if(value)setStatus(label);}
  function setStatus(text, error = false) { status.textContent = text; status.classList.toggle('error', error);status.hidden=!text; }
  // A fresh query: new time anchor, first page. Paging keeps both.
  function resetPaging() { ui.cursor = null; ui.history = []; ui.anchor = null; }

  async function load(successStatus='',quiet=false) {
    if (!active || importing) return;
    const mine = ++generation; loading = true; refresh.disabled = true; host.setAttribute('aria-busy', 'true');
    const fresh=ui.anchor===null;
    renderPager();
    importBar.classList.toggle('hidden', ui.scope !== 'local');
    refresh.setAttribute('aria-label','正在更新统计');if(!quiet)setWaiting(true,data?'正在刷新，先显示已有数据…':'正在读取统计…');
    try {
      if(fresh&&ui.range==='reset'){
        await refreshBalance();
        if(mine!==generation)return;
        ui.start=latestResetStart();
        if(ui.start===null){data=null;resetPaging();throw new Error('尚无当前订阅的额度重置时间，请选择其他范围。');}
      }
      if(fresh)ui.anchor=Date.now();
      const query={...statisticsQuery(ui),detailLevel};const result = await api('/api/statistics/query', query);
      if (mine !== generation) return;
      loading = false; data = result;dataBucket=query.bucket;loadedLevel=query.detailLevel;setStatus(successStatus);render();
    } catch (error) {
      if (mine !== generation) return;
      loading = false; setStatus('统计读取失败：' + error.message, true); render();
    } finally { if (mine === generation) { loading = false; refresh.disabled = false;refresh.setAttribute('aria-label','刷新统计'); host.removeAttribute('aria-busy');setWaiting(false); renderPager(); } }
  }

  function render() {
    const totals = data?.totals || null;
    titles.querySelector('.page-sub').textContent=data?[data.currentAccount?.email,data.currentAccount?.planType,localTime(data.generatedAt)+' 更新'].filter(Boolean).join(' · '):'';
    currencySelect.value=costCurrency.selected;
    currencyCode.textContent=costCurrency.selected;
    if(costCurrency.note)titles.querySelector('.page-sub').textContent=[titles.querySelector('.page-sub').textContent,costCurrency.note].filter(Boolean).join(' · ');
    syncOptionCaches();
    const options = data?.filterOptions;
    filters.update({
      requestCount:options?.requestCount ?? null,
      models:options?.models || [],
      providers:(options?.providers || []).map(row => ({...row,label:providerLabelOf(row.provider)})),
    },{provider:ui.provider,model:ui.model});
    renderKpis(totals); renderChart(); renderPerf(totals); renderTable(); renderScope();
    importBar.classList.toggle('hidden', ui.scope !== 'local');
  }

  const kpiFits = new Map();
  // A narrow KPI cell must not hide its numbers behind an ellipsis. The full sentence stays in
  // the tooltip; the visible line only falls back to the short form when it would be clipped.
  function fitKpiSubs() {
    for (const fit of kpiFits.values()) {
      const available = fit.node.clientWidth;
      if (!available) continue; // not laid out yet; the resize observer retries once it is visible
      if (fit.node.textContent !== fit.short) {
        fit.fullWidth = fit.node.scrollWidth;
        if (fit.fullWidth > available + 1) { fit.node.textContent = fit.short; fit.node.dataset.fit = 'short'; }
      } else if (fit.fullWidth && available >= fit.fullWidth) { fit.node.textContent = fit.full; delete fit.node.dataset.fit; }
    }
  }
  function kpi(key, label, value, sub, help, short) {
    const button = el(document, 'button', 'kpi'); button.type = 'button'; button.setAttribute('role', 'tab');
    const selectable = Object.hasOwn(METRICS, key);
    button.disabled = !selectable; button.setAttribute('aria-selected', String(ui.metric === key));
    const subNode = el(document, 'span', 'kpi-sub', sub || '');
    button.append(el(document, 'span', 'kpi-label', label), el(document, 'strong', 'kpi-value', value), subNode);
    if (help) button.title = help;
    if (sub && short) kpiFits.set(button, { node: subNode, full: sub, short, fullWidth: 0 });
    if (selectable) button.addEventListener('click', () => { ui.metric = key; renderKpis(data?.totals); renderChart(); });
    return button;
  }
  function renderBreakdown(t) {
    const items = [['新增输入', freshInput(t)], ['输出', t?.outputTokens], ['缓存写入', t?.cacheWriteInputTokens], ['缓存命中', t?.cachedInputTokens]];
    breakdown.replaceChildren(...items.map(([label, value]) => {
      const item = el(document, 'div');
      item.append(el(document, 'dt', '', label), el(document, 'dd', '', compact(value)));
      if (Number.isFinite(value)) item.title = integer(value) + ' tokens';
      return item;
    }));
  }
  function renderKpis(t) {
    kpiFits.clear();
    renderBreakdown(t);
    if (!t) { kpis.replaceChildren(kpi('cost', '总成本', UNKNOWN), kpi('requests', '总请求数', UNKNOWN), kpi('tokens', '实际消耗 Token', UNKNOWN), kpi('hitRate', '缓存命中率', UNKNOWN)); fitKpiSubs(); return; }
    const fresh = freshInput(t), real = realTokens(t);
    kpis.replaceChildren(
      kpi('cost', '总成本', costCurrency.format(t.estimatedCost?.usd), t.estimatedCost?.usd!=null&&!t.estimatedCost.complete?'部分记录小计':costCurrency.unit, '按模型和速度档估算 API 等值费用，计入缓存折扣，不加收长上下文费用。'),
      kpi('requests', '总请求数', integer(t.requestCount), `${integer(t.turnCount)} 回合 · ${integer(t.rowCount)} 条记录`, `已计量的模型请求 ${integer(t.requestCount)} 次，按逐请求记录去重；回合 ${integer(t.turnCount)} 个，记录 ${integer(t.rowCount)} 条。`, `${integer(t.turnCount)} 回合 · ${integer(t.rowCount)} 条`),
      kpi('tokens', '实际消耗 Token', compact(real), `新增输入 ${compact(fresh)} · 输出 ${compact(t.outputTokens)}`, `实际消耗 = 输入（含缓存读写）+ 输出：${integer(real)} tokens`, `新 ${compact(fresh)} · 出 ${compact(t.outputTokens)}`),
      kpi('hitRate', '缓存命中率', percent(t.cacheHitRate,1), `缓存 ${compact(t.cachedInputTokens)} / 输入 ${compact(t.inputTokens)}`, '缓存命中 ÷ 输入（含缓存读写）', `缓存 ${compact(t.cachedInputTokens)} / 入 ${compact(t.inputTokens)}`),
    );
    fitKpiSubs();
  }
  function bucketLabel(iso) { const hour = dataBucket === 'hour'; return localTime(iso, { date: !hour, time: hour }); }
  function renderChart() {
    const metric = METRICS[ui.metric] || METRICS.tokens;
    const format=ui.metric==='cost'?costCurrency.format:metric.format;
    const trend = Array.isArray(data?.trend) ? data.trend : [];
    chartTitle.textContent = `${metric.label} · ${dataBucket === 'hour' ? '按小时' : '按天'}`;
    chartNote.textContent = trend.length ? `${trend.length} 个有数据的时间段` : '';
    chartHost.style.minHeight='200px';chartHost.firstElementChild?.dispose?.();
    chartHost.replaceChildren(barChart(document, trend.map(row => ({ label: bucketLabel(row.start), value: metric.value(row), title: `${localTime(row.start)} · ${format(metric.value(row))} · ${integer(row.turnCount)} 回合` })), { format }));
  }
  function perfCell(label, stat, format, help) {
    const cell = el(document, 'div', 'perf-cell'); cell.title = help;
    const values = el(document, 'div', 'perf-values');
    values.append(el(document, 'strong', '', stat?.count ? format(stat.weighted??stat.p50) : UNKNOWN), el(document, 'span', '', stat?.count ? `p95 ${format(stat.p95)}` : '无样本'));
    cell.append(el(document, 'span', 'perf-label', label), values, el(document, 'span', 'perf-n', stat?.count ? `n=${integer(stat.count)}` : ''));
    return cell;
  }
  function renderPerf(t) {
    const p = t?.performance;
    const outcome = el(document, 'div', 'perf-cell perf-outcome');
    const bar = el(document, 'div', 'outcome-bar'); bar.setAttribute('role', 'img');
    const parts = [['ok', t?.completedCount, '完成'], ['stop', t?.interruptedCount, '已停止'], ['fail', t?.failedCount, '失败']];
    const total = parts.reduce((sum, [, n]) => sum + (Number.isFinite(n) ? n : 0), 0);
    for (const [kind, n] of parts) if (n > 0) { const seg = el(document, 'span', 'seg-' + kind); seg.style.flexGrow = String(n); bar.append(seg); }
    bar.setAttribute('aria-label', parts.map(([, n, label]) => `${label} ${integer(n)}`).join('，'));
    const legend = el(document, 'div', 'outcome-legend');
    for (const [kind, n, label] of parts) { const item = el(document, 'span', 'leg-' + kind, `${label} ${integer(n)}`); legend.append(item); }
    outcome.append(el(document, 'span', 'perf-label', '回合结果'), total ? bar : el(document, 'span', 'perf-empty', '无已结束回合'), legend);
    perf.replaceChildren(
      perfCell('首次可见输出等待', p?.firstTextLatencyMs, seconds, '从回合开始到第一段可见文本；包含思考与工具时间，不是 API 首 token 延迟'),
      perfCell('回合总耗时', p?.durationMs, seconds, '原生回合时长或观测的开始到结束；包含工具与等待'),
      perfCell('回复输出速度', p?.replyTokensPerSecond, value => rate(value, 'tok/s'), '可见回复的 token 总数除以这些回复的总输出时长。p95 按回合统计。工具和等待只计入回合耗时。'),
      outcome,
    );
  }

  const IDENTITY_COLUMNS = [
    ['time', '时间', row => localTime(row.timestamp || row.completedAt || row.startedAt,{seconds:true}), row => Date.parse(row.timestamp || row.completedAt || row.startedAt || '') || 0],
    ['app', '应用', appName, row => (row.source === 'dsh' ? 1 : 0)],
    ['provider', '供应商', providerName, row => providerName(row)],
    ['model', '模型', row => row.model || UNKNOWN, row => row.model || ''],
  ];
  // Request log: time, app, the real provider name, model, cost, fresh input, output, cache hit,
  // speed and first token. Speed and first token stay unknown when the row carries no evidence.
  const LOG_COLUMNS = [...IDENTITY_COLUMNS,
    ['cost', '费用', row => costCurrency.format(row.estimatedCost?.usd), row => row.estimatedCost?.usd ?? -1, 'num'],
    ['fresh', '新增输入', row => compact(freshInput(row)), row => freshInput(row) ?? -1, 'num'],
    ['output', '输出', row => compact(row.tokens?.outputTokens), row => row.tokens?.outputTokens ?? -1, 'num'],
    ['cache', '缓存命中', row => compact(row.tokens?.cachedInputTokens), row => row.tokens?.cachedInputTokens ?? -1, 'num'],
    ['speed', '速度', row => rate(speedTps(row), 'tok/s'), row => speedTps(row) ?? -1, 'num'],
    ['first', '首字', row => seconds(firstTokenMs(row)), row => firstTokenMs(row) ?? -1, 'num'],
  ];
  const TURN_COLUMNS=[...IDENTITY_COLUMNS,
    ['status','状态',row=>STATUS[row.status]||'未知',row=>row.status||''],
    ['output','输出',row=>compact(row.tokens?.outputTokens),row=>row.tokens?.outputTokens??-1,'num'],
    ['first','首次可见输出',row=>{const ms=row.performance?.firstTextLatencyMs??row.performance?.firstVisibleMs;return ms!=null?seconds(ms):row.status==='inProgress'&&ui.scope==='light'?'待输出':'未采集';},row=>(row.performance?.firstTextLatencyMs??row.performance?.firstVisibleMs)??-1,'num'],
    ['duration','回合耗时',row=>row.performance?.durationMs!=null?seconds(row.performance.durationMs):row.status==='inProgress'?'进行中':'未采集',row=>row.performance?.durationMs??-1,'num'],
    ['speed','回复 tok/s',row=>row.performance?.replyTokensPerSecond!=null?rate(row.performance.replyTokensPerSecond,'tok/s'):row.status==='inProgress'?'待采集':row.status==='completed'?'未采集':UNKNOWN,row=>row.performance?.replyTokensPerSecond??-1,'num'],
  ];
  const GROUP_COLUMNS = [
    ['rows', '记录', row => integer(row.rowCount), row => row.rowCount ?? -1, 'num'],
    ['turns', '回合', row => integer(row.turnCount), row => row.turnCount ?? -1, 'num'],
    ['tokens', '实际消耗 Token', row => compact(realTokens(row)), row => realTokens(row) ?? -1, 'num'],
    ['fresh', '新增输入', row => compact(freshInput(row)), row => freshInput(row) ?? -1, 'num'],
    ['output', '输出', row => compact(row.outputTokens), row => row.outputTokens ?? -1, 'num'],
    ['cache', '缓存命中', row => compact(row.cachedInputTokens), row => row.cachedInputTokens ?? -1, 'num'],
    ['hit', '缓存命中率', row => percent(row.cacheHitRate,1), row => row.cacheHitRate ?? -1, 'num'],
    ['cost', '费用', row => costCurrency.format(row.estimatedCost?.usd), row => row.estimatedCost?.usd ?? -1, 'num'],
    ['success', '成功率', row => percent(row.successRate), row => row.successRate ?? -1, 'num'],
    ['p50', '耗时 p50', row => seconds(row.performance?.durationMs?.p50), row => row.performance?.durationMs?.p50 ?? -1, 'num'],
    ['tps', '回复 tok/s p50', row => rate(row.performance?.replyTokensPerSecond?.p50, 'tok/s'), row => row.performance?.replyTokensPerSecond?.p50 ?? -1, 'num'],
  ];
  function renderTabs() {
    const counts = { logs: data?.details?.total, turns:data?.totals?.turnCount, providers:data?.providers?.length, models: data?.models?.length };
    tabs.replaceChildren(...TABS.map(([key, label]) => {
      const tab = el(document, 'button', 'tab'); tab.type = 'button'; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', String(ui.tab === key));
      tab.append(el(document, 'span', '', label), el(document, 'span', 'count', Number.isFinite(counts[key]) ? integer(counts[key]) : ''));
      tab.addEventListener('click', () => {
        ui.tab=key;ui.sort=null;
        const level=key==='turns'?'turn':'request';
        if(level!==detailLevel){detailLevel=level;resetPaging();void load();}
        renderTable();
      });
      return tab;
    }));
    const option = (label, value) => { const node = el(document, 'option', '', label); node.value = value; return node; };
    const selectedLabel=accountFilter.selectedOptions?.[0]?.textContent;
    const accountOptions=data?.accountOptions??(data?.accounts||[]).map(row=>({id:row.account,label:row.label}));
    accountFilter.replaceChildren(option('全部账户与供应商',''),...accountOptions.map(row=>option(row.label,row.id)));
    if(ui.account&&!accountOptions.some(row=>row.id===ui.account))accountFilter.append(option(selectedLabel||'当前筛选',ui.account));
    accountFilter.value=ui.account;
    accountControl.text.textContent=(accountOptions.find(row=>row.id===ui.account)?.label)||accountControl.allLabel;
  }
  function showCost(button,row,detail){
    const cost=row.estimatedCost;
    const heading=el(document,'div','cost-heading');
    heading.append(el(document,'strong','','费用明细'),el(document,'span','',costCurrency.format(cost?.usd)));
    const nodes=[heading];
    if(costCurrency.note)nodes.push(el(document,'p','',costCurrency.note));
    if(!detail){
      nodes.push(el(document,'p','',costCoverage(cost)));
    }else{
      if(cost?.tierPricingNote){
        const factor=Number.isFinite(cost.speedMultiplier)?' 相当于标准档的 '+cost.speedMultiplier.toLocaleString('zh-CN',{maximumFractionDigits:3})+' 倍。':'';
        nodes.push(el(document,'p','',cost.tierPricingNote+factor));
        if(row.account?.type==='chatgpt'&&cost.speedMultiplier)nodes.push(el(document,'p','','此处显示 API 参考金额。订阅额度的实际用量可在账号页查看。'));
      }
      const parts=el(document,'dl','cost-parts');
      for(const part of cost?.components||[]){
        if(part.tokens==null&&part.usd==null)continue;
        const tier={fast:'Fast',priority:'Fast',ultrafast:'Ultrafast',default:'标准'}[part.serviceTier];
        const label=el(document,'dt','',(COST_PARTS[part.kind]||part.kind)+(tier?' · '+tier:''));
        label.append(el(document,'small','',`${compact(part.tokens)} tok × ${usd(part.pricePerMillion)} USD / M`));
        if(part.tokens!=null)label.title=integer(part.tokens)+' tokens';
        parts.append(label,el(document,'dd','',costCurrency.format(part.usd)));
      }
      if(parts.children.length)nodes.push(parts);
      if(cost?.tokenSource==='verified-local-turn')nodes.push(el(document,'p','','已按同一回合原始日志校准用量；未与本应用观察值重复相加。'));
      if(!cost?.complete){
        const reason=!row.model?'此轮尚未记录模型，无法匹配单价。':costCompletenessReason(cost);
        nodes.push(el(document,'p','',reason));
        if(!row.model||cost?.components?.some(part=>part.tokens==null))nodes.push(el(document,'p','','可在「Codex 日志」导入这段对话的 sessions 目录，补充原始用量记录。'));
      }
      if(cost?.reference?.catalogProvider)nodes.push(el(document,'p','','价格来源：'+cost.reference.catalogProvider));
      else if(cost?.reference?.source==='manual')nodes.push(el(document,'p','','使用手填单价'));
      if(row.model){
        const configure=el(document,'button','btn small','调整单价');configure.type='button';
        configure.addEventListener('click',()=>{costPopup.close();openPrice(row);});nodes.push(configure);
      }
    }
    const restoreAction=costPanel.contains(document.activeElement)&&document.activeElement?.tagName==='BUTTON';
    costPanel.replaceChildren(...nodes);costPopup.show(button);
    if(restoreAction)costPanel.querySelector('button')?.focus({preventScroll:true});
  }
  function renderTable() {
    const openKey=costPopup.anchor?.dataset.record;
    let restoreCost=null;
    renderTabs();
    const detail = ui.tab === 'logs' || ui.tab==='turns';
    const groupKey=ui.tab==='models'?'model':'provider';
    const groupText=row=>ui.tab==='models'?(row.model||UNKNOWN):providerName(row);
    const columns = detail ? ui.tab==='turns'?TURN_COLUMNS:LOG_COLUMNS : [[groupKey,ui.tab==='models'?'模型':'供应商',groupText,groupText],...GROUP_COLUMNS];
    const matching=!detail||loadedLevel===detailLevel;
    let rows = detail ? matching?data?.details?.data||[]:[] : data?.[ui.tab] || [];
    if (ui.sort) { const column = columns.find(c => c[0] === ui.sort.key); if (column) rows = [...rows].sort((a, b) => { const x = column[3](a), y = column[3](b); return (x > y ? 1 : x < y ? -1 : 0) * ui.sort.dir; }); }
    const tableNode = el(document, 'table', 'data-table');
    const head = el(document, 'thead'); const tr = el(document, 'tr');
    for (const [key, label, , , kind] of columns) {
      const th = el(document, 'th', kind || ''); th.scope = 'col';
      const button = el(document, 'button', 'sort', label); button.type = 'button';
      const dir = ui.sort?.key === key ? ui.sort.dir : 0;
      th.setAttribute('aria-sort', dir === 1 ? 'ascending' : dir === -1 ? 'descending' : 'none');
      button.addEventListener('click', () => { ui.sort = { key, dir: ui.sort?.key === key ? -ui.sort.dir : kind === 'num' ? -1 : 1 }; renderTable(); });
      th.append(button); tr.append(th);
    }
    head.append(tr);
    const body = el(document, 'tbody');
    for (const row of rows) {
      const line = el(document, 'tr');
      if (row.status) line.dataset.status = row.status;
      for (const [key, , text, , kind] of columns) {
        const td = el(document, 'td', [kind, key === 'model' ? 'mono' : ''].filter(Boolean).join(' '), text(row));
        if (key === 'app') {
          const label = el(document,'span','stats-app-name');
          label.append(appIcon(row.source,15),el(document,'span','',text(row)));
          td.replaceChildren(label);
        }
        if(key==='status')td.classList.add('turn-status');
        if(key==='time'&&ui.tab==='logs'&&row.kind&&row.kind!=='request'){
          const label=row.kind==='turn'?'回合汇总':row.kind==='remainder'?'未分项用量':'用量记录';
          td.append(el(document,'small','usage-record-kind',label));
        }
        const tokenValue=key==='fresh'?freshInput(row):key==='tokens'?realTokens(row):key==='output'?(row.tokens?.outputTokens??row.outputTokens):key==='cache'?(row.tokens?.cachedInputTokens??row.cachedInputTokens):null;
        if(Number.isFinite(tokenValue))td.title=integer(tokenValue)+' tokens';
        if(key==='cost'&&(detail||row.estimatedCost&&!row.estimatedCost.complete)){
          const button=el(document,'button','cost-trigger',costCurrency.format(row.estimatedCost?.usd));button.type='button';
          button.title='查看费用明细';button.setAttribute('aria-label','查看费用明细 · '+(row.estimatedCost?.usd==null?'暂无金额':button.textContent));
          button.setAttribute('aria-controls',costPanel.id);button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-expanded','false');
          button.dataset.record=JSON.stringify([ui.scope,ui.tab,detail?row.id:row[groupKey]]);
          const show=()=>showCost(button,row,detail);
          button.addEventListener('click',()=>costPopup.anchor===button?costPopup.close(true):show());
          if(button.dataset.record===openKey)restoreCost=show;
          td.replaceChildren(button);
        }
        line.append(td);
      }
      body.append(line);
    }
    tableNode.append(head, body);
    const empty=!matching&&loading?'正在读取…':!matching||!data?'尚未读取':'没有符合条件的记录';
    scroller.replaceChildren(rows.length ? tableNode : el(document, 'p', 'table-empty', empty));
    if(restoreCost)restoreCost();else costPopup.close();
    renderPager();
  }
  function renderPager() {
    pager.replaceChildren();
    if (!['logs','turns'].includes(ui.tab) || !data || loadedLevel!==detailLevel) return;
    const prev = el(document, 'button', 'btn', '上一页'); prev.type = 'button'; prev.disabled = !ui.history.length || loading;
    const next = el(document, 'button', 'btn', '下一页'); next.type = 'button'; next.disabled = !data.details?.nextCursor || loading;
    prev.addEventListener('click', () => { if (loading) return; ui.cursor = ui.history.pop() || null; load(); });
    next.addEventListener('click', () => { if (loading || !data.details?.nextCursor) return; ui.history.push(ui.cursor); ui.cursor = data.details.nextCursor; load(); });
    pager.append(el(document, 'span', '', `第 ${ui.history.length + 1} 页 · 共 ${integer(data.details?.total)} 条`), prev, next);
  }
  function renderScope() {
    const c = data?.coverage; const pricing = data?.pricing;
    const lines = [];
    lines.push(ui.scope === 'local' ? '导入日志：读取所选 Codex sessions 目录的模型请求、可见回复计时及旧版累计用量。' : '本应用观测：统计本应用的回合，以及日志中可归属到这些回合的请求和自动审核。');
    lines.push('两个范围可能重叠，界面不会相加。官方账户用量见“账户”。');
    lines.push('应用筛选：全部 = Codex 与 DSH；DSH 行来自本机 DSH 桥接的用量回执，其余为本机 Codex。供应商列显示该条记录的真实供应商。');
    lines.push('总请求数按逐请求记录去重；实际消耗 Token = 输入（含缓存读写）+ 输出；新增输入已扣除缓存读写。');
    lines.push('回复输出速度只统计有 token 数和时长的可见回复。首次可见输出等待从回合开始计时。');
    lines.push('参考费用按美元单价与已记录的 tokens 计算，显示时按所选币种换算。实际扣款以服务商账单为准。');
    if(pricing?.available&&pricing.fetchedAt)lines.push('公开价格更新时间：'+localTime(pricing.fetchedAt));
    const coverage=costCoverage(data?.totals?.estimatedCost);if(coverage)lines.push(coverage);
    if(pricing?.persistenceWarning)lines.push(pricing.persistenceWarning);if(pricing?.refreshWarning)lines.push(pricing.refreshWarning);
    if (c?.partial) lines.push('覆盖不完整：部分记录被排除或截断。');
    if(c?.unknownModelRows>0)lines.push(`${integer(c.unknownModelRows)} 条记录缺少模型名称。可从原始 Codex 日志补充。`);
    if (c?.excludedOverlappingThreads || c?.excludedAmbiguousSessions) lines.push(`Token 归属暂缓：重叠对话 ${integer(c.excludedOverlappingThreads)}，歧义会话 ${integer(c.excludedAmbiguousSessions)}；可确认的回合仍保留。`);
    if (data?.dsh?.available) lines.push('已计入这些对话所属的 DSH 子代理。可在供应商筛选中单独查看。');
    else if(data?.dsh) lines.push('DSH 子代理：' + (data.dsh.reason || '暂无可验证的用量数据'));

    if (c?.persistenceWarning) lines.push(String(c.persistenceWarning));
    if (c?.modelRecoveryError) lines.push('日志补全未完成：' + c.modelRecoveryError);
    scopeLines.replaceChildren(...lines.map(line => el(document, 'p', '', line)));
    scopeSummary.textContent = '数据口径 · ' + (ui.scope === 'local' ? 'Codex 日志' : '本应用观测') + (c?.partial ? ' · 部分覆盖' : '');
  }

  costCurrency.watch(()=>{render();if(quotaWindows.length)renderBalanceRows(quotaWindows);});
  render();
  return {
    usageUpdated,
    refreshBalance,
    recovered() { if (active && ui.scope === 'light' && !ui.cursor && !importing) {ui.anchor=null;void refreshBalance();return load();} },
    activate() {
      active = true;costCurrency.ensure();
      void refreshBalance();
      syncRangeClock();
      if(!ui.cursor)ui.anchor=null;
      const initial = ui.scope === 'local' && !localImported ? discoverAndImport() : load();
      const started = generation;
      api('/api/pricing/ensure',{}).then(async info=>{
        await initial;
        // A late price refresh must not reset pagination, its frozen time range,
        // or a newer user query. Only refresh the unchanged visible query.
        if(!active||generation!==started)return;
        if(info?.refreshWarning)setStatus(info.refreshWarning);
        else if(info?.available&&info.fetchedAt!==data?.pricing?.fetchedAt)load('',true);
      }).catch(()=>{});
    },
    deactivate() { filters.close();range.close();costPopup.close();active = false;quotaGeneration++;quotaRead=null;balance.hidden=true;clearTimeout(liveRefresh);liveRefresh=null;syncRangeClock();generation++; loading = false;setWaiting(false);host.removeAttribute('aria-busy'); },
    reset() { filters.close();data = null;quotaGeneration++;quotaRead=null;quotaWindows=[];balance.hidden=true;balanceRows.replaceChildren();balanceNote.textContent='正在读取订阅额度…';range.close();range.updateReset();resetPaging();render(); },
  };
}
