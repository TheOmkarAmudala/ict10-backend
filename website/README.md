# ICL T10 website

The public website and staff workspace for the ICL T10 league, built with React 19, React Router and
Tailwind CSS 4 in a royal blue theme. It talks to the ICT10 backend in this repository.

## What is in it

- **Public site:** home, fixtures and results, match centre (live scoreboard, scorecard, ball by ball,
  team sheets, match report, CSV and PDF downloads), points table, leaderboards, team and player stats,
  teams, players, news, media gallery and collections, sponsorship packages and inventory with an
  enquiry form, courses and trials, about, policies, decisions and sanctions, support.
- **Accounts:** sign-in by phone code (players, fans, brands), staff sign-in with password and MFA, and
  demo roles on a non-production server. Registration for the season with kit, guardian consent for
  under-18s, and My account (profile and email check, registrations and kit payment, orders and
  receipts, notifications and preferences, cases and appeals, support tickets, learning, privacy and
  data export).
- **Match officials' console** on the match page for the assigned umpire and scorer: toss, ball by ball,
  undo, submit result, and admin approval.
- **Workspace:** every one of the 347 backend APIs, grouped by area, each as a form built from the
  OpenAPI document. Ids from earlier answers are remembered and offered in later forms.
- **API self-test** (`/self-test`): runs the whole league from the browser against the server and checks
  every API against the answer it should give, including refusals that protect data.

## Run it

```bash
cd website
npm install
npm run dev          # http://localhost:5173
```

`VITE_API_BASE` sets the default backend (default `https://ict10-backend.onrender.com`). The Self-test
page can point the site at another server, for example `http://localhost:4000`.

## Test it

```bash
npm install --prefix ..   # the tests start the real backend in-process
npm test
```

- `src/test/api-suite.test.js` runs the full scenario (`src/suite/scenario.js`) twice against the real
  backend: once with a paid order (the test signs the gateway callback with the development secret) and
  once the way a browser runs it against a live server. Every API must be reached and every check must
  pass.
- `src/test/pages.test.jsx` renders every page against the backend after the scenario has filled it, and
  drives the forms: sign-in by phone code, staff sign-in with MFA, demo roles, registration, an enquiry,
  a support ticket, a case, a course quiz, a workspace request and a full self-test run.

`npm run test:live -- https://your-backend` runs the same scenario from Node against a live server.

## Deploy

A static Vite site (`npm run build`, output `dist/`). On Vercel set the root directory to `website`;
`vercel.json` adds the rewrite that lets deep links such as `/fixtures/123` load the app.

The self-test adds clearly labelled test records (names end in "Self-test" and a run code). The demo
backend keeps its data in memory, so a server restart clears them.
