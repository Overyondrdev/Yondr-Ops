// Owner approval of automatic fixes (owner's decision, 2 Dec 2026: docs/OPERATIONS.md §6.3 in overyondr-website-v1).
// An auto-fix pull request never merges by itself. When the repository's autofix-guard passes it reports
// "awaiting_approval" (src/autofix.js); owners are alerted (autofix_awaiting_approval, reminder every 24 hours) and decide
// in the Auto-fixes tab:
//   Approve and publish  owners only, confirmed, audited. Ops turns on auto-merge (squash) with GITHUB_TOKEN, pinned to
//                        the commit the owner saw; if GitHub could merge straight away ("clean"), Ops merges it now.
//                        From then on the fix continues as before: merge → deploy → verification → revert available.
//                        Portals whose normal process is staging first (AUTOFIX_TARGETS[repo].staging): the owner also
//                        confirms they tried the fix's branch on the staging twin (staging_checked; audited).
//   Reject               owners only, confirmed, audited. Ops closes the pull request with a short comment; the fix is
//                        "owner_rejected" and an Ops issue hands the bug to a person.
// The 5-minute auto-fix run (src/verify.js) also finds open auto-fix pull requests whose checks passed but that never
// reached "awaiting_approval" (a lost guard report, or a fix opened before this flow) and moves them there.
import { ownerEmails } from './alerts.js';
import { addEvent, alertFor } from './autofix.js';
import { AUTOFIX_TARGETS, DASHBOARD_URL } from './checks.js';
import { enableAutoMerge, gh } from './github.js';
import { issueForAutofix } from './issues.js';
import { CLOSED, syncFeedback } from './feedbackloop.js';
import { syncProgress } from './implement.js';
import { getSettings } from './settings.js';

const DAY = 86_400_000;
export const REMIND_AFTER_MS = DAY;
const FEEDBACK = 'https://feedback.overyondrdev.com';
const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale']);

const prNumber = (url) => { const m = /\/pull\/(\d+)/.exec(url || ''); return m ? Number(m[1]) : null; };
const branchOf = (entry) => `autofix/ops-${entry.id}`;

/** Staging first (the portal's normal process): where and how to try the fix before approving it, or null. Pure. */
export function stagingOf(entry) {
  const url = (AUTOFIX_TARGETS[entry.repo] || {}).staging;
  if (!url) return null;
  return { url, branch: branchOf(entry), how: `Deploy the branch ${branchOf(entry)} to staging (\`npm run deploy:staging\` in ${entry.repo}, with Cloudflare access) and try it on ${url}.` };
}

export function itemOf(entry) {
  try { return entry.payload ? JSON.parse(entry.payload) : {}; } catch { return {}; }
}

/** The pull request's checks in one word. Pure. runs: GitHub check runs ({ name, status, conclusion, html_url }). */
export function checksSummary(runs) {
  // Only the latest run of each check counts, as on GitHub: a run cancelled because a newer run of the same check
  // replaced it (e.g. a second "guard" run after the label event) must not block approval. Latest = highest id; with
  // no ids, the first one listed (GitHub lists newest first).
  const latest = new Map();
  for (const r of runs || []) {
    const prev = latest.get(r.name);
    if (!prev || (Number(r.id) || 0) > (Number(prev.id) || 0)) latest.set(r.name, r);
  }
  const list = [...latest.values()].map((r) => ({ name: r.name, status: r.status, conclusion: r.conclusion || null, url: r.html_url || null }));
  let state = list.length ? 'passed' : 'none';
  if (list.some((r) => r.status !== 'completed')) state = 'pending';
  if (list.some((r) => r.status === 'completed' && FAILED.has(r.conclusion))) state = 'failed';
  return { state, runs: list };
}

/**
 * Should a fix that is still "pr_open" be waiting for approval? Pure. Yes when its pull request is open, has no
 * auto-merge, every check passed and the auto-fix guard ("guard") is among them.
 */
