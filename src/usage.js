// Usage: how each portal is used and where processes slow down (README "Usage"). Computed from each tool's database,
// READ ONLY (readOnly()), once a day on the backup cron (src/daily.js) and on an owner's "Refresh now", and kept as one
// snapshot per day in ops' own table usage_snapshots. The dashboard only ever reads the latest snapshot.
//
// Privacy: counts and durations only. No names, emails, client data, request titles, file names or feedback text are
// selected into the result; emails are only compared inside SQL (feedback: "was the first answer by someone other than
// the author") and never returned.
import { readOnly } from './readonly.js';

export const WEEKS = 12;
const DAY = 86_400_000;
const DURATION_WINDOW_DAYS = 180; // durations (time in stage, time to review/publish/answer) from the last 6 months
export const REFRESH_MIN_MS = 10 * 60_000;

// Marketing Requests: request type names (public/js/shared/catalog.js in marketing-request-portal). Unknown ids are
// shown prettified, so a new type never breaks the page.
export const REQUEST_TYPES = {
  blog_article: 'Blog post or article', brand_assets: 'Brand files or templates', case_study: 'Case study or customer story',
  collateral: 'One-pager, brochure or sell sheet', copywriting: 'Copywriting', email_campaign: 'Email campaign or newsletter',
  event_support: 'Event or sponsorship support', graphic_design: 'Graphic design', internal_comms: 'Internal communication',
  media_pr: 'Media, PR or award submission', other: 'Something else', paid_ads: 'Paid ads', photography: 'Photography',
  presentation: 'Presentation or deck', press_release: 'Press release or announcement', print_signage: 'Print, signage or packaging',
  proposal: 'Proposal or RFP support', research: 'Market or competitive research', sales_kit: 'Sales kit',
  social_media: 'Social media post or campaign', swag: 'Swag and merchandise', trade_show: 'Trade show or conference kit',
  video: 'Video or animation', web_page: 'Website page or update', webinar: 'Webinar or virtual event',
};
// The request lifecycle (public/js/shared/workflow.js there): the stages a request waits in, in order.
export const REQUEST_STAGES = [
  ['pending_approval', 'Awaiting approval'], ['needs_info', 'Question for requester'], ['rejected', 'Not approved (with requester)'],
  ['approved', 'In marketing queue'], ['in_progress', 'In production'], ['on_hold', 'On hold'], ['in_review', 'In review'],
];
const REQUEST_CLOSED = ['draft', 'completed', 'cancelled'];
export const FEEDBACK_OPEN = ['new', 'reviewing', 'agreed', 'planned'];

const pretty = (id) => { const s = String(id || 'unknown').replace(/[_-]+/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
const hours = (ms) => Math.round((ms / 3_600_000) * 10) / 10;

/** Monday 00:00 UTC of the week holding ms. Pure. */
export function weekStart(ms) {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}
/** The WEEKS Monday dates (YYYY-MM-DD) ending with the current week. Pure. */
export function weekKeys(nowMs, n = WEEKS) {
  const last = weekStart(nowMs);
  return Array.from({ length: n }, (_, i) => new Date(last - (n - 1 - i) * 7 * DAY).toISOString().slice(0, 10));
}
/** Bucket [{ d: 'YYYY-MM-DD…', n }] rows into weekly counts [{ week, n }]. Pure. */
export function toWeeks(rows, nowMs, n = WEEKS) {
  const keys = weekKeys(nowMs, n);
  const idx = new Map(keys.map((k, i) => [k, i]));
  const out = keys.map((week) => ({ week, n: 0 }));
  for (const r of rows || []) {
    const t = Date.parse(String(r.d).slice(0, 10) + 'T00:00:00Z');
    if (Number.isNaN(t)) continue;
    const i = idx.get(new Date(weekStart(t)).toISOString().slice(0, 10));
    if (i != null) out[i].n += Number(r.n) || 0;
  }
  return out;
}
/** Nearest-rank percentile of a list of numbers (null when empty). Pure. */
export function percentile(values, p) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1))];
}
/** { n, median_h, p90_h } for durations in ms. Pure. */
export function spread(durationsMs) {
  const d = durationsMs.filter((x) => Number.isFinite(x) && x >= 0);
  const med = percentile(d, 50);
  const p90 = percentile(d, 90);
  return { n: d.length, median_h: med == null ? null : hours(med), p90_h: p90 == null ? null : hours(p90) };
}

