'use strict';
/**
 * Fails the run if any documented route was never called by a test, so every endpoint
 * in the Swagger document is exercised. Skipped when only some test files were run.
 */
const fs = require('fs');
const path = require('path');

module.exports = async (globalConfig) => {
  if (process.env.ICT10_SKIP_ENDPOINT_CHECK) return;
  const dir = process.env.ICT10_HITS_DIR;
  if (!dir) return;
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
  if (!files.length) return;
  const all = new Set(); const hit = new Set();
  for (const f of files) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    d.routes.forEach((r) => all.add(r));
    d.hits.forEach((h) => hit.add(h));
  }
  const missing = [...all].filter((r) => !hit.has(r)).sort();
  const partialRun = (globalConfig.testPathPatterns && globalConfig.testPathPatterns.patterns && globalConfig.testPathPatterns.patterns.length) || globalConfig.testNamePattern;
  // eslint-disable-next-line no-console
  console.log(`\nEndpoint coverage: ${all.size - missing.length} of ${all.size} documented endpoints were called by the tests.`);
  fs.rmSync(dir, { recursive: true, force: true });
  if (missing.length && !partialRun) {
    throw new Error(`These endpoints were not exercised by any test:\n  ${missing.join('\n  ')}`);
  }
};
