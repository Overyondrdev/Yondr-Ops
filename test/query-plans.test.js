// The hot reads use an index (platform sweep, 2 Jan 2027: "since <time>" on worker_error_stats read ~48,000 rows per
// run; the deploy watch scanned every past deploy; the schema check ran one PRAGMA per added column).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fakeD1 } from './helpers.js';
import { applySchema } from '../src/schema.js';

const plan = (sqlite, sql) => sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(' | ');

test('error stats since a time and the deploy watch read through an index', async () => {
  const sqlite = new DatabaseSync(':memory:');
  await applySchema(fakeD1(sqlite));
  assert.match(plan(sqlite, "SELECT worker, bucket, requests, errors, server_errors FROM worker_error_stats WHERE bucket >= '2027-01-01'"), /worker_error_stats_bucket/);
  assert.match(plan(sqlite, "SELECT * FROM deploy_watch WHERE status = 'watching' ORDER BY deployed_at"), /deploy_watch_status/);
});

test('the schema check asks each table for its columns once', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const db = fakeD1(sqlite);
  await applySchema(db);
  const seen = [];
  const counting = { ...db, batch: db.batch.bind(db), prepare: (sql) => { if (/^PRAGMA table_info/.test(sql)) seen.push(sql); return db.prepare(sql); } };
  await applySchema(counting);
  assert.equal(seen.length, new Set(seen).size, seen.join('\n'));
});
