// Offsite copy (src/offsite.js): S3 SigV4 signing, AES-256-GCM round trip (also through scripts/decrypt-offsite.mjs),
// the weekly schedule, retention (8 weekly + 12 monthly, only offsite/ copies), the not-set-up path and the failure alert.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDaily } from '../src/daily.js';
import { decryptBackup, encryptBackup, isOffsiteDay, offsiteLine, offsiteStatus, planOffsiteRetention, runOffsite, signV4, sha256Hex, deleteObject, offsiteConfig } from '../src/offsite.js';
import { overview } from '../src/overview.js';
import { resetSchemaCache } from '../src/schema.js';
import { makeEnv, OWNER } from './helpers.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('base64'); // test key, not a real one
const OTHER_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => 255 - i)).toString('base64');
const OFFSITE = { OFFSITE_R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com', OFFSITE_R2_BUCKET: 'yondr-backups-offsite',
  OFFSITE_R2_ACCESS_KEY_ID: 'test-access-key-id', OFFSITE_R2_SECRET_ACCESS_KEY: 'test-secret-access-key', OFFSITE_BACKUP_KEY: KEY };

// AWS's published Signature Version 4 examples for S3 (docs: "Examples of signature calculations").
const AWS = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', amzDate: '20130524T000000Z' }; // secret-scan: allow
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const sig = (h) => /Signature=([0-9a-f]{64})$/.exec(h.authorization)[1];

