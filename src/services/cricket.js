'use strict';
/**
 * Pure cricket scoring engine for limited-overs (T10) matches.
 * Inputs are recorded ball events; everything else (scorecards, results, NRR, points) is derived.
 */

const DEFAULT_RULES = {
  oversPerInnings: 10,
  ballsPerOver: 6,
  maxOversPerBowler: 2,
  playersPerSide: 11,
  noBallRuns: 1,
  wideRuns: 1,
  points: { win: 2, tie: 1, noResult: 1, loss: 0 },
  superOverDecidesWin: true,
  appealWindowHours: 48,
};

const BOWLER_WICKETS = ['bowled', 'caught', 'lbw', 'stumped', 'hit_wicket'];
const WICKET_KINDS = [...BOWLER_WICKETS, 'run_out', 'retired_out', 'obstructing_field', 'timed_out', 'handled_ball'];
const NOT_A_WICKET = ['retired_hurt'];

function rulesOf(r) {
  return { ...DEFAULT_RULES, ...(r || {}), points: { ...DEFAULT_RULES.points, ...((r && r.points) || {}) } };
}

/** Classify a single delivery into its scoring effects. Throws on impossible combinations. */
function analyseBall(ball, rules) {
  const R = rulesOf(rules);
  const ex = ball.extras || null;
  const runsOffBat = ball.runsOffBat || 0;
  const w = ball.wicket || null;
  const out = { legal: true, teamRuns: 0, batterRuns: 0, bowlerRuns: 0, facedByBatter: true, extrasRuns: 0, extrasType: ex ? ex.type : null };
  if (!ex) {
    out.teamRuns = runsOffBat; out.batterRuns = runsOffBat; out.bowlerRuns = runsOffBat;
  } else if (ex.type === 'wide') {
    if (runsOffBat) throw new Error('A wide cannot have runs off the bat');
    out.legal = false; out.facedByBatter = false;
    out.extrasRuns = R.wideRuns + (ex.runs || 0);
    out.teamRuns = out.extrasRuns; out.bowlerRuns = out.extrasRuns;
    if (w && !['stumped', 'run_out', 'hit_wicket', 'obstructing_field'].includes(w.kind)) throw new Error(`Wicket "${w.kind}" is not possible off a wide`);
  } else if (ex.type === 'no_ball') {
    out.legal = false;
    out.extrasRuns = R.noBallRuns + (ex.runs || 0);
    out.teamRuns = out.extrasRuns + runsOffBat; out.batterRuns = runsOffBat; out.bowlerRuns = R.noBallRuns + runsOffBat;
    if (w && !['run_out', 'obstructing_field', 'handled_ball'].includes(w.kind)) throw new Error(`Wicket "${w.kind}" is not possible off a no-ball`);
  } else if (ex.type === 'bye' || ex.type === 'leg_bye') {
    if (runsOffBat) throw new Error('Byes and leg-byes cannot also have runs off the bat');
    out.extrasRuns = ex.runs || 0; out.teamRuns = out.extrasRuns;
  } else if (ex.type === 'penalty') {
    out.extrasRuns = ex.runs || 0; out.teamRuns = out.extrasRuns + runsOffBat;
    out.batterRuns = runsOffBat; out.bowlerRuns = runsOffBat;
  } else {
    throw new Error(`Unknown extras type ${ex.type}`);
  }
  if (w && !WICKET_KINDS.includes(w.kind) && !NOT_A_WICKET.includes(w.kind)) throw new Error(`Unknown dismissal ${w.kind}`);
  out.isWicket = !!w && !NOT_A_WICKET.includes(w.kind);
  out.bowlerWicket = !!w && BOWLER_WICKETS.includes(w.kind);
  return out;
}

const oversString = (legalBalls, bpo = 6) => `${Math.floor(legalBalls / bpo)}.${legalBalls % bpo}`;