/**
 * Time spent in each request stage from the status history (events: request_id, to_status, created_at, ordered by
 * request and time). A stage starts when a request moves INTO a status and ends at its next status change; a request
 * still in a status counts as "waiting now" (its age feeds "oldest waiting"), not as a finished stay. Pure.
 */
export function stageDurations(events, nowMs) {
  const done = new Map();
  const waiting = new Map();
  let prev = null;
  const close = (endMs) => {
    if (!prev) return;
    if (!done.has(prev.status)) done.set(prev.status, []);
    done.get(prev.status).push(endMs - prev.at);
  };
  for (const e of events) {
    const at = Date.parse(e.created_at);
    if (Number.isNaN(at) || !e.to_status) continue;
    if (prev && prev.request_id !== e.request_id) {
      if (!waiting.has(prev.status)) waiting.set(prev.status, []);
      waiting.get(prev.status).push(nowMs - prev.at);
      prev = null;
    }
    if (prev && prev.status === e.to_status) continue; // e.g. "assign": same status, no new stage
    close(at);
    prev = { request_id: e.request_id, status: e.to_status, at };
  }
  if (prev) { if (!waiting.has(prev.status)) waiting.set(prev.status, []); waiting.get(prev.status).push(nowMs - prev.at); }
  return REQUEST_STAGES.map(([status, label]) => {
    const w = waiting.get(status) || [];
    return { status, label, ...spread(done.get(status) || []), waiting_now: w.length, oldest_waiting_h: w.length ? hours(Math.max(...w)) : null };
  });
}

const since = (nowMs, days) => new Date(nowMs - days * DAY).toISOString();
const weeksSince = (nowMs) => weekKeys(nowMs)[0] + 'T00:00:00.000Z';
const all = async (db, sql, ...args) => (await (args.length ? db.prepare(sql).bind(...args) : db.prepare(sql)).all()).results;
const diffs = (rows, a, b) => rows.map((r) => Date.parse(r[b]) - Date.parse(r[a])).filter((x) => Number.isFinite(x) && x >= 0);
const perDay = (db, table, col, from, where = '') => all(db, `SELECT substr(${col}, 1, 10) AS d, COUNT(*) AS n FROM ${table} WHERE ${col} >= ?${where} GROUP BY d`, from);

// ------------------------------------------------------------------------------------------------ the sections
export async function requestsUsage(db, nowMs) {
  const from = weeksSince(nowMs);
  const [submitted, open, events, types, cycle] = await Promise.all([
    perDay(db, 'requests', 'submitted_at', from),
    all(db, `SELECT status, COUNT(*) AS n FROM requests WHERE status NOT IN (${REQUEST_CLOSED.map(() => '?').join(',')}) GROUP BY status`, ...REQUEST_CLOSED),
    all(db, `SELECT e.request_id, e.to_status, e.created_at FROM events e JOIN requests r ON r.id = e.request_id
      WHERE e.to_status IS NOT NULL AND r.created_at >= ? ORDER BY e.request_id, e.created_at, e.id LIMIT 50000`, since(nowMs, DURATION_WINDOW_DAYS)),
    all(db, `SELECT type_id, SUM(submitted_at >= ?) AS submitted, SUM(status NOT IN (${REQUEST_CLOSED.map(() => '?').join(',')})) AS open
      FROM requests WHERE status != 'draft' GROUP BY type_id`, from, ...REQUEST_CLOSED),
    all(db, `SELECT type_id, submitted_at, completed_at FROM requests WHERE completed_at >= ? AND submitted_at IS NOT NULL`, since(nowMs, DURATION_WINDOW_DAYS)),
  ]);
  const order = new Map(REQUEST_STAGES.map(([s], i) => [s, i]));
  const label = Object.fromEntries(REQUEST_STAGES);
  const cycleBy = new Map();
  for (const r of cycle) { const d = Date.parse(r.completed_at) - Date.parse(r.submitted_at); if (!cycleBy.has(r.type_id)) cycleBy.set(r.type_id, []); cycleBy.get(r.type_id).push(d); }
  return {
    submitted_per_week: toWeeks(submitted, nowMs),
    open_by_status: open.map((r) => ({ status: r.status, label: label[r.status] || pretty(r.status), n: r.n })).sort((a, b) => (order.get(a.status) ?? 99) - (order.get(b.status) ?? 99)),
    stages: stageDurations(events, nowMs),
    by_type: types.map((r) => ({ type: r.type_id, label: REQUEST_TYPES[r.type_id] || pretty(r.type_id), submitted_12w: r.submitted || 0, open: r.open || 0,
      cycle: spread(cycleBy.get(r.type_id) || []) })).filter((r) => r.submitted_12w || r.open || r.cycle.n)
      .sort((a, b) => b.submitted_12w - a.submitted_12w || b.open - a.open || a.label.localeCompare(b.label)),
  };
}

