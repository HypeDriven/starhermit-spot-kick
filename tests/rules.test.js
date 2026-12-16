'use strict';
require('./jest-shim');

const rules = require('../js/rules');

function cmd(state, type, player, params, id) {
  return { id: id || 't-' + state.tick + '-' + type, tick: state.tick, type, player, params };
}
const dive = (d, h, t) => ({ dir: d, height: h, timing: t });
const shot = (d, h, c) => ({ dir: d, height: h, curve: c });

describe('rules engine', () => {
  test('initial state is sane and serializable', () => {
    const s = rules.createInitialState({ seed: 42 });
    expect(s.phase).toBe('keeper');
    expect(s.shooter).toBe('A');
    expect(s.tick).toBe(0);
    expect(rules.deserialize(rules.serialize(s))).toEqual(s);
  });

  test('legal actions: 18 dives in keeper phase, 18 shots in shooter phase', () => {
    const s = rules.createInitialState({ seed: 1 });
    const dives = rules.legalActions(s);
    expect(dives).toHaveLength(18);
    expect(dives.every(a => a.type === 'dive' && a.player === 'B')).toBe(true);
    const r = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', 'on')));
    expect(r.ok).toBe(true);
    const shots = rules.legalActions(r.state);
    expect(shots).toHaveLength(18);
    expect(shots.every(a => a.type === 'shoot' && a.player === 'A')).toBe(true);
  });

  test('exact-zone on-time dive saves; goal otherwise; roles swap', () => {
    let s = rules.createInitialState({ seed: 7 });
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', 'on'))).state;
    const r = rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('left', 'low', 'none')));
    expect(r.ok).toBe(true);
    expect(r.state.lastResult.outcome).toBe('saved');
    expect(r.state.savesB).toBe(1);
    expect(r.state.scoreA).toBe(0);
    expect(r.state.shooter).toBe('B');
    expect(r.state.tick).toBe(s.tick + 1);
  });

  test('late dive saves nothing; early dive beaten by curve; curve shifts column', () => {
    // late
    let s = rules.createInitialState({ seed: 11 });
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', 'late'))).state;
    let r = rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('left', 'low', 'none')));
    expect(r.state.lastResult.outcome).toBe('goal');

    // early + straight => saved (whole column)
    s = rules.createInitialState({ seed: 12 });
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'high', 'early'))).state;
    r = rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('left', 'low', 'none')));
    expect(r.state.lastResult.outcome).toBe('saved');

    // early + curve => beaten (curve right from center lands right; dive was left)
    s = rules.createInitialState({ seed: 13 });
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('center', 'low', 'early'))).state;
    r = rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('center', 'low', 'right')));
    expect(['goal', 'offtarget']).toContain(r.state.lastResult.outcome); // curve may miss frame
    if (r.state.lastResult.outcome === 'goal') expect(r.state.lastResult.finalCol).toBe('right');
  });

  test('curve can miss the frame deterministically', () => {
    // find a seed where a curved shot goes off target — must be reproducible
    let found = null;
    for (let seed = 0; seed < 200; seed++) {
      let s = rules.createInitialState({ seed });
      s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('right', 'high', 'on'))).state;
      const r = rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('left', 'low', 'left')));
      if (r.state.lastResult.outcome === 'offtarget') { found = seed; break; }
    }
    expect(found).not.toBeNull();
    // same seed reproduces
    let s = rules.createInitialState({ seed: found });
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('right', 'high', 'on'))).state;
    const r = rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('left', 'low', 'left')));
    expect(r.state.lastResult.outcome).toBe('offtarget');
    expect(r.state.offTargetA).toBe(1);
  });

  test('rejects out-of-turn, stale tick, bad id, constraints', () => {
    let s = rules.createInitialState({ seed: 3, constraints: { bannedCurves: ['left', 'right'], bannedHeights: [], bannedColumns: [] } });
    expect(rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('left', 'low', 'none'))).reason).toBe('out-of-turn');
    expect(rules.applyCommand(s, cmd(s, 'dive', 'A', dive('left', 'low', 'on'))).reason).toBe('not-keeper');
    expect(rules.applyCommand(s, { id: 'x', tick: 99, type: 'dive', player: 'B', params: dive('left', 'low', 'on') }).reason).toBe('stale-tick');
    expect(rules.applyCommand(s, { tick: 0, type: 'dive', player: 'B', params: dive('left', 'low', 'on') }).reason).toBe('bad-command-id');
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', 'on'))).state;
    const curved = rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('left', 'low', 'left')));
    expect(curved.ok).toBe(false);
    expect(curved.reason).toBe('curve-banned');
    expect(curved.countedInvalid).toBe(true);
    expect(curved.state.invalidA).toBe(1);
  });

  test('full match to terminal with early mathematical finish possible', () => {
    // A scores all, B misses all -> ends after B can no longer catch up
    let s = rules.createInitialState({ seed: 21, rounds: 5 });
    let guard = 0;
    while (!s.over && guard++ < 40) {
      if (s.phase === 'keeper') {
        const keeper = rules.keeperSide(s);
        s = rules.applyCommand(s, cmd(s, 'dive', keeper, dive('left', 'low', 'on'))).state;
      } else {
        // A scores (right/high vs left/low dive); B is saved (left/low into the dive)
        const p = s.shooter === 'A' ? shot('right', 'high', 'none') : shot('left', 'low', 'none');
        s = rules.applyCommand(s, cmd(s, 'shoot', s.shooter, p)).state;
      }
    }
    expect(s.over).toBe(true);
    expect(s.winner).toBe('A');
    expect(s.scoreA).toBeGreaterThan(s.scoreB);
    expect(['mathematical', 'decided-regular']).toContain(s.terminalReason);
    expect(rules.isTerminal(s)).toBe(true);
    expect(rules.winnerOf(s)).toBe('A');
    expect(rules.legalActions(s)).toHaveLength(0);
  });

  test('sudden death on level scores after full set', () => {
    let s = rules.createInitialState({ seed: 33, rounds: 1 });
    // both score round 1
    for (let i = 0; i < 2; i++) {
      const keeper = rules.keeperSide(s);
      s = rules.applyCommand(s, cmd(s, 'dive', keeper, dive('left', 'low', 'on'))).state;
      s = rules.applyCommand(s, cmd(s, 'shoot', s.shooter, shot('right', 'low', 'none'))).state;
    }
    expect(s.suddenDeath).toBe(true);
    expect(s.over).toBe(false);
    // SD: A scores, B saved
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', 'on'))).state;
    s = rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('right', 'low', 'none'))).state;
    s = rules.applyCommand(s, cmd(s, 'dive', 'A', dive('left', 'low', 'on'))).state;
    s = rules.applyCommand(s, cmd(s, 'shoot', 'B', shot('left', 'low', 'none'))).state;
    expect(s.over).toBe(true);
    expect(s.winner).toBe('A');
    expect(s.terminalReason).toBe('decided-sudden-death');
  });

  test('deterministic replay: same seed + commands => identical hashes', () => {
    const play = () => {
      let s = rules.createInitialState({ seed: 99, rounds: 3 });
      const env = rules.createReplayEnvelope({}, s);
      const hashes = [];
      let guard = 0;
      while (!s.over && guard++ < 60) {
        const c = s.phase === 'keeper'
          ? cmd(s, 'dive', rules.keeperSide(s), rules.aiChooseDive(s, 1))
          : cmd(s, 'shoot', s.shooter, rules.aiChooseShot(s, 1));
        const r = rules.applyCommand(s, c);
        s = r.state;
        env.commands.push(c);
        env.hashes.push(rules.hashState(s));
        hashes.push(rules.hashState(s));
      }
      env.result = { winner: s.winner };
      return { env, hashes, s };
    };
    const a = play(), b = play();
    expect(a.hashes).toEqual(b.hashes);
    const check = rules.replayMatch(a.env);
    expect(check.ok).toBe(true);
    expect(rules.hashState(check.state)).toBe(rules.hashState(a.s));
  });

  test('replay detects hash and result tampering', () => {
    let s = rules.createInitialState({ seed: 5, rounds: 1 });
    const env = rules.createReplayEnvelope({}, s);
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', 'on'))).state;
    env.commands.push(env.commands.length ? null : cmd({ tick: 0 }, 'dive', 'B', dive('left', 'low', 'on'), 'd1'));
    env.hashes.push(rules.hashState(s));
    const bad = JSON.parse(JSON.stringify(env));
    bad.hashes[0] = 'deadbeef';
    expect(rules.replayMatch(bad).ok).toBe(false);
    const badResult = JSON.parse(JSON.stringify(env));
    badResult.result = { winner: 'A' };
    expect(rules.replayMatch(badResult).ok).toBe(false); // match isn't over
  });

  test('breakdown components and tie-break ladder', () => {
    let s = rules.createInitialState({ seed: 8, rounds: 1 });
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', 'on'))).state;
    s = rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('right', 'high', 'none'))).state;
    const b = rules.breakdown(s);
    expect(b.goals.A).toBe(1);
    expect(b.kicks.A).toBe(1);
    expect(b.invalidActions.B).toBe(0);
    const r1 = { scoreA: 2, scoreB: 1, invalidA: 0, invalidB: 0, elapsedMs: 100, sessionId: 'a' };
    const r2 = { scoreA: 2, scoreB: 1, invalidA: 1, invalidB: 0, elapsedMs: 100, sessionId: 'b' };
    expect(rules.compareResults(r1, r2)).toBeLessThan(0); // fewer invalids wins
  });

  test('fuzz: malformed commands never hang or corrupt state', () => {
    let s = rules.createInitialState({ seed: 1234 });
    const junk = [null, undefined, {}, { id: 5 }, { id: '', tick: 0 }, { id: 'a', tick: -1 },
      { id: 'a', tick: 0, type: 'explode', player: 'A' },
      { id: 'a', tick: 0, type: 'dive', player: 'C', params: {} },
      { id: 'a', tick: 0, type: 'dive', player: 'B', params: { dir: 'up', height: 'low', timing: 'on' } },
      { id: 'a', tick: 0, type: 'dive', player: 'B' }];
    for (const j of junk) {
      const r = rules.applyCommand(s, j);
      expect(r.ok).toBe(false);
      if (r.state) s = r.state; // countedInvalid states remain valid
      expect(Number.isFinite(s.tick)).toBe(true);
    }
    // state still playable
    const legal = rules.legalActions(s);
    expect(legal.length).toBeGreaterThan(0);
  });
});