/** Build an innings summary from its ball events (in order). */
function summariseInnings(balls, rules, { battingTeamSize, target } = {}) {
  const R = rulesOf(rules);
  const s = {
    runs: 0, wickets: 0, legalBalls: 0, overs: '0.0',
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, penalty: 0, total: 0 },
    batting: {}, bowling: {}, fallOfWickets: [], overSummaries: [], partnership: { runs: 0, balls: 0 },
    complete: false, allOut: false, lastBowlerOfPreviousOver: null, currentOverBowler: null,
  };
  const maxWickets = (battingTeamSize || R.playersPerSide) - 1;
  const bat = (id) => (s.batting[id] = s.batting[id] || { playerId: id, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, howOut: null });
  const bowl = (id) => (s.bowling[id] = s.bowling[id] || { playerId: id, legalBalls: 0, runs: 0, wickets: 0, wides: 0, noBalls: 0, dots: 0, maidens: 0 });
  let overRuns = 0; let overBowler = null; let overBalls = 0;
  for (const b of balls) {
    const a = analyseBall(b, R);
    s.runs += a.teamRuns;
    bat(b.batterId); if (b.nonStrikerId) bat(b.nonStrikerId);
    const bo = bowl(b.bowlerId);
    if (a.legal) { s.legalBalls++; bo.legalBalls++; overBalls++; }
    bo.runs += a.bowlerRuns;
    if (a.facedByBatter) s.batting[b.batterId].balls++;
    s.batting[b.batterId].runs += a.batterRuns;
    if (!b.extras && (b.runsOffBat === 4) && !b.notBoundary) s.batting[b.batterId].fours++;
    if (!b.extras && (b.runsOffBat === 6) && !b.notBoundary) s.batting[b.batterId].sixes++;
    if (b.extras && b.extras.type === 'no_ball' && b.runsOffBat === 4 && !b.notBoundary) s.batting[b.batterId].fours++;
    if (b.extras && b.extras.type === 'no_ball' && b.runsOffBat === 6 && !b.notBoundary) s.batting[b.batterId].sixes++;
    if (a.legal && a.teamRuns === 0 && !b.wicket) bo.dots++;
    const t = a.extrasType;
    if (t === 'wide') { s.extras.wides += a.extrasRuns; bo.wides++; }
    if (t === 'no_ball') { s.extras.noBalls += a.extrasRuns; bo.noBalls++; }
    if (t === 'bye') s.extras.byes += a.extrasRuns;
    if (t === 'leg_bye') s.extras.legByes += a.extrasRuns;
    if (t === 'penalty') s.extras.penalty += a.extrasRuns;
    s.partnership.runs += a.teamRuns; if (a.legal) s.partnership.balls++;
    overRuns += a.bowlerRuns; overBowler = b.bowlerId;
    if (a.isWicket) {
      s.wickets++;
      const outId = b.wicket.playerOutId || b.batterId;
      const ob = bat(outId);
      ob.out = true; ob.howOut = { kind: b.wicket.kind, bowlerId: a.bowlerWicket ? b.bowlerId : null, fielderId: b.wicket.fielderId || null };
      if (a.bowlerWicket) bo.wickets++;
      s.fallOfWickets.push({ wicket: s.wickets, runs: s.runs, overs: oversString(s.legalBalls, R.ballsPerOver), playerId: outId });
      s.partnership = { runs: 0, balls: 0 };
    } else if (b.wicket && b.wicket.kind === 'retired_hurt') {
      bat(b.wicket.playerOutId || b.batterId).howOut = { kind: 'retired_hurt' };
    }
    if (a.legal && overBalls === R.ballsPerOver) {
      s.overSummaries.push({ over: s.overSummaries.length + 1, bowlerId: overBowler, runs: overRuns });
      if (overRuns === 0) bo.maidens++;
      s.lastBowlerOfPreviousOver = overBowler;
      overRuns = 0; overBalls = 0; overBowler = null;
    }
  }
  s.currentOverBowler = overBalls > 0 || overBowler ? overBowler : null;
  s.ballsInCurrentOver = overBalls;
  for (const b of Object.values(s.bowling)) b.overs = oversString(b.legalBalls, R.ballsPerOver);
  for (const b of Object.values(s.batting)) b.strikeRate = b.balls ? +((b.runs * 100) / b.balls).toFixed(2) : 0;
  for (const b of Object.values(s.bowling)) b.economy = b.legalBalls ? +((b.runs * R.ballsPerOver) / b.legalBalls).toFixed(2) : 0;
  s.extras.total = s.extras.wides + s.extras.noBalls + s.extras.byes + s.extras.legByes + s.extras.penalty;
  s.overs = oversString(s.legalBalls, R.ballsPerOver);
  s.allOut = s.wickets >= maxWickets;
  const quotaDone = s.legalBalls >= R.oversPerInnings * R.ballsPerOver;
  const chased = target !== undefined && target !== null && s.runs >= target;
  s.complete = s.allOut || quotaDone || chased;
  s.runRate = s.legalBalls ? +((s.runs * R.ballsPerOver) / s.legalBalls).toFixed(2) : 0;
  if (target) {
    s.target = target;
    s.runsNeeded = Math.max(0, target - s.runs);
    s.ballsRemaining = Math.max(0, R.oversPerInnings * R.ballsPerOver - s.legalBalls);
  }
  return s;
}

