import {mountStatPopover} from './stat-popover.js';
export {encodeAnnotationMessage, readAnnotationMessage, replaceAnnotationPrompt} from '../annotation-message.js';

// There is one disclosure for the document. Only its visible contents hold a
// quote, even if a long transcript contains many references to the same text.
const previews = new WeakMap();
function recordPreview(document) {
  let preview = previews.get(document);
  if (preview) return preview;
  const panel = document.createElement('section');
  panel.className = 'annotation-preview';
  panel.id = 'annotation-record-preview';
  panel.setAttribute('role', 'region');
  function part(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    panel.append(node);
    return node;
  }
  const title = part('strong', 'annotation-preview-title');
  const close = part('button', 'annotation-preview-close');
  close.type = 'button';
  close.textContent = '关闭';
  const location = part('div', 'annotation-preview-location');
  const excerptLabel = part('div', 'annotation-preview-label');
  excerptLabel.textContent = '所选文本';
  const excerpt = part('blockquote', 'annotation-preview-excerpt');
  const commentLabel = part('div', 'annotation-preview-label');
  commentLabel.textContent = '用户评论';
  const comment = part('p', 'annotation-preview-comment');
  let observer;
  const popover = mountStatPopover(null, panel, {
    focusOnOpen: close,
    onOpen() {
      const Observer = document.defaultView.MutationObserver;
      if (Observer) {
        observer = new Observer(() => { if (!popover.anchor?.isConnected) popover.close(); });
        observer.observe(document.body, {childList:true, subtree:true});
      }
    },
    onClose() {
      observer?.disconnect();
      excerpt.textContent = comment.textContent = location.textContent = '';
    },
  });
  close.addEventListener('click', () => popover.close(true));
  document.body.append(panel);
  preview = (button, index, record) => {
    if (popover.anchor === button) { popover.close(true); return; }
    title.textContent = '批注 ' + index;
    panel.setAttribute('aria-label', title.textContent);
    excerpt.textContent = record?.text || '';
    excerptLabel.hidden = excerpt.hidden = !record?.text;
    comment.textContent = record ? record.annotation || '' : '当前历史中找不到这条批注。';
    comment.hidden = !comment.textContent;
    commentLabel.hidden = !record?.annotation;
    const source = record?.source;
    const lines = source?.startLine ? ':' + source.startLine + (source.endLine && source.startLine !== source.endLine ? '–' + source.endLine : '') : '';
    location.textContent = typeof source?.path === 'string' ? source.path + lines + (source.side === 'old' ? '（修改前）' : '') : '';
    location.hidden = !location.textContent;
    popover.show(button);
  };
  previews.set(document, preview);
  return preview;
}

export function annotationChip(document, index, record) {
  const button = document.createElement('button');
  button.className = 'annotation-reference';
  button.type = 'button';
  button.append(document.createTextNode('批注 '));
  const number = document.createElement('span');
  number.className = 'annotation-reference-number';
  number.textContent = String(index);
  button.append(number);
  button.setAttribute('aria-label', '查看批注 ' + index);
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', () => {
    const show = recordPreview(document);
    button.setAttribute('aria-controls', 'annotation-record-preview');
    show(button, index, typeof record === 'function' ? record() : record);
  });
  return button;
}

export function annotationChips(document, records) {
  const row = document.createElement('div');
  row.className = 'message-annotations';
  records.forEach((record, i) => row.append(annotationChip(document, i + 1, record)));
  return row;
}
