import { start } from './lib.mjs';
const t0 = Date.now();
const h = await start({ name: 'casual', viewport: { width: 1440, height: 900 } });
const { press, shot, log, labels, has, text, page } = h;
const el = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';
let clicks = 0, firstKick = null;
const P = async (n, w) => { await press(n, w); clicks++; };
const tryP = async (n, w = 3000) => { try { await press(n, w); clicks++; return true; } catch { return false; } };
const ZONES = ['Left high','Center high','Right high','Left low','Center low','Right low'];
const sleep = (ms) => page.waitForTimeout(ms);
let shots = 0;
const maybeShot = async (t) => { if (shots++ % 3 === 0) try { await shot(t); } catch (e) { log('shot fail ' + e.message); } };

// plays until Kick/Dive vanish for good; returns when a results-ish screen appears
async function playMatch(name, maxTurns = 40) {
  let replayUsed = false;
  for (let i = 0; i < maxTurns; i++) {
    let L = [];
    const deadline = Date.now() + (i === 0 ? 540000 : 240000); let lastRe = 0;
    let act = null;
    while (Date.now() < deadline) {
      L = await labels();
      if (L.some((l) => /^Kick!/.test(l))) { act = 'Kick!'; break; }
      if (L.some((l) => /^Dive!/.test(l))) { act = 'Dive!'; break; }
      if (L.some((l) => /Main menu|Play again|Rematch|Back to menu|^Menu/i.test(l)) && !L.some((l) => ZONES.includes(l))) { act = 'END'; break; }
      if (i === 0 && Date.now() - lastRe > 90000 && L.includes('Start Match')) { lastRe = Date.now(); log('re-press Start Match'); await tryP('Start Match', 2000); }
      await sleep(2000);
    }
    log(`${name} turn ${i} act=${act} t=${el()}`);
    if (!act || act === 'END') { await shot(name + ' end'); return act; }
    if (firstKick === null) { firstKick = { clicks, t: el() }; log(`FIRST KICK PANEL clicks=${clicks} t=${el()}`); }
    const z = ZONES[Math.floor(Math.random() * 6)];
    await tryP(z, 5000);
    if (act === 'Dive!') await tryP(/on.?time/i, 1500);
    await tryP(act, 5000);
    { const d2 = Date.now() + 240000; while (Date.now() < d2) { await sleep(3000); const L3 = await labels(); if (!L3.some((l) => l.startsWith(act))) break; } }
    await sleep(3000);
    if (!replayUsed && i >= 1) {
      const L2 = await labels(); const r = L2.find((l) => /↺|replay kick/i.test(l));
      if (r) { replayUsed = true; log('replay button label: ' + r); await tryP(r, 2000); await sleep(8000); await shot('replay kick'); }
    }
    await maybeShot(`${name} t${i}`);
  }
  return 'MAX';
}
async function toMenu() { if (!(await has(/Main menu|^Menu|Back/i))) { await tryP(/^Pause/, 5000); await sleep(2000); await tryP(/Quit|Leave|Exit|Main menu|Menu/i, 5000); await sleep(3000); } if (!(await tryP(/Main menu|^Menu|Back/i, 20000))) log('no menu btn: ' + (await labels()).join('|')); await sleep(3000); }

try { await shot('menu'); } catch {}
try {
  await P('Play'); await P('Start Match'); log('started t=' + el());
  log('Quick result: ' + await playMatch('quick'));
  log('text: ' + await text());
  await shot('quick results');
} catch (e) { log('QUICK ERR ' + e.message); await shot('err').catch(()=>{}); }

try {
  await toMenu(); if (!(await has(/Daily/))) await toMenu();
  await P(/Daily Challenge/); await tryP('Start Match', 60000) || await tryP(/Start|Play/, 5000);
  log('Daily: ' + await playMatch('daily'));
} catch (e) { log('DAILY ERR ' + e.message); await shot('err').catch(()=>{}); }

try {
  await toMenu(); if (!(await has(/Practice/))) await toMenu();
  await P('Practice'); await shot('practice menu');
  await P(/Target/); await tryP(/Start/, 20000);
  log('Target: ' + await playMatch('target', 14));
} catch (e) { log('TARGET ERR ' + e.message); await shot('err').catch(()=>{}); }

try {
  await toMenu(); if (!(await has(/Endless/))) await toMenu(); if (!(await has(/Endless/))) { await toMenu(); await tryP('Practice', 30000); }
  await P(/Endless/); await tryP(/Start/, 20000);
  log('Endless: ' + await playMatch('endless', 8));
} catch (e) { log('ENDLESS ERR ' + e.message); await shot('err').catch(()=>{}); }

log(`DONE total ${el()} firstKick=${JSON.stringify(firstKick)}`);
await h.finish();
