'use strict';
const express = require('express');
const { authenticate, optionalAuth, requireRoles } = require('./auth');
const { badRequest } = require('./errors');

/**
 * Every route is declared with a spec (summary, roles, Joi schemas). The spec drives
 * authentication, role checks and validation at runtime, and the OpenAPI document,
 * so the Swagger docs cannot drift from the code.
 */
const registry = [];
const hits = new Set();

const routeKey = (method, path) => `${method.toUpperCase()} ${path}`;

function validator(spec) {
  return (req, res, next) => {
    const opts = { abortEarly: false, convert: true };
    try {
      for (const part of ['params', 'query', 'body']) {
        if (!spec[part]) continue;
        let input = part === 'body' && (req.body === undefined || req.body === null) ? {} : req[part];
        // Express adds numbered captures (e.g. "0") for wildcard segments such as :key(*); they are not API parameters.
        if (part === 'params') input = Object.fromEntries(Object.entries(input).filter(([k]) => !/^\d+$/.test(k)));
        const { value, error } = spec[part].validate(input, opts);
        if (error) {
          throw badRequest('Validation failed', error.details.map((d) => ({ path: d.path.join('.'), message: d.message })));
        }
        if (part === 'query') Object.defineProperty(req, 'query', { value, writable: true, configurable: true });
        else req[part] = value;
      }
      next();
    } catch (e) { next(e); }
  };
}

const wrap = (fn) => (req, res, next) => {
  try {
    const r = fn(req, res, next);
    if (r && typeof r.catch === 'function') r.catch(next);
  } catch (e) { next(e); }
};

function createRouter(base, tag) {
  const router = express.Router();
  const def = (method) => (path, spec, ...handlers) => {
    const fullPath = base + path;
    const entry = { method, path: fullPath, tag: spec.tag || tag, ...spec };
    registry.push(entry);
    const key = routeKey(method, fullPath);
    const chain = [(req, res, next) => { hits.add(key); next(); }];
    if (spec.apiKey) chain.push(require('./apikeys').apiKeyAuth(spec.apiKey)); // eslint-disable-line global-require
    else if (spec.roles) chain.push(authenticate, requireRoles(...spec.roles));
    else if (spec.auth) chain.push(authenticate);
    else if (spec.optionalAuth) chain.push(optionalAuth);
    chain.push(validator(spec));
    router[method](fullPath || '/', ...chain, ...handlers.map(wrap));
  };
  return {
    router,
    get: def('get'), post: def('post'), put: def('put'), patch: def('patch'), delete: def('delete'),
  };
}

module.exports = { createRouter, registry, hits, routeKey };
