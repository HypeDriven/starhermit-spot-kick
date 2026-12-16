import { start } from './lib.mjs';
const t = await start({ name: 'desktop', viewport: { width: 1440, height: 900 } });
const { press, shot, log, labels, text, has, page } = t;
const zones = ['Left high','Center high','Right high','Left low','Center low','Right low'];
const curves = ['Straight','Curve ↰','Curve ↱'];
const timings = ['On time','Early','Late'];
const sleep = (ms) => page.waitForTimeout(ms);
const tryDo = async (name, fn) => { try { log(`== ${name}`); await fn(); } catch (e) { log(`FAILED ${name}: ${String(e).slice(0, 200)}`); try { await shot('after-fail ' + name); } catch {} } };
let kicks = 0;
// Plays turns until a results/exit label shows or maxKicks reached.
async function playMatch(label, maxKicks = 14) {
  for (let i = 0; i < maxKicks * 3; i++) {
    const ls = await labels();
    const done = ls.some((l) => /^(Next|Menu|Replay|Retry|Main menu)/i.test(l)) && !ls.includes('Kick!') && !ls.includes('Dive!');
    if (done && kicks > 0) { log(`${label}: result screen`); await shot(`${label} result`); return true; }
    const z = zones[Math.floor(Math.random() * 6)];
    if (ls.includes('Kick!') || ls.some((l) => zones.includes(l))) {
      const dive = ls.includes('Dive!') || ls.some((l) => timings.includes(l));
      try {
        await press(z, 60000);
        if (dive) await press(timings[kicks % 3], 5000).catch(() => {});
        else await press(curves[kicks % 3], 5000).catch(() => {});
        await press(dive ? 'Dive!' : 'Kick!', 10000);
        kicks++;
        await sleep(8000);
        if (kicks % 2 === 0) await shot(`${label} kick ${kicks}`);
        if (kicks === 2) await tryDo('replay-kick', async () => { await press(/↺|Replay/, 10000); await sleep(15000); await shot('replay kick'); });
      } catch (e) { log('turn err ' + String(e).slice(0, 120)); await sleep(5000); }
    } else await sleep(5000);
  }
  await shot(`${label} gave up`); return false;
}
async function waitFor(re, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await labels()).some((l) => re.test(l))) return true; await sleep(5000); } return false; }
async function toMenu() { for (const l of [/^Menu$/, /^Main menu$/, /^Back$/]) { try { await press(l, 8000); return; } catch {} } }
async function startMatch() { await press('Start Match', 240000); log('waiting for kick panel'); const ok = await waitFor(/^(Kick!|Dive!|Left high|Center high)$/, 600000); log('panel ' + ok); }

await shot('main menu');
await tryDo('journey', async () => {
  kicks = 0; await press('Journey'); await waitFor(/Stage 1/, 120000); await shot('journey list');
  await press(/Stage 1\b/, 60000); await sleep(3000); await shot('stage 1 setup');
  await startMatch(); await shot('after start');
  await playMatch('journey1'); await toMenu();
});
await tryDo('practice power', async () => {
  await press('Practice'); await sleep(30000); await shot('practice menu');
  await press(/Power/i, 120000); await waitFor(/Start Match/, 120000); await shot('power setup');
  for (const o of ['Soft','Normal','Hard','Feint']) { try { await press(o, 3000); } catch {} }
  await startMatch(); kicks = 0; await playMatch('power', 8); await toMenu(); await toMenu();
});
await tryDo('target drill', async () => { await press(/Target/i, 30000); await sleep(3000); await shot('target setup'); await startMatch(); kicks = 0; await playMatch('target', 6); await toMenu(); });
await tryDo('endless keeper', async () => { await press(/Endless/i, 30000); await sleep(3000); await shot('endless setup'); await startMatch(); kicks = 0; await playMatch('endless', 6); await toMenu(); });
await tryDo('free kicks', async () => { await press(/Free kick/i, 30000); await sleep(3000); await shot('fk setup'); try { await press(/Lob/i, 3000); } catch {} await startMatch(); kicks = 0; await playMatch('fk', 6); await toMenu(); });
await tryDo('daily', async () => { await toMenu(); await press('Daily Challenge', 60000); await waitFor(/Start Match/, 120000); await shot('daily'); await startMatch(); kicks = 0; await playMatch('daily', 6); await toMenu(); });
await tryDo('challenge', async () => { await toMenu(); await press('Challenge', 60000); await sleep(3000); await shot('challenge list'); await press(/Season|Situation|Challenge/i, 5000).catch(() => {}); await sleep(3000); await shot('challenge 2'); });
await shot('end');
await t.finish();
