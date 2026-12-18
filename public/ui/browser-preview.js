// The preview is a separate native WebView. No page receives the app's bridge.

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

export function dataUrlToPngFile(dataUrl, filename = 'preview-annotation.png') {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) return null;
  try {
    const raw = atob(dataUrl.slice(PNG_DATA_URL_PREFIX.length));
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    if (!bytes.length) return null;
    return new File([bytes], filename, { type: 'image/png', lastModified: Date.now() });
  } catch {
    return null;
  }
}

export function browserAnnotationLabel(annotation) {
  const elements = Array.isArray(annotation?.elements) ? annotation.elements : [];
  const regions = Array.isArray(annotation?.regions) ? annotation.regions : [];
  const strokes = Array.isArray(annotation?.strokes) ? annotation.strokes : [];
  if (elements.length === 1) {
    const el = elements[0]?.element || {};
    if (el.componentName) return `<${el.componentName}>`;
    return el.label || (el.tagName ? `<${el.tagName}>` : '网页元素');
  }
  if (elements.length > 1) return `${elements.length} 个网页元素`;
  if (regions.length) return regions.length > 1 ? `${regions.length} 个框选区域` : '框选区域';
  if (strokes.length) return `手绘批注 (${strokes.length})`;
  return '网页批注';
}

export function formatBrowserAnnotation(annotation) {
  const lines = [];
  const pageUrl = typeof annotation?.pageUrl === 'string' ? annotation.pageUrl.trim() : '';
  const pageTitle = typeof annotation?.pageTitle === 'string' ? annotation.pageTitle.trim() : '';
  const elements = Array.isArray(annotation?.elements) ? annotation.elements : [];
  const regions = Array.isArray(annotation?.regions) ? annotation.regions : [];
  const strokes = Array.isArray(annotation?.strokes) ? annotation.strokes : [];
  const styleChanges = Array.isArray(annotation?.styleChanges) ? annotation.styleChanges : [];

  lines.push('[Browser Preview Annotation]');
  if (pageUrl) lines.push(`Page: ${pageUrl}${pageTitle ? ` (${pageTitle})` : ''}`);
  if (annotation?.viewport?.width && annotation?.viewport?.height) {
    lines.push(`Viewport: ${annotation.viewport.width}x${annotation.viewport.height} @${annotation.viewport.dpr || 1}x`);
  }

  for (const [index, entry] of elements.entries()) {
    const el = entry?.element || {};
    const head = elements.length > 1 ? `Element #${index + 1}` : 'Element';
    const meta = [el.tagName ? `<${el.tagName}>` : '', el.componentName ? `Component: ${el.componentName}` : ''].filter(Boolean).join(' · ');
    lines.push('');
    lines.push(`${head}${meta ? ': ' + meta : ''}`);
    if (el.selector) lines.push(`Selector: ${el.selector}`);
    if (el.source?.fileName) {
      const loc = [el.source.fileName, el.source.lineNumber, el.source.columnNumber].filter(v => v != null).join(':');
      lines.push(`Source: ${loc}`);
    }
    if (entry?.rect?.width || entry?.rect?.height) {
      lines.push(`Rect: x=${Math.round(entry.rect.x || 0)}, y=${Math.round(entry.rect.y || 0)}, w=${Math.round(entry.rect.width || 0)}, h=${Math.round(entry.rect.height || 0)}`);
    }
    if (el.textSnippet) lines.push(`Text: ${el.textSnippet}`);
    if (el.styles) lines.push(`Computed styles: ${el.styles}`);
    if (el.htmlPreview) lines.push(`HTML:\n${el.htmlPreview}`);
  }

  if (styleChanges.length) {
    lines.push('');
    lines.push('Requested CSS edits (live-previewed in browser):');
    for (const change of styleChanges) {
      const target = change.selector ? ` (${change.selector})` : '';
      lines.push(`- ${change.property}: ${change.previousValue || '(unset)'} -> ${change.value}${target}`);
    }
  }

  if (regions.length) {
    lines.push('');
    lines.push(`Marked regions (${regions.length}): ` + regions.map((r, i) =>
      `#${i + 1} (${Math.round(r.rect?.x || 0)}, ${Math.round(r.rect?.y || 0)}, ${Math.round(r.rect?.width || 0)}x${Math.round(r.rect?.height || 0)})`
    ).join('; '));
  }

  if (strokes.length) {
    lines.push(`Freehand drawings: ${strokes.length} stroke(s) visible on the attached annotated screenshot.`);
  }

  return lines.join('\n').slice(0, 14000);
}

