import { createHash } from 'node:crypto';

export function providerSessionDefaults(profile, defaults) {
  if (profile?.kind !== 'api' || !profile.models.length) return defaults;
  const model = profile.models[0], metadata = profile.modelMetadata?.[model];
  const result = { ...defaults, model };
  if (Object.hasOwn(metadata || {}, 'defaultReasoningEffort')) result.reasoningEffort = metadata.defaultReasoningEffort;
  else if (metadata?.reasoningEfforts && !metadata.reasoningEfforts.includes(defaults.reasoningEffort)) result.reasoningEffort = null;
  return result;
}

function customModel(model, metadata = {}) {
  return {
    id: model, model, displayName: metadata.displayName || model, serviceTiers: [],
    ...(metadata.reasoningEfforts ? { supportedReasoningEfforts: metadata.reasoningEfforts.map(reasoningEffort => ({ reasoningEffort })) } : {}),
    ...(Object.hasOwn(metadata, 'defaultReasoningEffort') ? { defaultReasoningEffort: metadata.defaultReasoningEffort } : {}),
    ...(metadata.inputModalities ? { inputModalities: metadata.inputModalities } : {}),
    ...(metadata.contextWindow ? { contextWindow: metadata.contextWindow } : {}),
  };
}

export async function providerModelList(profile, params, readNativePage) {
  if (!profile) return readNativePage(params);
  const { id, kind, models } = profile;
  if (kind === 'official') return { ...await readNativePage(params), providerId: id };

  // Reject an old menu's cursor when another client switches providers or edits
  // the list between pages. The token does not contain account data.
  const revision = createHash('sha256').update(JSON.stringify([id, models, profile.modelMetadata])).digest('hex').slice(0, 16);
  const start = params.cursor ? Number(params.cursor.split(':')[1]) : 0;
  if (params.cursor && (!Number.isSafeInteger(start) || start < 1 || start >= models.length || params.cursor !== revision + ':' + start)) {
    throw new Error('供应商模型菜单已变化，请重新读取。');
  }
  const page = models.slice(start, start + (params.limit ?? 100));
  const end = start + page.length;
  return {
    providerId: id,
    data: page.map(model => ({ ...customModel(model, Object.hasOwn(profile.modelMetadata || {}, model) ? profile.modelMetadata[model] : undefined), hidden: false, isDefault: model === models[0] })),
    nextCursor: end < models.length ? revision + ':' + end : null,
  };
}
