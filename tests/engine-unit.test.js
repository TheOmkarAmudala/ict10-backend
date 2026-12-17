'use strict';
/**
 * Exact-value tests for the scoring engine, stats, the audit chain and messaging.
 * They pin every counter so that mutation testing can tell when the arithmetic changes.
 */
const db = require('../src/db');
const C = require('../src/services/cricket');
const S = require('../src/services/standings');
const { audit, verifyChain } = require('../src/lib/audit');
const notify = require('../src/lib/notify');

beforeAll(async () => { await db.connect(''); });
afterAll(() => db.disconnect());

const b1 = (batterId, runsOffBat, more = {}) => ({ batterId, nonStrikerId: 'a2', bowlerId: 'b1', runsOffBat, ...more });
const b2 = (batterId, nonStrikerId, runsOffBat, more = {}) => ({ batterId, nonStrikerId, bowlerId: 'b2', runsOffBat, ...more });

function busyInnings() {
  return [
    b1('a1', 4),
    b1('a1', 6),
    b1('a1', 4, { extras: { type: 'no_ball' } }),
    b1('a1', 6, { extras: { type: 'no_ball' }, notBoundary: true }),
    b1('a1', 0, { extras: { type: 'wide', runs: 1 } }),
    b1('a1', 0),
    b1('a1', 0, { extras: { type: 'bye', runs: 2 } }),
    b1('a1', 0, { extras: { type: 'leg_bye', runs: 1 } }),
    b1('a1', 0, { extras: { type: 'penalty', runs: 5 } }),
    b2('a1', 'a2', 4, { notBoundary: true }),
    b2('a1', 'a2', 0, { wicket: { kind: 'caught', fielderId: 'f1' } }),
    b2('a3', 'a2', 1),
    b2('a3', 'a2', 0, { wicket: { kind: 'run_out', playerOutId: 'a2', fielderId: 'f2' } }),
    b2('a3', 'a4', 0, { wicket: { kind: 'retired_hurt' } }),
  ];
}