describe('free kicks and lob', () => {
  const fk = (seed) => rules.createInitialState({ seed, constraints: { freeKick: true } });
  const kick = (s, d, h, c) => {
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', 'late'))).state;
    return rules.applyCommand(s, cmd(s, 'shoot', 'A', shot(d, h, c)));
  };

  test('lob is legal only in free kicks', () => {
    expect(rules.legalActions(fk(1)).length).toBe(18);
    let s = fk(1);
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', 'on'))).state;
    expect(rules.legalActions(s)).toHaveLength(24);
    let n = rules.createInitialState({ seed: 1 });
    n = rules.applyCommand(n, cmd(n, 'dive', 'B', dive('left', 'low', 'on'))).state;
    expect(rules.applyCommand(n, cmd(n, 'shoot', 'A', shot('center', 'high', 'lob'))).ok).toBe(false);
  });

  test('a straight kick hits the wall; a lob clears it and never blocks', () => {
    expect(kick(fk(3), 'center', 'low', 'none').state.lastResult.outcome).toBe('blocked');
    for (let seed = 1; seed <= 30; seed++) {
      expect(kick(fk(seed), 'center', 'high', 'lob').state.lastResult.outcome).not.toBe('blocked');
    }
  });

  test('lob outcomes replay deterministically', () => {
    const a = kick(fk(9), 'right', 'high', 'lob').state;
    const b = kick(fk(9), 'right', 'high', 'lob').state;
    expect(rules.serialize(a)).toBe(rules.serialize(b));
  });
});

