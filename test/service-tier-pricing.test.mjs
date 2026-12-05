import test from 'node:test';
import assert from 'node:assert/strict';
import { tierPricing } from '../src/service-tier-pricing.mjs';
import { estimateTokenCost } from '../public/token-pricing.js';

const price = Object.freeze({ model: 'gpt-6.2-sol', provider: 'openai', currency: 'USD',
  unit: 'per-million-tokens', input: 2, output: 10, cacheRead: 0.10, cacheWrite: 2.50 });
const lookup = (overrides = {}, base = price) => tierPricing(base, { model: price.model,
  provider: 'openai', timestamp: '2026-12-02T00:00:00Z', serviceTier: 'fast', ...overrides });

test('official accelerated reference prices use published per-model rates including legacy Priority', () => {
  const legacy = lookup({ model: 'gpt-4.1', serviceTier: 'priority' });
  assert.equal(legacy.serviceTier, 'fast');
  assert.equal(legacy.input, 3.50);
  assert.equal(legacy.output, 14);
  assert.equal(legacy.cacheRead, 0.875);
  assert.equal(legacy.speedMultiplier, 1.75);
  assert.equal(lookup({ model: 'gpt-5.5' }).speedMultiplier, 2.5);
  assert.equal(lookup().speedMultiplier, 2);
  assert.equal(lookup({ model: 'gpt-5.6-sol', timestamp: '2026-10-05T12:00:00Z' }).output, 40);
  assert.equal(lookup({ model: 'gpt-5.6-sol' }).output, 60);
});

test('GPT-6.2 Ultrafast promotion uses the request timestamp and Pacific date boundary', () => {
  for (const [timestamp, input, multiplier] of [
    ['2027-03-01T07:59:59.999Z', 6, 3], ['2027-03-01T08:00:00Z', 12, 6],
  ]) {
    const current = lookup({ serviceTier: 'ultrafast', timestamp });
    assert.deepEqual([current.input, current.speedMultiplier], [input, multiplier]);
  }
  assert.ok(lookup({ serviceTier: 'ultrafast', timestamp: null }).unsupportedReason);
  assert.equal(lookup({ model: 'gpt-6-astra', serviceTier: 'ultrafast' }).speedMultiplier, 6);
});

test('custom providers, manual rates, explicit aliases and unlisted premium models stay unpriced', () => {
  for (const current of [lookup({ provider: 'custom' }), lookup({ provider: null }),
    lookup({}, { ...price, source: 'manual' }),
    lookup({}, { ...price, matchedBy: 'explicit-alias', catalogModel: 'other', catalogProvider: 'openai' }),
    lookup({ model: 'unknown-model' }), lookup({ model: 'gpt-5', serviceTier: 'ultrafast' })]) {
    assert.ok(current.tierPricingNote);
    assert.ok(current.unsupportedReason);
    assert.equal(current.input, null);
  }
  assert.equal(lookup({ serviceTier: null }).input, 2);
  assert.match(lookup({ serviceTier: null }).tierPricingNote, /基础参考价/);
  assert.equal(lookup({ serviceTier: 'default' }).input, 2);
});

test('premium price reaches cost components and missing cache-write lifetime stays partial', () => {
  const rates = lookup();
  const usage = { inputTokens: 100, cachedInputTokens: 20, cacheWriteInputTokens: 0, outputTokens: 5 };
  const complete = estimateTokenCost(usage, rates);
  assert.equal(complete.complete, true);
  assert.ok(Math.abs(complete.usd - (80 * 4 + 20 * 0.20 + 5 * 20) / 1e6) < 1e-12);
  const partial = estimateTokenCost({ ...usage, cacheWriteInputTokens: 3 }, rates);
  assert.equal(partial.complete, false);
  assert.equal(partial.components.find(row => row.kind === 'cacheWrite').usd, null);
});

test('the approval model default requires a verified subscription route and respects explicit references',()=>{
 const route={model:'codex-auto-review',provider:'openai',managedRoute:true,account:{type:'chatgpt',planType:'pro'}};
 const included=overrides=>lookup({...route,...overrides}).matchedBy==='subscription-auto-review';
 assert.equal(included({}),true);
 assert.equal(included({provider:'alias',managedRoute:false,codexPlan:'pro'}),true);
 for(const different of [{provider:'third-party',codexPlan:'pro'},{provider:'alias',managedRoute:false},{account:{type:'apiKey'}},
  {provider:null},{model:'codex-auto-review-next'},{provider:'alias',managedRoute:false,codexPlan:'team'}])assert.equal(included(different),false);
 assert.notEqual(lookup(route,{...price,matchedBy:'explicit-alias'}).matchedBy,'subscription-auto-review');
 const rates=lookup(route);assert.equal(estimateTokenCost({totalTokens:100},rates).usd,0);
});
