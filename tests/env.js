'use strict';
// Runs before every test file, before any app module is loaded.
const os = require('os');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.OTP_MAX_PER_HOUR = process.env.OTP_MAX_PER_HOUR || '1000';
// The endpoint-coverage folder is created per run in globalSetup.js; nothing is recorded when it is empty (Stryker).
if (process.env.ICT10_HITS_DIR === undefined) process.env.ICT10_HITS_DIR = path.join(os.tmpdir(), `ict10-route-hits-${process.pid}`);
// Tests use the in-memory store unless TEST_MONGO_URI points at a real (throwaway) MongoDB.
process.env.MONGO_URI = process.env.TEST_MONGO_URI || '';
process.env.MONGO_DB = process.env.TEST_MONGO_DB || 'iclt10_test';
