'use strict';
const { col } = require('../db');
const { pointsTable, summariseInnings, rulesOf } = require('./cricket');

async function rulesFor(seasonId) {
  const season = await col('seasons').findOne({ _id: seasonId });
  const v = season && season.activeRuleVersionId ? await col('rule_versions').findOne({ _id: season.activeRuleVersionId }) : null;
  return { rules: rulesOf(v ? v.rules : null), version: v ? v.version : null };
}

/** Name shown publicly: full name for players with a public profile, initials otherwise (privacy by default). */
async function displayNames(registrationIds) {
  const regs = await col('registrations').find({ _id: { $in: Array.from(new Set(registrationIds)) } });
  const out = {};
  for (const r of regs) {
    const full = r.profile.fullName;
    out[r._id] = r.publicProfile ? full : full.split(/\s+/).map((p) => `${p[0].toUpperCase()}.`).join(' ');
  }
  return out;
}

/** Live or final innings summaries for a fixture, computed from non-voided ball events. */
async function inningsFor(fixture, rules) {
  const balls = await col('ball_events').find({ fixtureId: fixture._id, voided: { $ne: true } }, { sort: { seq: 1 } });
  const out = [];
  for (const meta of fixture.innings || []) {
    const sheet = await col('team_sheets').findOne({ fixtureId: fixture._id, franchiseId: meta.battingTeamId });
    const size = sheet ? sheet.playingXI.length : rules.playersPerSide;
    const target = meta.number === 2 && out[0] ? out[0].runs + 1 : undefined;
    const s = summariseInnings(balls.filter((b) => b.innings === meta.number), rules, { battingTeamSize: size, target });
    out.push({ number: meta.number, battingTeamId: meta.battingTeamId, bowlingTeamId: meta.bowlingTeamId, ...s });
  }
  return { innings: out, balls };
}

async function table(seasonId) {
  const { rules, version } = await rulesFor(seasonId);
  const teams = await col('franchises').find({ seasonIds: seasonId });
  const fixtures = await col('fixtures').find({ seasonId, status: 'finalised', stage: { $in: ['league', null] } });
  const rows = pointsTable(teams, fixtures.map((f) => ({ ...f, innings: f.finalInnings || [] })), rules);
  return {
    seasonId, rulesVersion: version, rows,
    tieBreak: 'Points, then net run rate, then wins, then team name.',
    nrrFormula: rules.nrrFormula || 'NRR = (runs scored ÷ overs faced) − (runs conceded ÷ overs bowled). A side bowled out counts as facing its full overs. No-result and abandoned matches are left out.',
    basedOn: 'Finalised (approved) results only',
  };
}

function emptyStats() {
  return { matches: 0, innings: 0, runs: 0, ballsFaced: 0, notOuts: 0, fours: 0, sixes: 0, highest: 0, average: null, strikeRate: 0, ballsBowled: 0, runsConceded: 0, wickets: 0, economy: null, best: null, catches: 0, stumpings: 0, runOuts: 0 };
}

function addMatch(stats, pid, fx) {
  for (const inn of fx.finalInnings || []) {
    const b = inn.batting && inn.batting[pid];
    if (b && (b.balls > 0 || b.out)) {
      stats.innings++; stats.runs += b.runs; stats.ballsFaced += b.balls; stats.fours += b.fours; stats.sixes += b.sixes;
      if (!b.out) stats.notOuts++;
      stats.highest = Math.max(stats.highest, b.runs);
    }
    const bo = inn.bowling && inn.bowling[pid];
    if (bo) {
      stats.ballsBowled += bo.legalBalls; stats.runsConceded += bo.runs; stats.wickets += bo.wickets;
      if (!stats.best || bo.wickets > stats.best.wickets || (bo.wickets === stats.best.wickets && bo.runs < stats.best.runs)) stats.best = { wickets: bo.wickets, runs: bo.runs };
    }
    for (const bt of Object.values(inn.batting || {})) {
      if (bt.howOut && bt.howOut.fielderId === pid) {
        if (bt.howOut.kind === 'caught') stats.catches++;
        if (bt.howOut.kind === 'stumped') stats.stumpings++;
        if (bt.howOut.kind === 'run_out') stats.runOuts++;
      }
    }
  }
}

