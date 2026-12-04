// Brief hiccups on the request path must not become errors (Asset Library incident, 4 Dec 2026: D1 answered "internal
// error" for a moment during the schema check and /api/me returned 500). Crons and token routes still await the
// strict check, now with retries.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { applySchema, applyWithRetry, ensureSchemaSoft, resetSchemaCache } from '../src/schema.js';
import { retryRead } from '../src/resilience.js';
import { ADMIN, STAFF, callWorker, fakeD1, makeEnv } from './helpers.js';

const noWait = { wait: async () => {} };
const quiet = async (fn) => { const o = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = o; } };

/** A D1 whose batch() fails the next `batch` times and whose first() fails the next `first` times. */
function flaky(db, { batch = 0, first = 0 } = {}) {
  const left = { batch, first };
  const stmt = (st) => ({
    bind: (...a) => stmt(st.bind(...a)),
    first: async (...a) => { if (left.first > 0) { left.first--; throw new Error('D1_ERROR: internal error'); } return st.first(...a); },
    all: (...a) => st.all(...a), run: (...a) => st.run(...a),
  });
  return { sqlite: db.sqlite, prepare: (sql) => stmt(db.prepare(sql)),
    batch: async (s) => { if (left.batch > 0) { left.batch--; throw new Error('D1_ERROR: internal error'); } return db.batch(s); } };
}

let env;
beforeEach(() => { resetSchemaCache(); env = makeEnv(); });

test('schema check retries a passing D1 hiccup, and gives up after three tries', async () => {
  const db = flaky(fakeD1(), { batch: 2 });
  await applyWithRetry(db, noWait);
  assert.ok(db.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'settings'").get());
  await assert.rejects(applyWithRetry(flaky(fakeD1(), { batch: 5 }), noWait), /internal error/);
});

test('retryRead retries a throw, then gives up with the error', async () => {
  let n = 0;
  assert.equal(await retryRead(async () => { if (++n < 3) throw new Error('blip'); return 'ok'; }, noWait), 'ok');
  await assert.rejects(retryRead(async () => { throw new Error('down'); }, noWait), /down/);
});

test('a failing schema check does not fail a dashboard request', async () => {
  await applySchema(env.DB);
  env.DB = flaky(env.DB, { batch: 99 });
  const r = await quiet(() => callWorker(env, worker, '/api/me', { as: STAFF }));
  assert.equal(r.status, 200);
  assert.equal(r.data.email, STAFF);
  await quiet(() => ensureSchemaSoft(flaky(fakeD1(), { batch: 99 })));
});

test('the role lookup survives a brief failure of the feedback database', async () => {
  env.FEEDBACK_DB = flaky(env.FEEDBACK_DB, { first: 2 });
  const r = await callWorker(env, worker, '/api/me', { as: ADMIN });
  assert.equal(r.status, 200);
  assert.equal(r.data.role, 'admin');
});

test('an error that persists after the retries is a calm JSON message', async () => {
  const boom = { ...env, FEEDBACK_DB: { prepare: () => { throw new Error('down'); } } };
  const api = await quiet(() => callWorker(boom, worker, '/api/me', { as: ADMIN }));
  assert.equal(api.status, 500);
  assert.equal(api.data.error, 'Something went wrong. Please try again.');
});
