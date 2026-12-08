// Error tracking (README "Errors").
// (a) Server errors: every monitoring run reads, per Worker,
//     - requests and failed invocations of the last hour from the GraphQL Analytics API (dataset
//       workersInvocationsAdaptive, per 5 minutes; CF_API_TOKEN with "Account Analytics: Read"). Failed invocations are
//       uncaught exceptions, exceeded CPU/memory and internal errors; a 500 a Worker returns itself counts as success;
//     - responses with a 5xx status in the last 15 minutes from the Workers Observability telemetry query API (handled
//       500s included; CF_API_TOKEN with "Workers Observability: Read"), plus the first error log line of each Worker.
//       Cached in cf_cache (src/cfcache.js) so the dashboard never asks twice within a run.
//     Both are stored in worker_error_stats (errors / server_errors per 5 minutes) and the last 15 minutes become one
//     check per Worker, `errors:<worker>` (rules: ERRORS in checks.js). A staging Worker's check never pages anyone.
// (b) Browser errors: the feedback widget reports JavaScript errors per project to POST /api/events
//     { type: "client_errors", project, count, sample: [{ message, source, page_path }], window_minutes } (ingest
//     token). Stored in client_errors (samples redacted, at most 10), and more than `client_errors_threshold`
//     (setting, default 20) in 15 minutes for one project sends client_errors_spike (at most once an hour per project).
import { dispatch } from './alerts.js';
import { cached } from './cfcache.js';
import { ACCOUNT_ID, CLIENT_ERRORS, DASHBOARD_URL, ERRORS, WORKERS, isStagingWorker, workerOf } from './checks.js';
import { cf, graphql } from './cloudflare.js';
import { getInternal, getSettings, setInternal } from './settings.js';
import { redact } from './triage.js';

const MIN = 60_000;
const DAY = 86_400_000;
const pct = (errors, requests) => (requests ? Math.round((errors / requests) * 10000) / 100 : 0);
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ------------------------------------------------------------------------------------------- server errors (pure)
/**
 * The check result for one Worker's last window. Pure.
 * @param requests  requests in the window (Workers analytics)
 * @param errors    server errors in the window: max(5xx responses, failed invocations)
 * @param more      { newErrors: 5xx first seen this run, prevNew: 5xx first seen in the previous run, message: first
 *                    line of the latest error log (redacted), firstAt/lastAt: ms of the oldest/newest 5xx, label,
 *                    capped: the 5xx read hit obsLimit, note: why a source is missing }
 */
export function evaluateErrors(worker, requests, errors, cfg = ERRORS, more = {}) {
  const id = `errors:${worker}`;
  const site = `Server errors: ${worker}`;
  const staging = isStagingWorker(worker);
  const label = more.label || (workerOf(worker) || {}).label || worker;
  const seen = Math.max(requests, errors); // analytics can lag behind the 5xx events
  const rate = pct(errors, seen);
  const count = `${more.capped ? 'at least ' : ''}${plural(errors, 'server error')}`;
  const shown = `${count} in ${plural(seen, 'request')} (${rate} %) in the last ${cfg.windowMinutes} minutes`;
  const note = more.note ? ` ${more.note}` : '';
  const busy = seen >= cfg.minRequests && rate > cfg.warnPct;
  const quiet = errors >= cfg.quietMin;
  const repeat = (more.newErrors || 0) >= 1 && (more.prevNew || 0) >= 1;
  if (!busy && !quiet && !repeat) {
    const judge = errors && seen < cfg.minRequests ? `; one error alone doesn't alert (${cfg.quietMin} in ${cfg.windowMinutes} minutes, or one in each of two runs, does)` : '';
    return { id, site, ok: true, detail: `${shown}${judge}.${note}` };
  }
  const why = busy ? `more than ${cfg.warnPct} % of requests failed`
    : quiet ? `${cfg.quietMin} or more server errors in ${cfg.windowMinutes} minutes (alerts whatever the traffic)`
      : 'a new server error in two monitoring runs in a row';
  const when = more.firstAt && more.lastAt
    ? (hhmm(more.firstAt) === hhmm(more.lastAt) ? ` at ${hhmm(more.lastAt)} UTC` : ` between ${hhmm(more.firstAt)} and ${hhmm(more.lastAt)} UTC`) : '';
  const detail = [
    `${shown}${when}. Alerted because ${why}.`,
    more.message ? `First line of the latest error: "${more.message}"` : null,
    `Look at Cloudflare → Workers → ${worker} → Logs (Workers Observability) for every error. If it started with a deploy, owners can roll back on the Deploys page.`,
    staging ? 'Staging (fictional data): shown in Ops, never sent to anyone.' : null,
    more.note || null,
  ].filter(Boolean).join('\n');
  return { id, site, ok: false, event: 'error_rate', severity: rate > cfg.highPct ? 'high' : 'warning',
    title: `${label}: ${count} in ${cfg.windowMinutes} minutes (${rate} % of requests)`, detail,
    link: `${DASHBOARD_URL}/#errors`, ...(staging ? { page: false } : {}) };
}