describe('shot power', () => {
  const pw = (seed, p, timing, d = 'left', h = 'low', c = 'none') => {
    let s = rules.createInitialState({ seed, constraints: { power: true } });
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', timing))).state;
    return rules.applyCommand(s, cmd(s, 'shoot', 'A', p === 'normal' ? shot(d, h, c) : { ...shot(d, h, c), power: p }));
  };
  test('power is a legal choice only when the constraint is on', () => {
    let s = rules.createInitialState({ seed: 1, constraints: { power: true } });
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', 'on'))).state;
    expect(rules.legalActions(s)).toHaveLength(108);
    let n = rules.createInitialState({ seed: 1 });
    n = rules.applyCommand(n, cmd(n, 'dive', 'B', dive('left', 'low', 'on'))).state;
    expect(rules.applyCommand(n, cmd(n, 'shoot', 'A', { ...shot('left', 'low', 'none'), power: 'hard' })).ok).toBe(false);
    expect(rules.legalActions(n)).toHaveLength(18);
  });
  test('a soft strike is saved by a late dive into its zone; a normal one is not', () => {
    expect(pw(5, 'soft', 'late').state.lastResult.outcome).toBe('saved');
    expect(pw(5, 'normal', 'late').state.lastResult.outcome).toBe('goal');
  });
  test('a hard strike beats an on-time dive, or leaves the frame, never saved on time', () => {
    const seen = new Set();
    for (let seed = 1; seed <= 40; seed++) seen.add(pw(seed, 'hard', 'on').state.lastResult.outcome);
    expect(seen.has('saved')).toBe(false);
    expect(seen.has('goal')).toBe(true);
    expect(seen.has('offtarget')).toBe(true);
  });
  test('a soft curve never leaves the frame; power is recorded in the log', () => {
    for (let seed = 1; seed <= 40; seed++) expect(pw(seed, 'soft', 'on', 'center', 'high', 'left').state.lastResult.outcome).not.toBe('offtarget');
    expect(pw(3, 'hard', 'early').state.log[0].sh).toEqual(['left', 'low', 'none', 'hard']);
  });
});

