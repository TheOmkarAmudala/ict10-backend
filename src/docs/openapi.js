'use strict';
const j2s = require('joi-to-swagger');
const { registry } = require('../lib/registry');
const pkg = require('../../package.json');

const toOpenApiPath = (p) => p.replace(/:(\w+)(\([^)]*\))?/g, '{$1}');

const ERROR = { $ref: '#/components/schemas/Error' };
const errorResponse = (description) => ({ description, content: { 'application/json': { schema: ERROR } } });

function paramsFrom(joi, where) {
  if (!joi) return [];
  const { swagger } = j2s(joi);
  const required = new Set(swagger.required || []);
  return Object.entries(swagger.properties || {}).map(([name, schema]) => {
    const { description, ...rest } = schema;
    return { name, in: where, required: where === 'path' || required.has(name), schema: rest, ...(description ? { description } : {}) };
  });
}

function describeAccess(spec) {
  if (spec.apiKey) return `**Access:** partners with an API key (\`X-API-Key\` header) that has the \`${spec.apiKey}\` scope.`;
  if (spec.roles) return `**Access:** signed-in users with role ${spec.roles.map((r) => `\`${r}\``).join(', ')} (super_admin always allowed).`;
  if (spec.auth) return '**Access:** any signed-in user (further checks apply inside the operation).';
  if (spec.optionalAuth) return '**Access:** public; a bearer token is used when sent.';
  return '**Access:** public.';
}

function buildOpenApi({ serverUrl = '/api/v1' } = {}) {
  const paths = {};
  const tags = new Set();
  for (const spec of registry) {
    const path = toOpenApiPath(spec.path) || '/';
    tags.add(spec.tag);
    const op = {
      tags: [spec.tag], summary: spec.summary, operationId: `${spec.method}${path.replace(/[{}]/g, '').replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ''))}`,
      description: [spec.description, describeAccess(spec)].filter(Boolean).join('\n\n'),
      parameters: [...paramsFrom(spec.params, 'path'), ...paramsFrom(spec.query, 'query')],
      responses: {},
    };
    for (const [name, h] of Object.entries(spec.headers || {})) op.parameters.push({ name, in: 'header', required: !!h.required, schema: h.schema, ...(h.description ? { description: h.description } : {}) });
    if (spec.requestBody) op.requestBody = { required: true, ...spec.requestBody };
    else if (spec.body) op.requestBody = { required: true, content: { 'application/json': { schema: j2s(spec.body).swagger } } };
    if (spec.apiKey) op.security = [{ apiKeyAuth: [] }];
    else if (spec.roles || spec.auth) op.security = [{ bearerAuth: [] }];
    else if (spec.optionalAuth) op.security = [{}, { bearerAuth: [] }];
    else op.security = [];
    op.responses = spec.responses ? { ...spec.responses } : { [spec.method === 'delete' ? '204' : '200']: { description: 'Success', content: { 'application/json': { schema: { type: 'object' } } } } };
    if (spec.method === 'post' && !spec.responses) op.responses = { 200: { description: 'Success', content: { 'application/json': { schema: { type: 'object' } } } }, 201: { description: 'Created', content: { 'application/json': { schema: { type: 'object' } } } } };
    if (spec.params || spec.query || spec.body) op.responses[400] = errorResponse('Validation failed');
    if (spec.apiKey) { op.responses[401] = errorResponse('Missing, unknown, revoked or expired API key'); op.responses[403] = errorResponse('Key lacks this scope'); op.responses[429] = errorResponse('Per-key rate limit reached'); }
    if (spec.roles || spec.auth) { op.responses[401] = errorResponse('Not signed in or token revoked'); op.responses[403] = errorResponse('Role or ownership check failed'); }
    if (spec.params) op.responses[404] = errorResponse('Not found');
    if (['post', 'put', 'patch', 'delete'].includes(spec.method)) { op.responses[409] = errorResponse('Conflict with current state'); op.responses[422] = errorResponse('Business rule not met'); }
    if (!op.parameters.length) delete op.parameters;
    paths[path] = paths[path] || {};
    paths[path][spec.method] = op;
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'ICL T10 League Platform API',
      version: pkg.version,
      description: [
        'Backend for the ICL T10 website: public site, player and fan registration with district-to-franchise mapping, payments and kit fulfilment, franchise portal, fixtures and ball-by-ball scoring, officials, brand marketplace and campaigns, media library, appeals, notifications and the super admin console.',
        '',
        '**Authentication.** Players, fans and brands sign in with a mobile OTP (`POST /auth/otp/request`, then `/auth/otp/verify`). Staff sign in with a password (`POST /auth/login`); admin, super admin and finance roles also confirm an OTP (`/auth/mfa/verify`). Send the returned token as `Authorization: Bearer <token>`.',
        '',
        '**Money** is in paise (₹1 = 100 paise). **Times** are ISO 8601 UTC. Errors use `{ "error": { "code", "message", "details", "requestId" } }`; every response carries an `X-Request-Id` header. CORS is open to any website unless `CORS_ORIGINS` is set.',
        '',
        '**Partners** (broadcasters, scoring apps, news sites) read fixtures, scores and standings under `/partner/v1` with an `X-API-Key` issued by an admin.',
        '',
        '**Integrations** (payment gateway, SMS/email/WhatsApp, object storage, virus scan) run through adapters; this build uses safe mock adapters so nothing real is charged or sent.',
      ].join('\n'),
    },
    servers: [{ url: serverUrl }],
    tags: Array.from(tags).sort().map((name) => ({ name })),
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, apiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' } },
      schemas: {
        Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: {}, requestId: { type: 'string' } }, required: ['code', 'message'] } } },
      },
    },
    paths,
  };
}

module.exports = { buildOpenApi, toOpenApiPath };
