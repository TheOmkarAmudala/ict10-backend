import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { api, getBase } from '../lib/api.js';
import { label } from '../lib/format.js';

const NAV = [
  ['/fixtures', 'Fixtures'],
  ['/standings', 'Standings'],
  ['/teams', 'Teams'],
  ['/players', 'Players'],
  ['/news', 'News'],
  ['/media', 'Media'],
  ['/sponsors', 'Sponsors'],
  ['/learn', 'Learn'],
  ['/about', 'About'],
  ['/organisation', 'Organisation'],
];

function Logo() {
  return (
    <Link to="/" className="flex shrink-0 items-center gap-2 whitespace-nowrap font-black tracking-tight" aria-label="ICL T10 home">
      <span className="grid h-9 w-9 place-items-center rounded-full bg-amber-400 text-sm text-royal-950">T10</span>
      <span className="text-lg">ICL <span className="text-amber-300">T10</span></span>
    </Link>
  );
}

/** Pings the server. The free Render server sleeps and can take up to a minute to wake. */
function ServerBanner() {
  const [state, setState] = useState('checking');
  useEffect(() => {
    let live = true;
    let tries = 0;
    const slow = setTimeout(() => { if (live) setState((s) => (s === 'checking' ? 'waking' : s)); }, 2500);
    const ping = async () => {
      tries += 1;
      try {
        await api('GET', '/health', { timeoutMs: 15000 });
        if (live) setState('up');
      } catch {
        if (!live) return;
        if (tries < 12) setTimeout(ping, 5000); else setState('down');
      }
    };
    ping();
    return () => { live = false; clearTimeout(slow); };
  }, []);
  if (state === 'up' || state === 'checking') return null;
  return (
    <div className={`px-4 py-2 text-center text-sm font-medium ${state === 'down' ? 'bg-red-600' : 'bg-amber-400 text-royal-950'}`} role="status">
      {state === 'waking'
        ? 'Waking up the league server. The first page can take up to a minute; everything after that is quick.'
        : `The league server at ${getBase()} is not answering. Try again in a minute.`}
    </div>
  );
}

function AccountMenu() {
  const { user, has, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  if (!user) return <Link to="/signin" className="btn-ghost">Sign in</Link>;
  const staff = has('admin', 'finance', 'media', 'medical', 'umpire', 'scorer', 'franchise_owner', 'team_manager', 'brand');
  return (
    <div className="relative">
      <button type="button" className="btn-ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="grid h-6 w-6 place-items-center rounded-full bg-amber-400 text-xs font-bold text-royal-950">{(user.name || '?')[0]}</span>
        <span className="hidden max-w-32 truncate sm:inline">{user.name || 'My account'}</span>
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-60 rounded-xl border border-white/10 bg-royal-800 p-2 shadow-xl">
          <div className="px-3 py-2 text-xs text-royal-200">{(user.roles || []).map(label).join(', ')}</div>
          <Link className="block rounded-lg px-3 py-2 text-sm hover:bg-white/10" to="/account">My account</Link>
          {has('admin') && <Link className="block rounded-lg px-3 py-2 text-sm hover:bg-white/10" to="/league-setup">League setup</Link>}
          {staff && <Link className="block rounded-lg px-3 py-2 text-sm hover:bg-white/10" to="/portal">Workspace</Link>}
          <Link className="block rounded-lg px-3 py-2 text-sm hover:bg-white/10" to="/self-test">API self-test</Link>
          <button type="button" className="block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-white/10" onClick={signOut}>Sign out</button>
        </div>
      )}
    </div>
  );
}

export default function Layout() {
  const [menu, setMenu] = useState(false);
  const loc = useLocation();
  useEffect(() => { setMenu(false); window.scrollTo(0, 0); }, [loc.pathname]);
  const navClass = ({ isActive }) => `rounded-lg px-3 py-2 text-sm font-semibold ${isActive ? 'bg-white/15 text-white' : 'text-royal-100 hover:bg-white/10 hover:text-white'}`;
  return (
    <div className="flex min-h-screen flex-col bg-gradient-to-b from-royal-700 via-royal-800 to-royal-900">
      <ServerBanner />
      <header className="sticky top-0 z-40 border-b border-white/10 bg-royal-700/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3 sm:px-6">
          <Logo />
          <nav className="ml-4 hidden flex-1 items-center gap-1 lg:flex" aria-label="Main">
            {NAV.map(([to, text]) => <NavLink key={to} to={to} className={navClass}>{text}</NavLink>)}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <Link to="/register" className="btn-primary hidden sm:inline-flex">Register</Link>
            <AccountMenu />
            <button type="button" className="btn-ghost lg:hidden" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>☰</button>
          </div>
        </div>
        {menu && (
          <nav className="grid grid-cols-2 gap-1 border-t border-white/10 px-4 py-3 lg:hidden" aria-label="Mobile">
            {[...NAV, ['/register', 'Register'], ['/support', 'Support']].map(([to, text]) => <NavLink key={to} to={to} className={navClass}>{text}</NavLink>)}
          </nav>
        )}
      </header>
      <main className="flex-1"><Outlet /></main>
      <footer className="mt-12 border-t border-white/10 bg-royal-950/60">
        <div className="mx-auto grid max-w-7xl gap-8 px-4 py-10 sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
          <div>
            <Logo />
            <p className="mt-3 text-sm text-royal-200">Ten-over cricket in every district. Trials, teams, live scores and more.</p>
          </div>
          <div>
            <h3 className="label">League</h3>
            <ul className="space-y-1 text-sm text-royal-100">
              <li><Link to="/fixtures">Fixtures and results</Link></li>
              <li><Link to="/standings">Points table and stats</Link></li>
              <li><Link to="/decisions">Decisions and sanctions</Link></li>
              <li><Link to="/learn">Learning and trials</Link></li>
            </ul>
          </div>
          <div>
            <h3 className="label">Help</h3>
            <ul className="space-y-1 text-sm text-royal-100">
              <li><Link to="/support">Support</Link></li>
              <li><Link to="/policies">Policies</Link></li>
              <li><Link to="/sponsors">Partner with us</Link></li>
              <li><Link to="/organisation">Organisation structure</Link></li>
              <li><Link to="/about">About and contact</Link></li>
            </ul>
          </div>
          <div>
            <h3 className="label">For developers</h3>
            <ul className="space-y-1 text-sm text-royal-100">
              <li><Link to="/self-test">API self-test</Link></li>
              <li><Link to="/league-setup">League setup (admin)</Link></li>
              <li><Link to="/portal">Workspace (every API)</Link></li>
              <li><a href={`${getBase()}/api/docs`} target="_blank" rel="noreferrer">Swagger docs</a></li>
            </ul>
          </div>
        </div>
        <p className="pb-6 text-center text-xs text-royal-300">ICL T10 · Demo server data resets when the server restarts.</p>
      </footer>
    </div>
  );
}
