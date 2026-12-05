import { PLAN } from '../account-quota.js';
import { localTime } from './format.js';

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
      const period = window.minutes === 10080 ? '每周' : window.minutes / 60 + ' 小时';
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
    if (!fragments.length) fragments.push(make('span', '暂无额度窗口'));
    if (data.resetCredits !== null) fragments.push(make('span', '重置卡 '+data.resetCredits+' 张','provider-credit-count'));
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
  async function load(row) {
    const revision=row.revision;
    running++; row.loading = true;
    try {
      const data = await read(row.id);
      if (!rows.has(row.host)) return;
      if (row.email && data.email && row.email.toLowerCase() !== data.email.toLowerCase()) throw new Error('账号已改变，请重新打开供应商设置。');
      if(row.revision===revision)apply(row,data);
    } catch (error) {
      if (!rows.has(row.host)||row.revision!==revision) return;
      row.data = null;
      row.next = Infinity;
      const retry = make('button', '重试', 'provider-quota-retry');
      retry.type = 'button';
      retry.onclick = () => { row.next = 0; row.host.textContent = '正在读取额度…'; tick(); };
      row.host.replaceChildren(make('span', error.message || '额度暂不可用'), retry);
      row.host.title = error.message;
    } finally { running--; row.loading = false; tick(); }
  }

  function tick() {
    for (const row of rows.values()) {
      if (!row.visible || row.loading) continue;
      if (row.next <= Date.now()) { if (running < 2) void load(row); }
      else if (row.data) paint(row);
    }
  }
  return {
    attach(name, { id, email, planType }) {
      const plan = make('span', PLAN[planType] || planType, 'plan-badge');
      plan.hidden = !planType;
      const workspace = make('small', '', 'fine');
      workspace.hidden = true;
      const title = make('div', '', 'provider-account-title');
      name.replaceWith(title); title.append(name, plan, workspace);
      const host = make('div', '正在读取额度…', 'provider-quota');
      rows.set(host, { id, email, host, plan, workspace, next: 0, revision:0, visible: false });
      observer.observe(host);
      timer ??= setInterval(tick, 60_000);
      return host;
    },
    update(id,data) {
      for(const row of rows.values())if(row.id===id&&(!row.email||!data.email||row.email.toLowerCase()===data.email.toLowerCase())){
        row.revision++;apply(row,data);
      }
    },
    clear() { observer.disconnect(); rows.clear(); clearInterval(timer); timer = null; },
  };
}
