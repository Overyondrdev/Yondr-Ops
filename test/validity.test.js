// "Still valid?" (src/validity.js): fixed / changed / still valid / can't tell, conservative auto-close, the check
// before Implement, the daily job (only items whose repository changed), no personal data in the prompt, nothing deleted.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { setSetting } from '../src/settings.js';
import { implementRequest, parseClarity } from '../src/implement.js';
import { checkValidity, dailyValidity, describeValidity, pageText, parseValidity, sourcePaths, validityRequest, VALIDITY_PROMPT } from '../src/validity.js';
import { makeEnv, mockFetch } from './helpers.js';

const NOW = Date.parse('2026-12-04T10:00:00Z');
const V2 = 'Overyondrdev/overyondr-website-v2';
let env;
let fb;
beforeEach(async () => {
  resetSchemaCache();
  fb = [];
  env = makeEnv({ GITHUB_TOKEN: 'gh-test' });
  env.FEEDBACK = { fetch: async (req) => { fb.push(await req.json()); return Response.json({ ok: true }); } };
  await applySchema(env.DB);
  await setSetting(env.DB, 'autofix_enabled', true, 'test');
});

const item = (over = {}) => ({ feedback_id: 21, project: 'v2', type: 'content', priority: 'normal', title: 'Typo in heading',
  message: 'The heading "Our teem" on /about has a typo. Ask ada.owner@overyondr.com', url: 'https://v2.overyondrdev.com/about', path: '/about',
  created_at: '2026-11-20T09:00:00Z', section: { heading: 'Our team' }, ...over });
const b64 = (s) => Buffer.from(s).toString('base64');

/** GitHub with commits touching src/pages/about.astro (or none) and the page's current source. */
function github(t, { commits = [], source = '<h2>Our team</h2><p>People</p>', latest = '2026-12-01T00:00:00Z' } = {}) {
  return mockFetch(t, (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/commits') && u.searchParams.get('per_page') === '1') return Response.json([{ sha: 'f'.repeat(40), commit: { committer: { date: latest } } }]);
    if (u.pathname.endsWith('/commits')) return Response.json(commits);
    if (u.pathname.includes('/contents/src/pages/about.astro')) return Response.json({ content: b64(source) });
    if (u.pathname.includes('/contents/')) return Response.json({ message: 'Not Found' }, { status: 404 });
    if (u.pathname.endsWith('/issues')) return Response.json({ number: 1, html_url: `https://github.com/${V2}/issues/1` }, { status: 201 });
    if (u.pathname.endsWith('/labels')) return Response.json([]);
    return Response.json({ message: 'unexpected ' + url }, { status: 500 });
  });
}
const commit = (msg, date = '2026-11-28T12:00:00Z') => ({ sha: 'a'.repeat(40), html_url: `https://github.com/${V2}/commit/aaa`, commit: { message: msg, committer: { date } } });
const verdict = (v) => async () => ({ response: JSON.stringify(v) });

test('pure: source paths, page text, conservative parsing', () => {
  assert.deepEqual(sourcePaths(V2, 'v2', '/about'), ['src/pages/about.astro', 'src/pages/about/index.astro']);
  assert.deepEqual(sourcePaths('Overyondrdev/overyondr-website-v1', 'v1', '/'), ['src/v1/pages/index.html']);
  assert.deepEqual(sourcePaths(V2, 'v2', '/../secrets'), []);
  assert.match(pageText('---\nconst x = 1;\n---<h1>Hi</h1><h2>Our team</h2><p>People here</p>', 'Our team'), /^Hi Our team People here/);
  assert.equal(parseValidity({ response: JSON.stringify({ result: 'fixed', confidence: 0.7 }) }).result, 'changed', 'unsure fixed is only "changed"');
  assert.equal(parseValidity({ response: 'nope' }, { changed: true }).result, 'changed');
  assert.equal(parseValidity({ response: 'nope' }, { changed: false }).result, 'cant_tell');
});

