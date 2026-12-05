// DOM offsets stay relative to each original message, even when its Markdown
// contains buttons or a folded process sits between two selected passages.
const controls = 'button:not(.md-file-link), input, textarea, select, summary, [contenteditable="true"], [hidden], [aria-hidden="true"], .hidden, .md-code-header, .long-text-bar, .message-tag, .message-media';
const block = 'p, h1, h2, h3, h4, h5, h6, li, pre, td, th, div, blockquote';
const element = node => node.nodeType === 1 ? node : node.parentElement;
const plain = text => text.replace(/\s/g, '');

// Browsers drag a hyperlink or activate a file button when a mouse selection
// starts inside its label. Preserve ordinary clicks and native touch selection.
export function enableLinkSelection(document) {
  const linkSelector='#messages .message-text :is(a[href],button.md-file-link)';
  let gesture=null, suppressClick=null;
  function point(event) {
    const {clientX:x,clientY:y}=event;
    const caret=document.caretPositionFromPoint?.(x,y);
    if(caret)return [caret.offsetNode,caret.offset];
    const range=document.caretRangeFromPoint?.(x,y);
    if(range)return [range.startContainer,range.startOffset];
  }
  document.addEventListener('pointerdown',event=>{
    gesture=null;suppressClick=null;
    if(event.pointerType!=='mouse'||event.button!==0||event.shiftKey||event.ctrlKey||event.metaKey||event.altKey)return;
    const link=event.target.closest?.(linkSelector);
    if(!link)return;
    const anchor=point(event);
    if(anchor&&link.contains(anchor[0]))gesture={link,anchor,x:event.clientX,y:event.clientY,id:event.pointerId};
  },true);
  document.addEventListener('dragstart',event=>{
    if(gesture?.link.contains(event.target))event.preventDefault();
  },true);
  document.addEventListener('pointermove',event=>{
    if(!gesture||gesture.id!==event.pointerId||event.buttons!==1)return;
    if(!gesture.moved&&Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)<4)return;
    const focus=point(event);
    if(!focus||!element(focus[0])?.closest('#messages')||!gesture.link.isConnected)return;
    gesture.moved=true;
    document.getSelection().setBaseAndExtent(...gesture.anchor,...focus);
    event.preventDefault();
  },true);
  document.addEventListener('pointerup',event=>{
    if(gesture?.id===event.pointerId){suppressClick=gesture.moved?gesture.link:null;gesture=null;}
  },true);
  document.addEventListener('pointercancel',()=>{gesture=null;suppressClick=null;},true);
  document.addEventListener('click',event=>{
    if(event.detail>0&&suppressClick?.contains(event.target)){event.preventDefault();event.stopPropagation();}
    suppressClick=null;
  },true);
}

function readPassage(owner, selected) {
  if (owner.closest('[hidden], details:not([open])') || !owner.getClientRects().length) return;
  const doc = owner.ownerDocument;
  const walker = doc.createTreeWalker(owner, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!selected.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      if (node.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
      if (node.matches(controls)) return NodeFilter.FILTER_REJECT;
      return node.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  let text = '', previousBlock, range;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 1) { if (range) text += '\n'; continue; }
    const from = node === selected.startContainer ? selected.startOffset : 0;
    const to = node === selected.endContainer ? selected.endOffset : node.length;
    if (from >= to) continue;
    const current = node.parentElement.closest(block);
    if (range && current !== previousBlock) {
      const cells = current?.closest('tr');
      if (cells && cells === previousBlock?.closest('tr')) text += '\t';
      else if (current?.matches('p,h1,h2,h3,h4,h5,h6') || previousBlock?.matches('p,h1,h2,h3,h4,h5,h6')) text += '\n\n';
      else text += '\n';
    }
    if (!range) { range = doc.createRange(); range.setStart(node, from); }
    range.setEnd(node, to);
    previousBlock = current;
    text += node.data.slice(from, to);
  }
  if (text.trim()) return {owner, range, text};
}

function passages(selected, selector = '.message-text') {
  const root = element(selected.commonAncestorContainer);
  const single = root?.closest(selector);
  const owners = single ? [single] : root?.querySelectorAll(selector) || [];
  const result = [];
  for (const owner of owners) {
    if (!selected.intersectsNode(owner)) continue;
    const passage = readPassage(owner, selected);
    if (passage) result.push(passage);
  }
  return result;
}

