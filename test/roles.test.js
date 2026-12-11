// People & roles (src/roles.js): owners only; each change goes through the portal's own API (the person's own session,
// the portal's CSRF header, the ops Origin); a portal that fails shows in its own column; every attempt is audited.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { PORTALS, plainError, validateChange } from '../src/roles.js';
import { applySchema, resetSchemaCache } from '../src/schema.js';
import { ADMIN, callWorker, makeEnv, NEWBIE, OWNER, STAFF } from './helpers.js';

let env;
const ROLES = {
  feedback: [{ id: 'admin', label: 'Admin', admin: true }, { id: 'owner', label: 'Owner', admin: true }],
  assets: [{ id: 'contributor', label: 'Contributor', admin: false }, { id: 'admin', label: 'Brand admin', admin: true }, { id: 'owner', label: 'Owner', admin: true }],
  ads: [{ id: 'editor', label: 'Editor', admin: false }, { id: 'admin', label: 'Admin', admin: true }],
  requests: [{ id: 'marketing', label: 'Marketing team', admin: false }, { id: 'lead', label: 'Marketing lead', admin: true }, { id: 'admin', label: 'Admin', admin: true }],
  cards: [{ id: 'admin', label: 'Admin', admin: true }, { id: 'owner', label: 'Owner', admin: true }],
  tasks: [{ id: 'admin', label: 'Admin', admin: true }, { id: 'owner', label: 'Owner', admin: true }],
};
/** A stand-in portal Worker (service binding): records requests; answers with `reply(req)` or a default roles list. */
function portal(id, reply) {
  const seen = [];
  return {
    seen,
    async fetch(req) {
      seen.push({ url: req.url, method: req.method, headers: Object.fromEntries(req.headers), body: req.method === 'GET' ? null : await req.text() });
      if (reply) return reply(req);
      if (req.method === 'GET') return Response.json({ portal: id, roles: ROLES[id], none_label: 'No role', hint: `${id} rules`, people: [{ email: OWNER, name: null, role: ROLES[id].at(-1).id, locked: id === 'ads' ? 'secret' : null }] });
      return Response.json({ ok: true, changed: true, people: [] });
    },
  };
}
const BINDINGS = Object.fromEntries(PORTALS.map((p) => [p.binding, p.id]));
beforeEach(async () => {
  resetSchemaCache();
  env = makeEnv();
  for (const [binding, id] of Object.entries(BINDINGS)) env[binding] = portal(id);
  env.DIRECTORY = { async get(k) { return k === 'directory:v1' ? { people: [{ email: OWNER, name: 'Ada Owner', title: 'Owner of things' }] } : null; } };
  await applySchema(env.DB);
});
const call = (path, opts) => callWorker(env, worker, path, opts);
const audit = () => env.DB.sqlite.prepare("SELECT * FROM audit WHERE action = 'roles.set' ORDER BY id").all().map((r) => ({ ...r, detail: JSON.parse(r.detail) }));

test('owners only: admins get 403, staff 403, signed out 401 (API) and 302 (the /roles page)', async () => {
  assert.equal((await call('/api/roles', { as: ADMIN })).status, 403);
  assert.equal((await call('/api/roles', { as: ADMIN, method: 'PUT', body: { portal: 'ads', email: NEWBIE, role: 'editor' } })).status, 403);
  assert.equal((await call('/api/roles', { as: STAFF })).status, 403);
  assert.equal((await call('/api/roles', { as: null })).status, 401);
  const page = await call('/roles', { as: null });
  assert.equal(page.status, 302);
  assert.match(page.res.headers.get('location'), /^https:\/\/auth\.overyondrdev\.com\/login/);
  assert.equal((await call('/roles', { as: OWNER })).status, 200);
  // No portal was asked anything on behalf of a non-owner.
  for (const b of Object.keys(BINDINGS)) assert.equal(env[b].seen.length, 0, b);
});

test('GET: every portal read as the owner, merged by person, names from the directory', async () => {
  const r = await call('/api/roles', { as: OWNER });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.portals.map((p) => [p.id, p.label, p.ok]), [['feedback', 'Feedback', true], ['assets', 'Asset Library', true], ['ads', 'Ad Campaigns', true], ['requests', 'Marketing Requests', true], ['cards', 'Christmas Cards', true], ['tasks', 'Yondr Tasks', true]]);
  assert.equal(r.data.portals[1].hint, 'assets rules');
  const ada = r.data.people.find((p) => p.email === OWNER);
  assert.equal(ada.name, 'Ada Owner');
  assert.deepEqual(Object.keys(ada.roles), ['feedback', 'assets', 'ads', 'requests', 'cards', 'tasks']);
  assert.equal(ada.roles.ads.locked, 'secret');
  for (const [binding, id] of Object.entries(BINDINGS)) {
    const req = env[binding].seen[0];
    assert.equal(req.url, `https://${PORTALS.find((p) => p.id === id).host}/api/ops/roles`);
    assert.equal(req.headers.origin, 'https://ops.overyondrdev.com');
    assert.match(req.headers.cookie, /^yondr_session=[\w-]+\.[\w-]+\.[\w-]+$/, 'only the sign-in cookie is forwarded');
  }
});

