# ICL T10 League Platform: backend API

REST API for the ICL T10 end-to-end website, built from the project report
(*ICL_T10_End_to_End_Website_Project_Report*). It covers player registration and payments,
geography-to-franchise mapping, squads, fixtures, ball-by-ball scoring, results and standings,
match officials, appeals, complaints and discipline, the media library, brands and campaigns, news,
notifications, support, privacy, learning, finance operations, the franchise portal, stats and
reports, a partner data API and the admin back office.

- **Stack:** Node.js 22, Express 4, MongoDB (official driver), Joi validation, JWT auth
- **Size:** 345 endpoints under `/api/v1` (plus the partner API under `/api/v1/partner/v1`), grouped into 36 Swagger tags
- **Tests:** 215 automated tests (Jest + Supertest); every documented endpoint is called (347 outside production, counting the two Dev Tools routes), coverage about 96% of statements and 98% of lines, mutation score 89% on the shared libraries and services (Stryker)
- **Production:** JSON logs with request ids, graceful shutdown, gzip, indexes for every hot query, Dockerfile, GitHub Actions CI, ESLint
- **Docs:** Swagger UI at `/api/docs`, raw OpenAPI 3.0 at `/api/openapi.json`, and a static copy in `docs/openapi.json`
- **API tester:** a React + Tailwind app in `frontend/` with a screen for every endpoint (see below)

## Quick start

```bash
npm install
cp .env.example .env      # leave MONGO_URI empty to use the in-memory store
npm run dev               # http://localhost:4000  ->  redirects to /api/docs
```

Open `http://localhost:4000/api/docs`, press **Authorize** and paste a token from
`POST /api/v1/auth/login` or `POST /api/v1/auth/otp/verify` to try protected endpoints.

To create the first super admin on a real database:

```bash
MONGO_URI=mongodb://... SEED_ADMIN_EMAIL=you@example.com SEED_ADMIN_MOBILE=+919999999999 \
SEED_ADMIN_PASSWORD='a-long-password' npm run seed        # add --demo via `npm run seed:demo` for sample data
```

## Scripts

| Command | What it does |
|---|---|
| `npm start` | Run the API (`src/server.js`) |
| `npm run dev` | Run with auto-reload |
| `npm test` | Run all tests and check every documented endpoint was called |
| `npm run test:coverage` | Tests with a coverage report; fails below 93% statements, 80% branches, 90% functions, 95% lines |
| `npm run test:mutation` | Stryker mutation testing over `src/lib`, `src/services` and `src/modules` (slow: run it in CI) |
| `npm run test:mutation:core` | Mutation testing of the shared libraries and services only (about an hour; last score 89.4%) |
| `npm run lint` | ESLint |
| `npm run check` | Lint, then tests with coverage |
| `npm run seed` / `seed:demo` | Create the first super admin, optionally with demo league data |
| `npm run docs:export` | Write the OpenAPI spec to `docs/openapi.json` |

## Configuration

All settings come from environment variables; see `.env.example`. In production
(`NODE_ENV=production`) the server refuses to start without `MONGO_URI` and real values for
`JWT_SECRET`, `MEDIA_SIGNING_SECRET`, `DATA_ENCRYPTION_KEY`, `PAYMENT_GATEWAY_KEY_SECRET` and `PAYMENT_WEBHOOK_SECRET`.
`DATA_ENCRYPTION_KEY` encrypts officials' bank account numbers; keep a safe copy, because data encrypted
with it can't be read without it.
Outside production the OTP is returned in the API response so the flow can be tested without an SMS provider.

## Project layout

```
src/
  app.js, server.js        Express app (helmet, CORS, gzip, rate limit, request logs) and entry point with graceful shutdown
  config.js                Environment settings
  db/                      MongoDB adapter, plus an in-memory adapter used when MONGO_URI is empty
  lib/                     Errors, auth (JWT, roles, MFA for finance), audit log (hash-chained),
                           route registry (auth + validation + OpenAPI in one place), schemas, events, notifications,
                           JSON logger, partner API keys, field encryption (AES-256-GCM)
  services/                Cricket scoring engine, standings/NRR/leaderboards, geography resolver,
                           payment gateway adapter, storage (signed URLs, virus scan), PDF scorecards
  modules/                 One file per area: auth, seasons, geography, franchises, registrations, payments,
                           matches, officials, brands, campaigns, media, cases, comms, admin, public, site,
                           privacy, learning, finance, teamops, stats, officialops, brandops, discipline,
                           mediaops, commsops
  docs/openapi.js          Builds the OpenAPI document from the route registry
scripts/                   seed.js, export-openapi.js
tests/                     Jest suites, shared helpers and a world builder for league fixtures
Dockerfile, .github/       Production image and CI (lint, tests with coverage, real MongoDB, Docker build, mutation)
docs/openapi.json          Exported OpenAPI 3.0 spec
```

Every route is declared through `createRouter(...)` with its roles, Joi schemas and summary, so the
access rules, request validation and Swagger docs can't drift apart.

## API overview

