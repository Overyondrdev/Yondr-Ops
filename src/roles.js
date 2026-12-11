// People & roles (owner's decision, 4 Dec 2026: "ops should have control over the entire site and all portals and
// profiles"): one table of everyone's role in every portal, and OWNERS change them here.
//
// Ops never writes another tool's database. Each portal changes its OWN roles through its own endpoint,
//   GET /api/ops/roles               { portal, roles: [{ id, label, admin }], none_label, hint, people: [{ email, name,
//                                      role, locked, granted_by, granted_at }] }
//   PUT /api/ops/roles { email, role }   role = one of its role ids, or null (= no role)
// called over a service binding (no public egress, no same-zone loop; plain fetch of the public host without one, as in
// tests and locally) with the acting owner's OWN yondr_session cookie (nothing else of the browser's), the portal's CSRF
// header and Origin https://ops.overyondrdev.com. So the portal authenticates the real person and applies its own rules
// (who may grant what, owners from its OWNER_EMAILS secret locked, the last owner/admin kept) and audits the change
// "via ops". Ops audits every attempt too (`roles.set`, append-only), done or refused.
//
// Resilience (handbook 08, rule 13): reads retry (3 tries) and time out; each portal is read on its own, so one portal
// down shows a plain message in its column and the rest of the page works. Changes are sent once.
import { cleanEmail } from './issues.js';
import { readPeople } from './directory.js';
import { retryRead } from './resilience.js';
import { readCookie, SESSION_COOKIE } from './yondr-session.js';
import { isLive } from './checks.js';

export const OPS_ORIGIN = 'https://ops.overyondrdev.com';
export const ROLES_PATH = '/api/ops/roles';
const TIMEOUT_MS = 8000;

/** The portals, in the order of the table's columns. `binding`: the service binding to the portal's Worker. */
export const PORTALS = [
  { id: 'feedback', label: 'Feedback', host: 'feedback.overyondrdev.com', binding: 'FEEDBACK', worker: 'yondr-feedback', csrf: ['x-yondr-feedback', '1'] },
  { id: 'assets', label: 'Asset Library', host: 'assets.overyondrdev.com', binding: 'ROLES_ASSETS', worker: 'yondr-asset-library', csrf: ['x-yondr-assets', '1'] },
  { id: 'ads', label: 'Ad Campaigns', host: 'ads.overyondrdev.com', binding: 'ROLES_ADS', worker: 'yondr-ad-portal', csrf: ['x-yondr-ads', '1'] },
  { id: 'requests', label: 'Marketing Requests', host: 'requests.overyondrdev.com', binding: 'ROLES_REQUESTS', worker: 'yondr-marketing-requests', csrf: ['x-requested-with', 'mrp'] },
  { id: 'cards', label: 'Christmas Cards', host: 'cards.overyondrdev.com', binding: 'ROLES_CARDS', worker: 'yondr-christmas-cards', csrf: ['x-yondr-cards', '1'] },
  // Yondr Tasks: app roles (Admin, Owner; no role = workspace roles only). Live since 11 Dec 2026 (checks.js LAUNCHED).
  { id: 'tasks', label: 'Yondr Tasks', host: 'tasks.overyondrdev.com', binding: 'ROLES_TASKS', worker: 'yondr-tasks', csrf: ['x-yondr-tasks', '1'], launch: 'tasks' },
].filter(isLive);
const byId = (id) => PORTALS.find((p) => p.id === id) || null;

class PortalDown extends Error {}

/** One call to a portal's roles endpoint as the signed-in person. Returns { status, body }; throws PortalDown on 5xx. */
async function portalCall(env, request, portal, method, payload) {
  const headers = { accept: 'application/json', origin: OPS_ORIGIN, [portal.csrf[0]]: portal.csrf[1] };
  const token = readCookie(request, SESSION_COOKIE);
  if (token) headers.cookie = `${SESSION_COOKIE}=${token}`; // only the sign-in cookie, nothing else of the browser's
  if (payload) headers['content-type'] = 'application/json';
  const req = new Request(`https://${portal.host}${ROLES_PATH}`, { method, headers, body: payload ? JSON.stringify(payload) : undefined });
  const svc = env[portal.binding];
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new PortalDown('timeout')), TIMEOUT_MS); });
  let res;
  try { res = await Promise.race([svc ? svc.fetch(req) : fetch(req), timeout]); }
  catch (e) { throw new PortalDown(e && e.message); }
  finally { clearTimeout(timer); }
  const body = await res.json().catch(() => ({}));
  if (res.status >= 500) throw new PortalDown(`status ${res.status}`);
  return { status: res.status, body };
}