/** Sum stored buckets per Worker since sinceIso (and before untilIso). errors = max(failed invocations, 5xx) per bucket. */
export async function errorTotals(db, sinceIso, untilIso = null) {
  const cols = 'worker, SUM(requests) AS requests, SUM(MAX(errors, COALESCE(server_errors, 0))) AS errors';
  const stmt = untilIso
    ? db.prepare(`SELECT ${cols} FROM worker_error_stats WHERE bucket >= ? AND bucket < ? GROUP BY worker`).bind(sinceIso, untilIso)
    : db.prepare(`SELECT ${cols} FROM worker_error_stats WHERE bucket >= ? GROUP BY worker`).bind(sinceIso);
  const { results } = await stmt.all();
  return new Map(results.map((r) => [r.worker, { requests: Number(r.requests) || 0, errors: Number(r.errors) || 0 }]));
}

/** The first line of an error log, without personal data, at most 200 characters. Pure. */
export function errorLine(message) {
  const first = String(message || '').split('\n')[0].replace(/https?:\/\/[^\s"']+/g, (u) => u.split('?')[0]).trim();
  return redact(first).slice(0, 200);
}

/**
 * Parse two Workers Observability telemetry query answers (view "events"): 5xx responses and error log lines.
 * Returns { [worker]: { events: [{ ts, status, path }], message, capped } }, newest first. Pure.
 */
export function parseServerErrors(responses, logs, limit = ERRORS.obsLimit) {
  const list = (r) => ((r && r.events && r.events.events) || []);
  const out = {};
  const svc = (e) => (e.$metadata && e.$metadata.service) || (e.$workers && e.$workers.scriptName) || null;
  const resp = list(responses);
  for (const e of resp) {
    const w = svc(e);
    const ev = (e.$workers && e.$workers.event) || {};
    const status = Number(ev.response && ev.response.status);
    if (!w || !(status >= 500) || !Number.isFinite(Number(e.timestamp))) continue;
    (out[w] ||= { events: [], message: null, capped: false }).events.push({ ts: Number(e.timestamp), status, path: String(ev.path || '').split('?')[0].slice(0, 120) });
  }
  if (resp.length >= limit) for (const w of Object.keys(out)) out[w].capped = true;
  // Prefer the log line of a request that answered 5xx; else the newest error line of that Worker.
  const failedIds = new Set(resp.map((e) => e.$metadata && e.$metadata.requestId).filter(Boolean));
  const lines = list(logs).filter((e) => svc(e) && e.$metadata && e.$metadata.message).sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
  for (const e of [...lines.filter((l) => failedIds.has(l.$metadata.requestId)), ...lines]) {
    const w = svc(e);
    if (out[w] && !out[w].message) out[w].message = errorLine(e.$metadata.message);
  }
  for (const w of Object.keys(out)) out[w].events.sort((a, b) => b.ts - a.ts);
  return out;
}

// ------------------------------------------------------------------------------------------- server errors (fetch)
/** The last hour per Worker per 5 minutes. Returns [{ worker, bucket, requests, errors }]. */
export async function fetchErrorBuckets(env, nowMs) {
  const data = await graphql(env, `query($a:string!,$s:Time!,$e:Time!){viewer{accounts(filter:{accountTag:$a}){
    workersInvocationsAdaptive(limit:10000,filter:{datetime_geq:$s,datetime_leq:$e}){sum{requests errors}dimensions{scriptName datetimeFiveMinutes}}}}}`,
  { a: ACCOUNT_ID, s: new Date(nowMs - 60 * MIN).toISOString(), e: new Date(nowMs).toISOString() });
  const rows = (data.viewer.accounts[0] || {}).workersInvocationsAdaptive || [];
  const out = new Map();
  for (const r of rows) {
    const d = r.dimensions || {};
    if (!d.scriptName || !d.datetimeFiveMinutes) continue;
    const key = `${d.scriptName}|${new Date(d.datetimeFiveMinutes).toISOString()}`;
    const cur = out.get(key) || { worker: d.scriptName, bucket: new Date(d.datetimeFiveMinutes).toISOString(), requests: 0, errors: 0 };
    cur.requests += Number((r.sum || {}).requests || 0);
    cur.errors += Number((r.sum || {}).errors || 0);
    out.set(key, cur);
  }
  return [...out.values()];
}

export const OBSERVABILITY_PATH = `/accounts/${ACCOUNT_ID}/workers/observability/telemetry/query`;

/** 5xx responses and error log lines of every Worker in the last window (two telemetry queries). */
export async function fetchServerErrors(env, nowMs) {
  const timeframe = { from: nowMs - ERRORS.windowMinutes * MIN, to: nowMs };
  const query = (queryId, filters, limit) => cf(env, OBSERVABILITY_PATH, { method: 'POST',
    body: { queryId, timeframe, view: 'events', limit, parameters: { filters } } }).then((b) => b.result);
  const [responses, logs] = await Promise.all([
    query('yondr-ops-5xx', [{ key: '$workers.event.response.status', operation: 'gte', type: 'number', value: 500 }], ERRORS.obsLimit),
    query('yondr-ops-error-logs', [{ key: '$metadata.level', operation: 'eq', type: 'string', value: 'error' },
      { key: '$metadata.type', operation: 'eq', type: 'string', value: 'cf-worker' }], 100),
  ]);
  return parseServerErrors(responses, logs);
}

const bucketOf = (ms) => new Date(Math.floor(ms / (5 * MIN)) * 5 * MIN).toISOString();

/**
 * The monitoring part: one `errors:<worker>` result per Worker in WORKERS. fetchFn (analytics) and fetch5xx
 * (observability) are injectable for tests. Either source alone is enough to judge; both missing = "not checked".
 */
export async function errorChecks(env, nowMs = Date.now(), { fetchFn = fetchErrorBuckets, fetch5xx = fetchServerErrors } = {}) {
  const skip = (w, detail) => ({ id: `errors:${w.worker}`, site: `Server errors: ${w.worker}`, ok: null, detail });
  if (!env.CF_API_TOKEN) return WORKERS.map((w) => skip(w, 'CF_API_TOKEN is not set.'));
  const db = env.DB;
  let buckets = null; let analyticsError = null;
  try { buckets = await fetchFn(env, nowMs); } catch (e) { analyticsError = e.message; }
  let s5 = null; let obsError = null;
  try {
    // Cached a little under one run, so each monitoring run reads fresh data and the dashboard reuses it.
    const c = await cached(db, 'observability:5xx', () => fetch5xx(env, nowMs), { maxAgeMs: 4 * MIN, nowMs });
    s5 = c.value;
    if (c.stale) obsError = c.error;
  } catch (e) { obsError = e.message; }
  if (!buckets && !s5) return WORKERS.map((w) => skip(w, `Couldn't read Workers analytics (${analyticsError}) or Workers Observability (${obsError}).`));

  // Write only buckets that changed (D1 bills every row written; each run re-reads the last hour, mostly unchanged).
  // Skipping an identical upsert leaves exactly the same stored data.
  const per5 = new Map();
  for (const [worker, v] of Object.entries(s5 || {})) for (const e of v.events) { const k = `${worker}|${bucketOf(e.ts)}`; per5.set(k, (per5.get(k) || 0) + 1); }
  const keys = [...(buckets || []).map((b) => b.bucket), ...[...per5.keys()].map((k) => k.split('|')[1])];
  const stored = new Map();
  if (keys.length) {
    const from = keys.reduce((m, b) => (b < m ? b : m));
    const { results } = await db.prepare('SELECT worker, bucket, requests, errors, server_errors FROM worker_error_stats WHERE bucket >= ?').bind(from).all();
    for (const r of results) stored.set(`${r.worker}|${r.bucket}`, r);
  }
  const stmts = (buckets || []).filter((b) => {
    const was = stored.get(`${b.worker}|${b.bucket}`);
    return !was || Number(was.requests) !== b.requests || Number(was.errors) !== b.errors;
  }).map((b) => db.prepare(`INSERT INTO worker_error_stats (worker, bucket, requests, errors) VALUES (?, ?, ?, ?)
    ON CONFLICT(worker, bucket) DO UPDATE SET requests = excluded.requests, errors = excluded.errors`).bind(b.worker, b.bucket, b.requests, b.errors));
  for (const [k, n] of per5) {
    const [worker, bucket] = k.split('|');
    const was = stored.get(k);
    if (was && Number(was.server_errors || 0) >= n) continue;
    // MAX: the oldest bucket is only partly inside this run's window, so never lower a count already stored.
    stmts.push(db.prepare(`INSERT INTO worker_error_stats (worker, bucket, requests, errors, server_errors) VALUES (?, ?, 0, 0, ?)
      ON CONFLICT(worker, bucket) DO UPDATE SET server_errors = MAX(COALESCE(worker_error_stats.server_errors, 0), excluded.server_errors)`).bind(worker, bucket, n));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));

  // Which 5xx each Worker had already seen, to spot "a new error in two runs in a row".
  const prevRuns = (await getInternal(db, 'server_error_runs')) || {};
  const nextRuns = {};
  const since = nowMs - ERRORS.windowMinutes * MIN;
  const note = [analyticsError ? `Workers analytics couldn't be read (${analyticsError}); requests are unknown.` : null,
    obsError ? `5xx responses couldn't be read from Workers Observability (${obsError}); only failed invocations are counted.` : null].filter(Boolean).join(' ') || null;
  const results = WORKERS.map((w) => {
    const mine = (buckets || []).filter((b) => b.worker === w.worker && Date.parse(b.bucket) >= since);
    const requests = mine.reduce((n, b) => n + b.requests, 0);
    const failed = mine.reduce((n, b) => n + b.errors, 0);
    const v = (s5 && s5[w.worker]) || { events: [], message: null, capped: false };
    const prev = prevRuns[w.worker] || null;
    const lastTs = prev ? prev.last_ts || 0 : 0;
    const fresh = s5 && !obsError ? v.events.filter((e) => e.ts > lastTs) : [];
    nextRuns[w.worker] = { last_ts: Math.max(lastTs, ...v.events.map((e) => e.ts)), had_new: fresh.length, at: new Date(nowMs).toISOString() };
    return evaluateErrors(w.worker, requests, Math.max(failed, v.events.length), ERRORS, {
      label: w.label, newErrors: fresh.length, prevNew: prev ? prev.had_new || 0 : 0, message: v.message, capped: v.capped,
      firstAt: v.events.length ? v.events[v.events.length - 1].ts : null, lastAt: v.events.length ? v.events[0].ts : null, note,
    });
  });
  if (s5 && !obsError) await setInternal(db, 'server_error_runs', nextRuns);
  return results;
}

// ------------------------------------------------------------------------------------------- browser errors
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Validate a client_errors report. Returns { report } or { error }. Pure. Samples are redacted (no personal data). */
export function validateClientErrors(b) {
  if (!b || typeof b !== 'object') return { error: 'Send a JSON object.' };
  const project = str(b.project, 40).toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(project)) return { error: 'project is required (e.g. v1, v2, portal).' };
  const count = Number(b.count);
  if (!Number.isInteger(count) || count < 0 || count > 100000) return { error: 'count must be a whole number.' };
  const windowMinutes = b.window_minutes == null ? 5 : Number(b.window_minutes);
  if (!Number.isInteger(windowMinutes) || windowMinutes < 1 || windowMinutes > 1440) return { error: 'window_minutes must be 1 to 1440.' };
  if (b.sample != null && !Array.isArray(b.sample)) return { error: 'sample must be a list.' };
  const sample = (b.sample || []).slice(0, CLIENT_ERRORS.maxSamples).filter((x) => x && typeof x === 'object').map((x) => ({
    message: redact(str(x.message, 300)), source: redact(str(x.source, 200)), page_path: redact(str(x.page_path, 200).split('?')[0]),
  }));
  return { report: { project, count, window_minutes: windowMinutes, sample } };
}

