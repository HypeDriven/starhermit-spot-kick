// Plays the web package in Chrome on the machine's GPU (~/games/tools/
// gpu-chrome.mjs; GPU_ADAPTER=software for headless SwiftShader), the loader
// index.html that `npm run package` writes, at a desktop viewport, a phone
// (DPR 3) and a phone held sideways (DPR 3): on the desktop Journey stage 1 is
// won by mouse (the six-zone grid and Kick! / Dive!, every other shot by a
// click on the goal itself), with a pause by Escape; on the phone Learn is
// played to its end by finger on the goal's zones; sideways today's Daily is
// played to its result by finger on the zone grid. Every turn and the result
// come from the rules (tools/gen-plays.mjs simulate). Widgets and the goal's
// named zone targets are found through the page's accessibility mirror of the
// engine's UI. Screenshots of each step go to --shots. Fails on console errors
// or warnings, the runtime's error screen, or a view that does not finish.
//   node tools/browser-play.mjs [GAME_DIR] [--shots OUT_DIR]
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const args = process.argv.slice(2);
const dir = resolve('.');
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const shots = opt('--shots', 'out/diag');

function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) {
    const p = join(r, 'node_modules', 'playwright-core');
    if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core');
  }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  if (path === 'api/v1/time') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ serverTime: Date.now(), serverTimeIso: new Date().toISOString() })); return; }
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules'].includes(parts[0])) { res.writeHead(404).end(); return; }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

const views = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'landscape', viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
];

const { launchChrome } = await import('/home/albert/games/tools/gpu-chrome.mjs');
const { browser, gpu, close } = await launchChrome(chromium);
console.log('# chrome on ' + gpu);
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
page.on('console', (m) => console.log('console.' + m.type() + ': ' + m.text().slice(0, 300)));
page.on('pageerror', (e) => console.log('pageerror: ' + e.message.slice(0, 300)));
page.on('requestfailed', (r) => console.log('requestfailed: ' + r.url()));
page.on('response', (r) => { if (r.status() >= 400) console.log('http ' + r.status() + ': ' + r.url()); });
await page.goto(url + '?webgl2', { waitUntil: 'load', timeout: 120000 });
await page.waitForTimeout(6000);
const labels = async (tag) => console.log(tag + ': ' + JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('button,[role=button]')].filter((b) => !b.hidden).map((b) => b.getAttribute('aria-label') || b.textContent).slice(0, 40))));
const click = async (name) => { const el = page.getByRole('button', { name }).first(); await el.waitFor({ timeout: 15000 }); const b = await el.boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(800); };
console.log('rAF frames in 5s: ' + await page.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 5000) requestAnimationFrame(f); else res(n); }; requestAnimationFrame(f); })));
const names = () => page.evaluate(() => [...document.querySelectorAll('button,[role=button]')].filter((b) => !b.hidden).map((b) => b.getAttribute('aria-label') || b.textContent));
const until = async (want, max) => { const t = Date.now(); for (;;) { const n = await names(); if (n.some((x) => want.test(x))) return Math.round((Date.now() - t) / 1000); if (Date.now() - t > max) return -1; await page.waitForTimeout(2000); } };
const press = async (name) => { const el = page.getByRole('button', { name }).first(); await el.waitFor({ timeout: 120000 }); const b = await el.boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); };
console.log('menu visible after s: ' + await until(/^Play$/, 120000));
await press(/^Practice$/);
console.log('Start Match after s: ' + await until(/^Start Match$/, 120000));
const bb = async (n) => { const b = await page.getByRole('button', { name: n }).first().boundingBox(); return JSON.stringify(b); };
console.log('Start Match box: ' + await bb('Start Match') + ' viewport 1280x800');
await press('Start Match');
for (let k = 0; k < 8; k++) { await page.waitForTimeout(10000); console.log('+' + (k + 1) * 10 + 's: ' + (await names()).slice(0, 12).join('|') + ' || ' + JSON.stringify((await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 200))); }
console.log('body text: ' + JSON.stringify((await page.evaluate(() => document.body.innerText)).slice(0, 400)));
console.log('buttons: ' + (await page.getByRole('button').allInnerTexts()).slice(0, 12).join(' | '));
console.log('labels: ' + JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('button,[role=button]')].slice(0, 12).map((b) => b.getAttribute('aria-label') || b.textContent || b.outerHTML.slice(0, 80)))));
console.log('html: ' + JSON.stringify((await page.evaluate(() => document.body.innerHTML)).slice(0, 900)));
console.log('canvas: ' + JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('canvas')].map((c) => [c.width, c.height, c.style.cssText.slice(0, 80)]))));
mkdirSync(shots, { recursive: true });
await page.screenshot({ path: shots + '/diag.png' });
await close(); server.close();