export function needsApproval(entry, pr, checks) {
  return entry.status === 'pr_open' && !!pr && pr.state === 'open' && !pr.merged && !pr.auto_merge && !pr.draft &&
    checks.state === 'passed' && checks.runs.some((r) => r.name === 'guard' && r.conclusion === 'success');
}

/** The alert text for a fix that waits for approval: what bug, which page, the pull request and where to approve. */
export function approvalAlert(entry, { reminder = false, change = null } = {}) {
  const item = itemOf(entry);
  const text = String(item.message || entry.title || '').replace(/\s+/g, ' ').trim();
  return {
    prefix: reminder ? 'Reminder: ' : '',
    detail: [
      `The bug: ${text.length > 400 ? text.slice(0, 397) + '…' : text}`,
      item.url ? `Page: ${item.url}` : null,
      entry.kind === 'implement' ? 'Requested by an owner (Implement in the feedback tool).' : null,
      change ? `The change: ${change.files} file${change.files === 1 ? '' : 's'}, +${change.additions} −${change.deletions}${change.names.length ? ` (${change.names.join(', ')})` : ''}.` : null,
      change && change.files_url ? `See the change: ${change.files_url}` : null,
      stagingOf(entry) ? `Staging first: ${stagingOf(entry).how} Approving asks you to confirm that.` : null,
      reminder && entry.awaiting_at ? `Waiting since ${entry.awaiting_at.slice(0, 16).replace('T', ' ')} UTC.` : null,
      `Approve or reject it here: ${DASHBOARD_URL}/#autofix/${entry.id}`,
    ].filter(Boolean).join('\n'),
    done: 'The fix passed its checks. Nothing goes live until an owner clicks "Approve and publish" in Ops (or "Reject").',
  };
}

/** GET /api/autofix/:id/approval: what the owner needs to decide. Live from GitHub (GITHUB_TOKEN). */
export async function approvalDetails(env, entry) {
  const item = itemOf(entry);
  const bug = {
    title: item.title || entry.title, message: item.message || null, url: item.url || null, page_title: item.page_title || null,
    expected: item.expected || null, actual: item.actual || null,
    screenshots: (item.screenshots || []).filter((s) => /^\/api\/attachments\/[\w-]{1,64}$/.test(s)).map((s) => FEEDBACK + s),
    feedback_url: entry.feedback_id ? `${FEEDBACK}/admin#item-${entry.feedback_id}` : null,
    // The feedback item was closed (Done / Won't do) or deleted while this fix waited (src/feedbackloop.js).
    feedback_closed: entry.feedback_closed_at ? { at: entry.feedback_closed_at, as: entry.feedback_closed_as, label: CLOSED[entry.feedback_closed_as] || entry.feedback_closed_as } : null,
  };
  const staging = stagingOf(entry);
  const n = prNumber(entry.pr_url);
  if (!n) return { bug, staging, pr: null, checks: null, error: 'No pull request recorded for this fix.' };
  if (!env.GITHUB_TOKEN) return { bug, staging, pr: null, checks: null, error: 'The GITHUB_TOKEN secret is not set, so ops cannot read the pull request.' };
  try {
    const pr = await gh(env, 'GET', `/repos/${entry.repo}/pulls/${n}`);
    const [files, runs] = await Promise.all([
      gh(env, 'GET', `/repos/${entry.repo}/pulls/${n}/files?per_page=30`),
      gh(env, 'GET', `/repos/${entry.repo}/commits/${pr.head.sha}/check-runs?per_page=50`),
    ]);
    return {
      bug,
      staging,
      pr: {
        number: pr.number, html_url: pr.html_url, files_url: `${pr.html_url}/files`, state: pr.state, merged: !!pr.merged, draft: !!pr.draft,
        head_sha: pr.head.sha, auto_merge: !!pr.auto_merge, additions: pr.additions, deletions: pr.deletions, changed_files: pr.changed_files,
        files: (Array.isArray(files) ? files : []).map((f) => ({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions })),
      },
      checks: checksSummary(runs.check_runs),
    };
  } catch (e) {
    return { bug, staging, pr: null, checks: null, error: `Couldn't read the pull request from GitHub (${e.message}).` };
  }
}