test('fixed: a verified auto-fix for the item, or a confident AI with a change to the page; evidence shown', async (t) => {
  env.DB.sqlite.prepare("INSERT INTO autofixes (feedback_id, repo, title, status, pr_url, verified_at, created_at, updated_at) VALUES (21, ?, 't', 'verified', ?, '2026-11-30T10:00:00Z', 'x', 'x')")
    .run(V2, `https://github.com/${V2}/pull/9`);
  const a = await checkValidity(env, item(), { nowMs: NOW });
  assert.equal(a.result, 'fixed');
  assert.match(a.summary, /fixed automatically on 30 Nov 2026/);
  assert.doesNotMatch(a.summary, /github|pull|commit/i, 'plain words for the owner');
  env.DB.sqlite.exec('DELETE FROM autofixes');
  github(t, { commits: [commit('Fix typo in the team heading (#12)')], source: '<h2>Our team</h2>' });
  const b = await checkValidity(env, item(), { nowMs: NOW, aiFn: verdict({ result: 'fixed', confidence: 0.95, summary: 'The heading now reads "Our team"; changed in #12 on 28 Nov.', evidence: ['Heading text is now "Our team".'] }) });
  assert.equal(b.result, 'fixed');
  assert.match(b.summary, /now reads "Our team"/);
  assert.ok(b.evidence.some((e) => /1 change since 2026-11-20/.test(e)));
  assert.equal(b.commits[0].sha, 'aaaaaaa');
  assert.ok(b.checked_at);
});

test('no change since the feedback → still valid, without asking the AI; changed → stays, flagged', async (t) => {
  github(t, { commits: [] });
  let asked = 0;
  const r = await checkValidity(env, item(), { nowMs: NOW, aiFn: async () => { asked++; return null; } });
  assert.equal(r.result, 'still_valid');
  assert.equal(asked, 0);
});

test('changed: the page changed but not clearly fixed', async (t) => {
  github(t, { commits: [commit('Redesign the about page')] });
  const r = await checkValidity(env, item(), { nowMs: NOW, aiFn: verdict({ result: 'changed', confidence: 0.8, summary: 'The about page was redesigned.' }) });
  assert.equal(r.result, 'changed');
});

test('no personal data in the prompt', () => {
  const p = describeValidity({ ...item(), message: 'Call +44 20 7946 0958 or mail cy.staff@overyondr.com' }, { commits: [{ date: '2026-11-28', message: 'by dee.new@overyondr.com' }], text: 'ben.admin@overyondr.com' });
  assert.doesNotMatch(p, /@overyondr\.com|7946/);
});

test('Implement checks first: fixed → no questions, no issue, the waiting fix is cancelled (not deleted); changed → the owner decides', async (t) => {
  const calls = github(t, { commits: [commit('Fix typo')] });
  env.DB.sqlite.prepare("INSERT INTO autofixes (feedback_id, repo, title, status, created_at, updated_at) VALUES (21, ?, 't', 'triaged', 'x', 'x')").run(V2);
  let clarified = 0;
  const clarifyFn = async () => { clarified++; return parseClarity({ response: JSON.stringify({ clear: true, interpretation: 'x', questions: [], forbidden: false, brief: { goal: 'g', changes: [], done_when: [] } }) }); };
  const fixed = await implementRequest(env, item(), { nowMs: NOW, clarifyFn, supportsFn: async () => true,
    validityFn: (e, it, o) => checkValidity(e, it, { ...o, aiFn: verdict({ result: 'fixed', confidence: 0.95, summary: 'The heading now reads "Our team".' }) }) });
  assert.equal(fixed.body.state, 'already_fixed');
  assert.equal(clarified, 0, 'checked before any question');
  assert.ok(!calls.some((c) => c.url.endsWith('/issues')), 'no issue');
  const rows = env.DB.sqlite.prepare('SELECT status FROM autofixes').all();
  assert.deepEqual(rows.map((r) => r.status), ['cancelled'], 'cancelled, never deleted');
  const changed = await implementRequest(env, item(), { nowMs: NOW, clarifyFn, supportsFn: async () => true,
    validityFn: async () => ({ result: 'changed', summary: 'The about page was redesigned.', evidence: [], checked_at: 'x' }) });
  assert.equal(changed.body.state, 'changed');
  assert.match(changed.body.message, /Implement anyway\?/);
  const anyway = await implementRequest(env, { ...item(), validity_ack: true }, { nowMs: NOW, clarifyFn, supportsFn: async () => true,
    validityFn: async () => { throw new Error('not asked again'); } });
  assert.equal(anyway.body.state, 'building', 'still valid / acknowledged → Implement proceeds');
  const valid = await implementRequest(env, item({ feedback_id: 22 }), { nowMs: NOW, clarifyFn, supportsFn: async () => true,
    validityFn: async () => ({ result: 'still_valid', summary: 'Still there.', evidence: [], checked_at: 'x' }) });
  assert.equal(valid.body.state, 'building');
  assert.equal(valid.body.validity.result, 'still_valid');
});

