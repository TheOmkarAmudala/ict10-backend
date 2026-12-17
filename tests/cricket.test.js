'use strict';
const C = require('../src/services/cricket');

const R = C.rulesOf({ oversPerInnings: 2, playersPerSide: 3, maxOversPerBowler: 1 });
const ball = (batterId, runsOffBat = 0, more = {}) => ({ batterId, nonStrikerId: batterId === 'a1' ? 'a2' : 'a1', bowlerId: 'b1', runsOffBat, ...more });

describe('analyseBall', () => {
  test('legal ball, wide, no-ball, byes and penalty runs', () => {
    expect(C.analyseBall(ball('a1', 4), R)).toMatchObject({ legal: true, teamRuns: 4, batterRuns: 4, bowlerRuns: 4 });
    expect(C.analyseBall(ball('a1', 0, { extras: { type: 'wide', runs: 2 } }), R)).toMatchObject({ legal: false, teamRuns: 3, bowlerRuns: 3, facedByBatter: false });
    expect(C.analyseBall(ball('a1', 6, { extras: { type: 'no_ball' } }), R)).toMatchObject({ legal: false, teamRuns: 7, batterRuns: 6, bowlerRuns: 7, facedByBatter: true });
    expect(C.analyseBall(ball('a1', 0, { extras: { type: 'leg_bye', runs: 2 } }), R)).toMatchObject({ legal: true, teamRuns: 2, batterRuns: 0, bowlerRuns: 0 });
    expect(C.analyseBall(ball('a1', 1, { extras: { type: 'penalty', runs: 5 } }), R)).toMatchObject({ teamRuns: 6, batterRuns: 1 });
  });

  test('rejects impossible combinations', () => {
    expect(() => C.analyseBall(ball('a1', 1, { extras: { type: 'wide' } }), R)).toThrow(/wide cannot have runs off the bat/);
    expect(() => C.analyseBall(ball('a1', 0, { extras: { type: 'wide' }, wicket: { kind: 'bowled' } }), R)).toThrow(/not possible off a wide/);
    expect(() => C.analyseBall(ball('a1', 0, { extras: { type: 'no_ball' }, wicket: { kind: 'lbw' } }), R)).toThrow(/not possible off a no-ball/);
    expect(() => C.analyseBall(ball('a1', 2, { extras: { type: 'bye', runs: 1 } }), R)).toThrow(/cannot also have runs/);
    expect(() => C.analyseBall(ball('a1', 0, { extras: { type: 'dead_ball' } }), R)).toThrow(/Unknown extras/);
    expect(() => C.analyseBall(ball('a1', 0, { wicket: { kind: 'vanished' } }), R)).toThrow(/Unknown dismissal/);
    expect(C.analyseBall(ball('a1', 0, { extras: { type: 'wide' }, wicket: { kind: 'stumped' } }), R).isWicket).toBe(true);
    expect(C.analyseBall(ball('a1', 0, { wicket: { kind: 'retired_hurt' } }), R).isWicket).toBe(false);
    expect(C.analyseBall(ball('a1', 0, { wicket: { kind: 'run_out' } }), R).bowlerWicket).toBe(false);
  });
});

describe('summariseInnings and checkNewBall', () => {
  test('builds a scorecard, ends the innings at the over quota, tracks maidens and fall of wickets', () => {
    const over1 = [ball('a1', 0), ball('a1', 0), ball('a1', 0), ball('a1', 0), ball('a1', 0), ball('a1', 0)];
    const over2 = [4, 0, 6, 1, 0].map((r) => ({ ...ball('a2', r), bowlerId: 'b2' }));
    over2.push({ ...ball('a2', 0), bowlerId: 'b2', wicket: { kind: 'caught', fielderId: 'b1' } });
    const s = C.summariseInnings([...over1, ...over2], R, { battingTeamSize: 3 });
    expect(s).toMatchObject({ runs: 11, wickets: 1, legalBalls: 12, overs: '2.0', complete: true, allOut: false });
    expect(s.bowling.b1).toMatchObject({ maidens: 1, overs: '1.0', dots: 6, economy: 0 });
    expect(s.bowling.b2).toMatchObject({ runs: 11, wickets: 1 });
    expect(s.batting.a2).toMatchObject({ runs: 11, balls: 6, fours: 1, sixes: 1, out: true });
    expect(s.fallOfWickets).toEqual([{ wicket: 1, runs: 11, overs: '2.0', playerId: 'a2' }]);
    expect(C.checkNewBall(s, ball('a3'), R)).toMatch(/already complete/);
  });

  test('innings ends when the target is reached or the side is all out', () => {
    const chase = C.summariseInnings([ball('a1', 6), ball('a1', 6)], R, { target: 10 });
    expect(chase).toMatchObject({ complete: true, runsNeeded: 0, ballsRemaining: 10 });
    const out = C.summariseInnings([ball('a1', 0, { wicket: { kind: 'bowled' } }), ball('a2', 0, { wicket: { kind: 'lbw' } })], R, { battingTeamSize: 3 });
    expect(out).toMatchObject({ allOut: true, complete: true, wickets: 2 });
  });

  test('blocks consecutive overs, over-quota bowlers, mid-over changes and dismissed batters', () => {
    const over = Array.from({ length: 6 }, () => ball('a1', 1));
    const s = C.summariseInnings(over, C.rulesOf({ oversPerInnings: 4, maxOversPerBowler: 1 }));
    expect(C.checkNewBall(s, ball('a1'), C.rulesOf({ oversPerInnings: 4, maxOversPerBowler: 1 }))).toMatch(/consecutive overs/);
    const s2 = C.summariseInnings([...over, ...Array.from({ length: 6 }, () => ({ ...ball('a1', 1), bowlerId: 'b2' }))], C.rulesOf({ oversPerInnings: 4, maxOversPerBowler: 1 }));
    expect(C.checkNewBall(s2, ball('a1'), C.rulesOf({ oversPerInnings: 4, maxOversPerBowler: 1 }))).toMatch(/maximum 1 overs/);
    const mid = C.summariseInnings([ball('a1', 0)], R);
    expect(C.checkNewBall(mid, { ...ball('a1'), bowlerId: 'b9' }, R)).toMatch(/over is in progress/);
    expect(C.checkNewBall(mid, { ...ball('a1'), bowlerId: 'b9', bowlerChangeReason: 'injury' }, R)).toBeNull();
    const w = C.summariseInnings([ball('a1', 0, { wicket: { kind: 'bowled' } })], C.rulesOf({}));
    expect(C.checkNewBall(w, ball('a1'), C.rulesOf({}))).toMatch(/dismissed batter/);
    expect(C.checkNewBall(w, { ...ball('a2'), nonStrikerId: 'a2' }, C.rulesOf({}))).toMatch(/must be different/);
    expect(C.checkNewBall(C.summariseInnings([], R), ball('a1', 1, { extras: { type: 'wide' } }), R)).toMatch(/wide/);
  });
});