const audit = (db, actor, action, detail) =>
  db.prepare('INSERT INTO audit (actor, action, detail, created_at) VALUES (?, ?, ?, ?)').bind(actor, action, JSON.stringify(detail), new Date().toISOString()).run();

/** POST /api/autofix/:id/approve (owners, CSRF): "Approve and publish". head_sha: the commit the owner looked at. */
export async function approveAutofix(env, id, actor, { head_sha: seen, confirm_closed: confirmClosed = false, staging_checked: stagingChecked = false } = {}) {
  const db = env.DB;
  const entry = await db.prepare('SELECT * FROM autofixes WHERE id = ?').bind(id).first();
  if (!entry) return { status: 404, body: { error: 'No such auto-fix.' } };
  if (entry.status !== 'awaiting_approval') return { status: 409, body: { error: `Only fixes waiting for approval can be approved (this one is "${entry.status}").` } };
  // Its feedback item was closed or deleted: publishing needs the owner to say so explicitly (the safe default is Reject).
  if (entry.feedback_closed_at && !confirmClosed) {
    return { status: 409, body: { error: `The feedback item was ${entry.feedback_closed_as === 'deleted' ? 'deleted' : `closed as ${CLOSED[entry.feedback_closed_as] || entry.feedback_closed_as}`} on ${entry.feedback_closed_at.slice(0, 10)}. Reject the fix, or confirm that you still want to publish it.`, feedback_closed: true } };
  }
  // Staging first where the portal's normal process requires it: the owner confirms they tried it there.
  const staging = stagingOf(entry);
  if (staging && stagingChecked !== true) {
    return { status: 409, body: { error: `This portal goes to staging first. ${staging.how} Then confirm that you tried it there.`, staging: true } };
  }
  if (!env.GITHUB_TOKEN) return { status: 409, body: { error: 'The GITHUB_TOKEN secret is not set, so ops cannot turn on auto-merge.' } };
  const n = prNumber(entry.pr_url);
  if (!n) return { status: 409, body: { error: 'No pull request recorded for this fix.' } };
  let pr; let checks;
  try {
    pr = await gh(env, 'GET', `/repos/${entry.repo}/pulls/${n}`);
    checks = checksSummary((await gh(env, 'GET', `/repos/${entry.repo}/commits/${pr.head.sha}/check-runs?per_page=50`)).check_runs);
  } catch (e) { return { status: 502, body: { error: `Couldn't read the pull request from GitHub (${e.message}).` } }; }
  if (pr.merged) return { status: 409, body: { error: 'The pull request is already merged.' } };
  if (pr.state !== 'open') return { status: 409, body: { error: 'The pull request is closed.' } };
  if (seen && seen !== pr.head.sha) return { status: 409, body: { error: 'The pull request changed since you opened it. Reload and look again.' } };
  if (checks.state === 'failed') return { status: 409, body: { error: 'A check failed on this pull request, so it can\'t be published.' } };

  const now = new Date().toISOString();
  const claim = await db.prepare("UPDATE autofixes SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ? AND status = 'awaiting_approval'")
    .bind(actor, now, now, id).run();
  if (!claim.meta || !claim.meta.changes) return { status: 409, body: { error: 'Someone else decided on this fix a moment ago. Reload.' } };
  const sha = pr.head.sha;
  let mode;
  let mergeSha = null;
  const mergeNow = async () => {
    const r = await gh(env, 'PUT', `/repos/${entry.repo}/pulls/${n}/merge`, { merge_method: 'squash', sha, commit_title: `${pr.title} (#${n})` });
    mergeSha = r.sha || null;
    mode = 'merged';
  };
  try {
    if (pr.mergeable_state === 'clean') await mergeNow();
    else {
      try { await enableAutoMerge(env, pr.node_id, { expectedHeadOid: sha }); mode = 'auto_merge'; }
      catch (e) { if (/clean status/i.test(e.message)) await mergeNow(); else throw e; }
    }
  } catch (e) {
    await db.prepare("UPDATE autofixes SET status = 'awaiting_approval', approved_by = NULL, approved_at = NULL, updated_at = ? WHERE id = ? AND status = 'approved'")
      .bind(new Date().toISOString(), id).run();
    await addEvent(db, id, actor, 'awaiting_approval', `Approval didn't go through: GitHub said ${e.message}. Still waiting for approval.`);
    return { status: 502, body: { error: `GitHub refused: ${e.message}` } };
  }
  await addEvent(db, id, actor, 'approved', mode === 'merged'
    ? `Approved and published by an owner: pull request #${n} merged (squash${mergeSha ? `, ${mergeSha.slice(0, 7)}` : ''}). Ops now watches the deploy and the site.`
    : `Approved and published by an owner: auto-merge (squash) is on for #${n} at ${sha.slice(0, 7)}; it merges once the required checks pass.`);
  if (mode === 'merged' && mergeSha && /^[0-9a-f]{40}$/i.test(mergeSha)) {
    await db.prepare("UPDATE autofixes SET status = 'merged', merge_sha = ?, merged_at = COALESCE(merged_at, ?), updated_at = ? WHERE id = ? AND status = 'approved'")
      .bind(mergeSha.toLowerCase(), now, now, id).run();
    await addEvent(db, id, 'yondr-ops', 'merged', `Merged (${mergeSha.slice(0, 7)}). Watching the deploy and the site.`);
  }
  // No names in GitHub: the repositories are public.
  await gh(env, 'POST', `/repos/${entry.repo}/issues/${n}/comments`, { body: `Approved by an owner in Yondr Ops (${DASHBOARD_URL}/#autofix/${id}) for commit ${sha.slice(0, 7)}.` })
    .catch((e) => console.error('approve comment failed', e.message));
  await audit(db, actor, 'autofix.approve', { id, pr: entry.pr_url, head_sha: sha, mode, ...(entry.feedback_closed_at ? { feedback_closed: entry.feedback_closed_as } : {}),
    ...(staging ? { staging_checked: true } : {}) });
  await syncProgress(env, await db.prepare('SELECT * FROM autofixes WHERE id = ?').bind(id).first());
  return { status: 200, body: { ok: true, mode, merge_sha: mergeSha } };
}