test('on demand: the token endpoint answers with the result and remembers it', async (t) => {
  github(t, { commits: [] });
  const r = await validityRequest(env, item(), { nowMs: NOW });
  assert.equal(r.body.result, 'still_valid');
  assert.equal(env.DB.sqlite.prepare('SELECT result FROM validity_checks WHERE feedback_id = 21').get().result, 'still_valid');
});

test('daily: only open items whose repository changed since they were left or last checked; results go to the feedback tool', async (t) => {
  env.FEEDBACK_DB.sqlite.exec(`ALTER TABLE feedback ADD COLUMN url TEXT; ALTER TABLE feedback ADD COLUMN path TEXT; ALTER TABLE feedback ADD COLUMN section_json TEXT; ALTER TABLE feedback ADD COLUMN asset TEXT;
    INSERT INTO feedback (id, message, created_at, project, status, type, path) VALUES
      (31, 'Old typo in heading', '2026-11-20T00:00:00Z', 'v2', 'new', 'content', '/about'),
      (32, 'Left after the last change', '2026-12-02T00:00:00Z', 'v2', 'new', 'content', '/about'),
      (33, 'Closed already', '2026-11-20T00:00:00Z', 'v2', 'done', 'content', '/about')`);
  github(t, { commits: [], latest: '2026-12-01T00:00:00Z' });
  const r = await dailyValidity(env, { nowMs: NOW });
  assert.deepEqual([r.checked, r.skipped_unchanged], [1, 1]);
  assert.deepEqual(fb.map((x) => [x.feedback_id, x.event, x.validity.result]), [[31, 'validity', 'still_valid']]);
  const again = await dailyValidity(env, { nowMs: NOW + 86_400_000 });
  assert.equal(again.checked, 0, 'checked after the last change: not again');
});

test('other tools (Tasks, the Deck Builder, …): read from their public repository; a confident fixed stands on the commits; asset comments are skipped', async (t) => {
  // Feedback #183 (25 Dec 2026): "I can see my tasks in list view but not in board view", fixed by tasks-portal#23.
  github(t, { commits: [commit('My work: My tasks opens the board with my project tasks too; tasks and New task as dialogs (#23)', '2026-12-22T16:19:26Z')] });
  const tasks = item({ project: 'tasks', path: '/help', type: 'idea', title: null, message: 'I can see my tasks in list view but not in board view', created_at: '2026-12-22T14:52:28Z' });
  const asked = [];
  const r = await checkValidity(env, tasks, { nowMs: NOW, aiFn: async (p) => { asked.push(p); return { response: JSON.stringify({ result: 'fixed', confidence: 0.9, summary: 'tasks-portal#23 made My tasks open the board with your tasks.' }) }; } });
  assert.equal(r.result, 'fixed');
  assert.match(asked[0], /whole repository/);
  assert.match(asked[0], /opens the board with my project tasks/);
  // unsure stays "changed"
  const u = await checkValidity(env, tasks, { nowMs: NOW, aiFn: verdict({ result: 'fixed', confidence: 0.6, summary: 'maybe' }) });
  assert.equal(u.result, 'changed');
  // a comment on an asset: never judged on code
  const a = await checkValidity(env, item({ project: 'assets', asset: 'deckedupitch', path: '/a/deckedupitch/x' }), { nowMs: NOW, aiFn: verdict({ result: 'fixed', confidence: 0.99 }) });
  assert.equal(a.result, 'cant_tell');
  assert.match(a.summary, /Asset Library/);
});

test('summaries are for someone with no code experience: the prompt says so, and the built-in lines use everyday words', async (t) => {
  assert.match(VALIDITY_PROMPT, /no technical background/);
  assert.match(VALIDITY_PROMPT, /Never use\s+the words commit, code, repository/);
  github(t, { commits: [] });
  const r = await checkValidity(env, item(), { nowMs: NOW });
  assert.equal(r.result, 'still_valid');
  assert.doesNotMatch(r.summary, /commit|repositor|source|code/i);
});