describe('feint (run-up trick)', () => {
  const fe = (seed, timing) => {
    let s = rules.createInitialState({ seed, constraints: { power: true } });
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', timing))).state;
    return rules.applyCommand(s, cmd(s, 'shoot', 'A', { ...shot('left', 'low', 'none'), feint: true }));
  };
  test('a feint wrong-foots an early dive that would otherwise cover a straight shot', () => {
    for (let seed = 1; seed <= 20; seed++) expect(fe(seed, 'early').state.lastResult.outcome).not.toBe('saved');
  });
  test('a feint is a log suffix and only legal with the power constraint', () => {
    expect(fe(2, 'early').state.log[0].sh.slice(3)).toEqual(['normal', 'feint']);
    let n = rules.createInitialState({ seed: 1 });
    n = rules.applyCommand(n, cmd(n, 'dive', 'B', dive('left', 'low', 'on'))).state;
    expect(rules.applyCommand(n, cmd(n, 'shoot', 'A', { ...shot('left', 'low', 'none'), feint: true })).ok).toBe(false);
  });
});

describe('ring, target drill and endless keeper', () => {
  const run = (cons, seed, n, pick, timing = 'late') => {
    let s = rules.createInitialState({ seed, rounds: cons.drill ? 10 : 5, constraints: cons });
    for (let i = 0; i < n && !s.over; i++) {
      s = rules.applyCommand(s, cmd(s, 'dive', rules.keeperSide(s), dive('left', 'low', timing))).state;
      const ring = rules.ringFor(s);
      s = rules.applyCommand(s, cmd(s, 'shoot', s.shooter, pick(ring, i))).state;
    }
    return s;
  };
  test('the ring is seeded per kick and a goal through it counts double', () => {
    const s0 = rules.createInitialState({ seed: 11, constraints: { ring: true } });
    expect(rules.ringFor(s0)).toEqual(rules.ringFor(rules.createInitialState({ seed: 11, constraints: { ring: true } })));
    expect(rules.ringFor(rules.createInitialState({ seed: 11 }))).toBe(null);
    let hit = null;
    for (let seed = 1; seed < 60 && !hit; seed++) {
      const s = run({ ring: true }, seed, 1, (ring) => shot(ring.dir, ring.height, 'none'));
      if (s.lastResult.outcome === 'goal') hit = s;
    }
    expect(hit.scoreA).toBe(2);
    expect(hit.ringsA).toBe(1);
    expect(hit.log[0].r).toBe(1);
  });
  test('target drill: ten balls, only rings score, no keeper, A keeps shooting', () => {
    const s = run({ drill: true }, 3, 10, (ring) => shot(ring.dir, ring.height, 'none'));
    expect(s.over).toBe(true);
    expect(s.kicksA).toBe(10);
    expect(s.kicksB).toBe(0);
    expect(s.scoreA).toBe(10);
    expect(s.terminalReason).toBe('drill-complete');
    expect(s.winner).toBe('A');
    const miss = run({ drill: true }, 3, 10, (ring) => shot(ring.dir === 'left' ? 'right' : 'left', ring.height, 'none'));
    expect(miss.scoreA).toBe(0);
    expect(miss.winner).toBe('B');
  });
  test('endless keeper ends on the first goal not scored', () => {
    const s = run({ endless: true }, 5, 40, () => shot('left', 'low', 'none'), 'on');
    expect(s.over).toBe(true);
    expect(s.terminalReason).toBe('endless-over');
    expect(s.winner).toBe('B');
    expect(s.kicksB).toBe(0);
  });
});

