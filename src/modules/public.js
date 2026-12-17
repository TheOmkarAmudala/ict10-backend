'use strict';
const { col, getDb } = require('../db');
const { createRouter } = require('../lib/registry');
const { pick } = require('../lib/util');

const r = createRouter('', 'Public Site');

r.get('/health', { summary: 'Health check' }, async (req, res) => {
  let db = 'ok';
  try { await col('counters').findOne({ _id: '__health' }); } catch (e) { db = 'error'; }
  res.status(db === 'ok' ? 200 : 503).json({ status: db === 'ok' ? 'ok' : 'degraded', db, store: getDb().kind || 'unknown', time: new Date() });
});

r.get('/public/home', { summary: 'Home page content: current season, upcoming fixtures, latest results, teams, sponsors and news' }, async (req, res) => {
  const season = (await col('seasons').find({ status: { $in: ['registration_open', 'registration_closed', 'in_progress'] } }, { sort: { startDate: -1 }, limit: 1 }))[0] || null;
  const sf = season ? { seasonId: season._id } : {};
  const [upcoming, results, teams, newsItems] = await Promise.all([
    col('fixtures').find({ ...sf, status: { $in: ['scheduled', 'confirmed', 'toss_pending', 'live', 'innings_break'] } }, { sort: { startTime: 1 }, limit: 5 }),
    col('fixtures').find({ ...sf, status: 'finalised' }, { sort: { startTime: -1 }, limit: 5 }),
    col('franchises').find(season ? { seasonIds: season._id, status: 'active' } : { status: 'active' }, { sort: { name: 1 } }),
    col('news').find({ status: 'published' }, { sort: { publishedAt: -1 }, limit: 5 }),
  ]);
  res.json({
    season: season && pick(season, ['_id', 'name', 'code', 'status', 'startDate', 'endDate', 'registrationOpens', 'registrationCloses']),
    registrationOpen: !!season && season.status === 'registration_open',
    upcomingFixtures: upcoming.map((f) => pick(f, ['_id', 'matchNo', 'teamAId', 'teamBId', 'venueId', 'startTime', 'status'])),
    latestResults: results.map((f) => pick(f, ['_id', 'matchNo', 'teamAId', 'teamBId', 'startTime', 'result'])),
    teams: teams.map((t) => pick(t, ['_id', 'name', 'code', 'region', 'logoUrl'])),
    news: newsItems.map((n) => pick(n, ['slug', 'title', 'summary', 'publishedAt'])),
  });
});

module.exports = { routers: [r.router] };
