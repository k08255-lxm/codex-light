import {el} from './format.js';
import {diffLocation} from '../change-stats.js';
import {gitHeaderPaths, unquoteGitPath} from '../state.js';

// The gutter stays outside the selectable source text. A single tab stop per viewer
// lets keyboard users move between lines without tabbing through an entire file.
export function reviewLineButton(document, row, content, line, side) {
  row.dataset.selectionLine = String(line);
  if (side) row.dataset.selectionSide = side;
  content.dataset.selectionContent = '';
  const button = el(document, 'button', 'review-line-button');
  button.type = 'button';
  button.tabIndex = -1;
  button.dataset.number = String(line);
  const label = `批注${side === 'old' ? '旧版' : ''}第 ${line} 行`;
  button.title = label;
  button.setAttribute('aria-label', label);
  return button;
}

export function connectReviewLines(container, initialRow) {
  const selector = '.review-line-button';
  const first = initialRow?.querySelector(selector) || container.querySelector(selector);
  if (first) first.tabIndex = 0;
  container.addEventListener('focusin', event => {
    const button = event.target.closest(selector);
    if (!button || button.tabIndex === 0) return;
    const previous = container.querySelector('.review-line-button[tabindex="0"]');
    if (previous) previous.tabIndex = -1;
    button.tabIndex = 0;
  });
  container.addEventListener('keydown', event => {
    const button = event.target.closest(selector);
    if (!button || !['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
    const buttons = [...container.querySelectorAll(selector)];
    const index = buttons.indexOf(button);
    const next = {ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1}[event.key];
    event.preventDefault();
    buttons[next]?.focus();
  });
  container.addEventListener('click', event => {
    const anchor = event.target.closest(selector);
    if (!anchor) return;
    const row = anchor.closest('[data-selection-line]');
    const source = row.closest('[data-selection-source]').dataset.selectionSource;
    const startLine = Number(row.dataset.selectionLine), side = row.dataset.selectionSide;
    const detail = {text: row.querySelector('[data-selection-content]').textContent, source, startLine, endLine: startLine, anchor};
    if (side) detail.side = side;
    anchor.dispatchEvent(new CustomEvent('codecang-annotate', {bubbles: true, detail}));
  });
}

const coordinates = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const stripGitPrefix = path => path?.replace(/^[ab]\//, '');
const headerPath = line => stripGitPrefix(unquoteGitPath(line.slice(4).split('\t')[0]));
const truncation = /^…〔(?:差异预览已截断|界面显示已截断)/;

// Annotate only coordinates supported by the patch. Hunk counts disambiguate a
// deletion such as "--- heading" from a file header for the next patch.
function* patchLines(lines, file, location) {
  const path = file.fullPath || file.path;
  const sourcePath = header => file.fullPath && header === file.path ? file.fullPath : header;
  const format = location?.format;
  let oldPath = path, newPath = location?.newPath || path;
  let oldLine = 0, newLine = 0, oldLeft = 0, newLeft = 0;
  for (const [index, text] of lines.entries()) {
    if (format === 'add' || format === 'delete') {
      const side = format === 'add' ? 'new' : 'old';
      const numbered = (index < lines.length - 1 || text) && !truncation.test(text);
      yield {text, kind: numbered ? (side === 'new' ? 'add' : 'del') : 'meta', source: path, side, line: numbered ? index + 1 : null};
      continue;
    }
    const prefix = text[0];
    const hunk = format !== 'fragment' && coordinates.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]); oldLeft = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]); newLeft = Number(hunk[4] ?? 1);
      yield {text, kind: 'hunk'}; continue;
    }
    if (oldLeft || newLeft) {
      if (prefix === '-' && oldLeft > 0) {
        oldLeft--; yield {text, prefix, kind: 'del', source: oldPath, side: 'old', line: oldLine++}; continue;
      }
      if (prefix === '+' && newLeft > 0) {
        newLeft--; yield {text, prefix, kind: 'add', source: newPath, side: 'new', line: newLine++}; continue;
      }
      if (prefix === ' ' && oldLeft > 0 && newLeft > 0) {
        oldLeft--; newLeft--; oldLine++;
        yield {text, prefix, kind: 'ctx', source: newPath, side: 'new', line: newLine++}; continue;
      }
      if (prefix !== '\\') oldLeft = newLeft = 0;
    }
    if (text.startsWith('diff --git ')) {
      const [old, next] = gitHeaderPaths(text.slice(11));
      oldPath = sourcePath(stripGitPrefix(old)); newPath = sourcePath(stripGitPrefix(next));
    } else if (text.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')) oldPath = sourcePath(headerPath(text));
    else if (text.startsWith('+++ ') && lines[index - 1]?.startsWith('--- ')) newPath = sourcePath(headerPath(text));
    const meta = /^(?:--- |\+\+\+ |diff |index |\\)/.test(text);
    yield {text, kind: meta ? 'meta' : prefix === '+' ? 'add' : prefix === '-' ? 'del' : 'ctx'};
  }
}

export function renderReviewDiff(document, source, file = {}, limit = 1500) {
  const pre = el(document, 'pre', 'diff-view');
  const parts = file.diffs || [source];
  let count = 0, group = null;
  for (const [index, part] of parts.entries()) {
    group = null;
    const lines = String(part || '').replace(/\r\n?/g, '\n').split('\n');
    const available = limit - count;
    count += lines.length;
    if (available <= 0) continue;
    const location = file.diffs ? file.diffLocations?.[index] : diffLocation(file);
    let shown = 0;
    for (const record of patchLines(lines, file, location)) {
      if (shown++ >= available) break;
      const row = el(document, 'span', 'diff-line diff-' + record.kind);
      if (record.source && record.source !== '/dev/null' && Number.isSafeInteger(record.line) && record.line > 0) {
        if (group?.dataset.selectionSource !== record.source) {
          group = el(document, 'span', 'diff-group'); group.dataset.selectionSource = record.source; pre.append(group);
        }
        const content = el(document, 'span', 'diff-content', record.prefix ? record.text.slice(1) : record.text);
        row.append(reviewLineButton(document, row, content, record.line, record.side));
        if (record.prefix) row.append(el(document, 'span', 'diff-marker', record.prefix));
        row.append(content, '\n'); group.append(row);
      } else {
        group = null; row.textContent = record.text + '\n'; pre.append(row);
      }
    }
  }
  if (count > limit) pre.append(el(document, 'span', 'diff-line diff-meta', `… 另有 ${count - limit} 行未显示`));
  connectReviewLines(pre);
  return pre;
}