function messageEnd(passage, start) {
  const {owner,range} = passage, prefix = range.cloneRange();
  prefix.selectNodeContents(owner);
  prefix.setEnd(start ? range.startContainer : range.endContainer, start ? range.startOffset : range.endOffset);
  return {itemId:owner.closest('[data-item-id]')?.dataset.itemId, turnId:owner.closest('[data-turn-id]')?.dataset.turnId, offset:prefix.toString().length};
}

function ordinaryProse(range, selector) {
  const common = element(range.commonAncestorContainer);
  return common?.closest(selector) && ![...common.querySelectorAll(controls)].some(node => range.intersectsNode(node));
}

export function readMessageSelection(selected) {
  const start = element(selected.startContainer), end = element(selected.endContainer);
  if (!start?.closest('#messages') || !end?.closest('#messages')) return;
  const parts = passages(selected);
  if (!parts.length) return;
  const first = parts[0], last = parts.at(-1);
  const from = messageEnd(first,true), to = messageEnd(last,false);
  const text = ordinaryProse(selected,'.message-text') ? start.ownerDocument.getSelection().toString() : parts.map(part => part.text).join('\n\n');
  if (!from.itemId || !to.itemId || !text.trim()) return;
  return {
    text, anchor:first.owner, range:first.range,
    itemId:from.itemId, turnId:from.turnId, startOffset:from.offset, endOffset:to.offset,
    ...(first !== last ? {endItemId:to.itemId, endTurnId:to.turnId} : {}),
    parts,
  };
}

// Preserve native copy within a message or a tool result. For a passage that
// crosses timeline controls, emit both clipboard formats from the same slices.
export function copyMessageSelection(event) {
  if (event.defaultPrevented || !event.clipboardData || element(event.target)?.closest('input,textarea,[contenteditable="true"]')) return;
  const doc = event.currentTarget, selection = doc.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const start = element(range.startContainer), end = element(range.endContainer);
  const transcript = start?.closest('#messages,.agent-inspector-content');
  if (!transcript || !transcript.contains(end) || start.closest('[data-selection-source]') || end.closest('[data-selection-source]')) return;
  const selector = transcript.id === 'messages' ? '.message-text' : '.agent-markdown';
  if (ordinaryProse(range,selector)) return;
  const parts = passages(range,selector);
  if (!parts.length) return;
  const html = doc.createElement('div');
  for (const part of parts) {
    const section = doc.createElement('div'), fragment = part.range.cloneContents();
    fragment.querySelectorAll(controls).forEach(node => node.remove());
    section.append(fragment); html.append(section);
  }
  event.clipboardData.setData('text/plain', parts.map(part => part.text).join('\n\n'));
  event.clipboardData.setData('text/html', html.innerHTML);
  event.preventDefault();
}

function endpoint(document, itemId, turnId, offset, start) {
  const turn = turnId ? '[data-turn-id="' + CSS.escape(turnId) + '"] ' : '';
  const owner = document.querySelector('#messages ' + turn + '[data-item-id="' + CSS.escape(itemId) + '"] .message-text');
  if (!owner || !Number.isSafeInteger(offset) || offset < 0) return;
  const walker = document.createTreeWalker(owner, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (start ? offset < node.length : offset <= node.length) return [node, offset];
    offset -= node.length;
  }
}

export function messageRanges(document, ref) {
  if (!ref.itemId) return [];
  const first = endpoint(document, ref.itemId, ref.turnId, ref.startOffset, true);
  const last = endpoint(document, ref.endItemId || ref.itemId, ref.endTurnId || ref.turnId,
    ref.endOffset ?? ref.startOffset + ref.text.length, false);
  if (!first || !last) return [];
  const range = document.createRange(); range.setStart(...first); range.setEnd(...last);
  const parts = passages(range);
  if (parts.map(part => part.text).join('\n\n') === ref.text) return parts.map(part => part.range);
  // Earlier single-message records used the unfiltered native text.
  return !ref.endItemId && parts.length && plain(range.toString()) === plain(ref.text) ? [range] : [];
}
