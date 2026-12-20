import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './lib/auth.jsx';
import { SpecProvider } from './lib/spec-context.jsx';
import Layout from './components/Layout.jsx';
import Home from './pages/Home.jsx';
import Fixtures from './pages/Fixtures.jsx';
import FixtureDetail from './pages/FixtureDetail.jsx';
import Standings from './pages/Standings.jsx';
import { Teams, TeamDetail, Players, PlayerDetail } from './pages/Teams.jsx';
import { News, NewsDetail, Media, Collection, Sponsors, Learn, LearnModule, About, Policies, Policy, Decisions } from './pages/Content.jsx';
import SignIn from './pages/SignIn.jsx';
import Register from './pages/Register.jsx';
import Account from './pages/Account.jsx';
import Support from './pages/Support.jsx';
import { Portal, PortalArea } from './pages/Portal.jsx';
import SelfTest from './pages/SelfTest.jsx';
import Organisation from './pages/Organisation.jsx';
import LeagueSetup from './pages/LeagueSetup.jsx';
import { Page, Card } from './components/ui.jsx';

function NotFound() {
  return <Page title="Page not found"><Card><p className="text-royal-100">That page does not exist.</p><Link to="/" className="btn-primary mt-4">Go home</Link></Card></Page>;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="fixtures" element={<Fixtures />} />
        <Route path="fixtures/:id" element={<FixtureDetail />} />
        <Route path="standings" element={<Standings />} />
        <Route path="teams" element={<Teams />} />
        <Route path="teams/:id" element={<TeamDetail />} />
        <Route path="players" element={<Players />} />
        <Route path="players/:id" element={<PlayerDetail />} />
        <Route path="news" element={<News />} />
        <Route path="news/:slug" element={<NewsDetail />} />
        <Route path="media" element={<Media />} />
        <Route path="media/collections/:slug" element={<Collection />} />
        <Route path="sponsors" element={<Sponsors />} />
        <Route path="learn" element={<Learn />} />
        <Route path="learn/:id" element={<LearnModule />} />
        <Route path="about" element={<About />} />
        <Route path="policies" element={<Policies />} />
        <Route path="policies/:key" element={<Policy />} />
        <Route path="decisions" element={<Decisions />} />
        <Route path="signin" element={<SignIn />} />
        <Route path="register" element={<Register />} />
        <Route path="account" element={<Account />} />
        <Route path="support" element={<Support />} />
        <Route path="portal" element={<Portal />} />
        <Route path="portal/:tag" element={<PortalArea />} />
        <Route path="self-test" element={<SelfTest />} />
        <Route path="organisation" element={<Organisation />} />
        <Route path="league-setup" element={<LeagueSetup />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

export default function App({ loadBundledSpec }) {
  return (
    <AuthProvider>
      <SpecProvider loadBundled={loadBundledSpec}>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </SpecProvider>
    </AuthProvider>
  );
}
