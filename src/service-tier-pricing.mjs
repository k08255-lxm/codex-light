// OpenAI's published short-context USD rates per million tokens, checked 2026-12-02.
// https://developers.openai.com/api/docs/pricing.md (Fast and Ultrafast pricing data).
const source = 'https://developers.openai.com/api/docs/pricing?latest-pricing-expanded=true';
// Input, output, cached input, and the corresponding premium over Standard.
const fast = new Map(Object.entries({
  'gpt-6.2-astra': [16, 80, 0.80, 2],
  'gpt-6.2-sol': [4, 20, 0.20, 2],
  'gpt-6-astra': [20, 100, 2, 2],
  'gpt-6.1-sol': [4, 20, 0.20, 2],
  'gpt-6.1-terra': [2, 10, 0.10, 2],
  'gpt-6-luna': [0.20, 1, 0.02, 2],
  'gpt-6-sol': [4, 20, 0.40, 2],
  'gpt-5.6-sol': [10, 60, 1, 2],
  'gpt-5.6-terra': [4, 24, 0.40, 2],
  'gpt-5.6-luna': [0.40, 2.40, 0.04, 2],
  'gpt-5.5': [12.50, 75, 1.25, 2.5],
  'gpt-5.4': [5, 30, 0.50, 2],
  'gpt-5.4-mini': [1.50, 9, 0.15, 2],
  'gpt-5.2': [3.50, 28, 0.35, 2],
  'gpt-5.1': [2.50, 20, 0.25, 2],
  'gpt-5': [2.50, 20, 0.25, 2],
  'gpt-5-mini': [0.45, 3.60, 0.045, 1.8],
  'gpt-4.1': [3.50, 14, 0.875, 1.75],
  'gpt-4.1-mini': [0.70, 2.80, 0.175, 1.75],
  'gpt-4o': [4.25, 17, 2.125, 1.7],
  'gpt-4o-mini': [0.25, 1, 0.125, 5/3],
  o3: [3.50, 14, 0.875, 1.75],
}));
const ultra = new Map(Object.entries({
  'gpt-6-astra': [60, 300, 6, 6],
  'gpt-6.1-sol': [12, 60, 0.60, 6],
}));
const promotionEnd = Date.parse('2027-03-01T00:00:00-08:00');

function officialRates(model, tier, timestamp) {
  const time = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
  if (tier === 'fast') {
    // OpenAI changelog, August 21, 2026: Sol's temporary $4/$20 Standard
    // pricing ran through November 30. Fast charged twice those rates.
    if (model === 'gpt-5.6-sol' && time >= Date.parse('2026-08-21T00:00:00-07:00') && time < Date.parse('2026-12-01T00:00:00-08:00')) {
      return [8, 40, 0.80, 2];
    }
    return fast.get(model);
  }
  if (tier !== 'ultrafast') return;
  if (model === 'gpt-6.2-astra' || model === 'gpt-6.2-sol') {
    if (!Number.isFinite(time)) return;
    const promo = time < promotionEnd;
    if (model === 'gpt-6.2-astra') return promo ? [24, 120, 1.20, 3] : [48, 240, 2.40, 6];
    return promo ? [6, 30, 0.30, 3] : [12, 60, 0.60, 6];
  }
  return ultra.get(model);
}

export function tierPricing(basePrice, { serviceTier, model, provider, timestamp, account, managedRoute, codexPlan }) {
  basePrice ??= { model, provider, currency: 'USD', unit: 'per-million-tokens',
    unsupportedReason: '未找到此模型的基础参考价。' };
  const tier = serviceTier === 'priority' ? 'fast' : serviceTier ?? null;
  if (model === 'codex-auto-review' && provider && basePrice.source !== 'manual' && basePrice.matchedBy !== 'explicit-alias') {
    // Managed profiles carry a validated route. For native aliases the
    // historical response must have carried the account's Codex quota.
    const meteredSubscription = codexPlan && account?.type !== 'apiKey' && (!account?.planType || account.planType === codexPlan);
    const subscription = managedRoute ? provider === 'openai' && (account?.type === 'chatgpt' || meteredSubscription)
      : meteredSubscription;
    if (subscription) return {
      model, provider, currency: 'USD', unit: 'per-million-tokens', source: 'codecang', kind: 'local-reference',
      matchedBy: 'subscription-auto-review', input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0,
      unsupportedReason: null, serviceTier: tier, tierPricingNote: '按 CodeCang 默认设置，ChatGPT 账号的审批请求参考费用为 0。',
    };
  }
  if (!tier || tier === 'default' || tier === 'standard') {
    return { ...basePrice, serviceTier: tier, tierPricingNote: tier ? null : '未记录速度档位，按基础参考价估算。' };
  }
  const tierName = tier === 'fast' ? '快速' : tier === 'ultrafast' ? '超快' : tier;
  let note;
  if (basePrice.source === 'manual') note = '手填单价未指定速度档位。';
  else if (provider !== 'openai') note = '当前供应商没有已核实的分档单价。';
  else if (basePrice.matchedBy === 'explicit-alias' && (basePrice.catalogModel !== model || basePrice.catalogProvider !== 'openai')) {
    note = '所选价格源没有该速度档位的单价。';
  }
  const rates = !note && officialRates(model, tier, timestamp);
  if (!rates) {
    note ||= '未查到此模型在该时间的公开分档单价。';
    return { ...basePrice, input: null, output: null, cacheRead: null, cacheWrite: null, reasoning: null,
      serviceTier: tier, tierPricingNote: note, unsupportedReason: note };
  }
  const [input, output, cacheRead, speedMultiplier] = rates;
  // From GPT-5.6, cache writes have two TTL prices. The aggregated counter
  // cannot distinguish the two; estimateTokenCost leaves this component partial.
  const timedWrites = /^gpt-(5\.6|6[.-])/.test(model);
  return {
    ...basePrice, model, provider, source, kind: 'official-reference', matchedBy: 'official-service-tier',
    catalogProvider: 'openai', catalogModel: model, referenceTier: 'base', fetchedAt: null,
    input, output, cacheRead, cacheWrite: timedWrites ? null : input, reasoning: null, unsupportedReason: null,
    serviceTier: tier, speedMultiplier, tierPricingNote: '按 OpenAI ' + tierName + '档短上下文公开单价估算。',
  };
}
