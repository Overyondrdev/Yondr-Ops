// Offsite copy of the backups (README "Offsite copy"). The nightly backups live in R2 in the SAME Cloudflare account as
// the live databases; if that account were lost or locked, both would go together. So once a week (Sundays, on the
// backup cron: src/daily.js) the latest good backup of every database is copied to an R2 bucket in the owner's SECOND
// Cloudflare account, over R2's S3-compatible API with an access key scoped to that one bucket.
//
// - Every file is encrypted first (AES-256-GCM, WebCrypto) with OFFSITE_BACKUP_KEY (32 random bytes, base64). Nothing
//   leaves unencrypted, Christmas-card addresses included. The owner keeps a copy of that key OUTSIDE Cloudflare: a key
//   stored only in the lost account would make the offsite copy useless. Decrypt: scripts/decrypt-offsite.mjs.
// - File format: "YOB1" (4 bytes) | key fingerprint (first 8 bytes of SHA-256 of the key) | IV (12 bytes) |
//   ciphertext with the 16-byte GCM tag. Object key: offsite/<db>/<YYYY-MM-DD of the backup>.sql.gz.enc
// - Retention offsite: the 8 newest weekly copies + the first copy of each of the 12 newest months, per database.
//   Only objects under offsite/ that match OFFSITE_KEY_RE are ever deleted (deleteObject refuses anything else).
// - Not set up (a secret or variable missing): it does nothing and says "Offsite copy not set up" (Overview warning).
// S3 Signature Version 4 is implemented here (no dependencies).
import { dispatch } from './alerts.js';
import { ensureSchema } from './schema.js';
import { getSettings } from './settings.js';

export const OFFSITE_PREFIX = 'offsite/';
export const OFFSITE_KEY_RE = /^offsite\/([a-z0-9-]+)\/(\d{4}-\d{2}-\d{2})\.sql\.gz\.enc$/;
export const OFFSITE_WEEKLY = 8;
export const OFFSITE_MONTHLY = 12;
export const OFFSITE_WEEKDAY = 0; // Sunday (UTC), so Monday's weekly backup digest reports it
const MAGIC = new Uint8Array([0x59, 0x4f, 0x42, 0x31]); // "YOB1"
const enc = new TextEncoder();
const NEEDED = ['OFFSITE_R2_ENDPOINT', 'OFFSITE_R2_BUCKET', 'OFFSITE_R2_ACCESS_KEY_ID', 'OFFSITE_R2_SECRET_ACCESS_KEY', 'OFFSITE_BACKUP_KEY'];

/** The weekly day (UTC). Pure. */
export const isOffsiteDay = (nowMs) => new Date(nowMs).getUTCDay() === OFFSITE_WEEKDAY;

function trimSlashes(s) { let e = s.length; while (e > 0 && s[e - 1] === '/') e--; return s.slice(0, e); }

/** Which settings are missing (names only). Pure. */
export function offsiteConfig(env) {
  const missing = NEEDED.filter((n) => !env[n]);
  if (missing.length) return { ready: false, missing };
  return {
    ready: true, missing: [],
    endpoint: trimSlashes(String(env.OFFSITE_R2_ENDPOINT)), bucket: String(env.OFFSITE_R2_BUCKET),
    accessKeyId: String(env.OFFSITE_R2_ACCESS_KEY_ID), secretAccessKey: String(env.OFFSITE_R2_SECRET_ACCESS_KEY), region: 'auto',
  };
}

// ------------------------------------------------------------------------------------------------ bytes
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
export async function sha256Hex(data) { return hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data)); }
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
function fromBase64(s) { return Uint8Array.from(atob(String(s).trim()), (c) => c.charCodeAt(0)); }

// ------------------------------------------------------------------------------------------------ encryption
/** The 32-byte key from base64; throws a plain message if it isn't one. */
export function parseKey(b64) {
  let raw;
  try { raw = fromBase64(b64); } catch { throw new Error('OFFSITE_BACKUP_KEY is not base64.'); }
  if (raw.length !== 32) throw new Error(`OFFSITE_BACKUP_KEY must be 32 bytes (base64 of 32 random bytes); it is ${raw.length}.`);
  return raw;
}
/** First 8 bytes of SHA-256(key), hex: shows which key encrypted a file, reveals nothing about the key. */
export async function keyFingerprint(raw) { return (await sha256Hex(raw)).slice(0, 16); }