/** A portal's answer in plain words for the table. Pure (tests). */
export function plainError(portal, status, body) {
  if (status === 401) return `${portal.label} didn’t accept your sign-in. Reload the page; this works on ops.overyondrdev.com with the Yondr sign-in.`;
  if (status === 404) return `${portal.label} doesn’t offer role changes from Ops yet.`;
  return (body && body.error) || `${portal.label} answered ${status}.`;
}
const downMessage = (portal) => `${portal.label} didn’t answer. The other portals are fine; try again in a minute.`;

/** Read one portal (retried). Never throws: { id, label, ok, error?, roles, none_label, hint, people }. */
export async function readPortal(env, request, portal, opts = {}) {
  const base = { id: portal.id, label: portal.label, manage: `https://${portal.host}/` };
  try {
    const r = await retryRead(() => portalCall(env, request, portal, 'GET'), opts);
    if (r.status !== 200) return { ...base, ok: false, error: plainError(portal, r.status, r.body), roles: [], people: [] };
    return { ...base, ok: true, roles: r.body.roles || [], none_label: r.body.none_label || 'No role', hint: r.body.hint || '', people: r.body.people || [] };
  } catch {
    return { ...base, ok: false, error: downMessage(portal), roles: [], people: [] };
  }
}

/** Names from the people directory (yondr-auth's KV, read only). Never fails the page. */
async function directoryNames(env) {
  try { return new Map((await readPeople(env)).filter((p) => p && p.email).map((p) => [String(p.email).toLowerCase(), { name: p.name || null, title: p.title || null }])); }
  catch { return new Map(); }
}

/** Every portal read in parallel and merged by person. */
export async function rolesOverview(env, request, opts = {}) {
  const [portals, names] = await Promise.all([Promise.all(PORTALS.map((p) => readPortal(env, request, p, opts))), directoryNames(env)]);
  const people = new Map();
  for (const p of portals) {
    for (const x of p.people) {
      const email = String(x.email || '').toLowerCase();
      if (!email) continue;
      if (!people.has(email)) people.set(email, { email, name: null, title: null, roles: {} });
      const row = people.get(email);
      if (!row.name && x.name) row.name = x.name;
      row.roles[p.id] = { role: x.role, locked: x.locked || null, granted_by: x.granted_by || null, granted_at: x.granted_at || null };
    }
  }
  for (const row of people.values()) {
    const d = names.get(row.email);
    if (d) { row.name = d.name || row.name; row.title = d.title; }
  }
  const list = [...people.values()].sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
  return { portals: portals.map(({ people: _p, ...rest }) => rest), people: list };
}

/** Validate a change. Returns { portal, email, role } or { status, error }. Pure (tests). */
export function validateChange(b, actorEmail, env = {}) {
  const portal = byId(b && b.portal);
  if (!portal) return { status: 400, error: 'Choose a portal.' };
  const email = cleanEmail(b.email, env);
  if (!email) return { status: 422, error: 'Use a work address (@overyondr.com).' };
  // Never lock yourself out: your own roles are changed by another owner (each portal refuses it too).
  if (email === actorEmail) return { status: 403, error: 'You can’t change your own role from Ops. Ask another owner.' };
  const role = b.role === null || b.role === '' || b.role === undefined ? null : String(b.role).slice(0, 40);
  if (role !== null && !/^[a-z_]+$/.test(role)) return { status: 400, error: 'Unknown role.' };
  return { portal, email, role };
}

/** Change one role in one portal, through the portal, as the signed-in owner. Audited, done or refused. */
export async function changeRole(env, request, actor, b) {
  const v = validateChange(b, actor, env);
  const audit = (detail) => env.DB.prepare('INSERT INTO audit (actor, action, detail, created_at) VALUES (?, ?, ?, ?)')
    .bind(actor, 'roles.set', JSON.stringify(detail), new Date().toISOString()).run();
  if (v.error) {
    await audit({ portal: b && b.portal, email: b && b.email, role: b && b.role, result: `refused (${v.status}): ${v.error}` });
    return { status: v.status, body: { error: v.error } };
  }
  let r;
  try { r = await portalCall(env, request, v.portal, 'PUT', { email: v.email, role: v.role }); }
  catch { r = { status: 502, body: { error: downMessage(v.portal) } }; }
  const ok = r.status === 200;
  const error = ok ? null : r.status === 502 ? r.body.error : plainError(v.portal, r.status, r.body);
  await audit({ portal: v.portal.id, email: v.email, role: v.role, result: ok ? (r.body.changed === false ? 'unchanged' : 'done') : `refused (${r.status}): ${error}` });
  if (ok) return { status: 200, body: { ok: true, changed: r.body.changed !== false, portal: v.portal.id } };
  return { status: r.status >= 500 ? 502 : r.status, body: { error, portal: v.portal.id } };
}