test('SigV4: AWS example GET object (with Range header)', async () => {
  const h = await signV4({ ...AWS, method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' }, payloadHash: EMPTY });
  assert.equal(sig(h), 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  assert.match(h.authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,/);
});

test('SigV4: AWS example PUT object (encoded path, extra headers)', async () => {
  const body = new TextEncoder().encode('Welcome to Amazon S3.');
  const payloadHash = await sha256Hex(body);
  assert.equal(payloadHash, '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072');
  const h = await signV4({ ...AWS, method: 'PUT', url: 'https://examplebucket.s3.amazonaws.com/test$file.text', payloadHash,
    headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' } });
  assert.equal(sig(h), '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
});

test('SigV4: AWS example list objects (sorted, encoded query)', async () => {
  const h = await signV4({ ...AWS, method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J', payloadHash: EMPTY });
  assert.equal(sig(h), '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
});

test('encryption: AES-256-GCM round trip; wrong key and tampering are refused; random IV', async () => {
  const plain = new TextEncoder().encode("INSERT INTO clients VALUES ('Fictional Client', '1 Example Street');");
  const a = await encryptBackup(plain, KEY);
  const b = await encryptBackup(plain, KEY);
  assert.notDeepEqual(a, b); // fresh IV each time
  assert.equal(new TextDecoder().decode(a.slice(0, 4)), 'YOB1');
  assert.ok(!Buffer.from(a).includes(Buffer.from('Fictional Client'))); // nothing readable leaves
  assert.deepEqual(await decryptBackup(a, KEY), plain);
  await assert.rejects(decryptBackup(a, OTHER_KEY), /different OFFSITE_BACKUP_KEY/);
  const bad = a.slice(); bad[bad.length - 1] ^= 1;
  await assert.rejects(decryptBackup(bad, KEY));
  await assert.rejects(encryptBackup(plain, Buffer.from('short').toString('base64')), /32 bytes/);
});

test('scripts/decrypt-offsite.mjs decrypts what the Worker encrypted (node:crypto)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'offsite-'));
  const plain = Buffer.from('-- Backup by yondr-ops\nCREATE TABLE t (a);\n');
  writeFileSync(join(dir, 'x.sql.gz.enc'), await encryptBackup(plain, KEY));
  const ok = spawnSync(process.execPath, [join(ROOT, 'scripts/decrypt-offsite.mjs'), join(dir, 'x.sql.gz.enc')], { env: { ...process.env, OFFSITE_BACKUP_KEY: KEY } });
  assert.equal(ok.status, 0, String(ok.stderr));
  assert.deepEqual(readFileSync(join(dir, 'x.sql.gz')), plain);
  writeFileSync(join(dir, 'k.txt'), OTHER_KEY);
  const wrong = spawnSync(process.execPath, [join(ROOT, 'scripts/decrypt-offsite.mjs'), '--key-file', join(dir, 'k.txt'), join(dir, 'x.sql.gz.enc'), join(dir, 'y.sql.gz')]);
  assert.equal(wrong.status, 1);
  assert.match(String(wrong.stderr), /different key/);
});

test('weekly schedule: Sundays (UTC) only; the daily run calls it on Sundays', async () => {
  assert.equal(isOffsiteDay(Date.parse('2026-12-06T03:17:00Z')), true); // Sunday
  assert.equal(isOffsiteDay(Date.parse('2026-12-07T03:17:00Z')), false);
  for (const [day, expect] of [['2026-12-06', 1], ['2026-12-05', 0]]) {
    resetSchemaCache();
    let calls = 0;
    const out = await runDaily(makeEnv(), { nowMs: Date.parse(`${day}T03:17:00Z`), backups: async () => ({ ok: 0 }), offsite: async () => { calls++; return { ok: 6 }; } });
    assert.equal(calls, expect, day);
    if (expect) assert.deepEqual(out.offsite, { ok: 6 });
  }
});

test('retention: 8 newest weekly + first of each of the 12 newest months, per database; nothing else touched', () => {
  const days = [];
  for (let t = Date.parse('2025-06-01T00:00:00Z'); t <= Date.parse('2026-12-06T00:00:00Z'); t += 7 * 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  const keys = days.map((d) => `offsite/yondr-feedback/${d}.sql.gz.enc`).concat(['offsite/notes.txt', 'backups/yondr-feedback/2025-01-01.sql.gz', 'offsite/yondr-feedback/2025-01-01.sql.gz']);
  const del = new Set(planOffsiteRetention(keys));
  const kept = keys.filter((k) => !del.has(k) && k.endsWith('.enc'));
  for (const d of days.slice(-8)) assert.ok(kept.includes(`offsite/yondr-feedback/${d}.sql.gz.enc`), d);
  const months = new Set(kept.map((k) => k.split('/')[2].slice(0, 7)));
  assert.equal(months.size, 12); // Jan..Dec 2026; the 2025 months are gone
  assert.ok(!months.has('2025-12'));
  for (const k of del) assert.match(k, /^offsite\/yondr-feedback\/\d{4}-\d{2}-\d{2}\.sql\.gz\.enc$/);
  assert.ok(!del.has('offsite/notes.txt') && !del.has('backups/yondr-feedback/2025-01-01.sql.gz'));
  assert.equal(kept.length, 8 + 10); // the first copies of November and December are also among the 8 newest
});

test('deleteObject refuses anything that is not an offsite copy', async () => {
  const cfg = offsiteConfig(OFFSITE);
  let called = false;
  const f = async () => { called = true; return new Response(''); };
  for (const key of ['backups/yondr-feedback/2026-12-01.sql.gz', 'offsite/x', '../offsite/a/2026-01-01.sql.gz.enc', '']) await assert.rejects(deleteObject(cfg, key, f), /Refusing/);
  assert.equal(called, false);
});

test('not set up: does nothing, says so (Overview warning, not an error)', async () => {
  resetSchemaCache();
  const env = makeEnv();
  let fetched = false;
  const r = await runOffsite(env, { nowMs: Date.parse('2026-12-06T03:17:00Z'), fetchFn: async () => { fetched = true; } });
  assert.equal(r.skipped, 'Offsite copy not set up');
  assert.equal(fetched, false);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM runs WHERE kind = 'offsite'").first()).n, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM alerts').first()).n, 0);
  const s = await offsiteStatus(env);
  assert.equal(offsiteLine(s), 'Offsite copy not set up');
  const o = await overview(env);
  assert.equal(o.backups.offsite.line, 'Offsite copy not set up');
  assert.ok(o.setup.other.some((x) => /Offsite backup copy not set up/.test(x)));
});

/** A tiny S3 stand-in: checks every request is signed, stores objects by key. */
function fakeS3({ fail = false } = {}) {
  const objects = new Map();
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method, path: u.pathname });
    assert.match(init.headers.authorization, /^AWS4-HMAC-SHA256 Credential=test-access-key-id\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/);
    assert.equal(init.headers['x-amz-content-sha256'], await sha256Hex(init.body || new Uint8Array(0)));
    if (fail) return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
    const key = decodeURIComponent(u.pathname.replace(/^\/yondr-backups-offsite\/?/, ''));
    if (init.method === 'PUT') { objects.set(key, new Uint8Array(init.body)); return new Response(''); }
    if (init.method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
    if (u.searchParams.get('list-type') === '2') {
      const prefix = u.searchParams.get('prefix') || '';
      const items = [...objects.keys()].filter((k) => k.startsWith(prefix)).map((k) => `<Contents><Key>${k}</Key><Size>${objects.get(k).length}</Size></Contents>`).join('');
      return new Response(`<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${items}</ListBucketResult>`);
    }
    return objects.has(key) ? new Response(objects.get(key)) : new Response('', { status: 404 });
  };
  return { fn, objects, calls };
}

async function seedBackups(env, day) {
  for (const db of ['yondr-feedback', 'yondr-christmas-cards']) {
    const key = `backups/${db}/${day}.sql.gz`;
    await env.BACKUPS.put(key, new TextEncoder().encode(`backup of ${db} with Fictional Client`));
    await env.DB.prepare("INSERT INTO backups (db, day, object_key, status, bytes, pii, created_at) VALUES (?, ?, ?, 'ok', 10, ?, ?)").bind(db, day, key, db.includes('christmas') ? 1 : 0, `${day}T03:17:00Z`).run();
  }
  await env.DB.prepare("INSERT INTO backups (db, day, status, error, created_at) VALUES ('yondr-feedback', ?, 'failed', 'x', ?)").bind(day, `${day}T03:18:00Z`).run();
}

test('weekly run: latest good backups encrypted to the offsite bucket, logged, old copies pruned, status line', async () => {
  resetSchemaCache();
  const env = makeEnv(OFFSITE);
  await env.DB.prepare('SELECT 1').first();
  const { applySchema } = await import('../src/schema.js');
  await applySchema(env.DB);
  await seedBackups(env, '2026-12-06');
  const s3 = fakeS3();
  // Earlier copies: 9 weekly in Nov/Oct, so retention has something to do; plus an object it must never touch.
  for (const d of ['2026-10-04', '2026-10-11', '2026-10-18', '2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29']) s3.objects.set(`offsite/yondr-feedback/${d}.sql.gz.enc`, new Uint8Array(1));
  s3.objects.set('offsite/README.txt', new Uint8Array(1));
  const r = await runOffsite(env, { nowMs: Date.parse('2026-12-06T03:20:00Z'), fetchFn: s3.fn });
  assert.equal(r.ok, 2);
  assert.equal(r.failed, 0);
  const sealed = s3.objects.get('offsite/yondr-christmas-cards/2026-12-06.sql.gz.enc');
  assert.ok(sealed);
  assert.ok(!Buffer.from(sealed).includes(Buffer.from('Fictional Client'))); // personal data never leaves unencrypted
  assert.equal(new TextDecoder().decode(await decryptBackup(sealed, KEY)), 'backup of yondr-christmas-cards with Fictional Client');
  // 10 feedback copies now: 8 newest kept + first of October (monthly) = 9 kept, 1 deleted (2026-10-11).
  assert.equal(r.deleted, 1);
  assert.ok(!s3.objects.has('offsite/yondr-feedback/2026-10-11.sql.gz.enc'));
  assert.ok(s3.objects.has('offsite/yondr-feedback/2026-10-04.sql.gz.enc'));
  assert.ok(s3.objects.has('offsite/README.txt'));
  const rows = (await env.DB.prepare('SELECT * FROM offsite_copies ORDER BY db').all()).results;
  assert.deepEqual(rows.map((x) => [x.db, x.status, x.backup_day, x.via]), [['yondr-christmas-cards', 'ok', '2026-12-06', 'weekly'], ['yondr-feedback', 'ok', '2026-12-06', 'weekly']]);
  const st = await offsiteStatus(env);
  assert.equal(offsiteLine(st), 'Offsite copy: 2026-12-06, 2 files, OK');
  assert.equal(st.key_fingerprint.length, 16);
  assert.ok(!JSON.stringify(st).includes(KEY) && !JSON.stringify(st).includes('test-secret-access-key'));
  assert.equal(env.EMAIL.sent.length, 0);
});

test('failure: owners always get offsite_backup_failed; the weekly digest reports it', async () => {
  resetSchemaCache();
  const env = makeEnv(OFFSITE);
  const { applySchema } = await import('../src/schema.js');
  await applySchema(env.DB);
  await seedBackups(env, '2026-12-06');
  const s3 = fakeS3({ fail: true });
  const r = await runOffsite(env, { nowMs: Date.parse('2026-12-06T03:20:00Z'), fetchFn: s3.fn });
  assert.equal(r.failed, 2);
  assert.ok(!s3.calls.some((c) => c.method === 'DELETE')); // no retention after a failed copy
  const mail = env.EMAIL.sent.find((m) => /Offsite backup copy failed/.test(m.subject));
  assert.ok(mail, 'owner alerted');
  assert.equal(mail.to, OWNER);
  assert.match(mail.text, /403 \(AccessDenied\)/);
  assert.equal(offsiteLine(await offsiteStatus(env)), 'Offsite copy: 2026-12-06, 0 files, 2 FAILED');
  const { weeklyBackupDigest } = await import('../src/digest.js');
  const { getSettings } = await import('../src/settings.js');
  await env.DB.prepare("INSERT INTO subscribers (email, active, min_severity, timezone, created_by, created_at, updated_at) VALUES (?, 1, 'all', 'UTC', 'x', 'x', 'x')").bind(OWNER).run();
  const sub = await env.DB.prepare('SELECT id FROM subscribers WHERE email = ?').bind(OWNER).first();
  await env.DB.prepare("INSERT INTO subscriptions (subscriber_id, event_type, channel, webhook, created_at) VALUES (?, 'backup_ok_weekly_digest', 'email', '', 'x')").bind(sub.id).run();
  await env.DB.prepare("UPDATE backups SET status = 'ok' WHERE status = 'failed'").run(); // only the offsite copy failed
  await weeklyBackupDigest(env, await getSettings(env.DB), Date.parse('2026-12-07T03:20:00Z'));
  const digest = env.EMAIL.sent.find((m) => /Weekly backups/.test(m.subject));
  assert.ok(digest);
  assert.match(digest.subject, /offsite copy failed/);
  assert.match(digest.text, /Offsite copy: 2026-12-06, 0 files, 2 FAILED/);
});