describe('summariseInnings: every counter', () => {
  test('runs, extras, boundaries, dots, wickets and partnership', () => {
    const s = C.summariseInnings(busyInnings(), null);
    expect(s.runs).toBe(37);
    expect(s.wickets).toBe(2);
    expect(s.legalBalls).toBe(11);
    expect(s.overs).toBe('1.5');
    expect(s.runRate).toBe(20.18);
    expect(s.extras).toEqual({ wides: 2, noBalls: 2, byes: 2, legByes: 1, penalty: 5, total: 12 });
    expect(s.partnership).toEqual({ runs: 0, balls: 1 });
    expect(s.overSummaries).toEqual([{ over: 1, bowlerId: 'b1', runs: 24 }]);
    expect(s.lastBowlerOfPreviousOver).toBe('b1');
    expect(s.currentOverBowler).toBe('b2');
    expect(s.ballsInCurrentOver).toBe(5);
    expect(s.fallOfWickets).toEqual([
      { wicket: 1, runs: 36, overs: '1.2', playerId: 'a1' },
      { wicket: 2, runs: 37, overs: '1.4', playerId: 'a2' },
    ]);
    expect(s.allOut).toBe(false);
    expect(s.complete).toBe(false);
    expect(s.target).toBeUndefined();
    expect(s.runsNeeded).toBeUndefined();

    expect(s.batting.a1).toEqual({ playerId: 'a1', runs: 24, balls: 10, fours: 2, sixes: 1, out: true, howOut: { kind: 'caught', bowlerId: 'b2', fielderId: 'f1' }, strikeRate: 240 });
    expect(s.batting.a2).toEqual({ playerId: 'a2', runs: 0, balls: 0, fours: 0, sixes: 0, out: true, howOut: { kind: 'run_out', bowlerId: null, fielderId: 'f2' }, strikeRate: 0 });
    expect(s.batting.a3).toEqual({ playerId: 'a3', runs: 1, balls: 3, fours: 0, sixes: 0, out: false, howOut: { kind: 'retired_hurt' }, strikeRate: 33.33 });
    expect(s.batting.a4).toMatchObject({ runs: 0, balls: 0, out: false, howOut: null });

    expect(s.bowling.b1).toEqual({ playerId: 'b1', legalBalls: 6, runs: 24, wickets: 0, wides: 1, noBalls: 2, dots: 1, maidens: 0, overs: '1.0', economy: 24 });
    expect(s.bowling.b2).toEqual({ playerId: 'b2', legalBalls: 5, runs: 5, wickets: 1, wides: 0, noBalls: 0, dots: 0, maidens: 0, overs: '0.5', economy: 6 });
  });

  test('chasing: target, runs needed, balls left and completion', () => {
    const open = C.summariseInnings(busyInnings(), null, { target: 40 });
    expect(open).toMatchObject({ target: 40, runsNeeded: 3, ballsRemaining: 49, complete: false });
    const done = C.summariseInnings(busyInnings(), null, { target: 37 });
    expect(done).toMatchObject({ target: 37, runsNeeded: 0, complete: true });
    const over = C.summariseInnings(busyInnings(), null, { target: 30 });
    expect(over.runsNeeded).toBe(0);
  });

  test('a maiden counts only runs charged to the bowler, and empty innings are zeroed', () => {
    const balls = [0, 0, 0, 0, 0].map(() => b1('a1', 0));
    balls.push(b1('a1', 0, { extras: { type: 'bye', runs: 4 } }));
    const s = C.summariseInnings(balls, null);
    expect(s.bowling.b1.maidens).toBe(1);
    expect(s.bowling.b1.dots).toBe(5);
    expect(s.runs).toBe(4);
    expect(s.currentOverBowler).toBeNull();
    expect(s.ballsInCurrentOver).toBe(0);
    const empty = C.summariseInnings([], null);
    expect(empty).toMatchObject({ runs: 0, legalBalls: 0, overs: '0.0', runRate: 0, currentOverBowler: null, complete: false });
  });

  test('a side is all out at players minus one, and team size overrides the rule', () => {
    const w = (id) => b1(id, 0, { nonStrikerId: 'z', wicket: { kind: 'bowled' } });
    expect(C.summariseInnings([w('a1'), w('a3')], { playersPerSide: 3 }).allOut).toBe(true);
    expect(C.summariseInnings([w('a1')], { playersPerSide: 3 }).allOut).toBe(false);
    expect(C.summariseInnings([w('a1'), w('a3')], null, { battingTeamSize: 3 }).allOut).toBe(true);
    expect(C.summariseInnings([w('a1'), w('a3')], null, { battingTeamSize: 4 }).allOut).toBe(false);
  });

  test('custom no-ball and wide runs; no-ball byes are not charged to the bowler', () => {
    const R = { noBallRuns: 2, wideRuns: 2 };
    const nb = C.analyseBall(b1('a1', 0, { extras: { type: 'no_ball', runs: 1 } }), R);
    expect(nb).toMatchObject({ extrasRuns: 3, teamRuns: 3, bowlerRuns: 2, batterRuns: 0 });
    const wd = C.analyseBall(b1('a1', 0, { extras: { type: 'wide' } }), R);
    expect(wd).toMatchObject({ extrasRuns: 2, teamRuns: 2, bowlerRuns: 2, legal: false, facedByBatter: false });
    expect(C.analyseBall(b1('a1', 0, { extras: { type: 'bye' } }), R).extrasRuns).toBe(0);
    expect(C.analyseBall(b1('a1', 3), R)).toEqual({ legal: true, teamRuns: 3, batterRuns: 3, bowlerRuns: 3, facedByBatter: true, extrasRuns: 0, extrasType: null, isWicket: false, bowlerWicket: false });
  });

  test('which wickets are possible off a wide or a no-ball', () => {
    for (const kind of ['stumped', 'run_out', 'hit_wicket', 'obstructing_field']) {
      expect(() => C.analyseBall(b1('a1', 0, { extras: { type: 'wide' }, wicket: { kind } }))).not.toThrow();
    }
    for (const kind of ['run_out', 'obstructing_field', 'handled_ball']) {
      expect(() => C.analyseBall(b1('a1', 0, { extras: { type: 'no_ball' }, wicket: { kind } }))).not.toThrow();
    }
    expect(() => C.analyseBall(b1('a1', 0, { extras: { type: 'no_ball' }, wicket: { kind: 'stumped' } }))).toThrow('Wicket "stumped" is not possible off a no-ball');
    for (const kind of C.BOWLER_WICKETS) expect(C.analyseBall(b1('a1', 0, { wicket: { kind } })).bowlerWicket).toBe(true);
    for (const kind of ['run_out', 'retired_out', 'obstructing_field', 'timed_out', 'handled_ball']) {
      expect(C.analyseBall(b1('a1', 0, { wicket: { kind } }))).toMatchObject({ isWicket: true, bowlerWicket: false });
    }
  });

  test('oversString and rulesOf', () => {
    expect(C.oversString(0)).toBe('0.0');
    expect(C.oversString(13)).toBe('2.1');
    expect(C.oversString(13, 8)).toBe('1.5');
    const r = C.rulesOf({ points: { win: 4 }, oversPerInnings: 5 });
    expect(r.points).toEqual({ win: 4, tie: 1, noResult: 1, loss: 0 });
    expect(r.oversPerInnings).toBe(5);
    expect(r.ballsPerOver).toBe(6);
    expect(C.rulesOf(null)).toEqual(C.DEFAULT_RULES);
    expect(C.rulesOf({ maxOversPerBowler: 3 }).points).toEqual(C.DEFAULT_RULES.points);
  });
});