/** Is this a spike? Pure. */
export function isSpike(totalInWindow, threshold) { return totalInWindow > threshold; }

export async function ingestClientErrors(env, body, nowMs = Date.now()) {
  const v = validateClientErrors(body);
  if (v.error) return { status: 422, body: { error: v.error } };
  const r = v.report;
  const db = env.DB;
  const now = new Date(nowMs).toISOString();
  await db.prepare('INSERT INTO client_errors (project, count, window_minutes, sample, received_at) VALUES (?, ?, ?, ?, ?)')
    .bind(r.project, r.count, r.window_minutes, JSON.stringify(r.sample), now).run();
  const settings = await getSettings(db);
  const total = (await db.prepare('SELECT COALESCE(SUM(count), 0) AS n FROM client_errors WHERE project = ? AND received_at >= ?')
    .bind(r.project, new Date(nowMs - CLIENT_ERRORS.windowMinutes * MIN).toISOString()).first()).n;
  let alerted = false;
  if (isSpike(total, settings.client_errors_threshold)) {
    const key = `client_spike:${r.project}`;
    const last = await getInternal(db, key);
    if (!last || nowMs - Date.parse(last) >= CLIENT_ERRORS.realertMinutes * MIN) {
      await setInternal(db, key, now);
      const top = r.sample.slice(0, 3).map((x) => `• ${x.message || '(no message)'}${x.source ? ` at ${x.source}` : ''}${x.page_path ? ` on ${x.page_path}` : ''}`);
      await dispatch(env, {
        type: 'client_errors_spike', kind: 'event', severity: 'warning', site: r.project,
        title: `${total} browser errors on ${r.project} in ${CLIENT_ERRORS.windowMinutes} minutes`,
        detail: [`The feedback widget reported ${total} JavaScript errors on ${r.project} in the last ${CLIENT_ERRORS.windowMinutes} minutes (alert above ${settings.client_errors_threshold}).`, top.length ? 'Examples:' : null, ...top].filter(Boolean).join('\n'),
        done: 'Nothing automatic. Next alert for this project at the earliest in an hour.', link: `${DASHBOARD_URL}/#errors`,
      }, { settings, nowMs }).catch((e) => console.error('client_errors_spike failed', e && e.stack));
      alerted = true;
    }
  }
  return { status: 201, body: { ok: true, project: r.project, total_in_window: total, alerted } };
}

