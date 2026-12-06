// The shared select enhancement is a global side-effect module, so it is exercised against a
// minimal DOM that models only what public/ui/select.js touches. This covers the fallback list
// used by WebViews without `appearance: base-select`: positioning, keyboard, selection,
// scrolling, focus and the long-list row numbering.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

class Node {
  constructor(tag) {
    this.tag = tag.toLowerCase(); this.tagName = tag.toUpperCase();
    this.children = []; this.parentElement = null; this.attributes = {}; this.dataset = {}; this.listeners = {};
    this.style = { setProperty(key, value) { this[key] = value; } };
    this._text = ''; this.className = ''; this.id = ''; this.hidden = false; this.disabled = false;
    this.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this._text = String(value ?? ''); for (const child of this.children) child.parentElement = null; this.children = []; }
  get descendants() { return [this, ...this.children.flatMap(child => child.descendants)]; }
  append(...nodes) {
    for (const node of nodes) {
      if (node.tag === '#fragment') { for (const child of [...node.children]) this.append(child); continue; }
      if (node.parentElement) node.remove();
      node.parentElement = this; this.children.push(node);
    }
  }
  replaceChildren(...nodes) { for (const child of this.children) child.parentElement = null; this.children = []; this._text = ''; this.append(...nodes); }
  remove() { const parent = this.parentElement; if (!parent) return; parent.children.splice(parent.children.indexOf(this), 1); this.parentElement = null; }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  get isConnected() { let node = this; while (node.parentElement) node = node.parentElement; return node === document.body || node === document.documentElement; }
  setAttribute(key, value) { this.attributes[key] = String(value); if (key === 'id') this.id = String(value); if (key === 'class') this.className = String(value); }
  getAttribute(key) { return key in this.attributes ? this.attributes[key] : null; }
  removeAttribute(key) { delete this.attributes[key]; }
  toggleAttribute(key, force) { const next = force === undefined ? !this.getAttribute(key) : !!force; if (next) this.setAttribute(key, ''); else this.removeAttribute(key); return next; }
  addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
  dispatchEvent(event) {
    const next = { ...event, target: this, preventDefault() { next.defaultPrevented = true; }, stopPropagation() { next.stopped = true; } };
    for (const callback of this.listeners[next.type] || []) callback(next);
    return next;
  }
  focus() { document.activeElement = this; }
  scrollIntoView() { this.scrolled = (this.scrolled || 0) + 1; }
  getClientRects() { return this.hidden ? [] : [this.rect]; }
  getBoundingClientRect() { return this.rect; }
  get offsetWidth() { return this.rect.width || 240; }
  get scrollHeight() { return this.children.length * 32; }
  get offsetHeight() { return Math.min(this.scrollHeight, Number.parseFloat(this.style.maxHeight) || Infinity); }
  matches(selector) {
    return selector.split(',').some(part => {
      const text = part.trim();
      if (text === '*') return true;
      if (text === ':disabled') return this.disabled === true;
      const match = /^([a-z]*)((?:\.[\w-]+)*)((?:#[\w-]+)?)((?:\[[^\]]+\])*)$/i.exec(text);
      if (!match) throw new Error('unsupported selector ' + text);
      if (match[1] && this.tag !== match[1].toLowerCase()) return false;
      for (const name of (match[2] || '').split('.').filter(Boolean)) if (!this.className.split(/\s+/).includes(name)) return false;
      if (match[3] && this.id !== match[3].slice(1)) return false;
      for (const attribute of (match[4] || '').match(/\[[^\]]+\]/g) || []) {
        const parsed = /^\[([\w-]+)(?:=(?:"([^"]*)"|([^\]]*)))?\]$/.exec(attribute);
        if (!parsed) throw new Error('unsupported attribute ' + attribute);
        const dataKey = parsed[1].startsWith('data-') ? parsed[1].slice(5).replace(/-(\w)/g, (_, character) => character.toUpperCase()) : null;
        const value = (dataKey && this.dataset[dataKey] !== undefined ? this.dataset[dataKey] : this.getAttribute(parsed[1]));
        if (value === undefined || value === null) return false;
        if (parsed[2] !== undefined && String(value) !== parsed[2]) return false;
        if (parsed[3] !== undefined && String(value) !== parsed[3]) return false;
      }
      return true;
    });
  }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  querySelectorAll(selector) { return this.descendants.slice(1).filter(node => node.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
class Select extends Node {
  constructor() { super('select'); this.multiple = false; this.size = 0; this.selectedIndex = 0; }
  get options() { return this.children.filter(child => child.tag === 'option'); }
}
class Option extends Node {
  constructor(text, value) { super('option'); this._text = text; this.value = value; }
  get index() { return this.parentElement ? this.parentElement.options.indexOf(this) : -1; }
  get label() { return this.getAttribute('label') ?? this.textContent; }
}

const document = {
  documentElement: new Node('html'), body: new Node('body'), listeners: {}, activeElement: null,
  createElement: tag => (tag === 'select' ? new Select() : new Node(tag)),
  createDocumentFragment: () => new Node('#fragment'),
  addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); },
  fire(name, event) {
    const next = { ...event, preventDefault() { next.defaultPrevented = true; }, stopPropagation() { next.stopped = true; } };
    for (const callback of this.listeners[name] || []) callback(next);
    return next;
  },
};
document.documentElement.append(document.body);
document.documentElement.clientWidth = 1280;
document.documentElement.clientHeight = 900;
const window = { listeners: {}, addEventListener(name, callback) { this.listeners[name] = callback; } };
globalThis.document = document;
globalThis.window = window;
globalThis.CSS = { supports: () => false };
globalThis.HTMLSelectElement = Select;
globalThis.MutationObserver = class { observe() {} disconnect() {} };
globalThis.Event = class { constructor(type, init) { this.type = type; Object.assign(this, init); } };
await import('../public/ui/select.js');

const list = () => document.body.querySelector('#app-select-options');
function makeSelect({ labels = [], count = 0, selected = 0, rect = { left: 100, top: 400, right: 340, bottom: 432, width: 240, height: 32 } } = {}) {
  const select = document.createElement('select');
  select.setAttribute('aria-label', '模型');
  select.rect = rect;
  const rows = labels.length ? labels : Array.from({ length: count }, (_, index) => '模型 ' + index);
  for (const [index, text] of rows.entries()) select.append(new Option(text, 'v' + index));
  select.selectedIndex = selected;
  document.body.append(select);
  return select;
}
const open = select => document.fire('pointerdown', { target: select, button: 0 });
const key = (select, name, extra = {}) => document.fire('keydown', { target: select, key: name, ...extra });
const closeAll = () => { if (list()) document.fire('pointerdown', { target: document.body, button: 0 }); };
beforeEach(() => { closeAll(); });

test('opening highlights and scrolls to the selected row, numbers every row and keeps focus on the select', () => {
  const select = makeSelect({ count: 120, selected: 64 });
  open(select);
  const rows = list().querySelectorAll('[role=option]');
  assert.equal(rows.length, 120);
  const active = list().querySelector('[data-active]');
  assert.equal(active.dataset.index, '64');
  assert.equal(active.getAttribute('aria-selected'), 'true');
  assert.equal(active.getAttribute('aria-setsize'), '120');
  assert.equal(active.getAttribute('aria-posinset'), '65');
  assert.ok(active.scrolled >= 1, 'the selected row is scrolled into view');
  assert.equal(select.getAttribute('aria-expanded'), 'true');
  assert.equal(select.getAttribute('aria-activedescendant'), active.id);
  assert.equal(document.activeElement, select);
  closeAll();
});

test('a select near the bottom edge opens upward and a cramped select still gets a usable list inside the viewport', () => {
  const bottom = makeSelect({ count: 60, rect: { left: 100, top: 820, right: 340, bottom: 852, width: 240, height: 32 } });
  open(bottom);
  let current = list();
  const top = Number.parseFloat(current.style.top), height = current.offsetHeight;
  assert.ok(top < 820, 'the list opens above the select');
  assert.ok(top >= 6 && top + height <= 900 - 6, 'the list stays inside the viewport');
  assert.ok(Number.parseFloat(current.style.maxHeight) > 96);
  open(bottom);
  assert.equal(list(), null, 'a second pointer press closes the list');

  document.documentElement.clientHeight = 200;
  const cramped = makeSelect({ count: 60, rect: { left: 100, top: 90, right: 340, bottom: 122, width: 240, height: 32 } });
  open(cramped);
  current = list();
  const crampedTop = Number.parseFloat(current.style.top), crampedHeight = current.offsetHeight;
  assert.ok(Number.parseFloat(current.style.maxHeight) >= 96, 'three rows stay reachable');
  assert.ok(crampedTop >= 6 && crampedTop + crampedHeight <= 200 - 6, 'the list is clamped inside a short viewport');
  document.documentElement.clientHeight = 900;
  closeAll();
});

test('keyboard: Alt+Arrow toggles, type-ahead jumps, Enter commits and focus never leaves the select', () => {
  const select = makeSelect({ labels: ['Alpha', 'Beta', 'Gamma', 'Delta'] });
  const events = [];
  select.addEventListener('input', () => events.push('input'));
  select.addEventListener('change', () => events.push('change'));
  key(select, 'ArrowDown', { altKey: true });
  assert.equal(select.getAttribute('aria-expanded'), 'true');
  key(select, 'g');
  assert.equal(list().querySelector('[data-active]').textContent, 'Gamma');
  key(select, 'ArrowDown');
  assert.equal(list().querySelector('[data-active]').textContent, 'Delta');
  key(select, 'Home');
  assert.equal(list().querySelector('[data-active]').textContent, 'Alpha');
  key(select, 'Enter');
  assert.equal(list(), null);
  assert.equal(select.selectedIndex, 0);
  assert.deepEqual(events, [], 'an unchanged selection commits nothing');
  key(select, 'ArrowDown', { altKey: true });
  key(select, 'End');
  key(select, 'Enter');
  assert.equal(select.selectedIndex, 3);
  assert.deepEqual(events, ['input', 'change']);
  assert.equal(document.activeElement, select, 'focus returns to the select');
  assert.equal(select.getAttribute('aria-expanded'), null);
});

test('Escape and Alt+ArrowUp close the list and restore the select attributes', () => {
  const select = makeSelect({ labels: ['Alpha', 'Beta'] });
  key(select, 'ArrowDown');
  assert.ok(list());
  key(select, 'Escape');
  assert.equal(list(), null);
  assert.equal(select.getAttribute('aria-expanded'), null);
  assert.equal(select.getAttribute('aria-controls'), null);
  assert.equal(select.getAttribute('aria-activedescendant'), null);
  key(select, 'ArrowDown', { altKey: true });
  assert.ok(list());
  key(select, 'ArrowUp', { altKey: true });
  assert.equal(list(), null);
});

test('a disabled option cannot be committed and a disabled select never opens', () => {
  const select = makeSelect({ labels: ['Alpha', 'Beta', 'Gamma'] });
  select.options[1].disabled = true;
  open(select);
  key(select, 'ArrowDown');
  assert.equal(list().querySelector('[data-active]').textContent, 'Gamma', 'arrow navigation skips disabled rows');
  key(select, 'ArrowUp');
  assert.equal(list().querySelector('[data-active]').textContent, 'Alpha');
  closeAll();
  const disabled = makeSelect({ labels: ['Alpha'] });
  disabled.disabled = true;
  open(disabled);
  assert.equal(list(), null);
  assert.equal(disabled.getAttribute('aria-expanded'), null);
});
