'use strict';
/** Writes docs/openapi.json from the route registry (the same document served at /api/openapi.json). */
const fs = require('fs');
const path = require('path');
const { createApp } = require('../src/app');
const { buildOpenApi } = require('../src/docs/openapi');

createApp();
const spec = buildOpenApi();
const out = path.join(__dirname, '..', 'docs', 'openapi.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify(spec, null, 2)}\n`);
const ops = Object.values(spec.paths).reduce((n, p) => n + Object.keys(p).length, 0);
console.log(`Wrote ${out}: ${Object.keys(spec.paths).length} paths, ${ops} operations`); // eslint-disable-line no-console
