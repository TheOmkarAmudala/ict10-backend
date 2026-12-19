// Every screen of the site, rendered against the real backend after the API scenario has filled it
// with a season, teams, a played match, news, media, packages, courses, cases and more.
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { available, startBackend, gatewaySigner } from './backend.js';
import { renderAt } from './render.jsx';
import { runScenario } from '../suite/scenario.js';

const T = { timeout: 15000 };

describe('when the server does not answer', () => {
  afterAll(() => vi.restoreAllMocks());
  test('the site says it is waking the server', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    renderAt('/');
    expect(await screen.findByText(/Waking up the league server/, {}, T)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Ten overs. Every district.');
  });
});

describe.skipIf(!available)('every page against the real backend', () => {
  let srv; let w; let ctx;
  const go = (path, session) => renderAt(path, { base: srv.base, session });
  const as = (actor) => ({ token: actor.token, user: actor.user });

  beforeAll(async () => {
    srv = await startBackend();
    const r = await runScenario({ base: srv.base, signer: gatewaySigner() });
    w = r.world; ctx = r.ctx;
    const failed = r.steps.filter((s) => !s.ok);
    if (failed.length) throw new Error(`Scenario failed: ${failed.slice(0, 3).map((f) => `${f.key} ${f.status} ${f.error}`).join(" | ")}`);
  }, 240000);
  afterAll(() => srv?.stop());

  test('home shows the season, teams, results and news', async () => {
    go('/');
    expect(await screen.findAllByText(w.teamA.name, {}, T)).not.toHaveLength(0);
    expect(screen.getAllByText(/won by/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(new RegExp(`Season self-test ${ctx.run}`)).length).toBeGreaterThan(0);
  });

  test('fixtures list with filters and team names', async () => {
    go('/fixtures');
    const user = userEvent.setup();
    await screen.findByRole('option', { name: w.season.name }, T);
    await user.selectOptions(screen.getByLabelText('Season'), w.season._id);
    expect(await screen.findAllByText(w.teamB.name, {}, T)).not.toHaveLength(0);
    expect(screen.getByRole('button', { name: /Download schedule/ })).toBeEnabled();
  });

  test('match centre: scorecard, ball by ball, team sheets and report', async () => {
    go(`/fixtures/${w.f1._id}`);
    const user = userEvent.setup();
    expect(await screen.findByText('8/1', { exact: false }, T)).toBeInTheDocument();
    expect(screen.getAllByText(/won by/).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('tab', { name: 'Ball by ball' }));
    expect(await screen.findByText('Driven through cover for four', {}, T)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Team sheets' }));
    expect(await screen.findByText(/Player A1 Selftest \(c\)/, {}, T)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Match report' }));
    expect(await screen.findByText('Warriors chase it down in a thriller', {}, T)).toBeInTheDocument();
  });

  test('officials console shows for a scorer', async () => {
    go(`/fixtures/${w.f2._id}`, as(w.scorer));
    expect(await screen.findByText("Match officials' console", {}, T)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record toss and start' })).toBeInTheDocument();
  });

  test('standings: table, leaders, team and player stats, rules', async () => {
    go('/standings');
    const user = userEvent.setup();
    await screen.findByRole('option', { name: w.season.name }, T);
    await user.selectOptions(screen.getByLabelText('Season'), w.season._id);
    expect(await screen.findByRole('link', { name: w.teamB.name }, T)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Leaderboards' }));
    expect(await screen.findByText('Most runs', {}, T)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Team stats' }));
    expect(await screen.findByText('Runs for', {}, T)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Player stats' }));
    expect(await screen.findByRole('link', { name: 'Player B1 Selftest' }, T)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Rules and format' }));
    expect(await screen.findByText('Playing conditions', {}, T)).toBeInTheDocument();
    expect(await screen.findByText(/players per side/i, {}, T)).toBeInTheDocument();
  });

  test('teams, team page with squad and creators', async () => {
    go('/teams');
    expect(await screen.findByText(w.teamA.name, {}, T)).toBeInTheDocument();
  });

  test('team page', async () => {
    go(`/teams/${w.teamA._id}`);
    expect(await screen.findByRole('link', { name: 'Player A2 Selftest' }, T)).toBeInTheDocument();
    expect(screen.getByText('Creators')).toBeInTheDocument();
  });

  test('players and a player profile with stats', async () => {
    go('/players');
    expect(await screen.findByText('Player B1 Selftest', {}, T)).toBeInTheDocument();
  });

  test('player profile', async () => {
    go(`/players/${w.players.B[0].registration._id}`);
    expect(await screen.findByRole('heading', { name: 'Player B1 Selftest' }, T)).toBeInTheDocument();
    expect(screen.getByText('Season statistics')).toBeInTheDocument();
  });

  test('news list and article', async () => {
    go('/news');
    const link = await screen.findByRole('link', { name: new RegExp(`Season self-test ${ctx.run}`) }, T);
    expect(link).toBeInTheDocument();
  });

  test('news article', async () => {
    go(`/news/season-self-test-${ctx.run.toLowerCase()}-trials-open`);
    expect(await screen.findByText(/District trials start next week/, {}, T)).toBeInTheDocument();
  });

  test('media gallery and a collection', async () => {
    go('/media');
    expect(await screen.findAllByText('Winning six (self-test)', {}, T)).not.toHaveLength(0);
    expect(await screen.findByRole('link', { name: new RegExp(`Self-test gallery ${ctx.run}`) }, T)).toBeInTheDocument();
  });

  test('collection page', async () => {
    go(`/media/collections/self-test-gallery-${ctx.run.toLowerCase()}`);
    expect(await screen.findByRole('heading', { name: `Self-test gallery ${ctx.run}` }, T)).toBeInTheDocument();
    expect(await screen.findByText('Winning six (self-test)', {}, T)).toBeInTheDocument();
  });

  test('sponsors: packages, inventory and an enquiry', async () => {
    go('/sponsors');
    const user = userEvent.setup();
    expect(await screen.findAllByText('Gold Partner', {}, T)).not.toHaveLength(0);
    expect(await screen.findByText(`Boundary board ${ctx.run}`, {}, T)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Your name'), 'Test Person');
    await user.type(screen.getByLabelText('Company'), 'Test Co');
    await user.type(screen.getByLabelText('Email'), 'test@example.org');
    await user.type(screen.getByLabelText('Message'), 'Interested in the Gold package');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Send enquiry' }));
    expect(await screen.findByText(/Your reference is ENQ-/, {}, T)).toBeInTheDocument();
  });

  test('learn: courses, opportunities, a module with progress', async () => {
    go('/learn', as(w.fan));
    expect(await screen.findByText(`Laws of T10 (self-test ${ctx.run})`, {}, T)).toBeInTheDocument();
    expect(await screen.findByText(`Hyderabad trials (self-test ${ctx.run})`, {}, T)).toBeInTheDocument();
  });

  test('learning module', async () => {
    const mods = await (await fetch(`${srv.base}/api/v1/learning/modules`)).json();
    const mod = mods.items.find((m) => m.title.includes(ctx.run));
    go(`/learn/${mod._id}`, as(w.fan));
    const user = userEvent.setup();
    expect(await screen.findByText('Ten overs a side.', {}, T)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Submit quiz' }));
    expect(await screen.findByText(/Your progress: 100%/, {}, T)).toBeInTheDocument();
  });

  test('about, policies, a policy and decisions', async () => {
    go('/about');
    expect(await screen.findByText(/finds players in every district/, {}, T)).toBeInTheDocument();
    expect(await screen.findByText('Grievance officer: Grievance Officer (grievance@example.org)', {}, T)).toBeInTheDocument();
  });

  test('policies and policy', async () => {
    go('/policies/grievance');
    expect(await screen.findByText(/We acknowledge every grievance/, {}, T)).toBeInTheDocument();
  });

  test('decisions and sanctions', async () => {
    go('/decisions');
    expect(await screen.findAllByText('Covers will be added to Stand C', {}, T)).not.toHaveLength(0);
    expect(await screen.findAllByText(/Formal warning for dissent/, {}, T)).not.toHaveLength(0);
  });

  test('support ticket as a guest', async () => {
    go('/support');
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Subject'), 'Kit size');
    await user.type(screen.getByLabelText('Message'), 'Need a bigger size');
    await user.type(screen.getByLabelText('Email'), 'guest@example.org');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/Your ticket number is TKT-/, {}, T)).toBeInTheDocument();
  });

  test('sign in with a phone code, then register for the season', async () => {
    go('/signin');
    const user = userEvent.setup();
    const mobile = `+9197${String(Date.now()).slice(-8)}`;
    await user.clear(screen.getByLabelText(/Mobile number/));
    await user.type(screen.getByLabelText(/Mobile number/), mobile);
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await screen.findByLabelText(/Code from SMS/, {}, T);
    await user.type(screen.getByLabelText(/Your name/), 'Website Player');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Hello, Website Player', {}, T)).toBeInTheDocument();
  });

  test('registration form submits a player registration', async () => {
    const m = `+9196${String(Date.now()).slice(-8)}`;
    const otp = await (await fetch(`${srv.base}/api/v1/auth/otp/request`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: m }) })).json();
    const v = await (await fetch(`${srv.base}/api/v1/auth/otp/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: m, otp: otp.devOtp, accountType: 'player', name: 'Form Player' }) })).json();
    go('/register', { token: v.token, user: v.user });
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByLabelText('Season').value).not.toBe(''), T);
    await user.selectOptions(screen.getByLabelText('Season'), w.season._id);
    await user.type(screen.getByLabelText('Date of birth'), '1999-04-12');
    await user.selectOptions(screen.getByLabelText('State'), w.state._id);
    await waitFor(() => expect(within(screen.getByLabelText('District')).getAllByRole('option').length).toBeGreaterThan(1), T);
    await user.selectOptions(screen.getByLabelText('District'), w.d1._id);
    await user.type(screen.getByLabelText('City or town'), 'Hyderabad');
    await user.type(screen.getByLabelText('PIN code'), '500001');
    await user.type(screen.getAllByLabelText('Name')[0], 'Parent');
    await user.clear(screen.getAllByLabelText('Mobile')[0]);
    await user.type(screen.getAllByLabelText('Mobile')[0], '+919000000002');
    await user.type(screen.getAllByLabelText('Relationship')[0], 'father');
    await user.click(screen.getByLabelText(/terms of use/));
    await user.click(screen.getByLabelText(/privacy policy/));
    await user.click(screen.getByRole('button', { name: 'Submit registration' }));
    expect(await screen.findByText('Registration received', {}, T)).toBeInTheDocument();
  });

  test('demo role sign-in', async () => {
    go('/signin');
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Demo role' }));
    await user.selectOptions(screen.getByLabelText('Role'), 'media');
    await user.click(screen.getByRole('button', { name: /Sign in as Media/ }));
    expect(await screen.findByText(/Hello, Demo media reviewer/, {}, T)).toBeInTheDocument();
  });

  test('staff sign-in with password and MFA', async () => {
    go('/signin');
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Staff' }));
    await user.type(screen.getByLabelText('Email'), w.admin.email);
    await user.type(screen.getByLabelText('Password'), 'Selftest-Pass-2026');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByLabelText('Sign-in code', {}, T);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(`Hello, League admin ${ctx.run}`, {}, T)).toBeInTheDocument();
  });

  test('my account: every tab for a player who bought kit', async () => {
    go('/account', as(w.buyer));
    const user = userEvent.setup();
    expect(await screen.findByText('Profile', {}, T)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Registrations' }));
    expect(await screen.findByText(/Registration no:/, {}, T)).toBeInTheDocument();
    expect(screen.getByText(/Payment:/)).toHaveTextContent(/Payment: (Paid|Partially refunded|Refunded)/);
    await user.click(screen.getByRole('tab', { name: 'Orders' }));
    expect(await screen.findByRole('button', { name: 'Receipt' }, T)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Notifications' }));
    expect(await screen.findByText('Inbox', {}, T)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Privacy' }));
    expect(await screen.findByText('Your consents', {}, T)).toBeInTheDocument();
  });

  test('my account: cases, support and learning for the fan', async () => {
    go('/account?tab=cases', as(w.fan));
    const user = userEvent.setup();
    expect(await screen.findAllByText(new RegExp(`Seating at Gymkhana \\(self-test ${ctx.run}\\)`), {}, T)).not.toHaveLength(0);
    await user.type(screen.getByLabelText('Title'), 'Parking');
    await user.type(screen.getByLabelText('What happened'), 'No parking near the ground');
    await user.type(screen.getByLabelText('What you are asking for'), 'More parking');
    await user.click(screen.getByRole('button', { name: 'File case' }));
    expect(await screen.findByText(/Filed as CASE-/, {}, T)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Support' }));
    expect(await screen.findAllByText(/Wrong size \(self-test\)/, {}, T)).not.toHaveLength(0);
    await user.click(screen.getByRole('tab', { name: 'Learning' }));
    expect(await screen.findByRole('link', { name: `Laws of T10 (self-test ${ctx.run})` }, T)).toBeInTheDocument();
  });

  test('workspace lists every area and sends a request from a form', async () => {
    go('/portal', as(w.admin));
    const user = userEvent.setup();
    expect(await screen.findByText(/Every one of the 3\d\d league APIs/, {}, T)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Search APIs'), 'list seasons');
    await user.click(await screen.findByRole('button', { name: /List seasons/ }, T));
    await user.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText(/200/, {}, T)).toBeInTheDocument();
    expect(await screen.findAllByText(new RegExp(`ICL T10 Self-test ${ctx.run}`), {}, T)).not.toHaveLength(0);
  });

  test('workspace area page', async () => {
    go(`/portal/${encodeURIComponent('Admin: Finance & Fulfilment')}`, as(w.finance));
    expect(await screen.findByRole('heading', { name: 'Admin: Finance & Fulfilment' }, T)).toBeInTheDocument();
    expect(screen.getAllByText(/Approve or reject/).length).toBeGreaterThan(0);
  });

  test('unknown pages say so', async () => {
    go('/nowhere');
    expect(await screen.findByText('Page not found')).toBeInTheDocument();
  });

  test('the self-test page runs every API from the browser and reports the result', async () => {
    go('/self-test');
    const user = userEvent.setup();
    const input = screen.getByLabelText(/Server/);
    await user.clear(input);
    await user.type(input, srv.base);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run the self-test' })).toBeEnabled(), T);
    await user.click(screen.getByRole('button', { name: 'Run the self-test' }));
    await screen.findByRole('button', { name: 'Download report' }, { timeout: 200000 });
    const stat = (name) => screen.getAllByText(name).find((el) => el.tagName === 'DIV').parentElement;
    expect(within(stat('Failed')).getByText('0')).toBeInTheDocument();
    expect(within(stat('Not reached')).getByText('0')).toBeInTheDocument();
    expect(within(stat('Passed')).getByText(/^3\d\d$/)).toBeInTheDocument();
  }, 240000);
});
