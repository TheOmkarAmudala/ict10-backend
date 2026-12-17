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

/** Every error has the same shape: { error: { code, message, details?, requestId } }. */
function errorHandler(err, req, res, _next) { // eslint-disable-line no-unused-vars
  const send = (status, body) => res.status(status).json({ error: { ...body, requestId: req.id } });
  if (err instanceof ApiError) return send(err.status, { code: err.code, message: err.message, details: err.details });
  if (err && err.code === 11000) return send(409, { code: 'DUPLICATE', message: 'A record with these unique values already exists' });
  if (err && err.type === 'entity.parse.failed') return send(400, { code: 'BAD_JSON', message: 'Request body is not valid JSON' });
  if (err && err.type === 'entity.too.large') return send(413, { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' });
  require('./logger').logger.error('Unhandled error', { requestId: req.id, method: req.method, path: req.originalUrl.split('?')[0], err }); // eslint-disable-line global-require
  return send(500, { code: 'INTERNAL', message: 'Unexpected server error' });
}

module.exports = { ApiError, badRequest, unauthorized, forbidden, notFound, conflict, unprocessable, tooMany, errorHandler };
