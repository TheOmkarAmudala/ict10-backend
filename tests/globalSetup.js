'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Each run gets its own folder for the endpoint-coverage check, so parallel runs (CI jobs, Stryker workers) never clash.
 * Under Stryker the check is switched off: each mutant runs only some tests, and the check is about the whole suite.
 */
module.exports = async () => {
  if (process.env.STRYKER_MUTATOR_WORKER) { process.env.ICT10_HITS_DIR = ''; process.env.ICT10_SKIP_ENDPOINT_CHECK = '1'; return; }
  if (!process.env.ICT10_HITS_DIR) process.env.ICT10_HITS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ict10-route-hits-'));
  else { fs.rmSync(process.env.ICT10_HITS_DIR, { recursive: true, force: true }); fs.mkdirSync(process.env.ICT10_HITS_DIR, { recursive: true }); }
};
