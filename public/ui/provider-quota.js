import { PLAN } from '../account-quota.js';
import { localTime, windowLabel } from './format.js';

function countdown(at) {
  const minutes = Math.ceil((at * 1000 - Date.now()) / 60_000);
  if (minutes <= 0) return '已到重置时间';
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24) + ' 天 ' + hours % 24 + ' 小时后重置';
  return (hours ? hours + ' 小时 ' + minutes % 60 : minutes) + ' 分钟后重置';
}

export function mountProviderQuotas({ make, read }) {
  const rows = new Map();
  let running = 0, timer;
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const row = rows.get(entry.target);
      if (row) row.visible = entry.isIntersecting;
    }
    tick();
  });

  function paint(row) {
    const { data, host } = row;
    host.removeAttribute('title');
    const fragments = [];
    for (const window of data.windows) {
      const item = make('span', '', 'provider-quota-window');
      const period = window.minutes === 10080 ? '每周' : windowLabel(window.minutes).replace(/窗口$/, '');
      const label=make('span',period+'剩余','provider-quota-label');
      const value=make('strong',Math.round(window.remaining)+'%');
      const meter=make('meter','','provider-quota-meter');
      meter.min=0;meter.max=100;meter.value=window.remaining;
      meter.setAttribute('aria-label',period+'剩余额度');
      item.append(label,value,meter);
      if (window.resetsAt) {
        const reset = make('span', countdown(window.resetsAt), 'provider-quota-time');
        reset.title = localTime(window.resetsAt * 1000) + ' 重置';
        item.append(reset);
      }
      fragments.push(item);
    }
    if (!fragments.length) fragments.push(make('span', '官方未返回额度窗口'));
    if (data.resetCredits !== null) fragments.push(make('span', '重置卡 '+data.resetCredits+' 张','provider-credit-count'));
    if (row.refreshed && data.checkedAt) fragments.push(make('small','已刷新 · '+localTime(data.checkedAt),'fine'));
    host.replaceChildren(...fragments);
    row.workspace.textContent = data.workspaceName || '';
    row.workspace.hidden = !data.workspaceName;
    if (data.plan) { row.plan.textContent = PLAN[data.plan] || data.plan; row.plan.hidden = false; }
  }

  function apply(row,data) {
    row.data=data;
    const resets=data.windows.map(w=>w.resetsAt*1000).filter(t=>t>Date.now());
    row.next=Math.min(Date.now()+300_000,...resets);
    paint(row);
  }
  async function load(row, fresh=false) {
    running++; row.loading = true;
    row.refresh.disabled=true;
    row.host.setAttribute('aria-busy','true');
    try {
      const data = await read(row.id, fresh);
      if (!rows.has(row.host)) return;
      if (row.email && data.email && row.email.toLowerCase() !== data.email.toLowerCase()) throw new Error('账号已改变，请重新打开供应商设置。');
      if(fresh)row.refreshed=true;
      apply(row,data);
    } catch (error) {
      if (!rows.has(row.host)) return;
      row.data = null;
      row.next = Infinity;
      row.host.replaceChildren(make('span', error.message || '额度暂不可用'));
      row.host.title = error.message;
    } finally { running--; row.loading = false; row.refresh.disabled=false; row.host.classList.remove('loading-label'); row.host.setAttribute('aria-busy','false'); tick(); }
  }

  function tick(updateCountdowns=false) {
    for (const row of rows.values()) {
      if (!row.visible || row.loading) continue;
      if (row.next <= Date.now()) { if (running < 2) void load(row); }
      else if (updateCountdowns && row.data) paint(row);
    }
  }
  return {
    attach(name, { id, email, planType }, refresh) {
      const plan = make('span', PLAN[planType] || planType, 'plan-badge');
      plan.hidden = !planType;
      const workspace = make('small', '', 'fine');
      workspace.hidden = true;
      const title = make('div', '', 'provider-account-title');
      name.replaceWith(title); title.append(name, plan, workspace);
      const host = make('div', '正在读取额度…', 'provider-quota loading-label');
      host.setAttribute('role','status');
      rows.set(host, { id, email, host, plan, workspace, refresh, next: 0, visible: false });
      observer.observe(host);
      timer ??= setInterval(()=>tick(true), 60_000);
      return host;
    },
    refresh(host) {
      const row=rows.get(host);
      if(row&&!row.loading)return load(row,true);
    },
    clear() { observer.disconnect(); rows.clear(); clearInterval(timer); timer = null; },
  };
}
