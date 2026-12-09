// Deep health checks (README "Deep health checks"; DEEP in src/checks.js). The signed-out gate checks only prove that
// a site sends people to the sign-in; these prove that the portal's database answers, every 5 minutes:
//   endpoint  a token-only read endpoint of the portal (e.g. Asset Library GET /api/ops/usage with X-Ops-Token); it runs
//             in the portal's own Worker and reads its D1. Without the token secret: "not checked", no alert. With
//             `binding` (deep:feedback → GET /api/ops/health over FEEDBACK) the call goes over that service binding.
//             deep:feedback also shows the auto-fix run's last POST /api/ops/notify time (recordFeedbackProbe), as
//             information only: it is never what fails the check.
//   d1        `SELECT 1` through Ops' own read-only binding of the portal's database (src/readonly.js).
// evaluateDeep() is pure; nothing here writes another tool's data.
import { DEEP } from './checks.js';
import { readOnly } from './readonly.js';
import { getInternal, setInternal } from './settings.js';

const MIN = 60_000;
const RETRY_MS = 1500;
const UA = 'yondr-ops-monitor/1 (+https://ops.overyondrdev.com)';

/**
 * One deep check's result. Pure.
 * @param check  an entry of DEEP.checks
 * @param r      { status, ms, error, skipped } — skipped: why it couldn't run (no token, no binding, no answer yet)
 */
export function evaluateDeep(check, r, cfg = DEEP) {
  const base = { id: check.id, site: check.site };
  if (r.skipped) return { ...base, ok: null, detail: r.skipped };
  const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
  if (!r.error && r.status === 200 && r.ms <= cfg.timeoutMs) return { ...base, ok: true, detail: `The database answered in ${secs(r.ms)}.` };
  const what = r.error ? `failed (${r.error})` : r.status !== 200 ? `answered ${r.status} instead of 200` : `took ${secs(r.ms)} (limit ${secs(cfg.timeoutMs)})`;
  return { ...base, ok: false, event: 'site_down', severity: 'high', title: `${check.site} is not answering`,
    detail: `${check.kind === 'd1' ? 'A one-row read of the database' : 'The database check'} ${what}, twice in a row. Signed-in people are probably seeing errors. ` +
      `Look at Cloudflare → Workers & Pages → D1 and the Worker's Logs (Workers Observability).` };
}

async function timed(fn, timeoutMs) {
  const started = Date.now();
  let timer;
  try {
    const status = await Promise.race([fn(), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`timed out after ${timeoutMs / 1000} s`)), timeoutMs); })]);
    return { status, ms: Date.now() - started };
  } catch (e) {
    return { error: String((e && e.message) || e).slice(0, 160), ms: Date.now() - started };
  } finally { clearTimeout(timer); }
}

/** Run one deep check once. fetchFn is injectable for tests. */
export async function probeDeep(env, check, { nowMs = Date.now(), fetchFn = fetch, cfg = DEEP } = {}) {
  if (check.kind === 'endpoint') {
    const token = env[check.token];
    if (!token) return { skipped: `Not checked: the ${check.token} secret is not set (README "Deep health checks").` };
    const service = check.binding ? env[check.binding] : null;
    if (check.binding && !service) return { skipped: `Not checked: the ${check.binding} service binding is missing.` };
    const send = service ? (url, init) => service.fetch(new Request(url, init)) : fetchFn;
    return timed(async () => {
      const res = await send(check.url, { headers: { 'x-ops-token': token, 'user-agent': UA }, redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(cfg.timeoutMs) });
      if (res.body) await res.body.cancel().catch(() => {});
      return res.status;
    }, cfg.timeoutMs);
  }
  if (check.kind === 'd1') {
    const db = readOnly(env[check.binding]);
    if (!db) return { skipped: `Not checked: the ${check.binding} binding is missing.` };
    return timed(async () => { const row = await db.prepare('SELECT 1 AS ok').first(); return row && Number(row.ok) === 1 ? 200 : 500; }, cfg.timeoutMs);
  }
  return { skipped: `Unknown deep check kind ${check.kind}.` };
}

/** The monitoring part: one result per DEEP check, each retried once before it counts as failing. */
export async function deepChecks(env, nowMs = Date.now(), { fetchFn = fetch, retryMs = RETRY_MS, cfg = DEEP } = {}) {
  return Promise.all(cfg.checks.map(async (check) => {
    let r = await probeDeep(env, check, { nowMs, fetchFn, cfg });
    let res = evaluateDeep(check, r, cfg);
    if (res.ok === false) {
      await new Promise((ok) => setTimeout(ok, retryMs));
      r = await probeDeep(env, check, { nowMs, fetchFn, cfg });
      res = evaluateDeep(check, r, cfg);
    }
    return check.notifyInfo ? { ...res, detail: `${res.detail}${await notifyInfo(env, nowMs, cfg)}` } : res;
  }));
}

/** deep:feedback's extra line: the auto-fix run's last notify call. Information only; never fails the check. */
async function notifyInfo(env, nowMs, cfg = DEEP) {
  const last = await getInternal(env.DB, 'deep:feedback').catch(() => null);
  if (!last || !last.at || nowMs - Date.parse(last.at) > cfg.staleMinutes * MIN) return '';
  const how = last.error ? `failed (${last.error})` : `answered ${last.status} in ${((last.ms || 0) / 1000).toFixed(1)} s`;
  return ` (Information only: the auto-fix run's notify call at ${last.at.slice(11, 16)} UTC ${how}.)`;
}

/** Record the feedback tool's answer to POST /api/ops/notify (src/feedbackloop.js). Never throws. */
export async function recordFeedbackProbe(db, r, nowMs = Date.now()) {
  await setInternal(db, 'deep:feedback', { at: new Date(nowMs).toISOString(), status: r.status || 0, ms: r.ms || 0, ...(r.error ? { error: String(r.error).slice(0, 160) } : {}) })
    .catch((e) => console.error('deep:feedback record failed', e && e.message));
}
