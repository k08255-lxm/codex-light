import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { discoverDshModels, testDshProviderConnection, queryDshProviderBalance } from '../src/dsh-provider-catalog.mjs';
import { DshSharedProviders } from '../src/dsh-shared-providers.mjs';
import { ProviderSources } from '../src/dsh-provider-sources.mjs';
import { readDshSecrets } from '../src/dsh-provider-secrets.mjs';

function jsonResponse(payload, status = 200) {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  return {
    ok: status >= 200 && status < 300,
    status,
    body: (async function* () { yield bytes; })(),
    async text() { return bytes.toString('utf8'); },
    async json() { return payload; },
  };
}

test('discoverDshModels merges upstream model capabilities with models.dev and strips Google prefixes', async () => {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push({ url, headers: init.headers });
    return jsonResponse({
      models: [
        { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', inputTokenLimit: 1048576, outputTokenLimit: 65536 },
        { name: 'models/deepseek-reasoner' },
      ],
    });
  };
  const catalog = {
    deepseek: {
      api: 'https://api.deepseek.com/v1',
      models: {
        'deepseek-reasoner': {
          name: 'DeepSeek Reasoner',
          reasoning: true,
          modalities: { input: ['text'] },
          limit: { context: 131072, output: 16384 },
        },
      },
    },
  };
  const result = await discoverDshModels(
    { api: 'google-generative-ai', baseURL: 'https://generativelanguage.googleapis.com/v1beta/', apiKey: 'goog-secret' },
    { fetcher, readCatalog: async () => catalog },
  );
  assert.equal(seen[0].url, 'https://generativelanguage.googleapis.com/v1beta/models');
  assert.equal(seen[0].headers['x-goog-api-key'], 'goog-secret');
  assert.deepEqual(result.models, ['gemini-2.5-pro', 'deepseek-reasoner']);
  assert.equal(result.modelMetadata['gemini-2.5-pro'].maxTokens, 65536);
  assert.equal(result.modelMetadataSources['gemini-2.5-pro'].maxTokens, 'upstream');
  assert.equal(result.modelMetadata['deepseek-reasoner'].name, 'DeepSeek Reasoner');
  assert.equal(result.modelMetadata['deepseek-reasoner'].contextWindow, 131072);
  assert.equal(result.modelMetadata['deepseek-reasoner'].maxTokens, 16384);
  assert.equal(result.modelMetadataSources['deepseek-reasoner'].contextWindow, 'models.dev');
});

test('testDshProviderConnection uses protocol-specific endpoints, auth headers, and response parsers across all 4 APIs', async () => {
  const cases = [
    {
      api: 'openai-completions',
      baseURL: 'https://oa.invalid/v1',
      expectedUrl: 'https://oa.invalid/v1/chat/completions',
      expectedHeader: ['Authorization', 'Bearer sk-1'],
      body: { choices: [{ message: { content: 'OK' } }] },
    },
    {
      api: 'openai-responses',
      baseURL: 'https://res.invalid/v1',
      expectedUrl: 'https://res.invalid/v1/responses',
      expectedHeader: ['Authorization', 'Bearer sk-2'],
      body: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] },
    },
    {
      api: 'anthropic-messages',
      baseURL: 'https://ant.invalid/v1',
      expectedUrl: 'https://ant.invalid/v1/messages',
      expectedHeader: ['x-api-key', 'sk-3'],
      body: { content: [{ type: 'text', text: 'OK' }] },
    },
    {
      api: 'google-generative-ai',
      baseURL: 'https://goog.invalid/v1beta',
      expectedUrl: 'https://goog.invalid/v1beta/models/gemini-2.5-flash:generateContent',
      expectedHeader: ['x-goog-api-key', 'sk-4'],
      body: { candidates: [{ content: { parts: [{ text: 'OK' }] } }] },
    },
  ];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const key = 'sk-' + (i + 1);
    const model = c.api === 'google-generative-ai' ? 'gemini-2.5-flash' : 'test-model';
    let captured;
    const fetcher = async (url, init) => {
      captured = { url, headers: init.headers };
      return jsonResponse(c.body);
    };
    const res = await testDshProviderConnection({ api: c.api, baseURL: c.baseURL, apiKey: key, mode: 'response', model }, { fetcher });
    assert.equal(res.model, model);
    assert.equal(captured.url, c.expectedUrl);
    assert.equal(captured.headers[c.expectedHeader[0]], c.expectedHeader[1]);
  }
});

