import { icon } from '../icons.js';

const prefix = '::browser-complete{title="';

// The host sends this as a standalone commentary message. Older histories can omit its phase.
// null keeps the original message, an empty string waits for the rest of a streaming directive.
export function browserCompletionTitle(item) {
  const text = item?.text;
  if (item?.type !== 'agentMessage' || item.delivery === 'async' || (item.phase && item.phase !== 'commentary') ||
      typeof text !== 'string' || !text.startsWith(':')) return null;
  if (!text.startsWith(prefix)) return item._complete === false && prefix.startsWith(text) ? '' : null;
  const tail = text.slice(prefix.length).trimEnd();
  const match = /^((?:[^"\\\x00-\x1f]|\\.)*)"\}$/.exec(tail);
  if (match) {
    try { return JSON.parse('"' + match[1] + '"').trim() || null; }
    catch { return null; }
  }
  return item._complete === false && /^(?:[^"\\\x00-\x1f]|\\.)*(?:\\|")?$/.test(tail) ? '' : null;
}

export function renderBrowserCompletion(document, title) {
  const row = document.createElement('div');
  row.className = 'browser-completion';
  const label = document.createElement('span');
  label.textContent = '电脑操作';
  const detail = document.createElement('span');
  detail.textContent = title;
  row.append(icon(document, 'computer', {size:15}), label, detail);
  return row;
}
