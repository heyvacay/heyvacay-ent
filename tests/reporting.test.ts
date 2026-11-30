/**
 * Accuracy harness for "Ask for any report" (src/lib/reporting.ts).
 * Every case's expected number is computed independently from AppState in
 * tests/reporting.cases.ts.  Run:  npm run test:reporting
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerQuestion } from '../src/lib/reporting';
import { CASES, EXT, TODAY } from './reporting.cases';
import { SEED } from '../src/lib/seed';

for (const c of CASES) {
  test(`[${c.data}] ${c.q}`, () => {
    const state = c.data === 'SEED' ? SEED : EXT;
    const a = answerQuestion(c.q, state, TODAY);
    const err = c.check(a, state);
    assert.equal(err, null, `${err}\n  summary: ${a.summary}`);
  });
}
