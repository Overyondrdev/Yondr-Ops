// Parked feedback (owner's decision, 4 Dec 2026). An owner can park a feedback item with "Later" in the feedback tool,
// with an optional "remind me on" date. Parked items stay out of the active queue there. On that date Ops tells the
// owners (alert `feedback_later_due`, owners always; once per item and date), at the daily digest hour.
// The feedback database is only READ here (readOnly; status = 'later', remind_on = YYYY-MM-DD). Ops' own bookkeeping
// table parked_reminders remembers who was reminded, so a reminder is never sent twice.
import { dispatch } from './alerts.js';
import { readOnly } from './readonly.js';
import { getInternal, setInternal } from './settings.js';
import { redact } from './triage.js';

export const FEEDBACK_ADMIN = 'https://feedback.overyondrdev.com/admin';
const clip = (s, n) => { const t = redact(String(s ?? '')).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/** The alert for the items that are due. Pure. */
export function parkedAlert(items) {
  const one = items.length === 1;
  return {
    type: 'feedback_later_due', kind: 'event', severity: 'info',
    title: one ? `Parked feedback is due: #${items[0].id} ${clip(items[0].title || items[0].message, 80)}` : `${items.length} parked feedback items are due`,
    detail: items.map((i) => `• #${i.id} ${clip(i.title || i.message, 120)} (${i.project || 'no project'}; remind on ${i.remind_on}): ${FEEDBACK_ADMIN}#item-${i.id}`).join('\n'),
    done: 'You parked these with Later and asked to be reminded today. Open each one and choose Implement, Deny, Reject or Later again.',
    link: one ? `${FEEDBACK_ADMIN}#item-${items[0].id}` : `${FEEDBACK_ADMIN}#later`,
  };
}

/** Once a day (first monitoring run after the digest hour): remind the owners about parked items whose date came. */
export async function remindParked(env, settings, nowMs = Date.now()) {
  if (!env.FEEDBACK_DB) return { skipped: 'no feedback database' };
  const now = new Date(nowMs);
  const today = now.toISOString().slice(0, 10);
  if (now.getUTCHours() < settings.daily_digest_hour_utc) return { skipped: 'before the digest hour' };
  if ((await getInternal(env.DB, 'last_parked_check')) === today) return { skipped: 'done today' };
  await setInternal(env.DB, 'last_parked_check', today);
  let rows;
  try {
    rows = (await readOnly(env.FEEDBACK_DB).prepare(`SELECT id, title, message, COALESCE(project, site) AS project, remind_on FROM feedback
      WHERE status = 'later' AND remind_on IS NOT NULL AND remind_on <= ? ORDER BY remind_on, id LIMIT 50`).bind(today).all()).results;
  } catch (e) {
    return { error: `couldn't read parked feedback (${e && e.message})` }; // an older feedback database without remind_on
  }
  const due = [];
  for (const r of rows) {
    const seen = await env.DB.prepare('SELECT 1 AS x FROM parked_reminders WHERE feedback_id = ? AND remind_on = ?').bind(r.id, r.remind_on).first();
    if (!seen) due.push(r);
  }
  if (!due.length) return { due: 0 };
  await dispatch(env, parkedAlert(due), { settings, nowMs });
  for (const r of due) {
    await env.DB.prepare('INSERT INTO parked_reminders (feedback_id, remind_on, sent_at) VALUES (?, ?, ?) ON CONFLICT(feedback_id, remind_on) DO NOTHING')
      .bind(r.id, r.remind_on, now.toISOString()).run();
  }
  return { due: due.length };
}