function finish(s) {
  const outs = s.innings - s.notOuts;
  s.average = outs > 0 ? +(s.runs / outs).toFixed(2) : null;
  s.strikeRate = s.ballsFaced ? +((s.runs * 100) / s.ballsFaced).toFixed(2) : 0;
  s.economy = s.ballsBowled ? +((s.runsConceded * 6) / s.ballsBowled).toFixed(2) : null;
  s.bestFigures = s.best ? `${s.best.wickets}/${s.best.runs}` : null;
  delete s.best;
  return s;
}

async function playerStats(seasonId, registrationId) {
  const fixtures = await col('fixtures').find({ seasonId, status: 'finalised' });
  const sheets = await col('team_sheets').find({ fixtureId: { $in: fixtures.map((f) => f._id) }, playingXI: registrationId });
  const played = new Set(sheets.map((s) => s.fixtureId));
  const s = emptyStats();
  for (const fx of fixtures) if (played.has(fx._id)) { s.matches++; addMatch(s, registrationId, fx); }
  return finish(s);
}

async function leaderboards(seasonId, limit = 10) {
  const fixtures = await col('fixtures').find({ seasonId, status: 'finalised' });
  const ids = new Set();
  for (const fx of fixtures) for (const inn of fx.finalInnings || []) { Object.keys(inn.batting || {}).forEach((k) => ids.add(k)); Object.keys(inn.bowling || {}).forEach((k) => ids.add(k)); }
  const all = [];
  for (const id of ids) {
    const s = emptyStats();
    for (const fx of fixtures) addMatch(s, id, fx);
    all.push({ playerId: id, ...finish(s) });
  }
  const names = await displayNames([...ids]);
  all.forEach((x) => { x.name = names[x.playerId] || null; });
  return {
    mostRuns: [...all].sort((a, b) => b.runs - a.runs || b.strikeRate - a.strikeRate).filter((x) => x.runs > 0).slice(0, limit),
    mostWickets: [...all].sort((a, b) => b.wickets - a.wickets || (a.economy ?? 99) - (b.economy ?? 99)).filter((x) => x.wickets > 0).slice(0, limit),
    mostSixes: [...all].sort((a, b) => b.sixes - a.sixes).filter((x) => x.sixes > 0).slice(0, limit),
  };
}

/** Season totals for one team from finalised matches: results, runs for and against, recent form. */
async function teamStats(seasonId, franchiseId) {
  const fixtures = await col('fixtures').find({ seasonId, status: 'finalised', $or: [{ teamAId: franchiseId }, { teamBId: franchiseId }] }, { sort: { startTime: 1 } });
  const out = { played: 0, won: 0, lost: 0, tied: 0, noResult: 0, runsFor: 0, runsAgainst: 0, wicketsTaken: 0, wicketsLost: 0, highestTotal: null, lowestTotal: null, form: [] };
  for (const fx of fixtures) {
    out.played++;
    const r = fx.result || {};
    let letter = 'N';
    if (r.type === 'tie') { out.tied++; letter = 'T'; } else if (!r.winnerId) out.noResult++;
    else if (r.winnerId === franchiseId) { out.won++; letter = 'W'; } else { out.lost++; letter = 'L'; }
    out.form.push(letter);
    for (const inn of fx.finalInnings || []) {
      if (inn.battingTeamId === franchiseId) {
        out.runsFor += inn.runs || 0; out.wicketsLost += inn.wickets || 0;
        out.highestTotal = out.highestTotal === null ? inn.runs : Math.max(out.highestTotal, inn.runs);
        out.lowestTotal = out.lowestTotal === null ? inn.runs : Math.min(out.lowestTotal, inn.runs);
      } else if (inn.bowlingTeamId === franchiseId) { out.runsAgainst += inn.runs || 0; out.wicketsTaken += inn.wickets || 0; }
    }
  }
  out.form = out.form.slice(-5);
  return out;
}

module.exports = { rulesFor, inningsFor, table, playerStats, leaderboards, displayNames, teamStats, emptyStats, addMatch, finish };
