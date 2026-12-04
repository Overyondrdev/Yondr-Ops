// Feedback ↔ auto-fix loop (README "Auto-fix" → "Feedback loop").
//
// Feedback → Ops (closure): the feedback tool reports when an item is closed (Done / Won't do), deleted or reopened
// (POST /api/autofix/feedback, reason "status" / "deleted", src/triage.js calls feedbackStatusChange here). The SAFE rule:
//   - a fix that hasn't started (queued / triaged) is CANCELLED: nothing was sent anywhere yet;
//   - a fix under way (fixing / pr_open / checks_failed / awaiting_approval / approved) is only MARKED (feedback_closed_at)
//     and the owners get `autofix_feedback_closed`: they decide (Reject in Ops). Ops never merges, closes or reverts
//     anything by itself because of it. Approving a fix whose feedback was closed needs an extra confirmation;
//   - finished fixes only get a timeline note;
//   - reopened: a cancelled fix is triaged again (the normal rules), a marked one is unmarked.
//
// Ops → feedback (outcome): when a fix is verified, reverted or rejected by an owner, Ops updates the feedback item through
// the feedback tool's own API (POST https://feedback.overyondrdev.com/api/ops/autofix over the service binding FEEDBACK,
// X-Ops-Token = OPS_INGEST_TOKEN, X-Yondr-Feedback: 1, Origin: ops) — never by writing FEEDBACK_DB. The feedback tool
// sets Done (verified) or In review (reverted / rejected) with an automatic comment, once per fix and event. Every call
// is in the fix's timeline and the audit log; a failed call is retried by the 5-minute auto-fix run (feedback_sync_pending).
import { recordFeedbackProbe } from './deep.js';
import { addEvent, alertFor } from './autofix.js';
import { OPS_ORIGIN } from './people.js';

export const FEEDBACK_OPS_URL = 'https://feedback.overyondrdev.com/api/ops/';
// Later (parked) and Rejected (not actionable) are owner decisions in the feedback tool (4 Dec 2026): they stop a fix that
// hasn't started, like Done and Won't do.
export const CLOSED = { done: 'Done', wont_do: 'Won’t do', later: 'Later', rejected: 'Rejected', already_fixed: 'Already fixed', deleted: 'deleted' };
const NOT_STARTED = new Set(['queued', 'triaged']);
const UNDER_WAY = new Set(['fixing', 'pr_open', 'checks_failed', 'awaiting_approval', 'approved']);
export const SYNC_EVENTS = ['verified', 'reverted', 'rejected'];

/**
 * What a feedback status change does to the fix. Pure.
 * @param entry  the autofixes row (or null), status: the item's new status
 * @returns { action: 'cancel' | 'mark' | 'note' | 'reopen' | 'unmark' | 'retriage' | 'none', message? }
 */
export function closureAction(entry, status) {
  const closed = Object.prototype.hasOwnProperty.call(CLOSED, status);
  if (!entry) return { action: closed ? 'none' : 'retriage' };
  const as = closed ? CLOSED[status] : null;
  if (closed) {
    if (entry.status === 'cancelled') return { action: 'none' };
    if (NOT_STARTED.has(entry.status)) return { action: 'cancel', message: `Feedback item #${entry.feedback_id} was ${status === 'deleted' ? 'deleted' : `closed (${as})`} in the feedback tool: cancelled. Nothing had started.` };
    if (UNDER_WAY.has(entry.status)) {
      if (entry.feedback_closed_as === status) return { action: 'none' };
      return { action: 'mark', message: `Feedback item #${entry.feedback_id} was ${status === 'deleted' ? 'deleted' : `closed (${as})`} in the feedback tool while this fix is ${entry.status.replace('_', ' ')}. Nothing was stopped automatically: an owner decides (Reject in Ops if it is no longer wanted).` };
    }
    return { action: 'note', message: `Feedback item #${entry.feedback_id} was ${status === 'deleted' ? 'deleted' : `closed (${as})`} in the feedback tool. This fix is already ${entry.status.replace('_', ' ')}; nothing changes.` };
  }
  if (entry.status === 'cancelled') return { action: 'retriage' };
  if (entry.feedback_closed_at) return { action: 'unmark', message: `Feedback item #${entry.feedback_id} was reopened (${status}) in the feedback tool.` };
  return { action: 'none' };
}

/**
 * Apply a closure or reopening (called by triageFeedback for reason "status" / "deleted", or any report whose status
 * is closed). Returns null when the normal triage should run instead (retriage), else the ingest answer.
 */
export async function feedbackStatusChange(env, item, { settings, nowMs = Date.now() } = {}) {
  const db = env.DB;
  const entry = await db.prepare('SELECT * FROM autofixes WHERE feedback_id = ? ORDER BY id DESC LIMIT 1').bind(item.feedback_id).first();
  const a = closureAction(entry, item.status);
  if (a.action === 'retriage') return null;
  const now = new Date(nowMs).toISOString();
  if (a.action === 'cancel') {
    const r = await db.prepare("UPDATE autofixes SET status = 'cancelled', feedback_closed_at = ?, feedback_closed_as = ?, updated_at = ? WHERE id = ? AND status = ?")
      .bind(now, item.status, now, entry.id, entry.status).run();
    if (r.meta && r.meta.changes) await addEvent(db, entry.id, 'yondr-feedback', 'cancelled', a.message);
  } else if (a.action === 'mark') {
    await db.prepare('UPDATE autofixes SET feedback_closed_at = ?, feedback_closed_as = ?, updated_at = ? WHERE id = ?').bind(now, item.status, now, entry.id).run();
    await addEvent(db, entry.id, 'yondr-feedback', null, a.message);
    await alertFor(env, { ...entry, feedback_closed_as: item.status }, 'autofix_feedback_closed', settings, {
      detail: `${a.message}\nThe fix is "${entry.status}".`,
      done: entry.status === 'awaiting_approval' ? 'Nothing was merged or closed. Open it in Ops and Reject it if it is no longer wanted.'
        : 'Nothing was stopped. When it reaches "Waiting for approval", Reject it if it is no longer wanted.',
      nowMs,
    });
  } else if (a.action === 'note') {
    await addEvent(db, entry.id, 'yondr-feedback', null, a.message);
  } else if (a.action === 'unmark') {
    await db.prepare('UPDATE autofixes SET feedback_closed_at = NULL, feedback_closed_as = NULL, updated_at = ? WHERE id = ?').bind(now, entry.id).run();
    await addEvent(db, entry.id, 'yondr-feedback', null, a.message);
  }
  const updated = entry ? await db.prepare('SELECT * FROM autofixes WHERE id = ?').bind(entry.id).first() : null;
  return { status: 200, body: { ok: true, autofix: updated, decision: a.action } };
}

