// The Yondr people directory (sign-in Worker yondr-auth, KV namespace `yondr-directory`, synced from the Yondr Team
// Contact List 4 times a day; overyondr-website-v1 auth/README.md "People directory"). Ops only READS it, through the
// DIRECTORY binding: never put, delete or anything else that writes (scripts/check.mjs enforces it). The status
// endpoint on auth.overyondrdev.com needs a signed-in session, which the monitor doesn't have, so ops reads the KV.
//   directory:meta  { ok, error, guard, last_ok, last_attempt, active, inactive, skipped_rows, history,
//                     last_change: { at, added[], removed[], changed[] },  (emails only, no names)
//                     source, source_since, last_attempt_source, with_team, teams }  source = who fed the stored list last:
//                     'service-account' (yondr-auth's own sync, DIRECTORY_SA_KEY) or 'owner-connector' (the scheduled
//                     Claude task through the owner's Google connection)
//   with_team / teams = how many people have a team set and how many teams (counts; the sheet's optional Team column)
//   directory:v1    { updated, people: [{ name, email, title, team?, manager?, active }] }  (read only to name people in the digest)
// evaluateDirectory() and directoryDigestLine() are pure (tested); the rest only reads.
import { DIRECTORY } from './checks.js';

export const KV_META = 'directory:meta';
export const KV_DATA = 'directory:v1';
const ID = 'directory:sync';
const SITE = 'People directory';
const HOUR = 3_600_000;

const hoursAgo = (iso, nowMs) => Math.max(0, Math.round((nowMs - Date.parse(iso)) / HOUR));
const utc = (iso) => `${String(iso).slice(0, 16).replace('T', ' ')} UTC`;
const SOURCES = { 'service-account': 'the service account', 'owner-connector': "the owner's Google connection (scheduled Claude task)" };
/** Who fed the directory last, in words. Pure. */
export const sourceLabel = (meta) => (meta && SOURCES[meta.source]) || (meta && meta.source) || 'unknown';
const via = (meta) => (meta && meta.source ? ` via ${sourceLabel(meta)}` : '');
/** When the service account tried and failed while the list still comes from the owner's connection. */
const attemptNote = (meta) => (meta && meta.last_attempt_source && meta.last_attempt_source !== meta.source
  ? ` (this attempt: ${sourceLabel({ source: meta.last_attempt_source })}; the list still comes from ${sourceLabel(meta)})` : '');

/** " (12 with a team)": how many people have a team set (sheet's optional Team column; counts only, no names). Empty
 *  when the sign-in Worker doesn't report it yet. */
export const withTeam = (meta) => (meta && typeof meta.with_team === 'number' ? ` (${meta.with_team} with a team)` : '');

/** The sync status as a check result. meta = the parsed directory:meta value (null if missing). */
export function evaluateDirectory(meta, nowMs, cfg = DIRECTORY) {
  const base = { id: ID, site: SITE };
  const error = meta && meta.error ? String(meta.error) : '';
  if (!meta || !meta.last_ok || /not set up/i.test(error)) {
    return { ...base, ok: null, detail: /not set up/i.test(error) || !error ? 'Directory not set up yet (service account key missing).'
      : `Directory not set up yet: it has never synced. Last attempt: ${error}` };
  }
  if (meta.guard) {
    return { ...base, ok: false, event: 'config_drift', severity: 'warning', fingerprint: 'guard',
      title: 'People directory update held back',
      detail: `The latest sync of the Yondr Team Contact List was not applied because too many people would have been removed at once. ${error} The directory still has the list from ${utc(meta.last_ok)}.` };
  }
  if (meta.ok === false) {
    return { ...base, ok: false, event: 'config_drift', severity: 'warning', fingerprint: 'error',
      title: 'People directory sync is failing',
      detail: `The latest sync of the Yondr Team Contact List failed${attemptNote(meta)}: ${error || 'no reason given'} Last good sync: ${utc(meta.last_ok)}${via(meta)}. Name and email autofill still uses that list.` };
  }
  const age = hoursAgo(meta.last_ok, nowMs);
  if (nowMs - Date.parse(meta.last_ok) > cfg.staleHours * HOUR) {
    return { ...base, ok: false, event: 'config_drift', severity: 'warning', fingerprint: 'stale',
      title: 'People directory is out of date',
      detail: `The directory last synced ${age} hours ago (${utc(meta.last_ok)}${via(meta)}); it should sync 4 times a day. ${meta.source === 'owner-connector' ? "Check the scheduled Claude task and the owner's Google Sheets connection." : "Check the yondr-auth Worker's cron and logs."}` };
  }
  const skipped = (meta.skipped_rows || []).length;
  return { ...base, ok: true, detail: `${meta.active ?? '?'} people${withTeam(meta)}, last updated ${utc(meta.last_ok)}${via(meta)}${skipped ? ` (${skipped} sheet row${skipped > 1 ? 's' : ''} without a valid work email skipped)` : ''}.` };
}

