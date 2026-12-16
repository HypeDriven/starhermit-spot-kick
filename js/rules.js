'use strict';

/*
 * Spot Kick rules engine — pure, deterministic, no DOM / no Three.js.
 * Exposes: legal-action queries, validated commands, deterministic resolution,
 * serializable state, monotonic tick, terminal reason, seeded random streams,
 * scoring breakdown, deterministic AI, state hashing and replay verification.
 * Works in Node (module.exports) and the browser (window.SpotKickRules).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SpotKickRules = api;
})(typeof self !== 'undefined' ? self : this, function () {

  const VERSION = 2;            // rules schema version
  const ROUNDS_PER_PLAYER = 5;  // kicks per side before sudden death
  const COLUMNS = ['left', 'center', 'right'];
  const HEIGHTS = ['low', 'high'];
  const CURVES = ['none', 'left', 'right'];
  const TIMINGS = ['early', 'on', 'late'];
  const CURVE_MISS_PER_MILLE = 125; // 1/8 chance a curved shot misses the frame
  const POWERS = ['soft', 'normal', 'hard']; // shot power (constraints.power); omitted = normal
  const HARD_MISS_PER_MILLE = 250;  // 1/4 extra risk a hard strike leaves the frame
  const FEINT_MISS_PER_MILLE = 125; // 1/8 extra risk: a stutter run-up wrong-foots early dives but spoils contact
  const DRILL_PAR = 5;              // ring hits (of ten balls) that count as a pass
  const LOB = 'lob';                // free kicks only: lifts over the wall, keeps its column
  const LOB_MISS_PER_MILLE = 250;   // 1/4 chance a lob sails over the bar

  const FREE_KICK = Object.freeze({ spotZ: 20, wallZ: 11, halfWidth: 0.96, height: 1.8, jump: 0.36, ballRadius: 0.22 });

  // ---- seeded random stream (mulberry32), state lives inside game state ----
  function nextRand(state, stream) {
    // stream: 'rules' | 'ai' — separate streams so AI rolls never perturb the
    // rules stream. Each stream keeps its own 32-bit counter in the state.
    const key = stream === 'ai' ? 'rngAi' : 'rng';
    let s = state[key] | 0;
    s = (s + 0x6D2B79F5) | 0;
    state[key] = s;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function mixSeed(seed, salt) {
    let h = (seed >>> 0) ^ 0x9e3779b9;
    const str = String(salt);
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  // ---- initial state ----
  function createInitialState(opts) {
    opts = opts || {};
    const seed = (opts.seed === undefined ? 0x5b7a9c3d : opts.seed) >>> 0;
    const cons = normalizeConstraints(opts.constraints);
    const rounds = Math.max(1, Math.min(cons.drill ? 10 : 7, opts.rounds || ROUNDS_PER_PLAYER));
    return {
      version: VERSION,
      seed: seed,
      rng: seed >>> 0,
      rngAi: mixSeed(seed, 'ai'),
      rounds: rounds,
      constraints: cons,
      ...(cons.ring ? { ringsA: 0, ringsB: 0 } : {}),
      tick: 0,
      phase: 'keeper',          // 'keeper' -> 'shooter' -> 'keeper' ... -> 'over'
      shooter: 'A',             // 'A' always shoots first
      pendingDive: null,
      scoreA: 0, scoreB: 0,
      kicksA: 0, kicksB: 0,
      savesA: 0, savesB: 0,     // saves made while keeping
      offTargetA: 0, offTargetB: 0,
      perfectA: 0, perfectB: 0, // goals that beat a correctly guessed zone
      suddenDeath: false,
      sdRound: 0,
      over: false,
      winner: null,
      terminalReason: null,
      invalidA: 0, invalidB: 0,
      lastResult: null,         // {outcome, finalCol, shot, dive, shooter}
      log: []                   // compact per-kick records for results/replay UI
    };
  }

  // Earned ratings {A:{shot,gloves}} (0..3 each): a better shot leaves the frame less often, better gloves save late dives.
  function ratingsOf(r) {
    if (!r || typeof r !== 'object') return null;
    const out = {};
    for (const side of ['A', 'B']) {
      const shot = Math.max(0, Math.min(3, Math.floor(Number(r[side] && r[side].shot) || 0)));
      const gloves = Math.max(0, Math.min(3, Math.floor(Number(r[side] && r[side].gloves) || 0)));
      if (shot || gloves) out[side] = { shot, gloves };
    }
    return Object.keys(out).length ? out : null;
  }

  function normalizeConstraints(c) {
    c = c || {};
    return {
      bannedCurves: Array.isArray(c.bannedCurves) ? c.bannedCurves.slice() : [],
      bannedHeights: Array.isArray(c.bannedHeights) ? c.bannedHeights.slice() : [],
      bannedColumns: Array.isArray(c.bannedColumns) ? c.bannedColumns.slice() : [],
      timeLimitMs: typeof c.timeLimitMs === 'number' ? c.timeLimitMs : 0,
      ...(c.freeKick === true ? { freeKick: true } : {}),
      ...(c.power === true ? { power: true } : {}),
      ...(c.ring === true || c.drill === true ? { ring: true } : {}),
      ...(c.drill === true ? { drill: true } : {}),
      ...(c.endless === true ? { endless: true } : {}),
      ...(ratingsOf(c.ratings) ? { ratings: ratingsOf(c.ratings) } : {}),
      ...(Number.isInteger(c.need) && c.need >= 1 && c.need <= 20 ? { need: c.need } : {}),
      ...(c.solo === true || c.drill === true || c.endless === true ? { solo: true } : {})
    };
  }

  // ---- helpers ----
  function keeperSide(state) { return state.shooter === 'A' ? 'B' : 'A'; }

  function applyCurve(col, curve) {
    let i = COLUMNS.indexOf(col);
    if (curve === 'left') i = Math.max(0, i - 1);
    else if (curve === 'right') i = Math.min(COLUMNS.length - 1, i + 1);
    return COLUMNS[i];
  }

  // The ring a kick must pass through, one seeded zone per kick (ring / drill constraints).
  function ringFor(state) {
    if (!state.constraints.ring) return null;
    const i = mixSeed(state.seed, 'ring' + (state.kicksA + state.kicksB)) % 6;
    return { dir: COLUMNS[i % 3], height: HEIGHTS[(i / 3) | 0] };
  }

  // Collision and rendering sample this same curve at the wall plane.
  function freeKickFlight(shot, finalCol, t, miss = false) {
    const side = COLUMNS.indexOf(finalCol) - 1;
    const bend = shot.curve === 'left' ? -1 : shot.curve === 'right' ? 1 : 0;
    const high = shot.height === 'high';
    const lob = shot.curve === 'lob';
    const endX = miss ? (side || bend || 1) * 5.06 : side * 2.44;
    const endY = miss ? (high ? 3.34 : 0.5) : (high ? 1.83 : 0.61);
    const arc = Math.sin(Math.PI * t);
    return {
      x: endX * t + bend * 1.15 * arc,
      // A lob climbs steeply: it clears the jumping wall and drops onto its zone.
      y: FREE_KICK.ballRadius + (endY - FREE_KICK.ballRadius) * t + (lob ? 2.6 : high ? 1.15 : 0.5) * arc,
      z: FREE_KICK.spotZ * (1 - t)
    };
  }

  function hitsWall(shot, finalCol, miss = false) {
    const t = 1 - (FREE_KICK.wallZ + FREE_KICK.ballRadius) / FREE_KICK.spotZ;
    const point = freeKickFlight(shot, finalCol, t, miss);
    return Math.abs(point.x) <= FREE_KICK.halfWidth + FREE_KICK.ballRadius &&
      point.y - FREE_KICK.ballRadius <= FREE_KICK.height + FREE_KICK.jump;
  }

  function isLegalShot(state, p) {
    const c = state.constraints;
    if (!p || typeof p !== 'object') return { ok: false, reason: 'malformed-params' };
    if (COLUMNS.indexOf(p.dir) < 0) return { ok: false, reason: 'bad-direction' };
    if (HEIGHTS.indexOf(p.height) < 0) return { ok: false, reason: 'bad-height' };
    if (CURVES.indexOf(p.curve) < 0 && !(p.curve === LOB && c.freeKick)) return { ok: false, reason: 'bad-curve' };
    if (p.feint !== undefined && !(p.feint === true && c.power)) return { ok: false, reason: 'bad-feint' };
    if (p.power !== undefined && !(POWERS.indexOf(p.power) >= 0 && (c.power || p.power === 'normal'))) return { ok: false, reason: 'bad-power' };
    if (c.bannedColumns.indexOf(p.dir) >= 0) return { ok: false, reason: 'column-banned' };
    if (c.bannedHeights.indexOf(p.height) >= 0) return { ok: false, reason: 'height-banned' };
    if (c.bannedCurves.indexOf(p.curve) >= 0) return { ok: false, reason: 'curve-banned' };
    return { ok: true };
  }

  function isLegalDive(state, p) {
    if (!p || typeof p !== 'object') return { ok: false, reason: 'malformed-params' };
    if (COLUMNS.indexOf(p.dir) < 0) return { ok: false, reason: 'bad-direction' };
    if (HEIGHTS.indexOf(p.height) < 0) return { ok: false, reason: 'bad-height' };
    if (TIMINGS.indexOf(p.timing) < 0) return { ok: false, reason: 'bad-timing' };
    return { ok: true };
  }

  // ---- legal action query (also used by hints/tutorial — single source) ----
  function legalActions(state) {
    if (!state || state.over) return [];
    const acts = [];
    if (state.phase === 'keeper') {
      const keeper = keeperSide(state);
      for (const dir of COLUMNS) for (const height of HEIGHTS) for (const timing of TIMINGS) {
        acts.push({ type: 'dive', player: keeper, params: { dir, height, timing } });
      }
    } else if (state.phase === 'shooter') {
      const curves = state.constraints.freeKick ? CURVES.concat(LOB) : CURVES;
      const powers = state.constraints.power ? POWERS : ['normal'];
      const feints = state.constraints.power ? [false, true] : [false];
      for (const dir of COLUMNS) for (const height of HEIGHTS) for (const curve of curves) for (const power of powers) for (const feint of feints) {
        const params = power === 'normal' ? { dir, height, curve } : { dir, height, curve, power };
        if (feint) params.feint = true;
        if (isLegalShot(state, params).ok) {
          acts.push({ type: 'shoot', player: state.shooter, params });
        }
      }
    }
    return acts;
  }

  // ---- resolution (deterministic given state + both choices) ----
  function resolveOutcome(state, shot, dive) {
    const finalCol = applyCurve(shot.dir, shot.curve);
    // Curved shots carry a seeded off-target risk; rules stream only.
    // Soft strikes never leave the frame; hard ones carry an extra seeded risk.
    const hard = shot.power === 'hard', soft = shot.power === 'soft', feint = shot.feint === true;
    const rt = state.constraints.ratings || {};
    const sr = (rt[state.shooter] || {}).shot || 0, gr = (rt[keeperSide(state)] || {}).gloves || 0;
    let risk = (shot.curve === 'none' ? 0 : shot.curve === LOB ? LOB_MISS_PER_MILLE : CURVE_MISS_PER_MILLE) + (hard ? HARD_MISS_PER_MILLE : 0) + (feint ? FEINT_MISS_PER_MILLE : 0);
    risk = Math.max(0, risk - 25 * sr); // each earned shot level trims 2.5% off the risk
    const miss = !soft && risk > 0 && nextRand(state, 'rules') * 1000 < risk;
    if (state.constraints.freeKick && hitsWall(shot, finalCol, miss)) return { outcome: 'blocked', finalCol, miss };
    if (miss) return { outcome: 'offtarget', finalCol };
    if (state.constraints.drill) { // the drill has no keeper: only the ring counts
      const ring = ringFor(state);
      return ring.dir === finalCol && ring.height === shot.height ? { outcome: 'goal', finalCol } : { outcome: 'ringmiss', finalCol };
    }
    const colMatch = dive.dir === finalCol;
    const heightMatch = dive.height === shot.height;
    if (colMatch && heightMatch) {
      if (dive.timing === 'on' && !hard) return { outcome: 'saved', finalCol }; // pace beats an on-time dive
      if (dive.timing === 'late' && (soft || gr >= 3 || (gr >= 2 && !hard) || (gr >= 1 && shot.curve === 'none'))) return { outcome: 'saved', finalCol }; // soft strikes and earned gloves reach late
      if (dive.timing === 'early' && shot.curve === 'none' && !feint) return { outcome: 'saved', finalCol };
      return { outcome: 'goal', finalCol, perfect: true }; // keeper read it, beaten anyway
    }
    if (colMatch && dive.timing === 'early' && shot.curve === 'none' && !feint) {
      // Fully committed early dive covers the whole column against a straight shot.
      return { outcome: 'saved', finalCol };
    }
    return { outcome: 'goal', finalCol };
  }

  // ---- match end logic ----
  function checkTerminal(state) {
    if (state.constraints.solo) { // drill / endless: one shooter, no sets
      if (state.constraints.drill) {
        if (state.kicksA >= state.rounds) end(state, state.scoreA >= DRILL_PAR ? 'A' : 'B', 'drill-complete');
      } else if (!state.constraints.endless) { // an authored situation: a few kicks, a points target
        if (state.kicksA >= state.rounds) end(state, state.scoreA >= (state.constraints.need || 1) ? 'A' : 'B', 'situation-complete');
      } else if (state.constraints.endless) {
        if (state.lastResult && state.lastResult.outcome !== 'goal') end(state, 'B', 'endless-over');
        else if (state.scoreA >= 99) end(state, 'A', 'endless-over');
      }
      return state;
    }
    if (!state.suddenDeath) {
      const remA = state.rounds - state.kicksA;
      const remB = state.rounds - state.kicksB;
      const per = state.constraints.ring ? 2 : 1; // a ring goal is worth two
      if (state.scoreA > state.scoreB + remB * per) {
        return end(state, 'A', 'mathematical');
      }
      if (state.scoreB > state.scoreA + remA * per) {
        return end(state, 'B', 'mathematical');
      }
      if (remA === 0 && remB === 0) {
        if (state.scoreA !== state.scoreB) {
          return end(state, state.scoreA > state.scoreB ? 'A' : 'B', 'decided-regular');
        }
        state.suddenDeath = true;
        state.sdRound = 1;
      }
    } else {
      // sudden death: after an equal number of SD kicks each, a difference decides
      const sdA = state.kicksA - state.rounds;
      const sdB = state.kicksB - state.rounds;
      if (sdA === sdB && state.scoreA !== state.scoreB) {
        return end(state, state.scoreA > state.scoreB ? 'A' : 'B', 'decided-sudden-death');
      }
      if (sdA > state.sdRound) state.sdRound = sdA;
    }
    return state;
  }

  function end(state, winner, reason) {
    state.over = true;
    state.winner = winner;
    state.terminalReason = reason;
    state.phase = 'over';
    state.pendingDive = null;
    return state;
  }

  // ---- validated command application ----
  // cmd: {id, tick, type:'dive'|'shoot', player:'A'|'B', params:{...}}
  // Returns {ok, reason?, state, events?}. Never mutates the input state.
  function applyCommand(state, cmd) {
    if (!state || typeof state !== 'object') return { ok: false, reason: 'no-state' };
    if (!cmd || typeof cmd !== 'object') return { ok: false, reason: 'malformed-command' };
    if (typeof cmd.id !== 'string' || cmd.id.length === 0 || cmd.id.length > 64) {
      return { ok: false, reason: 'bad-command-id' };
    }
    if (cmd.tick !== state.tick) return { ok: false, reason: 'stale-tick' };
    if (state.over) return { ok: false, reason: 'match-over' };
    if (cmd.player !== 'A' && cmd.player !== 'B') return { ok: false, reason: 'bad-player' };

    const next = clone(state);

    if (cmd.type === 'dive') {
      if (next.phase !== 'keeper') return { ok: false, reason: 'out-of-turn' };
      const keeper = keeperSide(next);
      if (cmd.player !== keeper) return { ok: false, reason: 'not-keeper' };
      const legal = isLegalDive(next, cmd.params);
      if (!legal.ok) {
        next[keeper === 'A' ? 'invalidA' : 'invalidB']++;
        next.tick++;
        return { ok: false, reason: legal.reason, state: next, countedInvalid: true };
      }
      next.pendingDive = { dir: cmd.params.dir, height: cmd.params.height, timing: cmd.params.timing };
      next.phase = 'shooter';
      next.tick++;
      return { ok: true, state: next, events: [{ type: 'dive-committed', player: keeper }] };
    }

    if (cmd.type === 'shoot') {
      if (next.phase !== 'shooter') return { ok: false, reason: 'out-of-turn' };
      if (cmd.player !== next.shooter) return { ok: false, reason: 'not-shooter' };
      const legal = isLegalShot(next, cmd.params);
      if (!legal.ok) {
        next[next.shooter === 'A' ? 'invalidA' : 'invalidB']++;
        next.tick++;
        return { ok: false, reason: legal.reason, state: next, countedInvalid: true };
      }
      const shot = { dir: cmd.params.dir, height: cmd.params.height, curve: cmd.params.curve };
      if (cmd.params.power && cmd.params.power !== 'normal') shot.power = cmd.params.power;
      if (cmd.params.feint === true) shot.feint = true;
      const dive = next.pendingDive;
      const res = resolveOutcome(next, shot, dive);
      const shooter = next.shooter;
      const keeper = keeperSide(next);

      const ring = ringFor(next); // the ring of this kick, before the counters move on
      if (shooter === 'A') next.kicksA++; else next.kicksB++;
      const ringHit = res.outcome === 'goal' && !!ring && res.finalCol === ring.dir && shot.height === ring.height;
      if (res.outcome === 'goal') {
        const pts = next.constraints.drill ? 1 : 1 + (ringHit ? 1 : 0);
        if (ringHit) next[shooter === 'A' ? 'ringsA' : 'ringsB']++;
        if (shooter === 'A') { next.scoreA += pts; if (res.perfect) next.perfectA++; }
        else { next.scoreB += pts; if (res.perfect) next.perfectB++; }
      } else if (res.outcome === 'saved') {
        if (keeper === 'A') next.savesA++; else next.savesB++;
      } else if (res.outcome === 'offtarget') {
        if (shooter === 'A') next.offTargetA++; else next.offTargetB++;
      }
      next.lastResult = { outcome: res.outcome, finalCol: res.finalCol, shot, dive, shooter };
      next.log.push({
        k: next.kicksA + next.kicksB, s: shooter, o: res.outcome,
        sh: shot.feint ? [shot.dir, shot.height, shot.curve, shot.power || 'normal', 'feint'] : shot.power ? [shot.dir, shot.height, shot.curve, shot.power] : [shot.dir, shot.height, shot.curve], dv: [dive.dir, dive.height, dive.timing], ...(ringHit ? { r: 1 } : {})
      });
      next.pendingDive = null;
      next.shooter = next.constraints.solo ? 'A' : keeper; // swap roles (drill / endless: A keeps shooting)
      next.phase = 'keeper';
      next.tick++;
      checkTerminal(next);
      return {
        ok: true, state: next,
        events: [
          { type: 'kick-resolved', outcome: res.outcome, shooter: shooter, shot: shot, dive: dive, finalCol: res.finalCol,
            ...(next.constraints.freeKick ? { freeKick: true, miss: res.miss === true } : {}),
            ...(ring ? { ring: ring, ringHit: ringHit } : {}) },
          ...(next.over ? [{ type: 'match-over', winner: next.winner, reason: next.terminalReason }] : [])
        ]
      };
    }

    return { ok: false, reason: 'unknown-command-type' };
  }

  // ---- scoring / results breakdown ----
  function breakdown(state) {
    const blocked = state.constraints.freeKick ? { A: 0, B: 0 } : null;
    if (blocked) for (const kick of state.log) if (kick.o === 'blocked') blocked[kick.s]++;
    return {
      goals: { A: state.scoreA, B: state.scoreB },
      saves: { A: state.savesA, B: state.savesB },
      perfectKicks: { A: state.perfectA, B: state.perfectB },
      offTarget: { A: state.offTargetA, B: state.offTargetB },
      ...(blocked ? { blocked } : {}),
      ...(state.constraints.ring ? { rings: { A: state.ringsA, B: state.ringsB } } : {}),
      invalidActions: { A: state.invalidA, B: state.invalidB },
      kicks: { A: state.kicksA, B: state.kicksB },
      suddenDeath: state.suddenDeath,
      winner: state.winner,
      terminalReason: state.terminalReason
    };
  }

  function isTerminal(state) { return !!state.over; }
  function winnerOf(state) { return state.over ? state.winner : null; }

  // Tie-break ladder (spec): primary objective (total goals), fewer invalid
  // actions, lower authoritative elapsed time, then stable session identifier.
  function compareResults(a, b) {
    const goalsA = a.scoreA + a.scoreB, goalsB = b.scoreA + b.scoreB;
    if (goalsA !== goalsB) return goalsB - goalsA;
    const invA = a.invalidA + a.invalidB, invB = b.invalidA + b.invalidB;
    if (invA !== invB) return invA - invB;
    if ((a.elapsedMs || 0) !== (b.elapsedMs || 0)) return (a.elapsedMs || 0) - (b.elapsedMs || 0);
    return String(a.sessionId || '').localeCompare(String(b.sessionId || ''));
  }

  // ---- deterministic AI ----
  // difficulty 0 (casual) .. 2 (sharp). Uses the dedicated 'ai' stream.
  function aiChooseDive(state, difficulty) {
    const r = () => nextRand(state, 'ai');
    const smart = r() < [0.34, 0.55, 0.78][difficulty || 0];
    if (smart) {
      const dir = COLUMNS[(r() * 3) | 0];
      const height = r() < 0.5 ? 'low' : 'high';
      const timing = difficulty >= 2 ? 'on' : (r() < 0.7 ? 'on' : (r() < 0.5 ? 'early' : 'late'));
      return { dir: dir, height: height, timing: timing };
    }
    return {
      dir: COLUMNS[(r() * 3) | 0],
      height: r() < 0.6 ? 'low' : 'high',
      timing: difficulty === 0 ? (r() < 0.5 ? 'early' : 'on') : 'on'
    };
  }

  function aiChooseShot(state, difficulty) {
    const r = () => nextRand(state, 'ai');
    let legal = legalActions(state).filter(a => a.type === 'shoot').map(a => a.params);
    if (legal.length === 0) return { dir: 'center', height: 'low', curve: 'none' };
    if (state.constraints.freeKick) {
      const clear = legal.filter(p => !hitsWall(p, applyCurve(p.dir, p.curve)));
      if (clear.length) legal = clear;
    }
    const rz = ringFor(state);
    if (rz && r() < [0.2, 0.4, 0.6][difficulty || 0]) {
      const cand = legal.filter(p => p.dir === rz.dir && p.height === rz.height);
      if (cand.length) return cand[(r() * cand.length) | 0];
    }
    const smart = r() < [0.30, 0.55, 0.8][difficulty || 0];
    if (smart) {
      const curved = legal.filter(p => p.curve !== 'none');
      const pool = (difficulty >= 1 && curved.length) ? curved : legal;
      const corners = pool.filter(p => p.dir !== 'center');
      const pick = (corners.length && r() < 0.7) ? corners : pool;
      return pick[(r() * pick.length) | 0];
    }
    return legal[(r() * legal.length) | 0];
  }

  // ---- serialization, hashing, replay ----
  function clone(state) { return JSON.parse(JSON.stringify(state)); }

  function serialize(state) { return JSON.stringify(state); }
  function deserialize(json) {
    const s = typeof json === 'string' ? JSON.parse(json) : json;
    if (!s || s.version !== VERSION) throw new Error('unsupported-state-version');
    return s;
  }

  function stableStringify(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
  }

  function hashState(state) {
    // rngAi is a decision-stream cursor (its outputs are already captured as
    // commands in a replay), so it is excluded from the authoritative hash.
    const s = stableStringify(Object.assign({}, state, { rngAi: 0 }));
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  // Replay envelope: schema, build, content version, seed, initial hash,
  // timestamp offset, ordered commands, periodic state hashes, terminal result.
  function createReplayEnvelope(opts, initialState) {
    opts = opts || {};
    return {
      schema: 1,
      build: opts.build || 'dev',
      contentVersion: opts.contentVersion || 1,
      seed: initialState.seed,
      rounds: initialState.rounds,
      constraints: initialState.constraints,
      initialHash: hashState(initialState),
      timestampOffset: opts.timestampOffset || 0,
      commands: [],
      hashes: [],
      result: null
    };
  }

  // Replay a command list from scratch; returns {ok, state?, reason?, at?}.
  function replayMatch(envelope) {
    let state = createInitialState({
      seed: envelope.seed, rounds: envelope.rounds, constraints: envelope.constraints
    });
    if (hashState(state) !== envelope.initialHash) return { ok: false, reason: 'initial-hash-mismatch' };
    for (let i = 0; i < envelope.commands.length; i++) {
      const cmd = envelope.commands[i];
      const res = applyCommand(state, cmd);
      if (!res.ok && !res.countedInvalid) return { ok: false, reason: 'command-rejected', at: i };
      state = res.state;
      if (envelope.hashes[i] && envelope.hashes[i] !== hashState(state)) {
        return { ok: false, reason: 'hash-mismatch', at: i };
      }
    }
    if (envelope.result) {
      if (state.over !== true || state.winner !== envelope.result.winner) {
        return { ok: false, reason: 'result-mismatch', state: state };
      }
    }
    return { ok: true, state: state };
  }

  return {
    VERSION: VERSION, ROUNDS_PER_PLAYER: ROUNDS_PER_PLAYER,
    COLUMNS: COLUMNS, HEIGHTS: HEIGHTS, CURVES: CURVES, POWERS: POWERS, LOB: LOB, TIMINGS: TIMINGS,
    createInitialState: createInitialState, legalActions: legalActions,
    isLegalShot: isLegalShot, isLegalDive: isLegalDive,
    applyCommand: applyCommand, checkTerminal: checkTerminal,
    isTerminal: isTerminal, winnerOf: winnerOf, breakdown: breakdown,
    compareResults: compareResults,
    FREE_KICK: FREE_KICK, freeKickFlight: freeKickFlight, ringFor: ringFor, DRILL_PAR: DRILL_PAR,
    applyCurve: applyCurve, keeperSide: keeperSide, nextRand: nextRand, mixSeed: mixSeed,
    aiChooseDive: aiChooseDive, aiChooseShot: aiChooseShot,
    clone: clone, serialize: serialize, deserialize: deserialize,
    hashState: hashState, stableStringify: stableStringify,
    createReplayEnvelope: createReplayEnvelope, replayMatch: replayMatch
  };
});
