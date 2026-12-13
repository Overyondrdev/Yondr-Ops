// The dashboard's tour (handbook 13 "Tours"): GET/POST /api/tour by login, CSRF on POST, the version only goes up,
// bad input refused; staff (status page only) can't use it; the kit's tour files are served. Fictional people only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/index.js';
import { ADMIN, callWorker, makeEnv, OWNER, STAFF } from './helpers.js';

test('tour progress: by login, only goes up, done sets completed_at; CSRF; bad input; staff refused', async () => {
  const env = makeEnv();
  let r = await callWorker(env, worker, '/api/tour?tour=ops');
  assert.deepEqual(r.data, { tour: 'ops', seen_version: null, completed_at: null });
  assert.equal((await callWorker(env, worker, '/api/tour', { method: 'POST', body: { tour: 'ops', seen_version: 2 } })).status, 200);
  assert.equal((await callWorker(env, worker, '/api/tour', { method: 'POST', body: { tour: 'ops', seen_version: 1, done: true } })).status, 200);
  r = await callWorker(env, worker, '/api/tour?tour=ops');
  assert.equal(r.data.seen_version, 2);
  assert.ok(r.data.completed_at);
  assert.equal((await callWorker(env, worker, '/api/tour?tour=ops', { as: OWNER })).data.seen_version, null);
  assert.equal((await callWorker(env, worker, '/api/tour', { method: 'POST', csrf: false, body: { tour: 'ops', seen_version: 1 } })).status, 403);
  assert.equal((await callWorker(env, worker, '/api/tour', { method: 'POST', body: { tour: 'ops', seen_version: 'x' } })).status, 400);
  assert.notEqual((await callWorker(env, worker, '/api/tour?tour=ops', { as: STAFF })).status, 200);
  for (const f of ['/yondr-tour.js', '/yondr-tour.css']) assert.equal((await callWorker(env, worker, f)).status, 200, f);
});