export async function adsUsage(db, nowMs) {
  const from = weeksSince(nowMs);
  const [campaigns, ads, edits, status, pending, reviewed] = await Promise.all([
    perDay(db, 'ad_sets', 'created_at', from),
    perDay(db, 'ads', 'created_at', from),
    perDay(db, 'copy_versions', 'created_at', from),
    all(db, 'SELECT status, COUNT(*) AS n FROM ads GROUP BY status'),
    db.prepare("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM ads WHERE status = 'in_review'").first(),
    all(db, `SELECT a.created_at, MIN(r.created_at) AS reviewed_at FROM ads a JOIN reviews r ON r.ad_id = a.id
      WHERE a.created_at >= ? GROUP BY a.id`, since(nowMs, DURATION_WINDOW_DAYS)),
  ]);
  return {
    campaigns_per_week: toWeeks(campaigns, nowMs), ads_per_week: toWeeks(ads, nowMs), copy_edits_per_week: toWeeks(edits, nowMs),
    ads_by_status: status.map((r) => ({ status: r.status, n: r.n })),
    reviews_pending: pending ? pending.n : 0,
    oldest_pending_h: pending && pending.oldest ? hours(nowMs - Date.parse(pending.oldest)) : null,
    time_to_review: spread(diffs(reviewed, 'created_at', 'reviewed_at')),
  };
}

export async function assetsUsage(db, nowMs) {
  const from = weeksSince(nowMs);
  const [uploads, downloads, pending, published, types, dlTypes] = await Promise.all([
    perDay(db, 'asset_versions', 'created_at', from),
    perDay(db, 'downloads', 'at', from),
    db.prepare("SELECT COUNT(*) AS n, MIN(COALESCE(submitted_at, updated_at)) AS oldest FROM assets WHERE status = 'review'").first(),
    all(db, 'SELECT COALESCE(submitted_at, created_at) AS start, published_at FROM assets WHERE published_at >= ?', since(nowMs, DURATION_WINDOW_DAYS)),
    all(db, "SELECT type, COUNT(*) AS n FROM assets WHERE status != 'archived' GROUP BY type ORDER BY n DESC, type LIMIT 8"),
    all(db, 'SELECT a.type, COUNT(*) AS n FROM downloads d JOIN assets a ON a.id = d.asset_id WHERE d.at >= ? GROUP BY a.type ORDER BY n DESC, a.type LIMIT 8', from),
  ]);
  return {
    uploads_per_week: toWeeks(uploads, nowMs), downloads_per_week: toWeeks(downloads, nowMs),
    awaiting_approval: pending ? pending.n : 0,
    oldest_awaiting_h: pending && pending.oldest ? hours(nowMs - Date.parse(pending.oldest)) : null,
    time_to_publish: spread(diffs(published, 'start', 'published_at')),
    top_types: types.map((r) => ({ type: pretty(r.type), n: r.n })),
    top_download_types: dlTypes.map((r) => ({ type: pretty(r.type), n: r.n })),
  };
}

export async function feedbackUsage(db, nowMs) {
  const from = weeksSince(nowMs);
  const [perDayRows, byProject, byType, open, timing] = await Promise.all([
    all(db, 'SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS n FROM feedback WHERE created_at >= ? GROUP BY d', from),
    all(db, 'SELECT COALESCE(project, site) AS project, COUNT(*) AS n FROM feedback WHERE created_at >= ? GROUP BY 1 ORDER BY n DESC', from),
    all(db, 'SELECT type, COUNT(*) AS n FROM feedback WHERE created_at >= ? GROUP BY type ORDER BY n DESC', from),
    all(db, `SELECT status, COUNT(*) AS n FROM feedback WHERE status IN (${FEEDBACK_OPEN.map(() => '?').join(',')}) GROUP BY status`, ...FEEDBACK_OPEN),
    // First response: the first change, comment or note by anyone other than the author. Emails are compared here only.
    all(db, `SELECT f.created_at,
        (SELECT MIN(a.created_at) FROM activity a WHERE a.feedback_id = f.id AND a.actor <> f.author_email AND a.action IN ('updated', 'commented', 'noted')) AS first_response_at,
        (SELECT MIN(a.created_at) FROM activity a WHERE a.feedback_id = f.id AND a.action = 'updated' AND json_extract(a.detail, '$.status.to') = 'done') AS done_at
      FROM feedback f WHERE f.created_at >= ?`, since(nowMs, DURATION_WINDOW_DAYS)),
  ]);
  const order = new Map(FEEDBACK_OPEN.map((s, i) => [s, i]));
  return {
    items_per_week: toWeeks(perDayRows, nowMs),
    by_project_12w: byProject.map((r) => ({ project: r.project || 'unknown', n: r.n })),
    by_type_12w: byType.map((r) => ({ type: r.type, n: r.n })),
    open_by_status: open.map((r) => ({ status: r.status, n: r.n })).sort((a, b) => order.get(a.status) - order.get(b.status)),
    time_to_first_response: spread(diffs(timing.filter((r) => r.first_response_at), 'created_at', 'first_response_at')),
    unanswered: timing.filter((r) => !r.first_response_at).length,
    time_to_done: spread(diffs(timing.filter((r) => r.done_at), 'created_at', 'done_at')),
  };
}