describe('checkNewBall messages', () => {
  const R = { oversPerInnings: 4, maxOversPerBowler: 1 };
  const over = (bowlerId) => [0, 0, 0, 0, 0, 0].map(() => ({ batterId: 'a1', nonStrikerId: 'a2', bowlerId, runsOffBat: 1 }));
  const nb = (more) => ({ batterId: 'a1', nonStrikerId: 'a2', bowlerId: 'b2', runsOffBat: 0, ...more });

  test('each rule gives its own message and a good ball gives null', () => {
    const afterOne = C.summariseInnings(over('b1'), R);
    expect(C.checkNewBall(afterOne, nb({ bowlerId: 'b1' }), R)).toBe('A bowler cannot bowl consecutive overs');
    expect(C.checkNewBall(afterOne, nb({ nonStrikerId: 'a1' }), R)).toBe('Batter and non-striker must be different players');
    expect(C.checkNewBall(afterOne, nb(), R)).toBeNull();
    const afterTwo = C.summariseInnings([...over('b1'), ...over('b2')], R);
    expect(C.checkNewBall(afterTwo, nb({ bowlerId: 'b1' }), R)).toBe('Bowler has already bowled the maximum 1 overs');
    expect(C.checkNewBall(afterTwo, nb({ bowlerId: 'b3' }), R)).toBeNull();
    const mid = C.summariseInnings(over('b1').slice(0, 3), R);
    expect(C.checkNewBall(mid, nb({ bowlerId: 'b2' }), R)).toBe('The over is in progress with another bowler (send bowlerChangeReason for an injury change)');
    expect(C.checkNewBall(mid, nb({ bowlerId: 'b2', bowlerChangeReason: 'injury' }), R)).toBeNull();
    expect(C.checkNewBall(mid, nb({ bowlerId: 'b1' }), R)).toBeNull();
    expect(C.checkNewBall(mid, nb({ bowlerId: 'b1', extras: { type: 'wide' }, runsOffBat: 2 }), R)).toBe('A wide cannot have runs off the bat');
    const out = C.summariseInnings([{ batterId: 'a1', nonStrikerId: 'a2', bowlerId: 'b1', runsOffBat: 0, wicket: { kind: 'bowled' } }], R);
    expect(C.checkNewBall(out, nb({ bowlerId: 'b1', batterId: 'a3', nonStrikerId: 'a1' }), R)).toBe('A dismissed batter cannot bat again');
    expect(C.checkNewBall(out, nb({ bowlerId: 'b1', batterId: 'a3' }), R)).toBeNull();
    expect(C.checkNewBall({ ...afterOne, complete: true }, nb(), R)).toBe('This innings is already complete');
  });
});