/** Digest line(s): people count, and who was added/removed since the previous digest. Pure. Names, never in issues. */
export function directoryDigestLine(meta, people, sinceIso) {
  if (!meta || !meta.last_ok) return ['Directory: not set up yet.'];
  const status = meta.guard ? ' Last update held back (too many removals).' : meta.ok === false ? ' Last sync failed.' : '';
  const lines = [`Directory: ${meta.active ?? '?'} people${withTeam(meta)}${meta.source ? `, via ${sourceLabel(meta)}` : ''}.${status}`];
  const c = meta.last_change;
  if (c && c.at && (!sinceIso || c.at > sinceIso)) {
    const byEmail = new Map((people || []).map((p) => [p.email, p.name]));
    const names = (list) => (list || []).map((e) => byEmail.get(e) || e);
    const short = (list) => (list.length > 10 ? `${list.slice(0, 10).join(', ')} and ${list.length - 10} more` : list.join(', '));
    const added = names(c.added);
    const removed = names(c.removed);
    if (added.length) lines.push(`• Added: ${short(added)}`);
    if (removed.length) lines.push(`• Left: ${short(removed)}`);
  }
  return lines;
}

/** directory:meta, or null (no binding or nothing stored). */
export async function readMeta(env) {
  if (!env.DIRECTORY) return null;
  return env.DIRECTORY.get(KV_META, 'json');
}

/** All people (inactive included, so people who left still have a name). */
export async function readPeople(env) {
  if (!env.DIRECTORY) return [];
  const d = await env.DIRECTORY.get(KV_DATA, 'json');
  return (d && d.people) || [];
}

export async function directoryCheck(env, nowMs = Date.now()) {
  if (!env.DIRECTORY) return { id: ID, site: SITE, ok: null, detail: 'No DIRECTORY binding (wrangler.jsonc).' };
  try {
    return evaluateDirectory(await readMeta(env), nowMs);
  } catch (e) {
    return { id: ID, site: SITE, ok: null, detail: `Couldn't read the directory status: ${e && e.message}` };
  }
}

/** For the Overview: one line. */
export async function directorySummary(env, nowMs = Date.now()) {
  if (!env.DIRECTORY) return { bound: false };
  const meta = await readMeta(env);
  const r = evaluateDirectory(meta, nowMs);
  return { bound: true, status: r.ok === true ? 'ok' : r.ok === false ? 'fail' : 'unknown', title: r.title || null, detail: r.detail,
    active: meta ? meta.active ?? null : null, last_ok: meta ? meta.last_ok || null : null,
    source: meta ? meta.source || null : null, source_label: meta && meta.source ? sourceLabel(meta) : null,
    with_team: meta && typeof meta.with_team === 'number' ? meta.with_team : null, teams: meta && typeof meta.teams === 'number' ? meta.teams : null };
}