test('queryDshProviderBalance delegates cleanly and rejects missing credentials', async () => {
  await assert.rejects(() => queryDshProviderBalance({ baseURL: 'https://api.invalid/v1', apiKey: '' }), /API 密钥/);
  const fetcher = async (url) => {
    if (url.endsWith('/user/balance')) {
      return jsonResponse({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '42.50' }] });
    }
    return jsonResponse({}, 404);
  };
  const balance = await queryDshProviderBalance({ baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-ds' }, fetcher);
  assert.deepEqual(balance.balances, [{ balance: 42.5, currency: 'CNY' }]);
  assert.equal(typeof balance.checkedAt, 'number');
});

test('DshSharedProviders supports auto-generated apiKeyEnv, clearApiKey, activate, and export/import backup', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-parity-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, '.dsh'), configDir = path.join(root, 'config'), stateDir = path.join(root, 'state');
  const file = path.join(home, 'profiles', 'desktop', 'cordis.patch.yml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '[]\n');

  const sources = new ProviderSources({ home, configDir, stateDir });
  const service = new DshSharedProviders({
    sources,
    configDir,
    supportedApis: async () => ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'],
  });

  const initial = await service.execute('list', {});
  const saved = await service.execute('save', {
    targetId: initial.selectedTargetId,
    expectedRevision: initial.revision,
    id: 'my-ds',
    displayName: 'My DeepSeek',
    api: 'openai-completions',
    baseURL: 'https://api.deepseek.com/v1',
    apiKey: 'sk-direct-secret',
    models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat', contextWindow: 65536, maxTokens: 8192, input: ['text'], reasoningEfforts: { high: 'high' } }],
  });
  const row = saved.providers.find(p => p.id === 'my-ds');
  assert.ok(row.apiKeyEnv.startsWith('CODECANG_DSH_'), 'auto-generates safe apiKeyEnv when omitted');
  assert.equal(row.hasApiKey, true);
  assert.equal(row.apiKeySource, 'saved');
  assert.equal(readDshSecrets(configDir)[row.apiKeyEnv], 'sk-direct-secret');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-direct-secret'));

  // Activate sets default provider + model in model.json
  const activated = await service.execute('activate', { targetId: saved.selectedTargetId, id: 'my-ds', model: 'deepseek-chat' });
  assert.equal(activated.activeProviderId, 'my-ds');
  assert.equal(activated.activeModelId, 'deepseek-chat');

  // Export requires confirmation and bundles providers + saved secrets
  await assert.rejects(() => service.execute('export', { targetId: activated.selectedTargetId }), { code: 'CONFIRMATION_REQUIRED' });
  const exported = await service.execute('export', { targetId: activated.selectedTargetId, confirmed: true });
  assert.equal(exported.format, 'codecang-dsh-providers');
  assert.equal(exported.secrets[row.apiKeyEnv], 'sk-direct-secret');

  // Clear API key removes secret from provider.json
  const { hasApiKey: _hk, apiKeySource: _hs, ...editableRow } = row;
  const cleared = await service.execute('save', {
    targetId: activated.selectedTargetId,
    expectedRevision: activated.revision,
    ...editableRow,
    clearApiKey: true,
  });
  assert.equal(cleared.providers.find(p => p.id === 'my-ds').hasApiKey, false);
  assert.equal(readDshSecrets(configDir)[row.apiKeyEnv], undefined);

  // Import restores both provider definition and saved secret
  const imported = await service.execute('import', {
    targetId: cleared.selectedTargetId,
    expectedRevision: cleared.revision,
    data: exported,
  });
  assert.equal(imported.providers.find(p => p.id === 'my-ds').hasApiKey, true);
  assert.equal(readDshSecrets(configDir)[row.apiKeyEnv], 'sk-direct-secret');
});
