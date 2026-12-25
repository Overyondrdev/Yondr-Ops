// Repository checks (run in CI and before deploy): syntax, Wrangler safety rules, read-only use of other tools'
// databases, no personal email addresses, no secrets, nothing loaded from Squarespace. Exits non-zero with a list.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanRepo } from './secret-scan.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const problems = [];
const SKIP = new Set(['node_modules', '.git', '.wrangler']);
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    if (SKIP.has(n)) return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const files = walk(ROOT).map((p) => relative(ROOT, p)).filter((p) => p !== 'src/static.generated.js' && p !== 'package-lock.json');

// 1. Syntax
for (const f of files.filter((f) => /\.(m?js)$/.test(f))) {
  try { execFileSync(process.execPath, ['--check', join(ROOT, f)], { stdio: 'pipe' }); }
  catch (e) { problems.push(`${f}: syntax error\n${e.stderr}`); }
}

// 2. Wrangler config
const wr = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8');
if (!/"workers_dev":\s*false/.test(wr)) problems.push('wrangler.jsonc: workers_dev must be false');
if (!/"preview_urls":\s*false/.test(wr)) problems.push('wrangler.jsonc: preview_urls must be false');
if (/DEV_EMAIL/.test(wr)) problems.push('wrangler.jsonc: DEV_EMAIL must never be configured (local .dev.vars only)');
if (/"pattern":\s*"[^"]*overyondr\.com"/.test(wr)) problems.push('wrangler.jsonc: no overyondr.com routes before cutover');
if (!/"pattern":\s*"ops\.overyondrdev\.com"/.test(wr)) problems.push('wrangler.jsonc: the route must be ops.overyondrdev.com');
if (/hooks\.slack\.com|re_[A-Za-z0-9]{20,}|ghp_|github_pat_/.test(wr)) problems.push('wrangler.jsonc: looks like a secret (webhook URL or token); use `wrangler secret put`');

// 3. Session verifier copy (CI also compares it byte-for-byte with the auth Worker's source of truth)
if (!readFileSync(join(ROOT, 'src/yondr-session.js'), 'utf8').includes('Source of truth: overyondr-website-v1/auth/src/session.js'))
  problems.push('src/yondr-session.js: must be an unchanged copy of overyondr-website-v1/auth/src/session.js');

// 4. Other tools' databases are only ever read: every use must go through readOnly() (src/readonly.js).
const FOREIGN = /env\.(FEEDBACK_DB|ADS_DB|REQUESTS_DB|CARDS_DB|ASSETS_DB)\b/g;
for (const f of files.filter((f) => f.startsWith('src/') && f.endsWith('.js'))) {
  const lines = readFileSync(join(ROOT, f), 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const m of line.matchAll(FOREIGN)) {
      const ok = line.includes(`readOnly(env.${m[1]})`) || /^\s*(if \(!env\.|\/\/)/.test(line) || line.includes(`!env.${m[1]}`);
      if (!ok) problems.push(`${f}:${i + 1}: use readOnly(env.${m[1]}) — other tools' databases are read-only here`);
    }
  });
}

// 4a. The people directory (KV of the sign-in Worker) is only ever read: env.DIRECTORY only in src/directory.js, which
//     may only call get/list on it (no put, delete or other writes).
for (const f of files.filter((f) => f.startsWith('src/') && f.endsWith('.js'))) {
  const text = readFileSync(join(ROOT, f), 'utf8');
  if (f !== 'src/directory.js') {
    if (/env\.DIRECTORY\b/.test(text.replace(/^\s*\/\/.*$/gm, '').replace(/env\.DIRECTORY\)/g, ''))) problems.push(`${f}: use src/directory.js to read the DIRECTORY KV (read-only)`);
    continue;
  }
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/env\.DIRECTORY\.(\w+)/g)) if (!['get', 'list', 'getWithMetadata'].includes(m[1])) problems.push(`${f}:${i + 1}: env.DIRECTORY.${m[1]} — the directory KV is read-only here`);
    if (/\.(put|delete)\(/.test(line)) problems.push(`${f}:${i + 1}: no writes in src/directory.js (the directory KV is read-only here)`);
  });
}
if (!/"binding":\s*"DIRECTORY"/.test(wr)) problems.push('wrangler.jsonc: the read-only DIRECTORY KV binding (people directory) is missing');

