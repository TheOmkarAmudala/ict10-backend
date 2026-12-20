// League setup and organisation pages, used from scratch against a fresh backend:
// an admin builds a whole season through the screens, and a super admin approves what needs a second person.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { available, startBackend } from './backend.js';
import { renderAt } from './render.jsx';
import { DEPARTMENTS, CORE_TEAMS, ALL_POSITIONS } from '../data/organisation.js';

const T = { timeout: 15000 };
const card = (title) => screen.getByRole('heading', { level: 2, name: title }).closest('section');
const inCard = (title) => within(card(title));

describe('organisation page', () => {
  test('shows leadership, every core team and department with its head and tools', async () => {
    renderAt('/organisation');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('ICL-T10 organisation structure');
    expect(screen.getByText('Founder | Chairman | CEO')).toBeInTheDocument();
    expect(screen.getByText('League Operations Director / COO')).toBeInTheDocument();
    for (const u of [...CORE_TEAMS, ...DEPARTMENTS]) {
      const box = document.getElementById(u.id);
      expect(box, u.name).toBeTruthy();
      expect(within(box).getByText(u.name)).toBeInTheDocument();
      expect(within(box).getByText(u.head)).toBeInTheDocument();
      expect(within(box).getByText(u.duties)).toBeInTheDocument();
    }
    expect(screen.getByText('Tournament Control Room')).toBeInTheDocument();
    expect(screen.getByText('Venue Command')).toBeInTheDocument();
    expect(screen.getByText(/world-class, influencer-driven T10/)).toBeInTheDocument();
    expect(screen.queryByText('Give someone this role')).not.toBeInTheDocument();
    expect(ALL_POSITIONS).toHaveLength(2 + 4 + 16);
  });

  test('league setup asks a visitor to sign in', () => {
    renderAt('/league-setup');
    expect(screen.getByText(/Sign in to see league setup/)).toBeInTheDocument();
  });
});

