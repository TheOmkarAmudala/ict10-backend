'use strict';

class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const badRequest = (msg, details) => new ApiError(400, 'BAD_REQUEST', msg, details);
const unauthorized = (msg = 'Authentication required') => new ApiError(401, 'UNAUTHORIZED', msg);
const forbidden = (msg = 'You do not have permission for this action') => new ApiError(403, 'FORBIDDEN', msg);
const notFound = (what = 'Resource') => new ApiError(404, 'NOT_FOUND', `${what} not found`);
const conflict = (msg, details) => new ApiError(409, 'CONFLICT', msg, details);
const unprocessable = (msg, details) => new ApiError(422, 'UNPROCESSABLE', msg, details);
const tooMany = (msg) => new ApiError(429, 'TOO_MANY_REQUESTS', msg);

function errorHandler(err, req, res, _next) { // eslint-disable-line no-unused-vars
  if (err instanceof ApiError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err && err.code === 11000) {
    return res.status(409).json({ error: { code: 'DUPLICATE', message: 'A record with these unique values already exists' } });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Request body is not valid JSON' } });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' } });
  }
  if (process.env.NODE_ENV !== 'test') console.error(err); // eslint-disable-line no-console
  return res.status(500).json({ error: { code: 'INTERNAL', message: 'Unexpected server error' } });
}

module.exports = { ApiError, badRequest, unauthorized, forbidden, notFound, conflict, unprocessable, tooMany, errorHandler };