export function mountBrowserPreview({ button, host, state, api, confirm, notice, prompt, onAnnotation, onScreenshot }) {
  const pending = new Map();
  let sharedThread = null, sharedOrigin = null, previewOpen = false;
  button.addEventListener('click', () => host?.postMessage({ type: 'browserPreview', action: previewOpen ? 'close' : 'open' }));

  function revoke() {
    sharedThread = null; sharedOrigin = null;
    for (const id of pending.keys()) void finish(id, null, '已关闭网页预览或切换对话。');
  }

  async function finish(id, data, reason) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id); clearTimeout(entry.timer);
    const { request } = entry;
    const ok = !!data && request.params.threadId === state.thread?.id && state.desktop && !state.lan;
    const contentItems = [{ type: 'inputText', text: ok ? data.info : reason || '网页预览未授权。' }];
    if (ok) contentItems.push({ type: 'inputImage', imageUrl: data.image });
    try {
      await api('/api/respond', { id: request.id, bridgeRequestToken: request.bridgeRequestToken, result: { success: ok, contentItems } });
    } catch (error) {
      if (error.code !== 'STALE_APPROVAL') notice('返回网页预览失败。' + error.message, true);
    }
  }

  async function inspect(request, id) {
    const { threadId, arguments: args } = request.params;
    if (!host || !threadId || threadId !== state.thread?.id || !state.desktop || state.lan) return finish(id, null, '请在电脑上打开该对话。');
    const { url = '', selector = '', delayMs = 0 } = args || {};
    if (typeof url !== 'string' || url.length > 2048 || typeof selector !== 'string' || selector.length > 512 || !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 3000)
      return finish(id, null, '预览参数无效。');
    let origin = '';
    if (url) {
      let target;
      try { target = new URL(url); } catch { return finish(id, null, '预览地址无效。'); }
      if (!['http:', 'https:'].includes(target.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) || target.username || target.password || target.port === location.port)
        return finish(id, null, '仅可打开本机开发网址。外部网页请用户手动打开。');
      origin = target.origin;
    }
    if (!sharedThread || threadId !== sharedThread || origin && origin !== sharedOrigin) {
      const accepted = await confirm('允许当前对话查看' + (origin || '当前预览页') + '的网页截图、布局和动效信息？关闭预览或切换对话后停止共享。', { titleText: '共享网页预览', acceptText: '允许查看' });
      if (!accepted || !pending.has(id) || threadId !== state.thread?.id) return finish(id, null, '用户未共享网页预览。');
      sharedThread = threadId; sharedOrigin = origin;
    }
    host.postMessage({ type: 'browserPreview', action: 'inspect', id, url, selector, delayMs, origin: sharedOrigin });
  }

  function handle(request) {
    if (request.method !== 'item/tool/call' || request.params?.tool !== 'codecang_browser' || request.params.namespace) return false;
    const id = request.bridgeRequestToken;
    if (!pending.has(id)) {
      const timer = setTimeout(() => finish(id, null, '预览请求超时。'), 60000);
      pending.set(id, { request, timer });
      void inspect(request, id).catch(() => finish(id, null, '无法开启网页预览。'));
    }
    return true;
  }

  host?.addEventListener('message', ({ data }) => {
    if (!state.desktop || state.lan) return;
    if (data?.type === 'previewClosed') { previewOpen = false; button.setAttribute('aria-pressed', 'false'); revoke(); }
    if (data?.type === 'previewOpened') { previewOpen = true; button.setAttribute('aria-pressed', 'true'); }
    if (data?.type === 'previewResult' && pending.has(data.id)) {
      if (data.error) { sharedThread = null; sharedOrigin = null; void finish(data.id, null, data.error); return; }
      if (!sharedOrigin) sharedOrigin = data.origin;
      void finish(data.id, data);
    }
    if (data?.type === 'previewScreenshot' && typeof data.screenshotDataUrl === 'string') {
      const file = dataUrlToPngFile(data.screenshotDataUrl, `browser-screenshot-${Date.now().toString(36)}.png`);
      if (!file) { notice('无法解析网页截图。', true); return; }
      onScreenshot?.(file, data);
      return;
    }
    if (data?.type === 'previewAnnotation' && data.annotation && typeof data.annotation === 'object') {
      const annotation = data.annotation;
      const text = formatBrowserAnnotation(annotation);
      const label = browserAnnotationLabel(annotation);
      const styleCount = Array.isArray(annotation.styleChanges) ? annotation.styleChanges.length : 0;
      const screenshotFile = typeof data.screenshotDataUrl === 'string'
        ? dataUrlToPngFile(data.screenshotDataUrl, `preview-annotation-${annotation.id || Date.now().toString(36)}.png`)
        : null;
      if (onAnnotation) {
        void onAnnotation({
          id: annotation.id,
          label,
          styleCount,
          source: annotation.pageUrl || '网页预览',
          text,
          note: typeof annotation.comment === 'string' ? annotation.comment.trim() : '',
          screenshotFile,
          submitMode: data.submitMode === 'send' ? 'send' : 'attach',
        });
      } else {
        const fallback = text + (annotation.comment ? '\n\n' + annotation.comment : '') + '\n';
        if (prompt.disabled || prompt.value.length + fallback.length + 1 > prompt.maxLength) {
          notice('请先处理输入框中的内容，再添加批注。', true); return;
        }
        prompt.value += (prompt.value ? '\n' : '') + fallback;
        prompt.dispatchEvent(new Event('input', { bubbles: true }));
        prompt.focus();
      }
      return;
    }
    if (data?.type === 'previewSelection' && typeof data.info === 'string') {
      const text = '【网页元素】' + data.info + '\n';
      if (prompt.disabled || prompt.value.length + text.length + 1 > prompt.maxLength) { notice('请先处理输入框中的内容，再选择元素。', true); return; }
      prompt.value += (prompt.value ? '\n' : '') + text;
      prompt.dispatchEvent(new Event('input', { bubbles: true })); prompt.focus();
    }
  });

  return { handle, revoke };
}