describe.skipIf(!available)('league setup from scratch', () => {
  let srv; let admin; let root;
  const login = async (role) => {
    const r = await fetch(`${srv.base}/api/v1/dev/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role }) });
    const j = await r.json();
    return { token: j.token || j.accessToken, user: j.user };
  };
  const go = (tab, who = admin, extra = '') => { cleanup(); localStorage.clear(); return renderAt(`/league-setup?tab=${tab}${extra}`, { base: srv.base, session: who }); };
  const user = () => userEvent.setup();
  const api = async (path, who = admin) => (await fetch(`${srv.base}/api/v1${path}`, { headers: { authorization: `Bearer ${who.token}` } })).json();

  beforeAll(async () => {
    srv = await startBackend();
    admin = await login('admin');
    root = await login('super_admin');
  }, 60000);
  afterAll(() => srv?.stop());

  test('1. create a season, open registration and set the format', async () => {
    go('season'); const u = user();
    const c = () => inCard('Create a season');
    await u.type(c().getByLabelText('Name'), 'ICL T10 Season One');
    await u.type(c().getByLabelText(/^Code/), 'S1-2027');
    await u.type(c().getByLabelText('Starts'), '2027-01-10');
    await u.type(c().getByLabelText('Ends'), '2027-03-30');
    await u.click(c().getByRole('button', { name: 'Create season' }));
    expect(await screen.findByText(/ICL T10 Season One is created as a draft/, {}, T)).toBeInTheDocument();
    await u.click(await screen.findByRole('button', { name: 'Set to Registration open' }, T));
    await waitFor(() => expect(inCard('Status of ICL T10 Season One').getByText('Registration open')).toBeInTheDocument(), T);
    await u.selectOptions(inCard('Competition format').getByLabelText('Format'), 'league_then_playoffs');
    await u.click(inCard('Competition format').getByRole('button', { name: 'Save format' }));
    expect(await screen.findByText('Format saved.', {}, T)).toBeInTheDocument();
    const s = (await api('/seasons?status=registration_open')).items.find((x) => x.code === 'S1-2027');
    expect(s.format.type).toBe('league_then_playoffs');
  }, 60000);

  test('2. add a state, districts, a hub and venues', async () => {
    go('places'); const u = user();
    await u.type(inCard('States').getByLabelText('State name'), 'Telangana');
    await u.type(inCard('States').getByLabelText('Code'), 'TS');
    await u.click(inCard('States').getByRole('button', { name: 'Add state' }));
    expect(await screen.findByText('Telangana added.', {}, T)).toBeInTheDocument();
    for (const [n, c] of [['Hyderabad', 'HYD'], ['Warangal', 'WGL']]) {
      await u.clear(inCard('Districts in this state').getByLabelText('District name'));
      await u.type(inCard('Districts in this state').getByLabelText('District name'), n);
      await u.type(inCard('Districts in this state').getByLabelText('Code'), c);
      await u.click(inCard('Districts in this state').getByRole('button', { name: 'Add district' }));
      expect(await screen.findByText(`${n} added.`, {}, T)).toBeInTheDocument();
    }
    await waitFor(() => expect(inCard('Hubs in this state').getByLabelText('Warangal')).toBeInTheDocument(), T);
    await u.type(inCard('Hubs in this state').getByLabelText('Hub name'), 'Central Hub');
    await u.click(inCard('Hubs in this state').getByLabelText('Hyderabad'));
    await u.click(inCard('Hubs in this state').getByLabelText('Warangal'));
    await u.click(inCard('Hubs in this state').getByRole('button', { name: 'Add hub' }));
    expect(await screen.findByText('Central Hub added.', {}, T)).toBeInTheDocument();
    for (const [n, city] of [['Gymkhana Ground', 'Hyderabad'], ['Hanamkonda Stadium', 'Warangal']]) {
      await u.type(inCard('Venues').getByLabelText('Venue name'), n);
      await u.type(inCard('Venues').getByLabelText('City'), city);
      await u.click(inCard('Venues').getByRole('button', { name: 'Add venue' }));
      expect(await screen.findByText(`${n} added.`, {}, T)).toBeInTheDocument();
    }
    expect((await api('/venues')).items).toHaveLength(2);
  }, 60000);

  test('3. create four teams entered in the season', async () => {
    go('teams'); const u = user();
    for (const [n, c] of [['Hyderabad Hawks', 'HH'], ['Warangal Warriors', 'WW'], ['Karimnagar Kings', 'KK'], ['Nizamabad Ninjas', 'NN']]) {
      await u.type(inCard('Create a team').getByLabelText('Team name'), n);
      await u.type(inCard('Create a team').getByLabelText('Short code'), c);
      await u.click(inCard('Create a team').getByRole('button', { name: 'Create team' }));
      expect(await screen.findByText(`${n} created.`, {}, T)).toBeInTheDocument();
    }
    await waitFor(() => expect(inCard('Teams (franchises)').getAllByRole('button', { name: /Entered/ })).toHaveLength(4), T);
  }, 60000);

  test('4. link a district to a team: the admin proposes, a super admin approves', async () => {
    go('districts'); const u = user();
    const c = () => inCard('Link a district to a team');
    await waitFor(() => expect(c().getByRole('option', { name: 'Hyderabad' })).toBeInTheDocument(), T);
    await u.selectOptions(c().getByLabelText('District'), c().getByRole('option', { name: 'Hyderabad' }));
    await u.selectOptions(c().getByLabelText('Hub'), c().getByRole('option', { name: 'Central Hub' }));
    await u.selectOptions(c().getByLabelText('Team'), c().getByRole('option', { name: 'Hyderabad Hawks' }));
    await u.click(c().getByRole('button', { name: 'Propose link' }));
    expect(await screen.findByText(/Proposed. Another admin approves it/, {}, T)).toBeInTheDocument();
    await u.click(await screen.findByRole('button', { name: 'Approve' }, T));
    expect(await screen.findByText(/different admin must approve/i, { selector: '[role=alert]' }, T)).toBeInTheDocument();
    go('districts', root); const u2 = user();
    await u2.click(await screen.findByRole('button', { name: 'Approve' }, T));
    await waitFor(() => expect(screen.getByText('Approved')).toBeInTheDocument(), T);
  }, 60000);

  test('5. draft playing rules; only the super admin can approve them', async () => {
    go('rules'); const u = user();
    expect(await screen.findByText(/No version is approved yet/, {}, T)).toBeInTheDocument();
    expect(screen.getByText(/Only a super admin/)).toBeInTheDocument();
    await u.click(inCard('Draft new rules').getByRole('button', { name: 'Save draft rules' }));
    expect(await screen.findByText(/Draft saved/, {}, T)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    go('rules', root); const u2 = user();
    await u2.click(await screen.findByRole('button', { name: 'Approve' }, T));
    await waitFor(() => expect(screen.queryByText(/No version is approved yet/)).not.toBeInTheDocument(), T);
  }, 60000);

  test('6. create an umpire account from the organisation position list', async () => {
    go('staff', admin, '&position=cricket-ops'); const u = user();
    const c = () => inCard('Give someone a role');
    expect(c().getByLabelText('Position')).toHaveValue('cricket-ops');
    expect(c().getByLabelText('Admin')).toBeChecked();
    await u.selectOptions(c().getByLabelText('Position'), 'medical');
    expect(c().getByLabelText('Medical')).toBeChecked();
    expect(c().getByLabelText('Admin')).not.toBeChecked();
    await u.click(c().getByLabelText('Medical'));
    await u.click(c().getByLabelText('Umpire'));
    await u.type(c().getByLabelText('Full name'), 'Ravi Umpire');
    await u.type(c().getByLabelText('Work email'), 'ravi.umpire@example.org');
    await u.click(c().getByRole('button', { name: 'Create staff account' }));
    expect(await screen.findByText(/Ravi Umpire can now sign in as Umpire/, {}, T)).toBeInTheDocument();
    await waitFor(() => expect(inCard('Staff accounts').getByText('Ravi Umpire')).toBeInTheDocument(), T);
  }, 60000);

  test('7. preview and publish the schedule, add a final, assign an umpire, move a match', async () => {
    go('fixtures'); const u = user();
    const g = () => inCard('Generate the league schedule');
    await waitFor(() => expect(g().getByLabelText('Gymkhana Ground')).toBeInTheDocument(), T);
    await u.clear(g().getByLabelText('First match day'));
    await u.type(g().getByLabelText('First match day'), '2027-01-15');
    await u.click(g().getByLabelText('Gymkhana Ground'));
    await u.click(g().getByLabelText('Hanamkonda Stadium'));
    await u.click(g().getByRole('button', { name: 'Preview schedule' }));
    expect(await screen.findByText(/6 matches over 3 rounds/, {}, T)).toBeInTheDocument();
    await u.click(g().getByRole('button', { name: 'Publish all 6 matches' }));
    expect(await screen.findByText(/6 matches published/, {}, { timeout: 30000 })).toBeInTheDocument();
    await waitFor(() => expect(inCard('Fixtures in ICL T10 Season One').getAllByRole('button', { name: 'Manage' })).toHaveLength(6), T);

    const one = () => inCard('Add a single match');
    await u.selectOptions(one().getByLabelText('Team A'), 'Hyderabad Hawks');
    await u.selectOptions(one().getByLabelText('Team B'), 'Warangal Warriors');
    await u.selectOptions(one().getByLabelText('Venue'), 'Gymkhana Ground');
    await u.type(one().getByLabelText('Starts (India time)'), '2027-03-20T19:30');
    await u.selectOptions(one().getByLabelText('Stage'), 'final');
    await u.click(one().getByRole('button', { name: 'Add match' }));
    expect(await screen.findByText(/Match 7 added/, {}, T)).toBeInTheDocument();

    await u.click(inCard('Fixtures in ICL T10 Season One').getAllByRole('button', { name: 'Manage' })[0]);
    const m = () => within(screen.getByRole('heading', { name: /Manage match 1:/ }).closest('section'));
    await waitFor(() => expect(m().getByRole('option', { name: /Ravi Umpire/ })).toBeInTheDocument(), T);
    await u.selectOptions(m().getByLabelText('Official'), m().getByRole('option', { name: /Ravi Umpire/ }));
    await u.click(m().getByRole('button', { name: 'Assign' }));
    expect(await screen.findByText(/Assigned/, {}, T)).toBeInTheDocument();
    await waitFor(() => expect(m().getByText(/Ravi Umpire · On field umpire/)).toBeInTheDocument(), T);
    await u.selectOptions(m().getByLabelText('Status'), 'postponed');
    await u.type(m().getByLabelText('Reason'), 'Rain forecast');
    await u.click(m().getByRole('button', { name: 'Save change' }));
    expect(await screen.findByText('Match updated.', {}, T)).toBeInTheDocument();
    const list = await api('/fixtures?limit=100');
    expect(list.items).toHaveLength(7);
    expect(list.items.filter((x) => x.status === 'postponed')).toHaveLength(1);
    expect(list.items.some((x) => x.stage === 'final')).toBe(true);
  }, 120000);

  test('8. overview shows every step done', async () => {
    go('overview');
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Review' })).toHaveLength(7), T);
  }, 30000);

  test('9. a player registering now lands in the linked team', async () => {
    const otp = await (await fetch(`${srv.base}/api/v1/auth/otp/request`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mobile: '+919812345670' }) })).json();
    const v = await (await fetch(`${srv.base}/api/v1/auth/otp/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mobile: '+919812345670', otp: otp.devOtp, name: 'New Player', accountType: 'player' }) })).json();
    const states = await api('/geo/states');
    const ds = await api(`/geo/districts?stateId=${states.items[0]._id}`);
    const seasons = await api('/seasons?status=registration_open');
    const r = await fetch(`${srv.base}/api/v1/geo/resolve?seasonId=${seasons.items[0]._id}&districtId=${ds.items.find((d) => d.name === 'Hyderabad')._id}`);
    const res = await r.json();
    expect(res.status).toBe('mapped');
    expect(v.token || v.accessToken).toBeTruthy();
  }, 30000);
});