describe('decideResult', () => {
  const inn = (runs, wickets = 0, legalBalls = 60) => ({ runs, wickets, legalBalls });
  const teams = { teamBatFirst: 'A', teamBatSecond: 'B' };

  test('margins and wording', () => {
    expect(C.decideResult(inn(100), inn(101, 9, 50), teams)).toEqual({ type: 'win', winnerId: 'B', loserId: 'A', margin: { wickets: 1, ballsRemaining: 10 }, summary: 'won by 1 wicket' });
    expect(C.decideResult(inn(100), inn(101, 3, 59), { ...teams, battingTeamSize: 8 })).toMatchObject({ margin: { wickets: 4, ballsRemaining: 1 }, summary: 'won by 4 wickets' });
    expect(C.decideResult(inn(100), inn(99), teams)).toEqual({ type: 'win', winnerId: 'A', loserId: 'B', margin: { runs: 1 }, summary: 'won by 1 run' });
    expect(C.decideResult(inn(100), inn(90), teams).summary).toBe('won by 10 runs');
    expect(C.decideResult(inn(100), inn(100), teams)).toEqual({ type: 'tie', winnerId: null, summary: 'match tied' });
    expect(C.decideResult(inn(100), inn(100), { ...teams, superOverWinnerId: 'B' })).toEqual({ type: 'win', winnerId: 'B', loserId: 'A', margin: { superOver: true }, summary: 'won the super over', tiedOnScores: true });
    expect(C.decideResult(inn(100), inn(100), { ...teams, superOverWinnerId: 'A' }).loserId).toBe('B');
    expect(C.decideResult(inn(100), inn(100), { ...teams, superOverWinnerId: 'A', rules: { superOverDecidesWin: false } }).type).toBe('tie');
    expect(C.decideResult(null, inn(1), teams)).toBeNull();
    expect(C.decideResult(inn(1), null, teams)).toBeNull();
  });
});

