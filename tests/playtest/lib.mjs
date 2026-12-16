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
console.log(`# chrome on ${gpu}`);
// ---- shared playtest harness: `import { start } from './lib.mjs'` ----
// start({ name, viewport, isMobile, hasTouch, deviceScaleFactor }) -> { page, press, labels, text, shot, log, finish }
// The cluster's Chrome is software-rendered: a screen change can take 15-30 s, the 3D canvas screenshots may be
// blank, so every step also logs the engine's DOM mirror (button labels + visible text) that you can read instead.
import { appendFileSync } from 'node:fs';
export async function start(opts) {
  const { launchChrome } = await import('/home/albert/games/tools/gpu-chrome.mjs');
  const { browser, gpu, close } = await launchChrome(chromium);
  const ctx = await browser.newContext({ viewport: opts.viewport, isMobile: !!opts.isMobile, hasTouch: !!opts.hasTouch, deviceScaleFactor: opts.deviceScaleFactor || 1 });
  const page = await ctx.newPage();
  const outDir = `out/playtest/${opts.name}`;
  mkdirSync(outDir, { recursive: true });
  const logFile = `${outDir}/log.txt`;
  const log = (m) => { const line = `[${new Date().toISOString().slice(11, 19)}] ${m}`; console.log(line); appendFileSync(logFile, line + '\n'); };
  log(`chrome on ${gpu}`);
  await page.goto(url, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(() => ['running', 'error'].includes(document.documentElement.dataset.starhermit), null, { timeout: 120000 });
  let n = 0;
  const labels = () => page.evaluate(() => [...document.querySelectorAll('button,[role=button]')].filter((b) => !b.hidden).map((b) => b.getAttribute('aria-label') || b.textContent).filter(Boolean));
  const text = () => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 600));
  const shot = async (tag = '') => { n++; const f = `${outDir}/${String(n).padStart(2, '0')}.png`; await page.screenshot({ path: f }); log(`shot ${f} ${tag} | buttons: ${(await labels()).slice(0, 14).join(' | ')} | text: ${await text()}`); };
  const cdp = opts.hasTouch ? await ctx.newCDPSession(page) : null;
  const find = (name) => page.getByRole('button', { name }).first();
  /** Press a real control by its visible label (string or RegExp); waits up to `wait` ms for it. */
  const press = async (name, wait = 240000) => {
    const el = find(name); await el.waitFor({ timeout: wait });
    const b = await el.boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
    if (cdp) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] }); await page.waitForTimeout(80); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
    else await page.mouse.click(x, y);
    await page.waitForTimeout(300); log(`pressed ${name}`);
  };
  const has = async (re) => (await labels()).some((l) => re.test(l));
  return { page, press, labels, text, shot, log, has, finish: async () => { await close(); server.close(); } };
}