describe('earned shot and gloves', () => {
  const er = (seed, ratings, timing, curve = 'none') => {
    let s = rules.createInitialState({ seed, constraints: { ratings } });
    s = rules.applyCommand(s, cmd(s, 'dive', 'B', dive('left', 'low', timing))).state;
    return rules.applyCommand(s, cmd(s, 'shoot', 'A', shot('left', 'low', curve))).state.lastResult.outcome;
  };
  test('ratings are clamped, optional and keep a default state unchanged', () => {
    expect(rules.createInitialState({ seed: 1 }).constraints.ratings).toBe(undefined);
    expect(rules.createInitialState({ seed: 1, constraints: { ratings: { A: { shot: 9, gloves: -2 } } } }).constraints.ratings).toEqual({ A: { shot: 3, gloves: 0 } });
  });
  test('gloves reach late dives: level 1 against straight shots, level 2 against curve', () => {
    expect(er(4, { B: { shot: 0, gloves: 0 } }, 'late')).toBe('goal');
    expect(er(4, { B: { shot: 0, gloves: 1 } }, 'late')).toBe('saved');
    let saved = 0;
    for (let seed = 1; seed <= 30; seed++) if (er(seed, { B: { shot: 0, gloves: 1 } }, 'late', 'right') === 'saved') saved++;
    expect(saved).toBe(0);
    let s2 = 0;
    for (let seed = 1; seed <= 30; seed++) if (er(seed, { B: { shot: 0, gloves: 2 } }, 'late', 'left') === 'saved') s2++;
    expect(s2).toBeGreaterThan(0);
  });
  test('a better shot leaves the frame less often with a curve', () => {
    let a = 0, b = 0;
    for (let seed = 1; seed <= 400; seed++) {
      if (er(seed, undefined, 'on', 'left') === 'offtarget') a++;
      if (er(seed, { A: { shot: 3, gloves: 0 } }, 'on', 'left') === 'offtarget') b++;
    }
    expect(b).toBeLessThan(a);
  });
});
