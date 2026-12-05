const header = '# Response annotations:';
const opening = '\n<response-annotations>\n';
const closing = '\n</response-annotations>\n';
const request = /^(?:\r?\n)*## My request(?: for Codex)?:(?:\r?\n|$)/;

export function encodeAnnotationMessage(prompt, references) {
  if (!references.length) return prompt;
  const records = references.map(ref => {
    const source = {
      threadId: ref.threadId, turnId: ref.turnId, messageId: ref.itemId,
      endMessageId: ref.endItemId, endTurnId: ref.endTurnId,
      startOffset: ref.startOffset, endOffset: ref.endOffset,
      path: ref.source || undefined, startLine: ref.startLine, endLine: ref.endLine, side: ref.side,
    };
    return {id: ref.id, text: ref.text, annotation: ref.note || undefined, source};
  });
  const guidance = 'Use every selection as context and address each user comment. When addressing an annotation, cite it using :codex-annotation{index="N" id="ID"} with its one-based index and exact id.';
  return '\n' + header + '\n' + guidance + opening + JSON.stringify(records) + closing + '\n## My request:\n' + prompt;
}

function parseEnvelope(raw) {
  if (!/^(?:\r?\n)?# Response annotations:\r?\n/.test(raw)) return null;
  const eol = raw.startsWith('\r\n') || raw.startsWith(header + '\r\n') ? '\r\n' : '\n';
  const open = opening.replaceAll('\n', eol), close = closing.replaceAll('\n', eol);
  const begin = raw.indexOf(open), end = raw.indexOf(close, begin + open.length);
  if (begin < 0 || end < 0) return null;
  const afterRecords = end + close.length, divider = request.exec(raw.slice(afterRecords));
  if (!divider) return null;
  let records;
  try { records = JSON.parse(raw.slice(begin + open.length, end)); }
  catch { return null; }
  if (!Array.isArray(records) || !records.length || !records.every(isAnnotationRecord)) return null;
  return {start: afterRecords + divider[0].length, records, eol};
}

export function readAnnotationMessage(raw) {
  const parsed = parseEnvelope(raw);
  return parsed ? {text: raw.slice(parsed.start), records: parsed.records} : {text: raw, records: []};
}

export function annotationSummary(raw) {
  if (typeof raw !== 'string') return '';
  const {text,records} = readAnnotationMessage(raw);
  if (!records.length) return raw;
  return text.trim() || records.map(row => row.annotation?.trim() || row.text.trim()).filter(Boolean).join(' · ');
}

// Native thread previews may already have been cut inside the envelope. Only
// recognize the shipped instruction prefix in previews, never in named chats.
export function threadDisplayTitle(thread) {
  if (thread?.name) return thread.name;
  const preview = thread?.preview || '';
  const title = annotationSummary(preview);
  if (title !== preview || !/^\s*# Response annotations:\s+(?:Use every selection|Each item contains text)/.test(preview)) return title;
  for (const turn of thread.turns || []) {
    const user = turn.items?.find(item => item.type === 'userMessage');
    for (const part of user?.content || []) {
      if (part.type !== 'text') continue;
      const parsed = readAnnotationMessage(part.text);
      if (parsed.records.length) return annotationSummary(part.text);
    }
  }
  return '批注对话';
}

export function replaceAnnotationPrompt(raw, prompt) {
  const parsed = parseEnvelope(raw);
  if (!parsed) return prompt;
  const prefix = raw.slice(0, parsed.start);
  return prefix + (prefix.endsWith(':') ? parsed.eol : '') + prompt;
}

function isAnnotationRecord(record) {
  if (!record || typeof record.text !== 'string' || (record.id != null && typeof record.id !== 'string') ||
      (record.annotation != null && typeof record.annotation !== 'string')) return false;
  const source = record.source;
  if (source != null) {
    if (typeof source !== 'object' || Array.isArray(source)) return false;
    for (const key of ['path', 'messageId', 'threadId', 'turnId', 'side', 'endMessageId', 'endTurnId']) {
      if (source[key] != null && typeof source[key] !== 'string') return false;
    }
    for (const key of ['startLine', 'endLine', 'startOffset', 'endOffset']) {
      if (source[key] != null && (!Number.isSafeInteger(source[key]) || source[key] < (key.endsWith('Line') ? 1 : 0))) return false;
    }
  }
  // A review comment can target an empty physical line in a file.
  return !!(record.text.length || (source?.path?.trim() && source.startLine && record.annotation?.trim()));
}