test('one portal down (after retries) or refusing shows in its own column; the others work', async () => {
  let tries = 0;
  env.ROLES_ADS = portal('ads', () => { tries++; return new Response('oops', { status: 503 }); });
  env.ROLES_CARDS = portal('cards', () => Response.json({ error: 'Only owners of the card list can manage its roles from Ops.' }, { status: 403 }));
  env.ROLES_REQUESTS = portal('requests', () => { throw new Error('network'); });
  const r = await call('/api/roles', { as: OWNER });
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.data.portals.map((p) => [p.id, p]));
  assert.equal(tries, 3, 'reads are retried');
  assert.equal(by.ads.ok, false);
  assert.match(by.ads.error, /Ad Campaigns didn’t answer/);
  assert.match(by.requests.error, /Marketing Requests didn’t answer/);
  assert.equal(by.cards.error, 'Only owners of the card list can manage its roles from Ops.');
  assert.equal(by.assets.ok, true);
  assert.ok(r.data.people.find((p) => p.email === OWNER).roles.assets);
});

test('PUT goes to that portal with its CSRF header, the ops Origin and the owner\'s own session; audited', async () => {
  const r = await call('/api/roles', { as: OWNER, method: 'PUT', body: { portal: 'requests', email: NEWBIE, role: 'lead' } });
  assert.equal(r.status, 200);
  const req = env.ROLES_REQUESTS.seen[0];
  assert.equal(req.method, 'PUT');
  assert.equal(req.url, 'https://requests.overyondrdev.com/api/ops/roles');
  assert.equal(req.headers['x-requested-with'], 'mrp');
  assert.equal(req.headers.origin, 'https://ops.overyondrdev.com');
  assert.match(req.headers.cookie, /^yondr_session=/);
  assert.deepEqual(JSON.parse(req.body), { email: NEWBIE, role: 'lead' });
  for (const [b, header] of [['ROLES_ASSETS', 'x-yondr-assets'], ['ROLES_ADS', 'x-yondr-ads'], ['ROLES_CARDS', 'x-yondr-cards'], ['FEEDBACK', 'x-yondr-feedback']]) {
    await call('/api/roles', { as: OWNER, method: 'PUT', body: { portal: BINDINGS[b], email: NEWBIE, role: null } });
    assert.equal(env[b].seen.at(-1).headers[header], '1', b);
  }
  const a = audit();
  assert.equal(a.length, 5);
  assert.deepEqual([a[0].actor, a[0].detail.portal, a[0].detail.email, a[0].detail.role, a[0].detail.result], [OWNER, 'requests', NEWBIE, 'lead', 'done']);
  // Ops never writes another tool's database.
  assert.equal(env.FEEDBACK_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admins WHERE email = ?').get(NEWBIE).n, 0);
});

test('a portal\'s refusal is shown in plain words and audited as refused; a portal down is a 502 for that cell', async () => {
  env.ROLES_ASSETS = portal('assets', () => Response.json({ error: 'This is the last owner. Make someone else an owner first.' }, { status: 409 }));
  let r = await call('/api/roles', { as: OWNER, method: 'PUT', body: { portal: 'assets', email: NEWBIE, role: null } });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'This is the last owner. Make someone else an owner first.');
  assert.equal(r.data.portal, 'assets');
  env.ROLES_ADS = portal('ads', () => new Response('down', { status: 500 }));
  r = await call('/api/roles', { as: OWNER, method: 'PUT', body: { portal: 'ads', email: NEWBIE, role: 'editor' } });
  assert.equal(r.status, 502);
  assert.match(r.data.error, /Ad Campaigns didn’t answer/);
  assert.equal(env.ROLES_ADS.seen.length, 1, 'changes are sent once');
  const a = audit();
  assert.match(a[0].detail.result, /^refused \(409\)/);
  assert.match(a[1].detail.result, /^refused \(502\)/);
});

test('never locks out: no changing your own role; bad input refused before any portal is asked', async () => {
  let r = await call('/api/roles', { as: OWNER, method: 'PUT', body: { portal: 'feedback', email: OWNER, role: 'admin' } });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /your own role/);
  assert.equal((await call('/api/roles', { as: OWNER, method: 'PUT', body: { portal: 'nope', email: NEWBIE, role: 'admin' } })).status, 400);
  assert.equal((await call('/api/roles', { as: OWNER, method: 'PUT', body: { portal: 'ads', email: 'x@example.com', role: 'admin' } })).status, 422);
  assert.equal((await call('/api/roles', { as: OWNER, method: 'PUT', body: { portal: 'ads', email: NEWBIE, role: 'x; drop' } })).status, 400);
  for (const b of Object.keys(BINDINGS)) assert.equal(env[b].seen.length, 0, b);
  assert.equal(audit().length, 4, 'refusals are audited too');
  // CSRF: the ops header is needed for the change.
  r = await call('/api/roles', { as: OWNER, method: 'PUT', csrf: false, body: { portal: 'ads', email: NEWBIE, role: 'editor' } });
  assert.equal(r.status, 403);
});

test('pure helpers', () => {
  const p = PORTALS[0];
  assert.match(plainError(p, 401, {}), /didn’t accept your sign-in/);
  assert.match(plainError(p, 404, {}), /doesn’t offer role changes/);
  assert.equal(plainError(p, 403, { error: 'No.' }), 'No.');
  assert.deepEqual(validateChange({ portal: 'ads', email: ' Dee.New@overyondr.com ', role: '' }, OWNER).role, null);
});

test('the dashboard has the page, owners-only in the nav, with the directory picker', async () => {
  const js = (await call('/app.js', { as: OWNER })).text;
  assert.match(js, /\['roles', 'People & roles'\]/);
  assert.match(js, /v\[0\] !== 'roles' \|\| isOwner\(\)/);
  assert.match(js, /'data-people': true, autocomplete: 'off', placeholder: 'Type a name or email' \}\);\n    var add = h\('form'/);
});
