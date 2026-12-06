import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Static colour contract for the home engine choice. The browser run that reads rendered pixels is
// test/ui-engine-queue-visual.mjs; this test keeps the token pairs honest in every theme without a
// browser, so a palette change cannot silently break the control's legibility.
const files = ['style.css', 'ui/shell-polish.css', 'ui/dsh-theme.css'];
const sources = await Promise.all(files.map(name => readFile(new URL('../public/' + name, import.meta.url), 'utf8')));
const declarations = [];
for (const css of sources) {
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
    const props = {};
    for (const part of match[2].split(';')) { const colon = part.indexOf(':'); if (colon > 0) props[part.slice(0, colon).trim()] = part.slice(colon + 1).trim(); }
    declarations.push({ selector, props });
  }
}
/** True when a `:root[...]` selector applies to the given theme/style state. */
function applies(selector, theme, style) {
  return selector.split(',').some(part => {
    const conditions = [...part.matchAll(/\[data-(theme|visual-style)="([^"]+)"\]/g)];
    if (!part.trim().startsWith(':root')) return false;
    if (/:not\(/.test(part)) return false;
    return conditions.every(([, name, value]) => (name === 'theme' ? theme : style) === value);
  });
}
function parseColor(value) {
  const text = value.trim();
  const hex = /^#([0-9a-f]{3,8})$/i.exec(text);
  if (hex) {
    const digits = hex[1].length <= 4 ? [...hex[1]].map(d => d + d).join('') : hex[1].slice(0, 6);
    return { rgb: [0, 2, 4].map(index => parseInt(digits.slice(index, index + 2), 16)), a: hex[1].length === 8 ? parseInt(hex[1].slice(6, 8), 16) / 255 : 1 };
  }
  const fn = /^(rgba?|color)\(([^)]*)\)$/i.exec(text);
  if (!fn) return null;
  const numbers = (fn[2].match(/-?\d*\.?\d+(?:e-?\d+)?/g) || []).map(Number);
  if (fn[1].toLowerCase() === 'color') {
    if (!/^srgb/i.test(fn[2].trim())) return null;
    return { rgb: numbers.slice(0, 3).map(channel => Math.round(channel * 255)), a: numbers.length > 3 ? numbers[3] : 1 };
  }
  return { rgb: numbers.slice(0, 3), a: numbers.length > 3 ? numbers[3] : 1 };
}
const mix = (a, b, weight) => ({ rgb: a.rgb.map((channel, index) => Math.round(channel * weight + b.rgb[index] * (1 - weight))), a: 1 });
function resolve(value, scope, depth = 0) {
  if (depth > 12) throw new Error('custom property chain too deep: ' + value);
  const text = value.trim();
  const variable = /^var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]+))?\)$/.exec(text);
  if (variable) {
    const next = scope[variable[1]] ?? variable[2];
    if (next === undefined) throw new Error('undefined custom property ' + variable[1]);
    return resolve(next, scope, depth + 1);
  }
  const mixed = /^color-mix\(\s*in srgb\s*,\s*([\s\S]+?)\s+([\d.]+)%\s*,\s*([\s\S]+?)\s*\)$/i.exec(text);
  if (mixed) return mix(resolve(mixed[1], scope, depth + 1), resolve(mixed[3], scope, depth + 1), Number(mixed[2]) / 100);
  const color = parseColor(text);
  if (!color) throw new Error('unsupported colour value: ' + text);
  return color;
}
function scopeFor(theme, style) {
  const scope = {};
  for (const { selector, props } of declarations) if (applies(selector, theme, style)) Object.assign(scope, props);
  return scope;
}
const over = (top, bottom) => top.rgb.map((channel, index) => channel * top.a + bottom[index] * (1 - top.a));
const luminance = rgb => { const [r, g, b] = rgb.map(channel => { const c = channel / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (foreground, background) => { const a = luminance(over(foreground, background)), b = luminance(background); return Number(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2)); };

test('the engine choice rules use shared role tokens only, never a fixed colour', () => {
  const rules = [...sources[0].matchAll(/(\.engine-[^{}]+)\{([^}]*)\}/g)];
  assert.ok(rules.length >= 8, 'engine choice rules are present in style.css');
  for (const [, selector, body] of rules) {
    assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i, `${selector} must stay on role tokens`);
  }
});

test('engine choice text clears 4.5:1 and the selected frame 3:1 in all six theme combinations', t => {
  // Every value is read from the stylesheet, so the check follows the rules instead of a copy of them.
  const body = selector => { const match = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(sources[0]); assert.ok(match, `${selector} rule is present`); return match[1]; };
  const property = (rule, name) => { const match = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(rule); return match ? match[1].trim() : null; };
  const optionRule = body('.engine-option');
  const selectedRule = body('.engine-option:has(input:checked)');
  const optionBackground = property(optionRule, 'background');
  const selectedBackground = property(selectedRule, 'background') || optionBackground;
  const noteToken = /var\((--[\w-]+)\)/.exec(property(body('.engine-option-note'), 'color'))[1];
  const selectedNoteToken = (() => { try { return /var\((--[\w-]+)\)/.exec(property(body('.engine-option:has(input:checked) .engine-option-note'), 'color'))[1]; } catch { return noteToken; } })();
  const frameToken = /var\((--[\w-]+)\)/.exec(property(selectedRule, 'border-color'))[1];
  const rows = [];
  for (const style of ['codex', 'claude', 'dsh']) for (const theme of ['dark', 'light']) {
    const scope = scopeFor(theme, style);
    const canvas = resolve('var(--canvas)', scope).rgb;
    // A translucent fill still sits on the conversation canvas behind the option.
    const surface = over(resolve(optionBackground, scope), canvas);
    const selected = over(resolve(selectedBackground, scope), canvas);
    rows.push({ style, theme,
      name: ratio(resolve('var(--text)', scope), surface),
      note: ratio(resolve(`var(${noteToken})`, scope), surface),
      label: ratio(resolve('var(--tertiary)', scope), canvas),
      selectedName: ratio(resolve('var(--text)', scope), selected),
      selectedNote: ratio(resolve(`var(${selectedNoteToken})`, scope), selected),
      frameOnSelected: ratio(resolve(`var(${frameToken})`, scope), selected),
      frameOnCanvas: ratio(resolve(`var(${frameToken})`, scope), canvas) });
  }
  assert.equal(rows.length, 6);
  t.diagnostic(rows.map(row => `${row.style}/${row.theme} ` + Object.entries(row).filter(([key]) => !['style', 'theme'].includes(key)).map(([key, value]) => `${key}=${value}`).join(' ')).join('\n'));
  for (const row of rows) {
    for (const key of ['name', 'note', 'label', 'selectedName', 'selectedNote']) assert.ok(row[key] >= 4.5, `${row.style}/${row.theme} ${key} ${row[key]}`);
    for (const key of ['frameOnSelected', 'frameOnCanvas']) assert.ok(row[key] >= 3, `${row.style}/${row.theme} ${key} ${row[key]}`);
  }
});