describe('results and points table', () => {
  const inn = (runs, wickets, legalBalls, allOut = false) => ({ runs, wickets, legalBalls, allOut });
  test('wins by runs, by wickets, ties and super overs', () => {
    expect(C.decideResult(inn(80, 3, 60), inn(70, 5, 60), { teamBatFirst: 'A', teamBatSecond: 'B', rules: C.rulesOf({}) })).toMatchObject({ type: 'win', winnerId: 'A', margin: { runs: 10 }, summary: 'won by 10 runs' });
    expect(C.decideResult(inn(80, 3, 60), inn(81, 9, 50), { teamBatFirst: 'A', teamBatSecond: 'B', rules: C.rulesOf({}) })).toMatchObject({ winnerId: 'B', summary: 'won by 1 wicket', margin: { wickets: 1, ballsRemaining: 10 } });
    expect(C.decideResult(inn(80, 3, 60), inn(80, 4, 60), { teamBatFirst: 'A', teamBatSecond: 'B' })).toMatchObject({ type: 'tie' });
    expect(C.decideResult(inn(80, 3, 60), inn(80, 4, 60), { teamBatFirst: 'A', teamBatSecond: 'B', superOverWinnerId: 'B' })).toMatchObject({ type: 'win', winnerId: 'B', loserId: 'A', tiedOnScores: true });
    expect(C.decideResult(null, inn(1, 0, 1))).toBeNull();
  });

  test('points, NRR (all out counts full quota), tie-break and no-results', () => {
    const teams = [{ _id: 'A', name: 'Alpha' }, { _id: 'B', name: 'Bravo' }, { _id: 'C', name: 'Charlie' }];
    const matches = [
      { teamAId: 'A', teamBId: 'B', result: { type: 'win', winnerId: 'A', loserId: 'B' }, innings: [{ battingTeamId: 'A', bowlingTeamId: 'B', runs: 100, legalBalls: 60 }, { battingTeamId: 'B', bowlingTeamId: 'A', runs: 50, legalBalls: 30, allOut: true }] },
      { teamAId: 'B', teamBId: 'C', result: { type: 'tie' }, innings: [{ battingTeamId: 'B', bowlingTeamId: 'C', runs: 60, legalBalls: 60 }, { battingTeamId: 'C', bowlingTeamId: 'B', runs: 60, legalBalls: 60 }] },
      { teamAId: 'A', teamBId: 'C', result: { type: 'no_result' }, innings: [{ battingTeamId: 'A', bowlingTeamId: 'C', runs: 99, legalBalls: 30 }] },
      { teamAId: 'A', teamBId: 'X', result: { type: 'win', winnerId: 'A', loserId: 'X' } },
      { teamAId: 'A', teamBId: 'B' },
    ];
    const t = C.pointsTable(teams, matches, C.rulesOf({}));
    expect(t.map((r) => r.franchiseId)).toEqual(['A', 'C', 'B']);
    const a = t[0];
    expect(a).toMatchObject({ played: 2, won: 1, noResult: 1, points: 3, nrr: 5, position: 1 });
    const b = t.find((r) => r.franchiseId === 'B');
    expect(b).toMatchObject({ played: 2, lost: 1, tied: 1, points: 1, oversFaced: '20.0' });
    expect(b.nrr).toBe(-2.5);
    expect(C.oversString(13)).toBe('2.1');
  });
});
