# ICL T10 League Platform: backend API

REST API for the ICL T10 end-to-end website, built from the project report
(*ICL_T10_End_to_End_Website_Project_Report*). It covers player registration and payments,
geography-to-franchise mapping, squads, fixtures, ball-by-ball scoring, results and standings,
match officials, appeals and complaints, the media library, brands and campaigns, news,
notifications, support and the admin back office.

- **Stack:** Node.js 22, Express 4, MongoDB (official driver), Joi validation, JWT auth
- **Size:** 202 endpoints under `/api/v1`, grouped into 31 Swagger tags
- **Tests:** 90 automated tests (Jest + Supertest); every one of the 202 endpoints is called
- **Docs:** Swagger UI at `/api/docs`, raw OpenAPI 3.0 at `/api/openapi.json`, and a static copy in `docs/openapi.json`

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
| `npm run test:coverage` | Tests with a coverage report (currently about 94% of statements) |
| `npm run seed` / `seed:demo` | Create the first super admin, optionally with demo league data |
| `npm run docs:export` | Write the OpenAPI spec to `docs/openapi.json` |

## Configuration

All settings come from environment variables; see `.env.example`. In production
(`NODE_ENV=production`) the server refuses to start without `MONGO_URI` and real values for
`JWT_SECRET`, `MEDIA_SIGNING_SECRET`, `PAYMENT_GATEWAY_KEY_SECRET` and `PAYMENT_WEBHOOK_SECRET`.
Outside production the OTP is returned in the API response so the flow can be tested without an SMS provider.

## Project layout

```
src/
  app.js, server.js        Express app (helmet, CORS, rate limit, logging) and entry point
  config.js                Environment settings
  db/                      MongoDB adapter, plus an in-memory adapter used when MONGO_URI is empty
  lib/                     Errors, auth (JWT, roles, MFA for finance), audit log (hash-chained),
                           route registry (auth + validation + OpenAPI in one place), schemas, events, notifications
  services/                Cricket scoring engine, standings/NRR/leaderboards, geography resolver,
                           payment gateway adapter, storage (signed URLs, virus scan)
  modules/                 One file per area: auth, seasons, geography, franchises, registrations, payments,
                           matches, officials, brands, campaigns, media, cases, comms, admin, public
  docs/openapi.js          Builds the OpenAPI document from the route registry
scripts/                   seed.js, export-openapi.js
tests/                     Jest suites, shared helpers and a world builder for league fixtures
docs/openapi.json          Exported OpenAPI 3.0 spec
```

Every route is declared through `createRouter(...)` with its roles, Joi schemas and summary, so the
access rules, request validation and Swagger docs can't drift apart.

## API overview

| Area | Endpoints | Examples |
|---|---|---|
| Auth | 7 | OTP request/verify, password login, MFA, logout everywhere |
| Public site, seasons, geography, franchises, players, products | 15 | Home page data, season rules, district lookup, public player profiles |
| Registration, payments and orders | 14 | Register, checkout, verify payment, gateway webhook, receipts |
| Fixtures, scoring and results | 18 | Schedule and CSV export, team sheets, toss, ball-by-ball, undo, live SSE feed, scorecard, points table, leaderboards, score corrections |
| Match officials and medical | 12 | Assignments, acknowledgement, checklists, incidents, evaluations, injuries |
| Appeals, petitions and complaints | 10 | File a case, evidence, hearing, decision, appeal |
| Franchise portal | 4 | Dashboard, squad, team sheet |
| Media library | 12 | Signed uploads, tagging, approval, releases, gallery, download links, takedown |
| Brands, marketplace and campaigns | 19 | Brand/agency accounts, creator marketplace, shortlists, enquiries, briefs, drafts, metrics |
| News, notifications and support | 11 | News, policies, in-app notifications, preferences, support tickets |
| Admin back office | 80 | Users, seasons and rules (versioned, maker-checker), geography mapping, franchises, registrations, finance and refunds, competition control, officials, brand CRM, campaign delivery, content, dashboard, reports, audit log |

The full list, with request and response schemas, is in Swagger.

## Roles

`super_admin`, `admin`, `finance` (needs MFA), `umpire`, `scorer`, `media`, `brand`,
`franchise_owner`, `fan`, `player`. Sensitive changes use maker-checker: a second admin approves
district mappings, large refunds, rule versions, score corrections, case decisions, media approval
and news publishing. Every admin action goes to a tamper-evident audit log (`GET /admin/audit-logs/verify`).

## Tests

```bash
npm test
```

The suites cover sign-in and sessions, league setup and registration, payments and refunds, the
cricket engine (unit tests), full matches scored ball by ball through to results and standings,
officials and appeals, media/communications/admin, and brands and campaigns. After the run, the
suite fails if any documented endpoint was never called.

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

## Deploy on Render

`render.yaml` describes the service. In Render, choose **New > Blueprint**, pick this repository, and
paste a MongoDB connection string for `MONGO_URI` when asked (a free MongoDB Atlas cluster works; in
Atlas, allow connections from anywhere so Render can reach it). Render generates the secrets. Once it is
live, Swagger is at `https://<your-service>.onrender.com/api/docs`. Create the first admin by running
`npm run seed` locally with the same `MONGO_URI`.

## Not included

The Kreeda Live Sports Platform report describes a separate product and is not part of this backend.
Nothing here has been deployed.
