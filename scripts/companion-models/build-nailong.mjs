import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const authoring = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(authoring, '..', '..');
const source = path.join(authoring, 'nailong');
const companion = path.join(project, 'desktop', 'Companion');
const temporary = path.join(project, '.tmp', 'companion-models');
await mkdir(temporary, { recursive: true });
const work = await mkdtemp(path.join(temporary, 'nailong-'));
const fitted = path.join(work, 'fitted');
const tiles = path.join(work, 'tiles');
await mkdir(tiles);
const inspect = process.argv.includes('--inspect');
const previews = process.argv.includes('--previews');
const { nailong: clips } = JSON.parse(await readFile(path.join(companion, 'clips.json'), 'utf8'));

function python(script, ...args) {
  execFileSync(process.env.PYTHON || 'python', [script, ...args], { stdio: 'inherit', windowsHide: true });
}

python(path.join(source, 'reconstruct.py'), fitted);
python(path.join(source, 'seated.py'), fitted);

// Serve only the scene and its inputs while Chromium renders the fixed view.
const routes = [
  ['/nailong/fitted/', fitted],
  ['/node_modules/three/', path.join(authoring, 'node_modules', 'three')],
];
const types = {
  '.png': 'image/png',
  '.mjs': 'text/javascript',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.html': 'text/html',
};
const server = createServer(async (req, res) => {
  try {
    const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    let file;
    if (name === '/nailong/clips.json') {
      file = path.join(companion, 'clips.json');
    } else if (
      [
        '/nailong/index.html',
        '/nailong/rig.mjs',
        '/nailong/actions.mjs',
        '/nailong/props.mjs',
        '/nailong/forelimbs.mjs',
      ].includes(name)
    ) {
      file = path.join(source, path.basename(name));
    } else {
      for (const [prefix, base] of routes) {
        if (!name.startsWith(prefix)) continue;
        const resolved = path.resolve(base, name.slice(prefix.length));
        if (resolved.startsWith(base + path.sep)) file = resolved;
        break;
      }
    }
    if (!file || !Object.hasOwn(types, path.extname(file))) {
      res.writeHead(404).end();
      return;
    }
    const bytes = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] }).end(bytes);
  } catch (error) {
    res.writeHead(error.code === 'ENOENT' ? 404 : 400).end();
  }
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));

let browser;
try {
  const executable = process.env.CHROMIUM_PATH;
  browser = await chromium.launch({
    ...(executable ? { executablePath: executable } : { channel: 'chrome' }),
    headless: true,
    args: ['--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (error) => console.error(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/nailong/index.html`);
  await page.waitForFunction(() => window.ready === true);
  const gaps = new Map();
  async function frame(action, seconds, filename) {
    const result = await page.evaluate(
      ([pose, t]) => ({ data: window.actionFrame(pose, t), gaps: window.contactGaps() }),
      [action, seconds]
    );
    if (result.gaps.length) gaps.set(action, Math.max(gaps.get(action) || 0, ...result.gaps));
    await writeFile(filename, Buffer.from(result.data, 'base64'));
  }
  for (const [name, clip] of Object.entries(clips)) {
    const dest = path.join(tiles, name);
    await mkdir(dest);
    let time = 0;
    for (const [i, ms] of clip.ms.entries()) {
      if (!inspect || [0, Math.floor(clip.ms.length / 2)].includes(i))
        await frame(name, time / 1000, path.join(dest, i + '.png'));
      time += ms;
    }
    if (previews) {
      const sequence = path.join(work, 'frames', name);
      await mkdir(sequence, { recursive: true });
      for (let i = 0; i < Math.round((time * 30) / 1000); i++)
        await frame(name, i / 30, path.join(sequence, String(i).padStart(3, '0') + '.png'));
    }
  }
  for (const [name, gap] of gaps) {
    console.log(name, 'maximum hand-target gap in 500 px source:', gap.toFixed(2));
    if (!inspect && gap > 2) throw new Error(`${name} hand cannot reach its contact point`);
  }
  // The exporter reads its GLB back and checks the animations, wrist and seated controls.
  if (!inspect) {
    const model = Buffer.from(await page.evaluate(() => window.exportModel()), 'base64');
    await writeFile(path.join(work, 'nailong.glb'), model);
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
python(path.join(authoring, 'contact-sheet.py'), work);

if (!inspect) {
  python(path.join(authoring, 'pack-actions.py'), work, ...(previews ? ['--previews'] : []));
  await mkdir(path.join(companion, 'Art', 'Motion'), { recursive: true });
  await mkdir(path.join(project, 'public', 'ui', 'companions'), { recursive: true });
  for (const sheet of new Set(Object.values(clips).map((c) => c.sheet))) {
    const name = (sheet === 'reactions' ? 'nailong' : 'nailong-' + sheet) + '.png';
    for (const kind of ['Art', 'Art/Motion'])
      await rename(path.join(work, kind, name), path.join(companion, kind, name));
  }
  await rename(path.join(work, 'nailong.glb'), path.join(source, 'nailong.glb'));
  await rename(path.join(work, 'nailong.webp'), path.join(project, 'public/ui/companions/nailong.webp'));
}
console.log('Render workspace:', work);