// ------------------------------------------------------------------------------------------- reports
export async function pruneErrors(db, nowMs = Date.now()) {
  const cutoff = new Date(nowMs - ERRORS.keepDays * DAY).toISOString();
  await db.batch([
    db.prepare('DELETE FROM worker_error_stats WHERE bucket < ?').bind(cutoff),
    db.prepare('DELETE FROM client_errors WHERE received_at < ?').bind(cutoff),
  ]);
}

/** The Errors page (and Overview numbers). */
export async function errorsReport(db, nowMs = Date.now()) {
  const day = new Date(nowMs - DAY).toISOString();
  const hour = new Date(nowMs - 60 * MIN).toISOString();
  const [d24, h1, { results: series }, { results: client }, { results: recent }] = await Promise.all([
    errorTotals(db, day), errorTotals(db, hour),
    db.prepare(`SELECT worker, substr(bucket, 1, 13) AS hour, SUM(requests) AS requests, SUM(MAX(errors, COALESCE(server_errors, 0))) AS errors FROM worker_error_stats
      WHERE bucket >= ? GROUP BY worker, hour ORDER BY hour`).bind(day).all(),
    db.prepare('SELECT project, SUM(count) AS n, MAX(received_at) AS last FROM client_errors WHERE received_at >= ? GROUP BY project ORDER BY n DESC').bind(day).all(),
    db.prepare('SELECT project, sample, received_at, count FROM client_errors WHERE received_at >= ? ORDER BY id DESC LIMIT 30').bind(day).all(),
  ]);
  const workers = WORKERS.map((w) => {
    const a = d24.get(w.worker) || { requests: 0, errors: 0 };
    const b = h1.get(w.worker) || { requests: 0, errors: 0 };
    return { worker: w.worker, label: w.label, requests_24h: a.requests, errors_24h: a.errors, rate_24h: pct(a.errors, a.requests),
      requests_1h: b.requests, errors_1h: b.errors, rate_1h: pct(b.errors, b.requests),
      hourly: series.filter((s) => s.worker === w.worker).map((s) => ({ hour: s.hour, requests: s.requests, errors: s.errors })) };
  });
  return {
    workers, thresholds: ERRORS,
    client: client.map((c) => ({ project: c.project, count_24h: c.n, last: c.last })),
    client_recent: recent.map((r) => ({ project: r.project, count: r.count, received_at: r.received_at, sample: JSON.parse(r.sample || '[]') })),
  };
}