// ------------------------------------------------------------------------------------------- Ops → feedback

export async function callFeedback(env, path, payload) {
  const req = new Request(FEEDBACK_OPS_URL + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ops-token': env.OPS_INGEST_TOKEN, 'x-yondr-feedback': '1', origin: OPS_ORIGIN, 'user-agent': 'yondr-ops' },
    body: JSON.stringify(payload || {}),
  });
  const res = env.FEEDBACK ? await env.FEEDBACK.fetch(req) : await fetch(req, { signal: AbortSignal.timeout(10_000) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const RESULT = { done: 'Done', reviewing: 'In review' };

/**
 * Tell the feedback tool what happened to a fix (verified | reverted | rejected). Never throws. A network error or a
 * 5xx leaves feedback_sync_pending set, so the 5-minute run tries again; 4xx (e.g. the item was deleted) gives up.
 */
export async function syncFeedback(env, entry, event, { nowMs = Date.now() } = {}) {
  const db = env.DB;
  if (!entry || !entry.feedback_id || !SYNC_EVENTS.includes(event)) return { ok: false, skipped: 'no feedback item' };
  if (!env.OPS_INGEST_TOKEN) {
    await addEvent(db, entry.id, 'yondr-ops', null, `Feedback item #${entry.feedback_id} not updated: the OPS_INGEST_TOKEN secret is not set.`).catch(() => {});
    return { ok: false, skipped: 'no token' };
  }
  const liveSince = entry.deployed_at || entry.merged_at || null;
  const payload = { feedback_id: entry.feedback_id, autofix_id: entry.id, event, ...(event === 'verified' && liveSince ? { live_since: liveSince } : {}) };
  let r;
  try { r = await callFeedback(env, 'autofix', payload); } catch (e) { r = { status: 0, data: { error: e.message } }; }
  const now = new Date(nowMs).toISOString();
  const audit = (result) => db.prepare('INSERT INTO audit (actor, action, detail, created_at) VALUES (?, ?, ?, ?)')
    .bind('yondr-ops', 'feedback.autofix_sync', JSON.stringify({ autofix_id: entry.id, feedback_id: entry.feedback_id, event, result }), now).run();
  if (r.status === 200) {
    await db.prepare('UPDATE autofixes SET feedback_sync_pending = NULL WHERE id = ?').bind(entry.id).run();
    const st = r.data && r.data.status;
    await addEvent(db, entry.id, 'yondr-ops', null, r.data && r.data.duplicate ? `Feedback item #${entry.feedback_id} was already updated for this (${event}).`
      : `Feedback item #${entry.feedback_id} updated in the feedback tool: ${RESULT[st] ? `status ${RESULT[st]}` : `status left as "${st}"`}, with an automatic ${r.data && r.data.comment === 'internal' ? 'internal note' : 'comment for the author'}.`);
    await audit('done');
    return { ok: true, status: st };
  }
  const retry = r.status === 0 || r.status >= 500 || r.status === 429;
  await db.prepare('UPDATE autofixes SET feedback_sync_pending = ? WHERE id = ?').bind(retry ? event : null, entry.id).run();
  const why = (r.data && r.data.error) || `HTTP ${r.status}`;
  await addEvent(db, entry.id, 'yondr-ops', null, `Couldn't update feedback item #${entry.feedback_id} (${event}): ${why}.${retry ? ' Ops tries again in 5 minutes.' : ''}`);
  await audit(`failed (${r.status}): ${why}`);
  return { ok: false, retry, error: why };
}

/** The 5-minute auto-fix run: retry feedback updates that failed, and let the feedback tool send waiting author emails. */
export async function runFeedbackLoop(env, { nowMs = Date.now(), limit = 5 } = {}) {
  const out = { retried: 0, emails: null };
  if (!env.OPS_INGEST_TOKEN) return out;
  const { results } = await env.DB.prepare('SELECT * FROM autofixes WHERE feedback_sync_pending IS NOT NULL ORDER BY updated_at LIMIT ?').bind(limit).all();
  for (const e of results) { await syncFeedback(env, e, e.feedback_sync_pending, { nowMs }); out.retried++; }
  if (env.FEEDBACK) {
    // Its answer is also the deep check deep:feedback (src/deep.js): the handler reads the feedback tool's database.
    const started = Date.now();
    try {
      const r = await callFeedback(env, 'notify', {});
      out.emails = r.status === 200 ? r.data : { status: r.status };
      await recordFeedbackProbe(env.DB, { status: r.status, ms: Date.now() - started }, nowMs);
    } catch (e) {
      out.emails = { error: e.message };
      await recordFeedbackProbe(env.DB, { status: 0, ms: Date.now() - started, error: e.message }, nowMs);
    }
  }
  return out;
}