/** Validate that a new ball is allowed given the innings so far. Returns an error message or null. */
function checkNewBall(prevSummary, ball, rules) {
  const R = rulesOf(rules);
  if (prevSummary.complete) return 'This innings is already complete';
  if (ball.batterId === ball.nonStrikerId) return 'Batter and non-striker must be different players';
  const startingNewOver = prevSummary.ballsInCurrentOver === 0;
  if (startingNewOver && prevSummary.lastBowlerOfPreviousOver && prevSummary.lastBowlerOfPreviousOver === ball.bowlerId) {
    return 'A bowler cannot bowl consecutive overs';
  }
  if (!startingNewOver && prevSummary.currentOverBowler && prevSummary.currentOverBowler !== ball.bowlerId && !ball.bowlerChangeReason) {
    return 'The over is in progress with another bowler (send bowlerChangeReason for an injury change)';
  }
  const bo = prevSummary.bowling[ball.bowlerId];
  if (startingNewOver && bo && bo.legalBalls >= R.maxOversPerBowler * R.ballsPerOver) {
    return `Bowler has already bowled the maximum ${R.maxOversPerBowler} overs`;
  }
  for (const id of [ball.batterId, ball.nonStrikerId]) {
    const b = prevSummary.batting[id];
    if (b && b.out) return 'A dismissed batter cannot bat again';
  }
  try { analyseBall(ball, R); } catch (e) { return e.message; }
  return null;
}

/** Decide the result from two innings. Team A batted first. */
function decideResult(inn1, inn2, { teamBatFirst, teamBatSecond, superOverWinnerId, rules, battingTeamSize } = {}) {
  const R = rulesOf(rules);
  if (!inn1 || !inn2) return null;
  if (inn2.runs > inn1.runs) {
    const wicketsLeft = (battingTeamSize || R.playersPerSide) - 1 - inn2.wickets;
    return { type: 'win', winnerId: teamBatSecond, loserId: teamBatFirst, margin: { wickets: wicketsLeft, ballsRemaining: R.oversPerInnings * R.ballsPerOver - inn2.legalBalls }, summary: `won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}` };
  }
  if (inn1.runs > inn2.runs) {
    const runs = inn1.runs - inn2.runs;
    return { type: 'win', winnerId: teamBatFirst, loserId: teamBatSecond, margin: { runs }, summary: `won by ${runs} run${runs === 1 ? '' : 's'}` };
  }
  if (superOverWinnerId && R.superOverDecidesWin) {
    return { type: 'win', winnerId: superOverWinnerId, loserId: superOverWinnerId === teamBatFirst ? teamBatSecond : teamBatFirst, margin: { superOver: true }, summary: 'won the super over', tiedOnScores: true };
  }
  return { type: 'tie', winnerId: null, summary: 'match tied' };
}

/**
 * Points table from finalised fixtures. NRR: runs scored / overs faced − runs conceded / overs bowled.
 * A side bowled out is treated as having faced its full quota of overs. No-result and abandoned
 * matches are excluded from NRR.
 */
function pointsTable(teams, matches, rules) {
  const R = rulesOf(rules);
  const quota = R.oversPerInnings * R.ballsPerOver;
  const rows = {};
  for (const t of teams) rows[t._id] = { franchiseId: t._id, name: t.name, played: 0, won: 0, lost: 0, tied: 0, noResult: 0, points: 0, runsFor: 0, ballsFaced: 0, runsAgainst: 0, ballsBowled: 0, nrr: 0 };
  for (const m of matches) {
    const { result } = m;
    if (!result) continue;
    const a = rows[m.teamAId]; const b = rows[m.teamBId];
    if (!a || !b) continue;
    a.played++; b.played++;
    if (result.type === 'no_result' || result.type === 'abandoned') {
      a.noResult++; b.noResult++; a.points += R.points.noResult; b.points += R.points.noResult;
      continue;
    }
    if (result.type === 'tie') {
      a.tied++; b.tied++; a.points += R.points.tie; b.points += R.points.tie;
    } else if (result.type === 'win') {
      const w = rows[result.winnerId]; const l = rows[result.loserId];
      w.won++; l.lost++; w.points += R.points.win; l.points += R.points.loss;
    }
    for (const inn of m.innings || []) {
      const bat = rows[inn.battingTeamId]; const fld = rows[inn.bowlingTeamId];
      if (!bat || !fld) continue;
      const balls = inn.allOut ? quota : inn.legalBalls;
      bat.runsFor += inn.runs; bat.ballsFaced += balls;
      fld.runsAgainst += inn.runs; fld.ballsBowled += balls;
    }
  }
  const list = Object.values(rows);
  for (const r of list) {
    const forRate = r.ballsFaced ? r.runsFor / (r.ballsFaced / R.ballsPerOver) : 0;
    const agRate = r.ballsBowled ? r.runsAgainst / (r.ballsBowled / R.ballsPerOver) : 0;
    r.nrr = +(forRate - agRate).toFixed(3);
    r.oversFaced = oversString(r.ballsFaced, R.ballsPerOver);
    r.oversBowled = oversString(r.ballsBowled, R.ballsPerOver);
  }
  list.sort((x, y) => y.points - x.points || y.nrr - x.nrr || y.won - x.won || String(x.name).localeCompare(String(y.name)));
  list.forEach((r, i) => { r.position = i + 1; });
  return list;
}

module.exports = { DEFAULT_RULES, BOWLER_WICKETS, WICKET_KINDS, rulesOf, analyseBall, summariseInnings, checkNewBall, decideResult, pointsTable, oversString };
