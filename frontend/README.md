# ICT10 API tester

A React + Tailwind CSS app for trying every ICT10 backend API in the browser. The sidebar lists every
area (Swagger tag) and every endpoint in it; each endpoint has a form, a sample body built from the
schema, and a response panel with the status, time, headers and JSON.

## What to try first

1. Wait for the green **Server is up** dot. The free Render server sleeps after about 15 minutes
   without traffic, and the first request can take up to a minute while it wakes.
2. Under **Demo role**, pick `super_admin` and press **Sign in**.
3. Press **Add sample league data**. It creates a demo season, two districts, a hub, two franchises,
   a venue and a kit product, and the app remembers their ids.
4. Work through the areas in the sidebar. Ids from earlier responses are filled into later
   `{id}` fields for you, and each endpoint shows a dot once you've tried it.

Switch roles any time to check what each role may and may not do. The app warns you when your
current role isn't allowed on an endpoint. **Phone OTP** and **Staff** sign in the real way; on a
non-production server the OTP is shown on screen.

## Features

- Server URL setting (Render or `http://localhost:4000`), with a wake-up check
- Endpoint list loaded from the server's live `/api/openapi.json`, with a bundled copy as a fallback
- Sign-in by demo role, phone OTP, staff login with MFA, or a pasted token; saved sign-ins to switch between
- Remembered ids, `Idempotency-Key` filled in for you, file uploads, file downloads, live (SSE) streams
- Copy any request as cURL; progress per area and overall

## Run it

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

Set `VITE_API_BASE` to change the default server. Run the backend with `npm run dev` in the repo root
to test locally.

## Test it

```bash
npm install --prefix ..   # the integration tests start the real backend
npm test
```

The tests cover the spec parsing, sample bodies and request building, and start the real backend to
send every API once and drive the app through sign-in, sample data, create and read.

After the backend's routes change, run `npm run docs:export` in the repo root, then
`npm run sync-spec` here, so the bundled copy matches (CI checks this).

## Deploy

It is a static Vite site (`npm run build`, output `dist/`). On Vercel, set the root directory to
`frontend`; `vercel.json` has the rest.