| Area | Endpoints | Examples |
|---|---|---|
| Auth and users | 13 | OTP request/verify, password login, MFA, logout everywhere, staff accounts |
| Public site, about, partners, players, products | 11 | Home page data, about page, sitemap, public player profiles |
| Seasons, rules, venues and geography | 23 | Season rules (versioned, maker-checker), district lookup, mapping corrections |
| Registration, payments and orders | 26 | Register, checkout, verify payment, gateway webhook, receipts, admin review |
| Finance operations | 24 | Settlement import and reconciliation, disputes, credit notes, payouts, ledger |
| Fixtures, scoring, results and stats | 37 | Ball-by-ball, live feed, scorecard and PDF, points table, team and player stats, match reports, fixture generator |
| Franchises and franchise portal | 19 | Squad, team sheets, availability, documents, staff, injuries |
| Match officials | 25 | Assignments, checklists, incidents, evaluations, profile, bank details (encrypted, maker-checker), fees, payments, training |
| Appeals, complaints and discipline | 19 | Cases, evidence, hearings, sanctions with maker-checker, eligibility checks, public sanctions list |
| Media library | 25 | Signed uploads, approval, versions, renditions, collections, usage register, takedown |
| Brands, marketplace and campaigns | 56 | Brand and agency accounts, team members, creators, questions, discovery calls, benefit holds, briefs, metrics |
| News, notifications and support | 41 | Push devices, signed unsubscribe, delivery log and retries, segments, scheduled announcements, ticket ratings, support report |
| Privacy, learning and opportunities | 17 | Consent, data export, deletion requests, learning modules, opportunities |
| Partner API | 4 | Fixtures, scorecards, standings and player stats for media partners, with API keys and per-key rate limits |
| Admin dashboard, reports and audit | 4 | Dashboard, reports, tamper-evident audit log |

The full list, with request and response schemas, is in Swagger.

## Roles

`super_admin`, `admin`, `finance` (needs MFA), `umpire`, `scorer`, `media`, `brand`,
`franchise_owner`, `team_manager`, `medical`, `fan`, `player`. Sensitive changes use maker-checker: a second admin approves
district mappings, large refunds, rule versions, score corrections, case decisions, disciplinary
sanctions, officials' bank detail changes, media approval and news publishing. Every admin action goes to a tamper-evident audit log (`GET /admin/audit-logs/verify`).

## Tests

```bash
npm test
```

The suites cover sign-in and sessions, league setup and registration, payments and refunds, the
cricket engine (unit tests), full matches scored ball by ball through to results and standings,
officials and appeals, discipline, media/communications/admin, brands and campaigns, finance, the
partner API, logging, compression and graceful shutdown. After the run, the suite fails if any
documented endpoint was never called, and `npm run test:coverage` fails if coverage drops.

Mutation testing (Stryker) changes the code in small ways, such as flipping a condition, and checks
that some test fails each time. `npm run test:mutation:core` runs it over the shared libraries and
services; the full run over every module takes a few hours, so CI runs it only when started by hand
(Actions > CI > Run workflow) and keeps the HTML report as a build artifact.

Tests use the in-memory store by default. To run them against a real, throwaway MongoDB:

```bash
TEST_MONGO_URI=mongodb://localhost:27017 TEST_MONGO_DB=iclt10_test npm test
```

## What is mocked

These adapters have working mock implementations and a single place to plug in the real provider:

- **Payment gateway** (`src/services/gateway.js`): order creation, signature check, webhooks, refunds
- **Storage and virus scan** (`src/services/storage.js`): signed upload/download URLs; files are kept locally
- **SMS, email and WhatsApp** (`src/lib/notify.js`): messages are recorded, not sent

## Calling the API from a frontend

- CORS is open to every website while `CORS_ORIGINS` is empty (the demo's setting). Preflight requests are answered and cached for a day, cookies are allowed, and `Authorization`, `Idempotency-Key` and `X-Request-Id` headers are accepted.
- Send the token as `Authorization: Bearer <token>` (from `/auth/otp/verify`, `/auth/login` or `/auth/mfa/verify`).
- Every response carries `X-Request-Id`, and every error has the same shape: `{ "error": { "code", "message", "details", "requestId" } }`.
- Downloads (receipts, CSV exports, the data export) set `Content-Disposition`, which the browser can read.
- Images and files served by the API can be shown on another domain.
- For launch, set `CORS_ORIGINS` to the real site addresses, comma-separated.

## API tester (`frontend/`)

`frontend/` is a React + Tailwind CSS app for trying every endpoint in the browser. It reads the
OpenAPI spec, so each Swagger tag is an area in the sidebar and each endpoint gets a form with its path
and query fields, a sample body built from the schema, and a response panel. See `frontend/README.md`.

Outside production the backend also mounts two **Dev Tools** routes for it:

- `POST /api/v1/dev/login {"role": "super_admin"}` signs in a demo user with any one role
- `POST /api/v1/dev/seed` adds a demo season, districts, hub, franchises, venue and kit product (once)

Neither route exists when `NODE_ENV=production`.

## Run with Docker

```bash
docker build -t ict10-backend .
docker run -p 4000:4000 --env-file .env ict10-backend
```

The image runs as a non-root user, has a health check on `/api/v1/health`, and stops cleanly on
`SIGTERM`: it stops taking new connections and finishes requests in flight (up to `SHUTDOWN_GRACE_MS`).

## Deploy on Render

`render.yaml` describes the service. In Render, choose **New > Blueprint**, pick this repository, and
paste a MongoDB connection string for `MONGO_URI` when asked (a free MongoDB Atlas cluster works; in
Atlas, allow connections from anywhere so Render can reach it). Render generates the secrets. Once it is
live, Swagger is at `https://<your-service>.onrender.com/api/docs`. Create the first admin by running
`npm run seed` locally with the same `MONGO_URI`.

## Not included

The Kreeda Live Sports Platform report describes a separate product and is not part of this backend.
The demo on Render runs with `NODE_ENV=development` and the in-memory store, so its data resets on
every restart. For launch, switch it to `production` with a real MongoDB and the secrets above.
