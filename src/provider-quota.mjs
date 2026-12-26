import { codexQuotaBucket, sidebarQuotaWindows, usageReadFailure } from '../public/account-quota.js';

const ttl = 5 * 60_000;
const fail = message => Object.assign(new Error(message), { status: 409, outcome: 'notExecuted', quotaReason: true });
const readIdentity = async rpc => {
  const { account, workspaceRouting } = await rpc.call('account/read', { refreshToken: false });
  if (account?.type !== 'chatgpt') throw fail('当前没有可读取额度的官方账号。');
  return { ...account, routingId: workspaceRouting?.chatgptAccountId ?? null };
};
const identity = account => JSON.stringify([account.routingId, account.email, account.workspaceName, account.planType]);

function project(account, limits, now) {
  const count = limits?.rateLimitResetCredits?.availableCount;
  const plan = codexQuotaBucket(limits)?.planType ?? account.planType;
  const windows = sidebarQuotaWindows(limits,{allDurations:true}).map(({minutes, remaining, resetsAt}) => ({minutes, remaining, resetsAt}));
  return { email: typeof account.email === 'string' && account.email.length <= 320 ? account.email : null,
    workspaceName: typeof account.workspaceName === 'string' && account.workspaceName.length <= 256 ? account.workspaceName : null,
    plan: typeof plan === 'string' && plan.length <= 64 ? plan : null,
    windows, resetCredits: Number.isSafeInteger(count) && count >= 0 ? count : null, checkedAt: now };
}

export class ProviderQuota {
  constructor({ store, rpc, openSession, now = Date.now }) {
    Object.assign(this, { store, rpc, openSession, now });
    this.cache = new Map();
    this.pending = new Map();
    this.queue = Promise.resolve();
  }
  invalidate(targetId = undefined) {
    if (targetId === undefined) { this.cache.clear(); return; }
    const prefix = JSON.stringify([targetId, '']).slice(0, -3);
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  async read(id, {fresh=false}={}) {
    if (this.closed) throw fail('额度读取已关闭。');
    const profile = await this.store.resolve(id);
    const activeId = () => this.rpc.activeProfile?.id ?? null;
    if (id !== null && (!profile || profile.kind !== 'official')) throw fail('请选择已保存的官方账号。');
    if (id === null && activeId() !== null) throw fail('本机默认配置当前未启用。');
    let local;
    if (id === null) {
      try { local = await readIdentity(this.rpc); }
      catch { throw fail('暂时无法读取本机官方账号。'); }
    }
    const key = JSON.stringify([id, profile ? profile.credentialVersion : identity(local)]);
    const cached = this.cache.get(key);
    if (!fresh && cached?.until > this.now()) return cached.value;
    if (this.pending.has(key)) return this.pending.get(key);
    const run = async () => {
      if (this.closed) throw fail('额度读取已关闭。');
      if (id === null && activeId() !== null) throw fail('当前账号已切换，请重新读取。');
      const live = activeId() === id;
      let value, cacheKey = key;
      try {
        if (live) value = await this.readQuota(this.rpc, profile, local);
        else {
          try { value = await this.isolated(profile); }
          catch (error) {
            if (this.closed || !this.rpc.refreshProfile || !(error.renewQuotaAuth || usageReadFailure(error).httpStatus === 401)) throw error;
            const renewed = await this.rpc.refreshProfile(profile);
            if (this.closed || renewed.id !== id) throw fail('账号已切换。');
            value = await this.isolated(renewed);
            cacheKey = JSON.stringify([id, renewed.credentialVersion]);
          }
        }
      } catch (error) {
        const {httpStatus,rpcCode,kind} = usageReadFailure(error);
        const reason = httpStatus ? 'HTTP ' + httpStatus : kind === 'timeout' ? '请求超时' :
          kind === 'connection' ? '引擎未连接' : error?.code === 'EBUSY' ? '查询进程尚未释放临时目录' :
          error?.quotaReason ? error.message : '查询失败';
        if(httpStatus===401||error.renewQuotaAuth)throw fail('此账号的登录已失效，请重新添加该官方账号。');
        throw fail('暂时无法读取此账号的额度（' + reason + (reason === '查询失败' && rpcCode ? ' '+rpcCode : '') + '）。');
      }
      if (live && activeId() !== id) throw fail('当前账号已切换，请重新读取。');
      const future = value.windows.map(w => w.resetsAt * 1000).filter(t => t > this.now());
      const until = Math.min(this.now() + ttl, ...future);
      if (this.cache.size >= 100) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(cacheKey, { value, until });
      return value;
    };
    const request = activeId() === id ? run() : this.queue.then(run);
    if (activeId() !== id) this.queue = request.catch(() => {});
    this.pending.set(key, request);
    try { return await request; } finally { this.pending.delete(key); }
  }

  async readQuota(rpc, profile, local) {
    const account = local ?? await readIdentity(rpc);
    if ((profile && account.routingId && account.routingId !== profile.auth.tokens.account_id) ||
        (profile?.email && account.email && profile.email.toLowerCase() !== account.email.toLowerCase())) {
      throw fail('账号标识已改变。');
    }
    const limits = await rpc.call('account/rateLimits/read', { excludeResetCreditDetails: false });
    if (local && identity(await readIdentity(rpc)) !== identity(local)) throw fail('账号标识已改变。');
    return project(account, limits, this.now());
  }

  async isolated(profile) {
    const { account_id, access_token } = profile.auth.tokens;
    if (!account_id || !access_token) throw fail('此账号需要重新授权。');
    // The quota helper only receives an access token. Rotation, when requested,
    // belongs to the runtime's serialized refresh operation for this account.
    const session = await this.openSession();
    let closing;
    const close = () => closing ??= session.close();
    this.closeHelper = close;
    let renewQuotaAuth = false;
    const rejectRefresh = msg => {
      if (msg.method === 'account/chatgptAuthTokens/refresh' && msg.id != null) {
        renewQuotaAuth = !msg.params?.previousAccountId || msg.params.previousAccountId === account_id;
        if (!this.closed) session.rpc.respond(msg.id, null, { code: -32000, message: '额度查询需要更新凭据。' });
      }
    };
    session.rpc.on('event', rejectRefresh);
    try {
      if (this.closed) throw fail('额度读取已关闭。');
      const result = await session.rpc.call('account/login/start', {type:'chatgptAuthTokens', accessToken:access_token, chatgptAccountId:account_id});
      if (result?.type !== 'chatgptAuthTokens') throw fail('未能确认额度查询账号。');
      return await this.readQuota(session.rpc, profile);
    } catch (error) {
      if (renewQuotaAuth) error.renewQuotaAuth = true;
      throw error;
    } finally {
      session.rpc.off('event', rejectRefresh);
      try { await close(); } finally { this.closeHelper = null; }
    }
  }

  async close() {
    this.closed = true;
    await this.closeHelper?.();
    await Promise.allSettled(this.pending.values());
    this.cache.clear();
  }
}
