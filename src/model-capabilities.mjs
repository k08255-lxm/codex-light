const text = value => typeof value === 'string' && value.trim() && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
const effort = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value) && value !== 'prototype' && !Object.hasOwn(Object.prototype,value);
export const metadataFields = ['displayName', 'reasoningEfforts', 'defaultReasoningEffort', 'inputModalities', 'contextWindow'];

// Read only documented, explicit capabilities. reasoning:true alone gives no
// information about which effort values an endpoint accepts.
export function modelCapabilities(row) {
  const data = {};
  if (!row || typeof row !== 'object') return data;
  const name = row.displayName ?? row.display_name ?? row.name;
  if (text(name)) data.displayName = name.trim();
  const option = Array.isArray(row.reasoning_options) && row.reasoning_options.find(opt => opt?.type === 'effort');
  const levels = row.reasoningEfforts ?? row.reasoning_efforts ?? row.supportedReasoningEfforts ?? row.supported_reasoning_efforts ?? row.supported_reasoning_levels ?? option?.values;
  if (row.reasoning === false || row.capabilities?.supports?.reasoning === false) data.reasoningEfforts = [];
  else if (Array.isArray(levels)) {
    const normalized = levels.map(v => typeof v === 'string' ? v : v?.reasoningEffort ?? v?.effort);
    if (normalized.every(effort) && normalized.length <= 16) data.reasoningEfforts = [...new Set(normalized)];
  }
  const def = row.defaultReasoningEffort ?? row.default_reasoning_effort ?? row.default_reasoning_level;
  if (effort(def)) data.defaultReasoningEffort = def;
  else if (['defaultReasoningEffort','default_reasoning_effort','default_reasoning_level'].some(k => row[k] === null)) data.defaultReasoningEffort = null;
  const input = row.inputModalities ?? row.input_modalities ?? row.modalities?.input ?? row.architecture?.input_modalities;
  if (Array.isArray(input) && input.every(v => typeof v === 'string')) {
    data.inputModalities = [...new Set(input.filter(v => v === 'text' || v === 'image' || v === 'audio'))];
  } else {
    const vision = row.capabilities?.supports?.vision ?? row.supports_vision;
    if (typeof vision === 'boolean') data.inputModalities = vision ? ['text','image'] : ['text'];
  }
  const context = row.contextWindow ?? row.context_window ?? row.context_length ?? row.limit?.context ?? row.capabilities?.limits?.max_context_window_tokens;
  if (Number.isSafeInteger(context) && context > 0) data.contextWindow = context;
  return data;
}
