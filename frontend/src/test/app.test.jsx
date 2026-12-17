import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import spec from '../spec/openapi.json';
import App from '../App.jsx';

const loadSpec = () => Promise.resolve(spec);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const available = existsSync(resolve(root, 'node_modules/express'));
const require = createRequire(import.meta.url);

describe('when the server is asleep', () => {
  test('says it is waking the server and lists the APIs from the bundled spec', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    render(<App loadBundledSpec={loadSpec} />);
    expect(await screen.findByText('Waking server…')).toBeInTheDocument();
    expect(screen.getByText(/sleeps after about 15 minutes/)).toBeInTheDocument();
    expect(await screen.findByText(/Try every ICT10 API/)).toBeInTheDocument();
    expect(screen.getByText(/347 APIs in/)).toBeInTheDocument();
  });
});

describe.skipIf(!available)('against the real backend', () => {
  let server;
  beforeAll(async () => {
    const db = require(resolve(root, 'src/db'));
    const { createApp } = require(resolve(root, 'src/app'));
    await db.connect();
    await new Promise((ok) => { server = createApp().listen(0, '127.0.0.1', ok); });
  });
  afterAll(async () => {
    await new Promise((ok) => server.close(ok));
    await require(resolve(root, 'src/db')).disconnect();
  });

  const start = async () => {
    localStorage.setItem('ict10.base', JSON.stringify(`http://127.0.0.1:${server.address().port}`));
    const user = userEvent.setup();
    render(<App loadBundledSpec={loadSpec} />);
    await screen.findByText('Server is up', {}, { timeout: 5000 });
    return user;
  };

  test('signs in as a demo role, adds sample data, then creates and reads a season using the remembered id', async () => {
    const user = await start();
    await user.selectOptions(screen.getByLabelText('Role'), 'super_admin');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Signed in as demo super_admin.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add sample league data' }));
    expect(await screen.findByText(/a demo season, 2 districts/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Search APIs'), 'post /admin/seasons');
    const nav = screen.getByRole('navigation', { name: 'API list' });
    await user.click(within(nav).getAllByRole('button', { name: /^post \/admin\/seasons$/i })[0]);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(/season/i);
    // The generated sample is sent as it is.
    expect(JSON.parse(screen.getByLabelText('Request body').value)).toMatchObject({ name: 'Demo name', code: 'DEMO-01' });
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('201'));
    const created = JSON.parse(screen.getByTestId('response-body').textContent);
    expect(created).toMatchObject({ name: 'Demo name', code: 'DEMO-01' });

    await user.clear(screen.getByLabelText('Search APIs'));
    await user.type(screen.getByLabelText('Search APIs'), 'get /seasons/{{id}');
    await user.click(within(nav).getByRole('button', { name: 'GET /seasons/{id}' }));
    expect(screen.getByLabelText(/^id/)).toHaveValue(created._id);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('200'));
    expect(screen.getByText(/2\/347 tried · 2 OK/)).toBeInTheDocument();
  }, 30000);

  test('signs in by phone OTP with the OTP the dev server returns, and warns about a role mismatch', async () => {
    const user = await start();
    await user.click(screen.getByRole('tab', { name: 'Phone OTP' }));
    await user.click(screen.getByRole('button', { name: 'Send OTP' }));
    expect(await screen.findByText(/shown because the server is not in production mode/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Verify and sign in' }));
    expect(await screen.findByText(/New account made and signed in/)).toBeInTheDocument();

    window.location.hash = '/postAdminProducts';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(await screen.findByText(/Expect a 403 unless you switch role/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('403'));
    expect(screen.getByText(/Your current role is not allowed here/)).toBeInTheDocument();
  }, 30000);

  test('blocks sending with an empty path id and with broken JSON', async () => {
    const user = await start();
    window.location.hash = '/patchAdminSeasonsId';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await screen.findByLabelText('Request body');
    await user.clear(screen.getByLabelText(/^id/));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Fill in id first.');
    await user.type(screen.getByLabelText(/^id/), 'abc');
    const body = screen.getByLabelText('Request body');
    await user.clear(body);
    await user.type(body, 'not json');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByRole('alert')).toHaveTextContent('not valid JSON');
  }, 30000);
});