describe('pointsTable', () => {
  const T = (id, name) => ({ _id: id, name });
  const innings = (bat, bowl, runs, legalBalls, allOut = false) => ({ battingTeamId: bat, bowlingTeamId: bowl, runs, legalBalls, allOut });

  test('points for each result, NRR with all-out quota, and the full tie-break order', () => {
    const teams = [T('A', 'Alpha'), T('B', 'Bravo'), T('C', 'Charlie'), T('D', 'Delta'), T('E', 'Echo'), T('F', 'Foxtrot')];
    const matches = [
      { teamAId: 'A', teamBId: 'B', result: { type: 'win', winnerId: 'A', loserId: 'B' }, innings: [innings('A', 'B', 60, 60), innings('B', 'A', 30, 30, true)] },
      { teamAId: 'C', teamBId: 'D', result: { type: 'tie' }, innings: [innings('C', 'D', 50, 60), innings('D', 'C', 50, 60)] },
      { teamAId: 'C', teamBId: 'D', result: { type: 'tie' } },
      { teamAId: 'E', teamBId: 'F', result: { type: 'no_result' }, innings: [innings('E', 'F', 99, 6)] },
      { teamAId: 'E', teamBId: 'F', result: { type: 'abandoned' } },
      { teamAId: 'A', teamBId: 'B' },
      { teamAId: 'A', teamBId: 'ZZ', result: { type: 'win', winnerId: 'A', loserId: 'ZZ' } },
    ];
    const rows = C.pointsTable(teams, matches, null);
    const by = Object.fromEntries(rows.map((r) => [r.franchiseId, r]));
    expect(by.A).toMatchObject({ played: 1, won: 1, lost: 0, points: 2, runsFor: 60, ballsFaced: 60, runsAgainst: 30, ballsBowled: 60, nrr: 3, oversFaced: '10.0', oversBowled: '10.0' });
    expect(by.B).toMatchObject({ played: 1, won: 0, lost: 1, points: 0, nrr: -3 });
    expect(by.C).toMatchObject({ played: 2, tied: 2, points: 2, nrr: 0 });
    expect(by.E).toMatchObject({ played: 2, noResult: 2, points: 2, runsFor: 0, ballsFaced: 0, nrr: 0, oversFaced: '0.0' });
    expect(by.F.noResult).toBe(2);
    expect(rows.map((r) => r.franchiseId)).toEqual(['A', 'C', 'D', 'E', 'F', 'B']);
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  test('wins break a points-and-NRR tie before the name, and custom points apply', () => {
    const teams = [T('X', 'Xray'), T('Y', 'Alpha'), T('Z', 'Zulu')];
    const matches = [
      { teamAId: 'Y', teamBId: 'Z', result: { type: 'tie' } },
      { teamAId: 'Y', teamBId: 'Z', result: { type: 'tie' } },
      { teamAId: 'X', teamBId: 'Z', result: { type: 'win', winnerId: 'X', loserId: 'Z' } },
      { teamAId: 'X', teamBId: 'Z', result: { type: 'win', winnerId: 'Z', loserId: 'X' } },
    ];
    expect(C.pointsTable(teams, matches, null).map((r) => r.franchiseId)).toEqual(['Z', 'X', 'Y']);
    const custom = C.pointsTable(teams, matches, { points: { win: 4, tie: 2, loss: 1 } });
    const by = Object.fromEntries(custom.map((r) => [r.franchiseId, r]));
    expect(by.X.points).toBe(5);
    expect(by.Y.points).toBe(4);
    expect(by.Z.points).toBe(9);
    expect(C.pointsTable([T('q', 'Bravo'), T('p', 'Alpha')], [], null).map((r) => r.name)).toEqual(['Alpha', 'Bravo']);
  });

  test('NRR uses overs, not balls, and a higher NRR ranks first on equal points', () => {
    const teams = [T('A', 'A'), T('B', 'B'), T('C', 'C')];
    const matches = [
      { teamAId: 'A', teamBId: 'C', result: { type: 'win', winnerId: 'A', loserId: 'C' }, innings: [innings('A', 'C', 61, 60), innings('C', 'A', 60, 60)] },
      { teamAId: 'B', teamBId: 'C', result: { type: 'win', winnerId: 'B', loserId: 'C' }, innings: [innings('B', 'C', 90, 60), innings('C', 'B', 30, 60)] },
    ];
    const rows = C.pointsTable(teams, matches, null);
    expect(rows.map((r) => r.franchiseId)).toEqual(['B', 'A', 'C']);
    expect(rows[0].nrr).toBe(6);
    expect(rows[1].nrr).toBe(0.1);
  });
});

describe('player stats', () => {
  const fx = (innings) => ({ finalInnings: innings });

  test('addMatch counts batting, bowling, best figures and fielding', () => {
    const s = S.emptyStats();
    S.addMatch(s, 'p3', fx([{
      batting: {
        p1: { runs: 30, balls: 15, fours: 3, sixes: 2, out: false },
        p2: { runs: 0, balls: 0, fours: 0, sixes: 0, out: true, howOut: { kind: 'run_out', fielderId: 'p3' } },
        p4: { runs: 10, balls: 5, fours: 1, sixes: 0, out: true, howOut: { kind: 'caught', fielderId: 'p3' } },
        p5: { runs: 2, balls: 3, fours: 0, sixes: 0, out: true, howOut: { kind: 'stumped', fielderId: 'p3' } },
        p6: { runs: 1, balls: 1, fours: 0, sixes: 0, out: true, howOut: { kind: 'bowled', fielderId: 'p3' } },
        p3: { runs: 0, balls: 0, fours: 0, sixes: 0, out: false },
      },
      bowling: { p3: { legalBalls: 12, runs: 20, wickets: 2 } },
    }]));
    expect(s).toMatchObject({ innings: 0, runs: 0, ballsBowled: 12, runsConceded: 20, wickets: 2, best: { wickets: 2, runs: 20 }, catches: 1, stumpings: 1, runOuts: 1 });

    S.addMatch(s, 'p3', fx([{ bowling: { p3: { legalBalls: 12, runs: 15, wickets: 2 } } }]));
    expect(s.best).toEqual({ wickets: 2, runs: 15 });
    S.addMatch(s, 'p3', fx([{ bowling: { p3: { legalBalls: 12, runs: 16, wickets: 2 } } }]));
    expect(s.best).toEqual({ wickets: 2, runs: 15 });
    S.addMatch(s, 'p3', fx([{ bowling: { p3: { legalBalls: 6, runs: 40, wickets: 3 } } }]));
    expect(s.best).toEqual({ wickets: 3, runs: 40 });
    S.addMatch(s, 'p3', fx([{ bowling: { p3: { legalBalls: 6, runs: 0, wickets: 1 } } }]));
    expect(s.best).toEqual({ wickets: 3, runs: 40 });
    expect(s).toMatchObject({ ballsBowled: 48, runsConceded: 91, wickets: 10 });

    const bat = S.emptyStats();
    S.addMatch(bat, 'p1', fx([{ batting: { p1: { runs: 30, balls: 15, fours: 3, sixes: 2, out: false } } }, { batting: { p1: { runs: 50, balls: 20, fours: 5, sixes: 1, out: true } } }]));
    S.addMatch(bat, 'p1', fx([{ batting: { p1: { runs: 0, balls: 0, fours: 0, sixes: 0, out: true } } }]));
    S.addMatch(bat, 'p1', fx([{ batting: { p1: { runs: 0, balls: 0, fours: 0, sixes: 0, out: false } } }]));
    S.addMatch(bat, 'p1', fx([{}]));
    S.addMatch(bat, 'p1', {});
    expect(bat).toMatchObject({ innings: 3, runs: 80, ballsFaced: 35, notOuts: 1, fours: 8, sixes: 3, highest: 50 });
    const f = S.finish(bat);
    expect(f).toMatchObject({ average: 40, strikeRate: 228.57, economy: null, bestFigures: null });
    expect(f.best).toBeUndefined();
  });

  test('finish handles no dismissals, no balls and bowling figures', () => {
    expect(S.finish(S.emptyStats())).toMatchObject({ average: null, strikeRate: 0, economy: null, bestFigures: null });
    const s = { ...S.emptyStats(), innings: 2, notOuts: 2, runs: 40, ballsFaced: 30, ballsBowled: 9, runsConceded: 14, best: { wickets: 2, runs: 7 } };
    expect(S.finish(s)).toMatchObject({ average: null, strikeRate: 133.33, economy: 9.33, bestFigures: '2/7' });
    const t = { ...S.emptyStats(), innings: 3, notOuts: 1, runs: 25 };
    expect(S.finish(t).average).toBe(12.5);
  });
});

describe('leaderboards, team stats and display names (database)', () => {
  beforeAll(async () => {
    await db.col('registrations').insertMany([
      { _id: 'r1', userId: 'u1', seasonId: 'S', profile: { fullName: 'Ravi Kumar' }, publicProfile: true },
      { _id: 'r2', userId: 'u2', seasonId: 'S', profile: { fullName: 'sunil  dev rao' }, publicProfile: false },
      { _id: 'r3', userId: 'u3', seasonId: 'S', profile: { fullName: 'Amit Shah' }, publicProfile: true },
    ]);
    const inn = (bat, bowl, runs, wickets, batting, bowling) => ({ battingTeamId: bat, bowlingTeamId: bowl, runs, wickets, batting, bowling });
    await db.col('fixtures').insertMany([
      { _id: 'f1', seasonId: 'S', status: 'finalised', teamAId: 'T1', teamBId: 'T2', startTime: new Date('2026-01-01'), result: { type: 'win', winnerId: 'T1' },
        finalInnings: [
          inn('T1', 'T2', 120, 4, { r1: { runs: 40, balls: 20, fours: 4, sixes: 3, out: true }, r2: { runs: 40, balls: 16, fours: 2, sixes: 4, out: false } }, {}),
          inn('T2', 'T1', 90, 9, { r4: { runs: 0, balls: 0, out: false } }, { r3: { legalBalls: 12, runs: 30, wickets: 3 }, r1: { legalBalls: 12, runs: 12, wickets: 3 }, r5: { legalBalls: 6, runs: 9, wickets: 0 } }),
        ] },
      { _id: 'f2', seasonId: 'S', status: 'finalised', teamAId: 'T2', teamBId: 'T1', startTime: new Date('2026-01-03'), result: { type: 'tie' },
        finalInnings: [inn('T2', 'T1', 100, 5, {}, {}), inn('T1', 'T2', 100, 2, { r3: { runs: 5, balls: 5, fours: 0, sixes: 0, out: true } }, {})] },
      { _id: 'f3', seasonId: 'S', status: 'finalised', teamAId: 'T1', teamBId: 'T3', startTime: new Date('2026-01-02'), result: {},
        finalInnings: [inn('T1', 'T3', 70, 1, {}, {})] },
      { _id: 'f4', seasonId: 'S', status: 'finalised', teamAId: 'T3', teamBId: 'T1', startTime: new Date('2026-01-04'), result: { type: 'win', winnerId: 'T3' },
        finalInnings: [inn('T3', 'T1', 150, 3, {}, {}), inn('T1', 'T3', 149, 7, {}, {})] },
      { _id: 'f5', seasonId: 'S', status: 'scheduled', teamAId: 'T1', teamBId: 'T2', startTime: new Date('2026-01-05') },
      { _id: 'f6', seasonId: 'S', status: 'finalised', teamAId: 'T1', teamBId: 'T2', startTime: new Date('2026-01-06'), result: { type: 'win', winnerId: 'T1' }, finalInnings: [inn('T1', 'T2', 80, 0, {}, {}), inn('T2', 'T1', 60, 10, {}, {})] },
      { _id: 'f7', seasonId: 'S', status: 'finalised', teamAId: 'T1', teamBId: 'T2', startTime: new Date('2026-01-07'), result: { type: 'win', winnerId: 'T2' } },
    ]);
  });

  test('displayNames shows full names only for public profiles', async () => {
    expect(await S.displayNames(['r1', 'r2', 'r2', 'nobody'])).toEqual({ r1: 'Ravi Kumar', r2: 'S. D. R.' });
  });

  test('leaderboards rank by the stat, then the tie-breaker, and leave out zeros', async () => {
    const lb = await S.leaderboards('S');
    expect(lb.mostRuns.map((x) => [x.playerId, x.runs, x.name])).toEqual([['r2', 40, 'S. D. R.'], ['r1', 40, 'Ravi Kumar'], ['r3', 5, 'Amit Shah']]);
    expect(lb.mostWickets.map((x) => [x.playerId, x.wickets, x.economy])).toEqual([['r1', 3, 6], ['r3', 3, 15]]);
    expect(lb.mostSixes.map((x) => [x.playerId, x.sixes])).toEqual([['r2', 4], ['r1', 3]]);
    expect(lb.mostRuns.find((x) => x.playerId === 'r4')).toBeUndefined();
    const one = await S.leaderboards('S', 1);
    expect(one.mostRuns).toHaveLength(1);
    expect((await S.leaderboards('none')).mostRuns).toEqual([]);
  });

  test('teamStats totals results, runs, best and worst totals and the last five results', async () => {
    const t1 = await S.teamStats('S', 'T1');
    expect(t1).toEqual({
      played: 6, won: 2, lost: 2, tied: 1, noResult: 1, runsFor: 519, runsAgainst: 400, wicketsTaken: 27, wicketsLost: 14,
      highestTotal: 149, lowestTotal: 70, form: ['N', 'T', 'L', 'W', 'L'],
    });
    const t3 = await S.teamStats('S', 'T3');
    expect(t3).toMatchObject({ played: 2, won: 1, lost: 0, noResult: 1, runsFor: 150, runsAgainst: 219, highestTotal: 150, lowestTotal: 150, form: ['N', 'W'] });
    expect(await S.teamStats('S', 'T9')).toMatchObject({ played: 0, highestTotal: null, lowestTotal: null, form: [] });
  });

  test('playerStats counts only matches in the playing XI', async () => {
    await db.col('team_sheets').insertMany([{ fixtureId: 'f1', playingXI: ['r1'] }, { fixtureId: 'f2', playingXI: ['r1'] }]);
    expect(await S.playerStats('S', 'r1')).toMatchObject({ matches: 2, innings: 1, runs: 40, wickets: 3, bestFigures: '3/12', average: 40, strikeRate: 200, economy: 6 });
    expect(await S.playerStats('S', 'r9')).toMatchObject({ matches: 0, runs: 0 });
  });
});

describe('audit chain', () => {
  test('a clean chain verifies; an edit or a deletion is caught at the right entry', async () => {
    expect(await verifyChain()).toEqual({ valid: true, checked: 0 });
    const actor = { _id: 'u1', roles: ['admin'] };
    await audit(actor, 'create', 'thing', 't1', { after: { a: 1 } });
    await audit(null, 'update', 'thing', 't1', { before: { a: 1 }, after: { a: 2 }, reason: 'fix' });
    const third = await audit(actor, 'delete', 'thing', undefined);
    expect(third).toMatchObject({ seq: 3, entityId: null, before: null, after: null, reason: null });
    const all = await db.col('audit_logs').find({}, { sort: { seq: 1 } });
    expect(all[0]).toMatchObject({ seq: 1, prevHash: null, actorId: 'u1', actorRoles: ['admin'] });
    expect(all[1]).toMatchObject({ actorId: null, actorRoles: ['system'], prevHash: all[0].hash, reason: 'fix' });
    expect(all[2].prevHash).toBe(all[1].hash);
    expect(all[0].hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyChain()).toEqual({ valid: true, checked: 3 });

    await db.col('audit_logs').updateOne({ seq: 2 }, { $set: { after: { a: 3 } } });
    expect(await verifyChain()).toEqual({ valid: false, brokenAtSeq: 2, checked: 3 });
    await db.col('audit_logs').updateOne({ seq: 2 }, { $set: { after: { a: 2 } } });
    expect(await verifyChain()).toEqual({ valid: true, checked: 3 });

    for (const field of ['actorId', 'action', 'entity', 'entityId', 'before', 'reason', 'at', 'actorRoles']) {
      const orig = all[0][field];
      await db.col('audit_logs').updateOne({ seq: 1 }, { $set: { [field]: field === 'at' ? new Date(0) : 'changed' } });
      expect(await verifyChain()).toMatchObject({ valid: false, brokenAtSeq: 1 });
      await db.col('audit_logs').updateOne({ seq: 1 }, { $set: { [field]: orig } });
    }
    expect((await verifyChain()).valid).toBe(true);

    await db.col('audit_logs').deleteOne({ seq: 2 });
    expect(await verifyChain()).toEqual({ valid: false, brokenAtSeq: 3, checked: 2 });
  });
});

describe('notify', () => {
  test('each channel reports its own provider and status', async () => {
    expect(await notify.providers.sms()).toEqual({ status: 'sent', provider: 'mock-sms' });
    expect(await notify.providers.email()).toEqual({ status: 'sent', provider: 'mock-email' });
    expect(await notify.providers.whatsapp()).toEqual({ status: 'sent', provider: 'mock-whatsapp' });
    expect(await notify.providers.push()).toEqual({ status: 'sent', provider: 'mock-push' });
    expect(await notify.providers.in_app()).toEqual({ status: 'delivered', provider: 'in-app' });
  });

  test('sendMessage stores the message with defaults', async () => {
    const m = await notify.sendMessage({ userId: 'u9', subject: 'Hi', body: 'There' });
    expect(m).toMatchObject({ userId: 'u9', channel: 'in_app', category: 'transactional', meta: {}, status: 'delivered', provider: 'in-app', read: false });
    expect(m.createdAt).toBeInstanceOf(Date);
    const e = await notify.sendMessage({ userId: 'u9', channel: 'email', body: 'x', category: 'marketing', meta: { k: 1 } });
    expect(e).toMatchObject({ channel: 'email', status: 'sent', provider: 'mock-email', category: 'marketing', meta: { k: 1 } });
  });

  test('render handles spacing, word characters and repeated keys', () => {
    expect(notify.render('{{a}}-{{  a  }}-{{a_b1}}', { a: 'x', a_b1: 'y' })).toBe('x-x-y');
    expect(notify.render('{{a-b}} {{}}', { 'a-b': 1 })).toBe('{{a-b}} {{}}');
    expect(notify.render('{{n}}', { n: false })).toBe('false');
    expect(notify.render('plain')).toBe('plain');
    expect(notify.render(42)).toBe('42');
  });
});
