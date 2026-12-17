'use strict';
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const { rateLimit } = require('express-rate-limit');
const swaggerUi = require('swagger-ui-express');
const config = require('./config');
const { errorHandler, notFound } = require('./lib/errors');
const { buildOpenApi } = require('./docs/openapi');

const MODULES = ['public', 'auth', 'seasons', 'geography', 'franchises', 'registrations', 'payments', 'matches', 'officials', 'brands', 'campaigns', 'media', 'cases', 'comms', 'admin'];
const API_BASE = '/api/v1';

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
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors(config.corsOrigins.length ? { origin: config.corsOrigins, credentials: true } : {}));
  if (!config.isTest) app.use(morgan(config.isProd ? 'combined' : 'dev'));
  app.use(API_BASE, rateLimit({ windowMs: config.rateLimit.windowMs, limit: config.rateLimit.max, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use(express.json({ limit: '1mb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use((req, res, next) => { if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) req.body = sanitize(req.body); next(); });

  const api = express.Router();
  for (const name of MODULES) {
    const mod = require(`./modules/${name}`); // eslint-disable-line global-require, import/no-dynamic-require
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

module.exports = { createApp, API_BASE, MODULES, sanitize };