/** POST /api/autofix/:id/reject (owners, CSRF): close the pull request; a person takes the bug. */
export async function rejectAutofix(env, id, actor, { reason } = {}) {
  const db = env.DB;
  const entry = await db.prepare('SELECT * FROM autofixes WHERE id = ?').bind(id).first();
  if (!entry) return { status: 404, body: { error: 'No such auto-fix.' } };
  if (entry.status !== 'awaiting_approval') return { status: 409, body: { error: `Only fixes waiting for approval can be rejected (this one is "${entry.status}").` } };
  const why = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
  const now = new Date().toISOString();
  const claim = await db.prepare("UPDATE autofixes SET status = 'owner_rejected', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'").bind(now, id).run();
  if (!claim.meta || !claim.meta.changes) return { status: 409, body: { error: 'Someone else decided on this fix a moment ago. Reload.' } };
  await addEvent(db, id, actor, 'owner_rejected', `Rejected by an owner${why ? `: ${why}` : '.'} The pull request is closed; a person fixes the bug.`);
  const n = prNumber(entry.pr_url);
  let closed = false;
  if (n && env.GITHUB_TOKEN) {
    try {
      // The owner's reason stays in Ops: the repositories are public.
      await gh(env, 'POST', `/repos/${entry.repo}/issues/${n}/comments`, { body: `Rejected by an owner in Yondr Ops (${DASHBOARD_URL}/#autofix/${id}). This fix will not be merged; a person takes the bug over.` });
      await gh(env, 'PATCH', `/repos/${entry.repo}/pulls/${n}`, { state: 'closed' });
      closed = true;
      await addEvent(db, id, 'yondr-ops', null, `Closed pull request #${n}.`);
    } catch (e) {
      await addEvent(db, id, 'yondr-ops', null, `Couldn't close pull request #${n} (${e.message}). Close it in GitHub; it won't merge without approval.`);
    }
  }
  const updated = await db.prepare('SELECT * FROM autofixes WHERE id = ?').bind(id).first();
  await issueForAutofix(env, updated, 'autofix_rejected', { settings: await getSettings(db), detail: why ? `Owner's reason: ${why}` : undefined })
    .catch((e) => console.error('reject issue failed', e && e.stack));
  await audit(db, actor, 'autofix.reject', { id, pr: entry.pr_url, closed });
  // The feedback item goes back to In review with a comment (src/feedbackloop.js; never throws).
  await syncFeedback(env, updated, 'rejected');
  // Ops' own progress_state ends at "rejected" once the item has heard (src/implement.js; never throws).
  await syncProgress(env, await db.prepare('SELECT * FROM autofixes WHERE id = ?').bind(id).first());
  return { status: 200, body: { ok: true, closed } };
}

