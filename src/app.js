'use strict';
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const { rateLimit } = require('express-rate-limit');
const swaggerUi = require('swagger-ui-express');
const config = require('./config');
const { errorHandler, notFound } = require('./lib/errors');
const { buildOpenApi } = require('./docs/openapi');
const { requestLogger } = require('./lib/logger');

const MODULES = ['public', 'auth', 'seasons', 'geography', 'franchises', 'registrations', 'payments', 'matches', 'officials', 'brands', 'campaigns', 'media', 'cases', 'comms', 'admin', 'site', 'privacy', 'learning', 'finance', 'teamops', 'stats', 'officialops', 'brandops', 'discipline', 'mediaops', 'commsops'];
const API_BASE = '/api/v1';

/** CORS for browser frontends: any origin unless CORS_ORIGINS lists some, cookies allowed, preflight cached for a day. */
function corsOptions(origins = config.corsOrigins) {
  return {
    origin: origins.length ? origins : true,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id', 'X-API-Key', 'X-Gateway-Signature', 'Accept', 'Accept-Language'],
    exposedHeaders: ['Content-Disposition', 'X-Request-Id', 'RateLimit', 'RateLimit-Policy', 'Retry-After', 'Location'],
    maxAge: 86400,
    optionsSuccessStatus: 204,
  };
}

/** Strip keys that start with $ or contain a dot, so request bodies cannot inject MongoDB operators. */
function sanitize(v) {
  if (Array.isArray(v)) return v.map(sanitize);
  if (v && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v)) {
    const out = {};
    for (const [k, val] of Object.entries(v)) if (!k.startsWith('$') && !k.includes('.')) out[k] = sanitize(val);
    return out;
  }
  return v;
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    const incoming = req.get('X-Request-Id');
    req.id = incoming && /^[\w.:-]{1,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    res.set('X-Request-Id', req.id);
    next();
  });
  // Cross-origin resource policy is relaxed so a frontend on another domain can show images and files served by the API.
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors(corsOptions()));
  app.use(requestLogger);
  app.use(compression());
  app.use(API_BASE, rateLimit({ windowMs: config.rateLimit.windowMs, limit: config.rateLimit.max, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use(express.json({ limit: '1mb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use((req, res, next) => { if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) req.body = sanitize(req.body); next(); });

  const api = express.Router();
  // Demo sign-in and sample data for browser testing; never mounted in production.
  const modules = config.isProd ? MODULES : [...MODULES, 'devtools'];
  for (const name of modules) {
    const mod = require(`./modules/${name}`); // eslint-disable-line global-require
    for (const router of mod.routers) api.use(router);
  }
  app.use(API_BASE, api);

  const spec = buildOpenApi({ serverUrl: API_BASE });
  app.get('/api/openapi.json', (req, res) => res.json(spec));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'ICL T10 API', swaggerOptions: { persistAuthorization: true, docExpansion: 'none', tagsSorter: 'alpha' } }));
  app.get('/', (req, res) => res.redirect('/api/docs'));

  app.use((req, res, next) => next(notFound('Route')));
  app.use(errorHandler);
  return app;
}

module.exports = { createApp, API_BASE, MODULES, sanitize, corsOptions };
