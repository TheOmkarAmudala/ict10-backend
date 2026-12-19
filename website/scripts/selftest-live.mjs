// Runs the full API self-test from Node against a live server and prints the result.
// Usage: npm run test:live -- https://ict10-backend.onrender.com
import { runScenario } from '../src/suite/scenario.js';
import { summarise } from '../src/suite/runner.js';
import { listOperations } from '../src/lib/spec.js';

const base = (process.argv[2] || process.env.ICT10_API || 'https://ict10-backend.onrender.com').replace(/\/+$/, '');
console.log(`Running the ICT10 API self-test against ${base} …`);
const started = Date.now();
const r = await runScenario({ base, onEvent: (e) => { if (e.kind === 'section') console.log(`• ${e.name}`); if (e.kind === 'note') console.log(`  ${e.text}`); } });
const spec = await (await fetch(`${base}/api/openapi.json`)).json();
const s = summarise(r.steps, listOperations(spec));
for (const f of r.steps.filter((x) => !x.ok)) console.log(`FAIL ${f.key} ${f.label}: expected ${f.expect}, got ${f.status} ${f.error} ${f.details}`);
console.log(`\n${s.totals.pass}/${s.totals.apis} APIs passed, ${s.totals.fail} failed, ${s.totals.untested} not reached; ${s.totals.checksPassed}/${s.totals.checks} checks in ${Math.round((Date.now() - started) / 1000)}s (run ${r.ctx.run}).`);
process.exit(s.totals.fail || s.totals.untested ? 1 : 0);