/**
 * Tell the owners a fix waits for approval. approval_reminded_at = when an owner was last actually told: it stays NULL
 * while every owner is in quiet hours (the alert is held back), so the 5-minute run tries again until one is reached.
 * Returns true when an owner (or, with no owners known, anyone) got it.
 */
export async function notifyApproval(env, entry, settings, { reminder = false, nowMs = Date.now() } = {}) {
  // The diff summary (files, +/− lines, the Files tab) in the alert itself, when GitHub answers; never blocks the alert.
  let change = null;
  if (env.GITHUB_TOKEN && prNumber(entry.pr_url)) {
    const d = await approvalDetails(env, entry).catch(() => null);
    if (d && d.pr) change = { files: d.pr.changed_files ?? d.pr.files.length, additions: d.pr.additions ?? 0, deletions: d.pr.deletions ?? 0,
      names: d.pr.files.slice(0, 5).map((f) => f.filename), files_url: d.pr.files_url };
  }
  const sent = await alertFor(env, entry, 'autofix_awaiting_approval', settings, { ...approvalAlert(entry, { reminder, change }), nowMs });
  const to = (sent && sent.email) || [];
  const owners = await ownerEmails(env).catch(() => new Set());
  const reached = owners.size ? to.some((e) => owners.has(e)) : to.length > 0;
  if (reached) await env.DB.prepare('UPDATE autofixes SET approval_reminded_at = ? WHERE id = ?').bind(new Date(nowMs).toISOString(), entry.id).run();
  return reached;
}

/**
 * The 5-minute auto-fix run: tell owners about fixes whose alert was held back by quiet hours, and remind them every
 * 24 hours about fixes still waiting for approval.
 */
export async function remindApprovals(env, { nowMs = Date.now(), settings } = {}) {
  const db = env.DB;
  const cutoff = new Date(nowMs - REMIND_AFTER_MS).toISOString();
  const { results } = await db.prepare(`SELECT * FROM autofixes WHERE status = 'awaiting_approval'
    AND (approval_reminded_at IS NULL OR approval_reminded_at < ?) ORDER BY id LIMIT 10`).bind(cutoff).all();
  let n = 0;
  for (const e of results) {
    if (await notifyApproval(env, e, settings || await getSettings(db), { reminder: !!e.approval_reminded_at, nowMs })) n++;
  }
  return n;
}

/** Fixes waiting for approval (Overview, digest). */
export async function awaitingList(db) {
  const { results } = await db.prepare("SELECT id, title, repo, project, severity, awaiting_at, updated_at FROM autofixes WHERE status = 'awaiting_approval' ORDER BY id").all();
  return results;
}
