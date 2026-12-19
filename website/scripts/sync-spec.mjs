// Copies the backend's exported OpenAPI spec (../docs/openapi.json) into the app,
// so the tester works even before the live server has woken up.
import { copyFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const from = resolve(here, '../../docs/openapi.json');
const to = resolve(here, '../src/spec/openapi.json');
if (!existsSync(from)) {
  console.error(`No spec at ${from}. Run "npm run docs:export" in the backend first.`);
  process.exit(1);
}
copyFileSync(from, to);
console.log(`Copied ${from} -> ${to}`);
