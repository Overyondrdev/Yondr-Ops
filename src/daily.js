// The daily jobs that ride on the nightly backup cron (03:17 UTC, no extra cron trigger; Workers Free allows 5 per
// account and this Worker keeps using 3):
//   1. backups (src/backups.js)
//   2. on the 1st of the month: the restore drill (src/drill.js; setting restore_drill_enabled)
//   3. key-expiry alerts (src/keys.js)
//   4. on the first weekday of Jan/Apr/Jul/Oct: the quarterly access review issue (src/review.js)
//   5. on Sundays: the encrypted offsite copy of the latest backups to the second Cloudflare account (src/offsite.js)
//   6. on Mondays, BEFORE the backups (whose weekly digest includes it): the weekly ideas roll-up (src/ideas.js)
//   7. the Usage snapshot: counts and durations per portal, read-only (src/usage.js)
//   8. the "Still valid?" check of open feedback whose repository changed (src/validity.js; at most 8 a day)
//   9. retention of ops' own bookkeeping: check_history (35 days), error stats (8 days)
// Each step is independent: one failing doesn't stop the others.
import { runBackups } from './backups.js';
import { runDrills } from './drill.js';
import { pruneErrors } from './errors.js';
import { isOffsiteDay, runOffsite } from './offsite.js';
import { checkKeys, seedKeys } from './keys.js';
import { maybeWeeklyIdeas } from './ideas.js';
import { maybeQuarterlyReview } from './review.js';
import { ensureSchema } from './schema.js';
import { getSettings } from './settings.js';
import { pruneHistory } from './status.js';
import { snapshotUsage } from './usage.js';
import { dailyValidity } from './validity.js';

/** The 1st of the month (UTC). Pure. */
export const isDrillDay = (nowMs) => new Date(nowMs).getUTCDate() === 1;

export async function runDaily(env, { nowMs = Date.now(), backups = runBackups, offsite = runOffsite } = {}) {
  await ensureSchema(env.DB);
  const out = {};
  const step = async (name, fn) => { try { out[name] = await fn(); } catch (e) { console.error(`daily: ${name} failed`, e && e.stack); out[name] = { error: String(e && e.message) }; } };
  await step('ideas', () => maybeWeeklyIdeas(env, { nowMs }));
  await step('backups', () => backups(env, { nowMs }));
  const settings = await getSettings(env.DB);
  if (isDrillDay(nowMs) && settings.restore_drill_enabled) await step('drill', () => runDrills(env, { nowMs, settings, triggeredBy: 'monthly' }));
  if (isOffsiteDay(nowMs)) await step('offsite', () => offsite(env, { nowMs }));
  await step('keys', async () => { await seedKeys(env.DB, nowMs); return checkKeys(env, { nowMs, settings }); });
  await step('review', () => maybeQuarterlyReview(env, { nowMs, settings }));
  await step('usage', async () => { await snapshotUsage(env, { nowMs, trigger: 'daily' }); return true; });
  await step('validity', () => dailyValidity(env, { nowMs }));
  await step('retention', async () => { await pruneHistory(env.DB, nowMs); await pruneErrors(env.DB, nowMs); return true; });
  return out;
}