export async function encryptBackup(bytes, keyB64) {
  const raw = parseKey(keyB64);
  const fp = new Uint8Array(await crypto.subtle.digest('SHA-256', raw)).slice(0, 8);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, bytes));
  const out = new Uint8Array(4 + 8 + 12 + ct.length);
  out.set(MAGIC, 0); out.set(fp, 4); out.set(iv, 12); out.set(ct, 24);
  return out;
}

/** The reverse (used by tests; scripts/decrypt-offsite.mjs does the same with node:crypto). */
export async function decryptBackup(data, keyB64) {
  const raw = parseKey(keyB64);
  const d = new Uint8Array(data);
  if (d.length < 40 || !MAGIC.every((b, i) => d[i] === b)) throw new Error('Not an offsite backup file (YOB1).');
  const fp = new Uint8Array(await crypto.subtle.digest('SHA-256', raw)).slice(0, 8);
  if (!fp.every((b, i) => d[4 + i] === b)) throw new Error('This file was encrypted with a different OFFSITE_BACKUP_KEY.');
  const k = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: d.slice(12, 24) }, k, d.slice(24)));
}

// ------------------------------------------------------------------------------------------------ S3 SigV4
const rfc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encodePath = (p) => p.split('/').map(rfc3986).join('/');

/**
 * Sign an S3 request (AWS Signature Version 4, header form). Pure apart from WebCrypto.
 * headers: lower-case names → values (all are signed, plus host). Returns the headers to send, incl. authorization.
 */
