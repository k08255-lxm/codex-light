import test from 'node:test';
import assert from 'node:assert/strict';
import { browserAnnotationLabel, dataUrlToPngFile, formatBrowserAnnotation, mountBrowserPreview } from '../public/ui/browser-preview.js';

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('dataUrlToPngFile decodes PNG data URLs and rejects invalid inputs', async () => {
  const file = dataUrlToPngFile(TINY_PNG, 'shot.png');
  assert.ok(file instanceof File);
  assert.equal(file.name, 'shot.png');
  assert.equal(file.type, 'image/png');
  assert.ok(file.size > 0);
  assert.equal(dataUrlToPngFile('data:image/jpeg;base64,AAAA'), null);
  assert.equal(dataUrlToPngFile('not-a-data-url'), null);
});

test('formatBrowserAnnotation formats elements, React components, CSS style diffs, regions, and strokes cleanly', () => {
  const annotation = {
    id: 'ann-1',
    pageUrl: 'http://localhost:5173/dashboard',
    pageTitle: 'Dashboard',
    comment: 'Make the CTA rounder and darker',
    viewport: { width: 1280, height: 800, dpr: 2 },
    elements: [{
      id: 'el-1',
      rect: { x: 100, y: 200, width: 140, height: 42 },
      element: {
        tagName: 'button',
        label: 'button.cta',
        selector: '#hero > button.cta',
        componentName: 'HeroActionButton',
        source: { fileName: 'src/Hero.tsx', lineNumber: 42, columnNumber: 8 },
        textSnippet: 'Get Started',
        styles: 'background-color: rgb(59, 130, 246); border-radius: 6px',
        htmlPreview: '<button class="cta">Get Started</button>',
      },
    }],
    regions: [{ id: 'reg-1', rect: { x: 10, y: 20, width: 300, height: 100 } }],
    strokes: [{ id: 's-1', color: '#3b82f6', pointCount: 12 }],
    styleChanges: [{ targetId: 'el-1', selector: '#hero > button.cta', property: 'border-radius', previousValue: '6px', value: '999px' }],
  };

  assert.equal(browserAnnotationLabel(annotation), '<HeroActionButton>');
  const formatted = formatBrowserAnnotation(annotation);
  assert.match(formatted, /Page: http:\/\/localhost:5173\/dashboard \(Dashboard\)/);
  assert.match(formatted, /Component: HeroActionButton/);
  assert.match(formatted, /Source: src\/Hero\.tsx:42:8/);
  assert.match(formatted, /Selector: #hero > button\.cta/);
  assert.match(formatted, /border-radius: 6px -> 999px/);
  assert.match(formatted, /Marked regions \(1\)/);
  assert.match(formatted, /Freehand drawings: 1 stroke/);
});

test('mountBrowserPreview routes previewAnnotation and previewScreenshot to composer callbacks instead of dumping JSON into prompt', async () => {
  const listeners = new Map();
  const host = {
    posted: [],
    postMessage(msg) { this.posted.push(msg); },
    addEventListener(type, fn) { listeners.set(type, fn); },
  };
  const button = { attrs: {}, clickHandler: null, addEventListener(type, fn) { if (type === 'click') this.clickHandler = fn; }, setAttribute(k, v) { this.attrs[k] = v; } };
  const prompt = { value: '', maxLength: 100000, disabled: false, dispatchEvent() {}, focus() {} };
  const receivedAnnotations = [];
  const receivedScreenshots = [];

  mountBrowserPreview({
    button,
    host,
    state: { desktop: true, lan: false, thread: null },
    api: async () => ({}),
    confirm: async () => true,
    notice() {},
    prompt,
    onAnnotation: item => receivedAnnotations.push(item),
    onScreenshot: file => receivedScreenshots.push(file),
  });

  const emit = data => listeners.get('message')({ data });
  button.clickHandler();
  assert.deepEqual(host.posted.at(-1), { type: 'browserPreview', action: 'open' });
  emit({ type: 'previewOpened' });
  assert.equal(button.attrs['aria-pressed'], 'true');
  button.clickHandler();
  assert.deepEqual(host.posted.at(-1), { type: 'browserPreview', action: 'close' });
  emit({ type: 'previewClosed' });
  assert.equal(button.attrs['aria-pressed'], 'false');
  emit({
    type: 'previewAnnotation',
    submitMode: 'send',
    screenshotDataUrl: TINY_PNG,
    annotation: {
      id: 'ann-42',
      pageUrl: 'http://localhost:3000',
      pageTitle: 'App',
      comment: 'Fix padding',
      elements: [{ id: 'el-1', rect: { x: 1, y: 2, width: 50, height: 20 }, element: { tagName: 'div', label: 'div.card', selector: '.card', htmlPreview: '<div class="card"></div>', styles: '' } }],
      regions: [],
      strokes: [],
      styleChanges: [{ targetId: 'el-1', selector: '.card', property: 'padding', previousValue: '4px', value: '16px' }],
    },
  });

  assert.equal(prompt.value, '', 'prompt textarea is never polluted with raw JSON');
  assert.equal(receivedAnnotations.length, 1);
  assert.equal(receivedAnnotations[0].label, 'div.card');
  assert.equal(receivedAnnotations[0].styleCount, 1);
  assert.equal(receivedAnnotations[0].note, 'Fix padding');
  assert.equal(receivedAnnotations[0].submitMode, 'send');
  assert.ok(receivedAnnotations[0].screenshotFile instanceof File);

  emit({ type: 'previewScreenshot', pageUrl: 'http://localhost:3000', pageTitle: 'App', screenshotDataUrl: TINY_PNG });
  assert.equal(receivedScreenshots.length, 1);
  assert.ok(receivedScreenshots[0] instanceof File);
});
