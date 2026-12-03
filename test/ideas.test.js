// Weekly ideas roll-up (src/ideas.js): Workers AI stubbed. Read-only feedback, no names or emails in the prompt or the
// result, fallbacks, Monday-only on the daily job, the weekly digest, and "Approve — build it" (owners, CSRF, audited).
import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { describeIdeas, isIdeasDay, maybeWeeklyIdeas, nameScrubber, parseThemes, runIdeasRollup, themesByPage } from '../src/ideas.js';
import { ADMIN, OWNER, callWorker, feedbackDb, makeEnv, subscribe } from './helpers.js';

const MONDAY = Date.parse('2026-12-07T03:17:00Z');
const iso = (daysAgo) => new Date(MONDAY - daysAgo * 86_400_000).toISOString();
const AUTHOR = 'cy.staff@overyondr.com';

function fbWithIdeas() {
  const db = feedbackDb([[OWNER, 'owner'], [ADMIN, 'admin']]);
  db.sqlite.exec("ALTER TABLE feedback ADD COLUMN path TEXT NOT NULL DEFAULT '/'");
  const ins = db.sqlite.prepare('INSERT INTO feedback (message, created_at, title, site, project, type, author_email, path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  ins.run('Let me filter requests by department. Ask Ada Lovelace, ada.owner@overyondr.com', iso(1), 'Department filter', 'requests', 'requests', 'idea', AUTHOR, '/requests');
  ins.run('A filter for my team would save time, Ada said so too', iso(2), null, 'requests', 'requests', 'idea', AUTHOR, '/requests');
  ins.run('Dark mode please', iso(3), null, 'v2', 'v2', 'idea', AUTHOR, '/');
  ins.run('The header is broken', iso(1), null, 'v2', 'v2', 'bug', AUTHOR, '/'); // not an idea
  ins.run('Old idea', iso(9), null, 'v2', 'v2', 'idea', AUTHOR, '/'); // older than 7 days
  return db;
}
const DIRECTORY = { async get(key) { return key === 'directory:v1' ? { people: [{ name: 'Ada Lovelace', email: OWNER }] } : null; } };

function fakeAI(answer) {
  const calls = [];
  return { calls, async run(model, input) { calls.push({ model, input }); return typeof answer === 'function' ? answer(input) : answer; } };
}
const AI_ANSWER = (input) => {
  const ids = [...input.messages[1].content.matchAll(/#(\d+) /g)].map((m) => Number(m[1]));
  return { response: JSON.stringify({ themes: [{ title: 'Filter by team (Ada wants it)', item_ids: ids, suggestion: 'Add a department filter to the request list; email ada.owner@overyondr.com', effort: 'm' }] }) };
};

async function env(extra = {}) {
  resetSchemaCache();
  const e = makeEnv({ FEEDBACK_DB: fbWithIdeas(), DIRECTORY, AI: fakeAI(AI_ANSWER), ...extra });
  await applySchema(e.DB);
  return e;
}

test('name scrubber: full names and name parts become [name]', () => {
  const s = nameScrubber([{ name: 'Ada Lovelace' }, { name: 'bo' }, { name: '' }]);
  assert.equal(s('Ask Ada Lovelace or ada lovelace; Ada knows. Adapt stays.'), 'Ask [name] or [name]; [name] knows. Adapt stays.');
});

test('prompt: idea text, project and page only, with emails and names removed', () => {
  const text = describeIdeas('requests', [{ id: 4, path: '/requests', title: 'Hi', message: 'Mail ada.owner@overyondr.com or Ada Lovelace' }], nameScrubber([{ name: 'Ada Lovelace' }]));
  assert.match(text, /Tool: Marketing Requests/);
  assert.match(text, /#4 \[page \/requests\] Hi — Mail \[email removed\] or \[name\]/);
  assert.ok(!text.includes('@'));
});

test('parseThemes: known ids only, leftovers go to "Other ideas", unreadable = null', () => {
  const t = parseThemes({ response: '```json\n{"themes":[{"title":"A","item_ids":[1,99,1],"suggestion":"Do A","effort":"s"},{"title":"B","item_ids":[1]}]}\n```' }, [1, 2]);
  assert.deepEqual(t, [{ title: 'A', item_ids: [1], suggestion: 'Do A', effort: 'S' }, { title: 'Other ideas', item_ids: [2], suggestion: null, effort: null }]);
  assert.equal(parseThemes('nonsense', [1]), null);
  assert.equal(parseThemes({ response: '{"themes":[]}' }, [1]), null);
  assert.deepEqual(themesByPage([{ id: 1, path: '/a' }, { id: 2, path: '/a' }, { id: 3, path: '/b' }]).map((x) => x.item_ids), [[1, 2], [3]]);
});

test('roll-up: last 7 days of ideas per project, AI themes scrubbed, stored with history', async () => {
  const e = await env();
  const id = await runIdeasRollup(e, { nowMs: MONDAY });
  const r = e.DB.sqlite.prepare('SELECT * FROM idea_rollups WHERE id = ?').get(id);
  assert.equal(r.item_count, 3);
  const projects = JSON.parse(r.projects);
  assert.deepEqual(projects.map((p) => [p.project, p.count, p.ai]), [['requests', 2, true], ['v2', 1, true]]);
  const themes = e.DB.sqlite.prepare('SELECT * FROM idea_themes WHERE rollup_id = ? ORDER BY id').all(id);
  assert.equal(themes.length, 2);
  assert.equal(themes[0].title, 'Filter by team ([name] wants it)');
  assert.equal(themes[0].effort, 'M');
  assert.equal(themes[0].item_count, 2);
  assert.match(themes[0].suggestion, /\[email removed\]/);
  // What the model saw: no emails, no names, no author.
  const prompts = e.AI.calls.map((c) => c.input.messages[1].content).join('\n');
  assert.ok(!/@|Lovelace|\bAda\b/.test(prompts), prompts);
  assert.ok(!/header is broken|Old idea/.test(prompts));
  const stored = JSON.stringify(e.DB.sqlite.prepare('SELECT * FROM idea_themes').all()) + JSON.stringify(r);
  assert.ok(!/@overyondr|Lovelace|\bAda\b/.test(stored));
});

test('roll-up: no AI or a failing AI falls back to grouping by page', async () => {
  const e = await env({ AI: { async run() { throw new Error('overloaded'); } } });
  const id = await runIdeasRollup(e, { nowMs: MONDAY });
  const projects = JSON.parse(e.DB.sqlite.prepare('SELECT projects FROM idea_rollups WHERE id = ?').get(id).projects);
  assert.equal(projects[0].ai, false);
  assert.match(projects[0].note, /overloaded/);
  assert.equal(e.DB.sqlite.prepare("SELECT title FROM idea_themes WHERE project = 'requests'").get().title, 'Ideas about /requests');
});

test('Monday only, once a day; the weekly digest goes to owners and includes the ideas', async () => {
  assert.equal(isIdeasDay(MONDAY), true);
  assert.equal(isIdeasDay(MONDAY + 86_400_000), false);
  const e = await env();
  assert.ok((await maybeWeeklyIdeas(e, { nowMs: MONDAY })).rollup_id);
  assert.deepEqual(await maybeWeeklyIdeas(e, { nowMs: MONDAY + 60_000 }), { skipped: 'already ran today' });
  const { weeklyBackupDigest } = await import('../src/digest.js');
  const { getSettings } = await import('../src/settings.js');
  subscribe(e, ADMIN, ['backup_ok_weekly_digest']);
  await weeklyBackupDigest(e, await getSettings(e.DB), MONDAY);
  const to = e.EMAIL.sent.map((m) => m.to).sort();
  assert.ok(to.includes(OWNER), 'owners always get the weekly digest');
  assert.ok(to.includes(ADMIN));
  const msg = e.EMAIL.sent[0];
  assert.match(msg.subject, /3 new ideas/);
  const text = await new Response(msg.raw || msg.text || '').text().catch(() => '');
  assert.ok(JSON.stringify(msg).includes('Filter by team'), text);
});

test('daily job: ideas run before the backups on Mondays', async () => {
  const e = await env();
  const order = [];
  const { runDaily } = await import('../src/daily.js');
  e.AI = fakeAI((input) => { order.push('ideas'); return AI_ANSWER(input); });
  const out = await runDaily(e, { nowMs: MONDAY, backups: async () => { order.push('backups'); return {}; }, offsite: async () => ({}) });
  assert.ok(out.ideas.rollup_id);
  assert.equal(order.at(-1), 'backups');
  assert.equal(order[0], 'ideas');
});

test('API: admins see roll-ups; only owners run one or approve a theme (issue opened once, audited, CSRF)', async () => {
  const e = await env();
  await runIdeasRollup(e, { nowMs: MONDAY });
  e.DB.sqlite.prepare("UPDATE idea_rollups SET created_at = '2026-01-01T00:00:00.000Z'").run();
  const list = await callWorker(e, worker, '/api/ideas', { as: ADMIN });
  assert.equal(list.status, 200);
  const theme = list.data.rollups[0].themes.find((t) => t.project === 'requests');
  assert.deepEqual(theme.item_ids.length, 2);
  const path = `/api/ideas/themes/${theme.id}/approve`;
  assert.equal((await callWorker(e, worker, path, { method: 'POST', as: ADMIN })).status, 403);
  assert.equal((await callWorker(e, worker, path, { method: 'POST', as: OWNER, csrf: false })).status, 403);
  const ok = await callWorker(e, worker, path, { method: 'POST', as: OWNER });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.issue.source, 'idea');
  assert.equal(ok.data.issue.title, 'Idea: Filter by team ([name] wants it)');
  assert.match(ok.data.issue.description, /feedback\.overyondrdev\.com\/admin#item-1/);
  assert.ok(!/@overyondr/.test(ok.data.issue.description));
  const again = await callWorker(e, worker, path, { method: 'POST', as: OWNER });
  assert.equal(again.status, 409);
  assert.equal(e.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM issues WHERE source = 'idea'").get().n, 1);
  assert.ok(e.DB.sqlite.prepare("SELECT 1 FROM audit WHERE action = 'idea.approve'").get());
  assert.equal((await callWorker(e, worker, '/api/ideas/themes/999/approve', { method: 'POST', as: OWNER })).status, 404);
  // Run now: owners only, at most every 10 minutes (the last one is old, so this one works, the next doesn't).
  assert.equal((await callWorker(e, worker, '/api/ideas/run', { method: 'POST', as: ADMIN })).status, 403);
  assert.equal((await callWorker(e, worker, '/api/ideas/run', { method: 'POST', as: OWNER })).status, 201);
  assert.equal((await callWorker(e, worker, '/api/ideas/run', { method: 'POST', as: OWNER })).status, 429);
  // The Overview shows the latest roll-up.
  const ov = await callWorker(e, worker, '/api/overview', { as: ADMIN });
  assert.equal(ov.data.ideas.latest.id, e.DB.sqlite.prepare('SELECT MAX(id) AS id FROM idea_rollups').get().id);
});