export async function cardsUsage(db, nowMs) {
  const retired = await db.prepare("SELECT value FROM settings WHERE key = 'card_retired'").first().catch(() => null);
  if (retired && retired.value === '1') return { hidden: true, reason: 'The Christmas card is retired for the season (Settings in the cards admin).' };
  const [added, status] = await Promise.all([
    perDay(db, 'clients', 'created_at', weeksSince(nowMs)),
    all(db, 'SELECT status, COUNT(*) AS n FROM clients GROUP BY status'),
  ]);
  const total = status.reduce((s, r) => s + r.n, 0);
  const n = (k) => (status.find((r) => r.status === k) || { n: 0 }).n;
  const pct = (x) => (total ? Math.round((x / total) * 100) : null);
  // `reviewed` = an admin marked a flagged address as OK: it counts as fine, like `verified`.
  const ok = n('verified') + n('reviewed');
  return { added_per_week: toWeeks(added, nowMs), total, verified: n('verified'), reviewed: n('reviewed'), needs_review: n('needs_review'), unverified: n('unverified'),
    verified_pct: pct(ok), needs_look_pct: pct(n('needs_review') + n('unverified')) };
}

/** Every section; one failing (or a missing binding) doesn't stop the others. */
export async function computeUsage(env, nowMs = Date.now()) {
  const part = async (db, fn) => {
    if (!db) return { error: 'Not connected (binding missing).' };
    try { return await fn(db, nowMs); } catch (e) { console.error('usage: section failed', e && e.stack); return { error: `Couldn't read it (${String(e && e.message).slice(0, 160)}).` }; }
  };
  const [requests, ads, assets, feedback, cards] = await Promise.all([
    part(readOnly(env.REQUESTS_DB), requestsUsage),
    part(readOnly(env.ADS_DB), adsUsage),
    part(readOnly(env.ASSETS_DB), assetsUsage),
    part(readOnly(env.FEEDBACK_DB), feedbackUsage),
    part(readOnly(env.CARDS_DB), cardsUsage),
  ]);
  return { generated_at: new Date(nowMs).toISOString(), weeks: weekKeys(nowMs), duration_window_days: DURATION_WINDOW_DAYS, requests, ads, assets, feedback, cards };
}

// ------------------------------------------------------------------------------------------------ snapshots
/** Compute and keep today's snapshot (one row per day; a later run the same day replaces that day's numbers). */
export async function snapshotUsage(env, { nowMs = Date.now(), trigger = 'daily', by = 'yondr-ops' } = {}) {
  const data = await computeUsage(env, nowMs);
  const day = data.generated_at.slice(0, 10);
  await env.DB.prepare(`INSERT INTO usage_snapshots (day, data, trigger, created_by, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET data = excluded.data, trigger = excluded.trigger, created_by = excluded.created_by, created_at = excluded.created_at`)
    .bind(day, JSON.stringify(data), trigger, by, data.generated_at).run();
  return data;
}

/** The latest snapshot ({ data, trigger, created_at }), computing the first one if there is none yet. */
export async function latestUsage(env, nowMs = Date.now()) {
  const row = await env.DB.prepare('SELECT data, trigger, created_by, created_at FROM usage_snapshots ORDER BY day DESC LIMIT 1').first();
  if (row) return { usage: JSON.parse(row.data), trigger: row.trigger, refreshed_at: row.created_at };
  const usage = await snapshotUsage(env, { nowMs, trigger: 'first view' });
  return { usage, trigger: 'first view', refreshed_at: usage.generated_at };
}
