import { start } from './lib.mjs';
const t = await start({ name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const { press, shot, log, labels, text, page } = t;
const sleep = (ms) => page.waitForTimeout(ms);
const T0 = Date.now();
const el = () => `${Math.round((Date.now() - T0) / 1000)}s`;
const opt = async (name, fn) => { try { log(`== ${name} @${el()}`); await fn(); } catch (e) { log(`FAILED ${name}: ${String(e).slice(0, 300)}`); try { await shot('after-fail ' + name); } catch {} } };
const zones = ['Left high', 'Center low', 'Right high', 'Left low', 'Center high', 'Right low'];
const curves = ['Straight', /Curve ↰/, /Curve ↱/];
const tryPress = async (n, w = 20000) => { try { await press(n, w); return true; } catch { return false; } };
let kicks = 0;
// Plays turns until a results-like screen (no gameplay controls and a Menu/Next/Replay-ish button).
async function playTurns(max = 30, tag = '') {
  let idle = 0;
  for (let i = 0; i < max; i++) {
    const L = await labels();
    const join = L.join('|');
    if (/^(Left high|Center low)/.test(join) || L.includes('Left high')) {
      const z = zones[kicks % 6]; kicks++;
      await tryPress(z, 30000); if (kicks % 2) await tryPress(curves[kicks % 3], 8000);
      await tryPress('Kick!', 30000); log(`kick ${kicks} ${z}`); idle = 0;
    } else if (L.includes('On time')) {
      await tryPress([/^On time/, /^Early/, /^Late/][kicks % 3], 8000); kicks++;
      await tryPress('Dive!', 30000); log(`dive ${kicks}`); idle = 0;
    } else {
      idle++; await sleep(10000);
      const txt = await text();
      if (idle > 3 && L.length && !L.includes('Pause') && !/Waiting|Loading|starting in/.test(txt)) { log(`non-play screen: ${join.slice(0, 200)}`); return false; }
      if (idle > 90) return false;
    }
    if (i % 4 === 3) await shot(`${tag} turn ${i}`);
  }
  return true;
}
async function backToMenu() {
  for (let i = 0; i < 6; i++) {
    if (!(await t.has(/^Play$/)) && await t.has(/^Pause$/)) { await tryPress(/^Pause$/, 3000); await shot('paused'); }
    if (await t.has(/^Play$/) && await t.has(/^Learn$/)) return;
    for (const n of [/Leave|Quit|Exit/, /^Menu$/, /^Back$/, /^Close$/, /^Next$/, /Leave match/, /^Resume$/]) if (await tryPress(n, 3000)) break;
    await sleep(3000);
  }
}
await shot('menu');
await opt('Learn', async () => {
  await press('Learn', 60000); await shot('learn1');
  for (const n of ['Start Match', 'Next']) await tryPress(n, 30000);
  await playTurns(45, 'learn'); await shot('learn-end'); await backToMenu();
});
await opt('Quick Match', async () => {
  await press(/^Play$/, 60000); await shot('play');
  await tryPress('Quick Match', 20000); await shot('setup');
  await press('Start Match', 60000); await shot('started');
  await playTurns(70, 'qm');
  await shot('qm-end'); log('ended match text: ' + await text());
  for (let i = 0; i < 3; i++) { await tryPress(/^Replay$/, 3000) && await shot('replay'); }
  await backToMenu();
});
await opt('Practice', async () => {
  await press('Practice', 60000); await shot('practice');
  for (const mode of [/Power/, /Target/, /Endless/, /Free kick/]) {
    await opt('practice ' + mode, async () => {
      if (!(await t.has(mode))) { await shot('no-mode ' + mode); }
      await press(mode, 30000); await shot('mode');
      for (const x of [/^Soft/, /^Hard/, /^Normal/, /Feint/, /Lob/]) await tryPress(x, 3000);
      await tryPress('Start Match', 30000); await playTurns(8, 'prac');
      await shot('prac-end'); await backToMenu(); await tryPress('Practice', 8000);
    });
  }
  await backToMenu();
});
await opt('Daily', async () => { await press('Daily Challenge', 60000); await shot('daily'); await tryPress('Start Match', 60000); await playTurns(14, 'daily'); await shot('daily-end'); await backToMenu(); });
await opt('Journey', async () => { await press('Journey', 60000); await shot('journey'); await sleep(2000); await shot('journey2'); await backToMenu(); });
await opt('Challenge', async () => { await press('Challenge', 60000); await shot('challenge'); await sleep(2000); await shot('challenge2'); await backToMenu(); });
await shot('final'); await t.finish();