export async function signV4({ method, url, headers = {}, payloadHash, accessKeyId, secretAccessKey, region, service = 's3', amzDate }) {
  const u = new URL(url);
  const date = amzDate || new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = date.slice(0, 8);
  const all = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')])),
    host: u.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': date };
  const names = Object.keys(all).sort();
  const query = [...u.searchParams.entries()].map(([k, v]) => [rfc3986(k), rfc3986(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
  const path = encodePath(decodeURIComponent(u.pathname));
  const canonical = [method, path, query, names.map((n) => `${n}:${all[n]}\n`).join(''), names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', date, scope, await sha256Hex(canonical)].join('\n');
  let k = await hmac('AWS4' + secretAccessKey, day);
  k = await hmac(k, region); k = await hmac(k, service); k = await hmac(k, 'aws4_request');
  const signature = hex(await hmac(k, toSign));
  return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

async function s3(cfg, method, key, { query = '', body, headers = {} } = {}, fetchFn = fetch) {
  const url = `${cfg.endpoint}/${encodePath(cfg.bucket)}${key ? '/' + encodePath(key) : ''}${query ? '?' + query : ''}`;
  const payloadHash = await sha256Hex(body || new Uint8Array(0));
  const signed = await signV4({ method, url, headers, payloadHash, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region });
  delete signed.host;
  const res = await fetchFn(url, { method, headers: signed, body });
  if (!res.ok && !(method === 'DELETE' && res.status === 404)) {
    const text = (await res.text().catch(() => '')).slice(0, 300);
    const code = (/<Code>([^<]+)<\/Code>/.exec(text) || [])[1];
    throw new Error(`Offsite bucket answered ${res.status}${code ? ` (${code})` : ''} to ${method}${key ? ' ' + key : ''}.`);
  }
  return res;
}

export async function putObject(cfg, key, bytes, meta = {}, fetchFn = fetch) {
  const headers = { 'content-type': 'application/octet-stream' };
  for (const [k, v] of Object.entries(meta)) headers[`x-amz-meta-${k}`] = String(v);
  await s3(cfg, 'PUT', key, { body: bytes, headers }, fetchFn);
}
export async function getObject(cfg, key, fetchFn = fetch) {
  return new Uint8Array(await (await s3(cfg, 'GET', key, {}, fetchFn)).arrayBuffer());
}
const xmlUnescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
/** ListObjectsV2 under a prefix, all pages. Returns [{ key, size }]. */
export async function listObjects(cfg, prefix, fetchFn = fetch) {
  const out = [];
  let token = null;
  for (let page = 0; page < 100; page++) {
    const q = new URLSearchParams({ 'list-type': '2', prefix });
    if (token) q.set('continuation-token', token);
    const xml = await (await s3(cfg, 'GET', '', { query: q.toString() }, fetchFn)).text();
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = (/<Key>([\s\S]*?)<\/Key>/.exec(m[1]) || [])[1];
      const size = (/<Size>(\d+)<\/Size>/.exec(m[1]) || [])[1];
      if (key) out.push({ key: xmlUnescape(key), size: Number(size || 0) });
    }
    const next = /<IsTruncated>true<\/IsTruncated>/.test(xml) && (/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml) || [])[1];
    if (!next) break;
    token = xmlUnescape(next);
  }
  return out;
}
/** Deletes ONE offsite copy. Refuses any key outside offsite/<db>/<day>.sql.gz.enc (scripts/check.mjs relies on it). */
export async function deleteObject(cfg, key, fetchFn = fetch) {
  if (!OFFSITE_KEY_RE.test(key)) throw new Error(`Refusing to delete ${key}: not an offsite backup copy.`);
  await s3(cfg, 'DELETE', key, {}, fetchFn);
}

// ------------------------------------------------------------------------------------------------ retention
/**
 * Which offsite copies to delete. Pure. Per database: keep the 8 newest copies (weekly) and the first copy of each of
 * the 12 newest months (monthly); anything not matching OFFSITE_KEY_RE is left alone.
 */
export function planOffsiteRetention(keys, { weekly = OFFSITE_WEEKLY, monthly = OFFSITE_MONTHLY } = {}) {
  const byDb = new Map();
  for (const key of keys) {
    const m = OFFSITE_KEY_RE.exec(key);
    if (!m) continue;
    if (!byDb.has(m[1])) byDb.set(m[1], []);
    byDb.get(m[1]).push({ key, day: m[2] });
  }
  const del = [];
  for (const list of byDb.values()) {
    list.sort((a, b) => (a.day < b.day ? 1 : -1)); // newest first
    const keep = new Set(list.slice(0, weekly).map((x) => x.key));
    const firstOfMonth = new Map();
    for (const x of list) firstOfMonth.set(x.day.slice(0, 7), x.key); // ends with the earliest copy of each month
    [...firstOfMonth.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, monthly).forEach(([, k]) => keep.add(k));
    for (const x of list) if (!keep.has(x.key)) del.push(x.key);
  }
  return del;
}

// ------------------------------------------------------------------------------------------------ the weekly run
/** Latest good, not yet deleted backup of each database (from ops' own log). */
async function latestBackups(db) {
  const { results } = await db.prepare(`SELECT b.* FROM backups b JOIN (SELECT db, MAX(id) AS id FROM backups
    WHERE status = 'ok' AND deleted_at IS NULL AND object_key IS NOT NULL GROUP BY db) m ON m.id = b.id ORDER BY b.db`).all();
  return results;
}

export async function runOffsite(env, { nowMs = Date.now(), fetchFn = fetch, trigger = 'weekly' } = {}) {
  const db = env.DB;
  await ensureSchema(db);
  const cfg = offsiteConfig(env);
  if (!cfg.ready) return { skipped: 'Offsite copy not set up', missing: cfg.missing };
  if (!env.BACKUPS) throw new Error('R2 binding BACKUPS is missing.');
  const settings = await getSettings(db);
  const startedAt = new Date(nowMs).toISOString();
  const run = await db.prepare("INSERT INTO runs (kind, started_at) VALUES ('offsite', ?) RETURNING id").bind(startedAt).first();
  const results = [];
  let latest = [];
  try { latest = await latestBackups(db); } catch (e) { results.push({ db: '(backup log)', ok: false, error: String(e && e.message) }); }
  if (!latest.length && !results.length) results.push({ db: '(all)', ok: false, error: 'There is no good backup to copy yet.' });
  for (const b of latest) {
    const key = `${OFFSITE_PREFIX}${b.db}/${b.day}.sql.gz.enc`;
    try {
      const obj = await env.BACKUPS.get(b.object_key);
      if (!obj) throw new Error(`The backup file ${b.object_key} is missing from R2.`);
      const plain = new Uint8Array(await new Response(obj.body).arrayBuffer());
      const sealed = await encryptBackup(plain, env.OFFSITE_BACKUP_KEY);
      const sha = await sha256Hex(sealed);
      await putObject(cfg, key, sealed, { db: b.db, day: b.day, sha256: sha, format: 'YOB1' }, fetchFn);
      await db.prepare(`INSERT INTO offsite_copies (run_id, db, backup_id, backup_day, object_key, status, bytes, sha256, via, created_at)
        VALUES (?, ?, ?, ?, ?, 'ok', ?, ?, ?, ?)`).bind(run.id, b.db, b.id, b.day, key, sealed.byteLength, sha, trigger, new Date().toISOString()).run();
      results.push({ db: b.db, ok: true, key, bytes: sealed.byteLength });
    } catch (e) {
      console.error('offsite copy failed', b.db, e && e.stack);
      await db.prepare(`INSERT INTO offsite_copies (run_id, db, backup_id, backup_day, object_key, status, error, via, created_at)
        VALUES (?, ?, ?, ?, ?, 'failed', ?, ?, ?)`).bind(run.id, b.db, b.id, b.day, key, String(e && e.message).slice(0, 500), trigger, new Date().toISOString()).run();
      results.push({ db: b.db, ok: false, error: String(e && e.message) });
    }
  }
  // Retention: only offsite copies (offsite/<db>/<day>.sql.gz.enc) in the offsite bucket; never anything else.
  let deleted = [];
  if (results.every((r) => r.ok)) {
    try {
      deleted = planOffsiteRetention((await listObjects(cfg, OFFSITE_PREFIX, fetchFn)).map((o) => o.key));
      const at = new Date().toISOString();
      for (const key of deleted) {
        await deleteObject(cfg, key, fetchFn);
        await db.prepare('UPDATE offsite_copies SET deleted_at = ? WHERE object_key = ? AND deleted_at IS NULL').bind(at, key).run();
      }
    } catch (e) { console.error('offsite retention failed', e && e.stack); results.push({ db: '(retention)', ok: false, error: String(e && e.message) }); }
  }
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    await dispatch(env, {
      type: 'offsite_backup_failed', kind: 'event', severity: 'high',
      title: `Offsite backup copy failed for ${failed.map((f) => f.db).join(', ')}`, site: 'Database backups',
      detail: failed.map((f) => `${f.db}: ${f.error}`).join('\n') + '\nThe nightly backups in this account are not affected. Earlier offsite copies are still in the second account.',
      done: 'Nothing automatic: it retries next Sunday, or an owner can press "Copy offsite now" in the Backups tab.',
      link: 'https://ops.overyondrdev.com/#backups',
    }, { settings, nowMs }).catch((e) => console.error('alert failed', e && e.stack));
  }
  const summary = { ok: results.filter((r) => r.ok).length, failed: failed.length, deleted: deleted.length };
  await db.prepare('UPDATE runs SET finished_at = ?, ok = ?, summary = ? WHERE id = ?').bind(new Date().toISOString(), failed.length ? 0 : 1, JSON.stringify(summary), run.id).run();
  return { ...summary, results };
}

/** For the Backups page, Overview and the weekly digest: set up?, the last run and its files. No secrets. */
export async function offsiteStatus(env) {
  const cfg = offsiteConfig(env);
  let fingerprint = null;
  let keyError = null;
  if (env.OFFSITE_BACKUP_KEY) {
    try { fingerprint = await keyFingerprint(parseKey(env.OFFSITE_BACKUP_KEY)); } catch (e) { keyError = e.message; }
  }
  const run = await env.DB.prepare("SELECT * FROM runs WHERE kind = 'offsite' ORDER BY id DESC LIMIT 1").first();
  const files = run ? (await env.DB.prepare('SELECT db, backup_day, status, bytes, error, deleted_at FROM offsite_copies WHERE run_id = ? ORDER BY db').bind(run.id).all()).results : [];
  const lastOk = await env.DB.prepare("SELECT MAX(created_at) AS at FROM offsite_copies WHERE status = 'ok'").first();
  return {
    configured: cfg.ready && !keyError, missing: cfg.missing, key_error: keyError, key_fingerprint: fingerprint,
    bucket: env.OFFSITE_R2_BUCKET || null,
    last_run: run ? { started_at: run.started_at, finished_at: run.finished_at, ok: run.ok === 1, files: files.filter((f) => f.status === 'ok').length, failed: files.filter((f) => f.status !== 'ok').length } : null,
    files, last_ok: (lastOk && lastOk.at) || null,
  };
}

/** One line for people: "Offsite copy: 29 Nov 2026, 6 files, OK". Pure. */
export function offsiteLine(s) {
  if (!s || !s.configured) return s && s.key_error ? `Offsite copy: not working (${s.key_error})` : 'Offsite copy not set up';
  if (!s.last_run) return 'Offsite copy: set up, first copy next Sunday';
  const day = s.last_run.started_at.slice(0, 10);
  return s.last_run.ok ? `Offsite copy: ${day}, ${s.last_run.files} files, OK` : `Offsite copy: ${day}, ${s.last_run.files} files, ${s.last_run.failed} FAILED`;
}