// 4b. Destructive SQL. DROP (tables, views, indexes, triggers) only in src/drill.js and only on the scratch database
//     (the `drill` handle from env.DRILL_DB). DELETE only on ops' own bookkeeping tables listed here, never elsewhere.
const DROP = /\bDROP\s+(\$\{|TABLE|VIEW|INDEX|TRIGGER)/i;
const DELETE_OK = new Set(['subscriptions', 'subscribers', 'check_history', 'worker_error_stats', 'client_errors', 'cf_cache', 'keys_registry']);
for (const f of files.filter((f) => f.startsWith('src/') && f.endsWith('.js') && f !== 'src/static.generated.js')) {
  const lines = readFileSync(join(ROOT, f), 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (/^\s*\/\//.test(line)) return;
    if (DROP.test(line)) {
      if (f !== 'src/drill.js') problems.push(`${f}:${i + 1}: DROP is only allowed in src/drill.js, on the scratch database DRILL_DB`);
      else if (!/\bdrill\.prepare\(/.test(line) || /env\.(DB|FEEDBACK_DB|ADS_DB|REQUESTS_DB|CARDS_DB|ASSETS_DB)\b/.test(line)) problems.push(`${f}:${i + 1}: DROP must run on the drill handle (env.DRILL_DB) only`);
    }
    for (const m of line.matchAll(/\bDELETE\s+FROM\s+([\w"]+)/gi)) {
      if (!DELETE_OK.has(m[1].replace(/"/g, ''))) problems.push(`${f}:${i + 1}: DELETE FROM ${m[1]} is not allowed (only ops' own bookkeeping tables: ${[...DELETE_OK].join(', ')})`);
    }
  });
}
if (/DRILL_DB/.test(readFileSync(join(ROOT, 'src/drill.js'), 'utf8')) === false) problems.push('src/drill.js: the restore drill must use env.DRILL_DB');
for (const f of files.filter((f) => f.startsWith('src/') && f.endsWith('.js') && f !== 'src/drill.js')) {
  if (/env\.DRILL_DB\b/.test(readFileSync(join(ROOT, f), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/!env\.DRILL_DB|env\.DRILL_DB \?|env\.DRILL_DB\)|env\.DRILL_DB &&/g, ''))) problems.push(`${f}: only src/drill.js may use the scratch database DRILL_DB`);
}

// 4c. The offsite backup bucket (second Cloudflare account, src/offsite.js). Only src/offsite.js talks to it, and the ONE
//     delete there is guarded so it can only remove offsite copies (offsite/<db>/<day>.sql.gz.enc), nothing else.
{
  const off = readFileSync(join(ROOT, 'src/offsite.js'), 'utf8');
  const code = off.replace(/^\s*\/\/.*$/gm, '');
  if ((code.match(/'DELETE'/g) || []).length !== 2) problems.push("src/offsite.js: exactly one S3 DELETE (in deleteObject) is allowed, plus the 404 tolerance check");
  if (!/export async function deleteObject\(cfg, key, fetchFn = fetch\) \{\n\s*if \(!OFFSITE_KEY_RE\.test\(key\)\) throw/.test(off)) problems.push('src/offsite.js: deleteObject must refuse keys that are not offsite copies (OFFSITE_KEY_RE) before anything else');
  if (!/export const OFFSITE_KEY_RE = \/\^offsite\\\//.test(off)) problems.push('src/offsite.js: OFFSITE_KEY_RE must only match keys under offsite/');
  for (const f of files.filter((f) => f.startsWith('src/') && f.endsWith('.js') && f !== 'src/offsite.js')) {
    const t = readFileSync(join(ROOT, f), 'utf8');
    if (/env\.OFFSITE_R2_|deleteObject\(/.test(t)) problems.push(`${f}: only src/offsite.js may use the offsite bucket's credentials or delete offsite copies`);
  }
}

// 5. Text-file content rules. This repository is public: no personal email addresses (tests use fictional people).
const FICTIONAL = new Set(['you@overyondr.com', 'name@overyondr.com', 'ada.owner@overyondr.com', 'ben.admin@overyondr.com',
  'cy.staff@overyondr.com', 'dee.new@overyondr.com',
  // the UI kit's examples (public/yondr-avatar.js, an unchanged copy of overyondr-website-v1 scripts/shared)
  'sam.rivers@overyondr.com']);
const SQUARESPACE = /(squarespace-cdn\.com|static1\.squarespace\.com|assets\.squarespace\.com|sqspcdn\.com)/;
const SECRETS = /(hooks\.slack\.com\/services\/T[A-Z0-9]+\/|\bre_[A-Za-z0-9]{20,}|\bghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/;
for (const f of files.filter((f) => /\.(m?js|json|jsonc|md|html|css|sql|yml|yaml|txt|toml)$|^CODEOWNERS$|\/CODEOWNERS$/.test(f))) {
  const text = readFileSync(join(ROOT, f), 'utf8');
  for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
    const e = m[0].toLowerCase();
    if (e.endsWith('@overyondr.com') && !FICTIONAL.has(e)) problems.push(`${f}: personal email address? ${e} (use a fictional one from scripts/check.mjs)`);
  }
  if (SQUARESPACE.test(text) && f !== 'scripts/check.mjs') problems.push(`${f}: references a Squarespace host`);
  if (SECRETS.test(text) && f !== 'scripts/check.mjs') problems.push(`${f}: looks like a secret (Slack webhook URL or API token)`);
}

// 7. The licensed brand fonts (Exposure, Milling; 205TF) are served from R2 by src/yondr-fonts.js, never kept here:
// no 205TF font file anywhere in the repository or public/ (the repository is public). The bucket is read only. Both
// shared copies must be unchanged copies of overyondr-website-v1 scripts/shared (CI also compares them byte for byte).
for (const f of files) if (/(milling|205tf|exposure)[^/]*\.(otf|ttf|woff2?|eot)$/i.test(f)) problems.push(`${f}: licensed 205TF font files must never be in the repository (they are served from R2)`);
for (const [f, src] of [['src/yondr-fonts.js', 'fonts.js'], ['public/yondr-type.css', 'yondr-type.css']]) {
  if (!readFileSync(join(ROOT, f), 'utf8').includes(`Source of truth: overyondr-website-v1/scripts/shared/${src}`)) problems.push(`${f}: must be an unchanged copy of overyondr-website-v1/scripts/shared/${src}`);
}
for (const f of files.filter((f) => /^src\/.*\.js$/.test(f))) {
  if (/YONDR_FONTS\s*\.\s*(put|delete|createMultipartUpload)\b/.test(readFileSync(join(ROOT, f), 'utf8'))) problems.push(`${f}: the YONDR_FONTS bucket is read only`);
}

// 6. Secrets in tracked files (API keys, tokens, webhook URLs, private keys): scripts/secret-scan.mjs, also run alone.
problems.push(...scanRepo(ROOT).problems);

// One name, one meaning (25 Dec 2026, platform-wide after two real bugs: a reused CSS class laid the Asset Library's
// comments out side by side, and a second `function approveDialog` in Ops replaced the first so "Approve more spend"
// opened the wrong dialog). (a) A bare CSS class may not get two different `display` values in one stylesheet and
// @media context (scripts/css-conflicts.mjs). (b) A browser script may not declare the same top-level function twice
// (the later one silently replaces the earlier).
{
  const { layoutConflicts } = await import('./css-conflicts.mjs');
  const { readdirSync: rd, readFileSync: rf, statSync: st } = await import('node:fs');
  const { join: jn } = await import('node:path');
  const files = (d) => { const out = []; let names = []; try { names = rd(d); } catch { return out; } for (const n of names) { if (/node_modules|squarespace|vendor|generated/.test(n)) continue; const p = jn(d, n); if (st(p).isDirectory()) out.push(...files(p)); else out.push(p); } return out; };
  for (const f of files('public')) {
    if (f.endsWith('.css')) for (const c of layoutConflicts(rf(f, 'utf8'))) problems.push(`${f}:${c.second.line}: ${c.cls} is already "display: ${c.first.display}" at line ${c.first.line}${c.ctx ? ` (${c.ctx})` : ''}; this makes it "${c.second.display}" everywhere. Give the new component its own class, or scope the rule.`);
    if (/\.m?js$/.test(f)) {
      const seen = new Map();
      rf(f, 'utf8').split('\n').forEach((line, n) => {
        const m = /^( {2})function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(line);
        if (!m) return;
        if (seen.has(m[2])) problems.push(`${f}:${n + 1}: function ${m[2]} is already declared at line ${seen.get(m[2])}; the later one silently replaces it. Rename one.`);
        else seen.set(m[2], n + 1);
      });
    }
  }
}

if (problems.length) {
  console.error(problems.map((p) => '✗ ' + p).join('\n'));
  process.exit(1);
}
console.log(`check: ${files.length} files OK`);
