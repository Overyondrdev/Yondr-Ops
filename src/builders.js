// Which repositories have the automatic builder right now (README "Auto-fix" → "Adding a repository").
// AUTOFIX_TARGETS[repo].workflow (src/checks.js) is true (always), false (never) or 'main': only once the repository's
// .github/workflows/autofix.yml is on main. Workflow files go through the owner's review (CODEOWNERS .github/), so a
// portal gets its builder the moment the owner merges that pull request: no Ops change or deploy needed. Until then its
// bugs and Implement requests go to a person ("Send it to the team"), exactly as for a repository without a builder.
// One GitHub read per repository per hour (cached in the settings table, key `_implement_support`, shared with
// supportsImplement in src/implement.js: the same file says whether the builder takes owner requests).
import { AUTOFIX_TARGETS } from './checks.js';
import { gh } from './github.js';
import { getInternal, setInternal } from './settings.js';

export const WORKFLOW_CACHE_MS = 3_600_000;
export const MODE_MARKER = 'yondr-ops:mode=implement';

/**
 * Does the repository have .github/workflows/autofix.yml on main (exists), and does it build owner requests (ok: it
 * reads the MODE_MARKER on line 2 of the issue)? Read from GitHub, remembered for an hour; a GitHub hiccup keeps the
 * last answer. No GITHUB_TOKEN = no builder anywhere that needs this check.
 */
export async function workflowStatus(env, repo, { nowMs = Date.now() } = {}) {
  if (!repo || !env.GITHUB_TOKEN) return { exists: false, ok: false };
  const cache = (await getInternal(env.DB, 'implement_support')) || {};
  const hit = cache[repo];
  // Older entries only knew `ok` (owner-request mode); ok implies the file exists.
  if (hit && nowMs - hit.at < WORKFLOW_CACHE_MS && (typeof hit.exists === 'boolean' || hit.ok)) return { exists: hit.exists === true || !!hit.ok, ok: !!hit.ok };
  let exists = false;
  let ok = false;
  try {
    const f = await gh(env, 'GET', `/repos/${repo}/contents/.github/workflows/autofix.yml?ref=main`);
    const text = typeof f.content === 'string' ? atob(f.content.replace(/\s+/g, '')) : '';
    exists = !!text;
    ok = text.includes(MODE_MARKER);
  } catch (e) {
    // 404 = no workflow on main (yet). Anything else: keep the last answer if there is one.
    if (!/\b404\b/.test(String(e && e.message)) && hit) return { exists: hit.exists === true || !!hit.ok, ok: !!hit.ok };
  }
  await setInternal(env.DB, 'implement_support', { ...cache, [repo]: { ok, exists, at: nowMs } });
  return { exists, ok };
}

/**
 * The repository's auto-fix target with `workflow` resolved to true/false for now (null when Ops doesn't know the
 * repository). The pure decisions (src/triage.js decide, src/implement.js decideImplement) take this.
 */
export async function targetFor(env, repo, { nowMs = Date.now(), statusFn = workflowStatus } = {}) {
  const t = repo ? AUTOFIX_TARGETS[repo] : null;
  if (!t) return null;
  if (t.workflow === true || t.workflow === false) return t;
  if (t.workflow === 'main') return { ...t, workflow: (await statusFn(env, repo, { nowMs })).exists };
  return { ...t, workflow: false };
}
