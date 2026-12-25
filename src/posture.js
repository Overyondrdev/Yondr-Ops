// Security and speed posture (owner, 25 Dec 2026: "make sure there is nothing else that can be done to make this secure,
// fast, reliable, and constantly improving itself so that issues are found preemptively"). Hourly, three checks that
// alert through the usual state machine (config_drift on a change, reminders while it stays wrong):
//
//   cf:posture:zone     the zone settings every site relies on: Always Use HTTPS on, minimum TLS 1.2 or newer, HSTS on
//                       (at least 6 months, all subdomains), SSL not Off/Flexible. Read with CF_API_TOKEN (Zone Settings
//                       read); skipped, not failed, if the token can't read them.
//   web:posture:headers every gated host over HTTPS sends Strict-Transport-Security and X-Content-Type-Options: nosniff
//                       (checked on the signed-out response, so no session). Not ops.overyondrdev.com itself: a Worker
//                       can't fetch its own host (it answered 522). Not the http:// → https:// redirect either: requests
//                       from one of our Workers to another skip the zone's Always Use HTTPS, so they can't see it; the
//                       zone check reads that setting directly (false alarm on 25 Dec 2026).
//   web:posture:speed   every gated host answers its signed-out request within SPEED.slowMs (median of three), and the
//                       feedback widget every site loads stays under SPEED.widgetKb (uncompressed).
import { cf } from './cloudflare.js';
import { GATED_HOSTS } from './checks.js';

export const POSTURE = { every: 60, zone: 'overyondrdev.com', hstsMinAge: 15_552_000 };
export const SPEED = { slowMs: 1500, widgetUrl: 'https://feedback.overyondrdev.com/widget.js', widgetKb: 250 }; // uncompressed: Workers decompress responses, so the compressed size can't be measured reliably
const UA = 'yondr-ops-monitor/1 (+https://ops.overyondrdev.com)';
const skipped = (id, site, detail) => ({ id, site, ok: null, detail });

/** The zone settings → a check result. Pure. `settings` maps id → value as the API returns them. */
export function evaluateZone(settings) {
  const id = 'cf:posture:zone';
  const site = 'Cloudflare security settings';
  const problems = [];
  if (settings.always_use_https !== 'on') problems.push('Always Use HTTPS is off (plain http:// addresses are not upgraded): SSL/TLS → Edge Certificates → Always Use HTTPS.');
  const tls = Number(String(settings.min_tls_version || '1.0'));
  if (!(tls >= 1.2)) problems.push(`Minimum TLS version is ${settings.min_tls_version || 'unknown'}; it should be 1.2 or newer: SSL/TLS → Edge Certificates → Minimum TLS Version.`);
  const hsts = settings.security_header && settings.security_header.strict_transport_security;
  if (!hsts || !hsts.enabled) problems.push('HSTS is off: SSL/TLS → Edge Certificates → HTTP Strict Transport Security.');
  else {
    if (!(hsts.max_age >= POSTURE.hstsMinAge)) problems.push(`HSTS max-age is ${hsts.max_age} s; it should be at least 6 months (${POSTURE.hstsMinAge}).`);
    if (!hsts.include_subdomains) problems.push('HSTS does not include subdomains (every site is a subdomain).');
  }
  if (settings.ssl === 'off' || settings.ssl === 'flexible') problems.push(`SSL mode is "${settings.ssl}"; it must be Full or Full (strict).`);
  if (!problems.length) return { id, site, ok: true, detail: `Always Use HTTPS on, minimum TLS ${settings.min_tls_version}, HSTS ${Math.round(hsts.max_age / 86400)} days with subdomains, SSL ${settings.ssl}.` };
  return { id, site, ok: false, event: 'config_drift', severity: 'warning', fingerprint: problems.map((p) => p.slice(0, 20)).join('|'),
    title: `Cloudflare security settings weakened (${problems.length})`, detail: problems.join(' ') };
}

/** Per-host answers → the headers check. Pure. `answers`: [{ host, https: { headers }, http: { status, location } }]. */
export function evaluateHeaders(answers) {
  const id = 'web:posture:headers';
  const site = 'Security headers';
  const bad = [];
  for (const a of answers) {
    if (a.error) { bad.push(`${a.host}: no answer (${a.error})`); continue; }
    const h = a.https.headers || {};
    const miss = [];
    if (!h['strict-transport-security']) miss.push('Strict-Transport-Security');
    if (!/nosniff/i.test(h['x-content-type-options'] || '')) miss.push('X-Content-Type-Options: nosniff');
    if (miss.length) bad.push(`${a.host}: missing ${miss.join(' and ')}`);
  }
  if (!bad.length) return { id, site, ok: true, detail: `All ${answers.length} sites send HSTS and nosniff (the http:// redirect is the zone check's Always Use HTTPS).` };
  return { id, site, ok: false, event: 'config_drift', severity: 'warning', fingerprint: bad.map((b) => b.split(':')[0]).sort().join(','),
    title: `Security headers missing on ${bad.length} ${bad.length === 1 ? 'site' : 'sites'}`, detail: bad.join('; ') + '.' };
}

/** Response times and the widget's weight → the speed check. Pure. */
export function evaluateSpeed(times, widget, cfg = SPEED) {
  const id = 'web:posture:speed';
  const site = 'Speed';
  const slow = times.filter((t) => t.ms > cfg.slowMs).map((t) => `${t.host} ${(t.ms / 1000).toFixed(1)} s`);
  const heavy = widget && widget.kb > cfg.widgetKb ? [`the feedback widget is ${Math.round(widget.kb)} KB (budget ${cfg.widgetKb} KB; every site loads it)`] : [];
  if (!slow.length && !heavy.length) {
    const worst = times.slice().sort((a, b) => b.ms - a.ms)[0];
    return { id, site, ok: true, detail: `Every site answers within ${(cfg.slowMs / 1000).toFixed(1)} s (slowest: ${worst ? worst.host + ' ' + Math.round(worst.ms) + ' ms' : 'n/a'})${widget ? `; the widget is ${Math.round(widget.kb)} KB` : ''}.` };
  }
  const parts = [];
  if (slow.length) parts.push(`Slow to answer (median of three, over ${(cfg.slowMs / 1000).toFixed(1)} s): ${slow.join(', ')}.`);
  if (heavy.length) parts.push(heavy[0][0].toUpperCase() + heavy[0].slice(1) + '.');
  return { id, site, ok: false, event: 'config_drift', severity: 'warning', fingerprint: [...slow.map((s) => s.split(' ')[0]), heavy.length ? 'widget' : ''].join(','),
    title: slow.length ? `${slow.length} ${slow.length === 1 ? 'site is' : 'sites are'} slow` : 'Feedback widget over its size budget', detail: parts.join(' ') };
}

async function zoneCheck(env) {
  if (!env.CF_API_TOKEN) return skipped('cf:posture:zone', 'Cloudflare security settings', 'CF_API_TOKEN is not set.');
  try {
    const zones = await cf(env, `/zones?name=${POSTURE.zone}`);
    const zone = zones.result && zones.result[0];
    if (!zone) return skipped('cf:posture:zone', 'Cloudflare security settings', `Zone ${POSTURE.zone} not visible to CF_API_TOKEN.`);
    const ids = ['always_use_https', 'min_tls_version', 'security_header', 'ssl'];
    const settings = {};
    for (const s of ids) settings[s] = (await cf(env, `/zones/${zone.id}/settings/${s}`)).result.value;
    return evaluateZone(settings);
  } catch (e) {
    return skipped('cf:posture:zone', 'Cloudflare security settings', `Couldn't read the zone settings (${e.message}). Give CF_API_TOKEN "Zone Settings: Read" to turn this check on.`);
  }
}

async function timed(fetchFn, url) {
  const t = Date.now();
  const res = await fetchFn(url, { redirect: 'manual', cache: 'no-store', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10_000) });
  if (res.body) await res.body.cancel().catch(() => {});
  return { res, ms: Date.now() - t };
}

/** All three checks. `fetchFn` and `hosts` are injectable for tests. */
export const SELF_HOST = 'ops.overyondrdev.com';
export async function postureChecks(env, { fetchFn = fetch, hosts = GATED_HOSTS.filter((h) => h !== SELF_HOST) } = {}) {
  const answers = [];
  const times = [];
  await Promise.all(hosts.map(async (host) => {
    try {
      const runs = [];
      let headers = {};
      for (let k = 0; k < 3; k++) {
        const { res, ms } = await timed(fetchFn, `https://${host}/`);
        runs.push(ms);
        if (k === 0) res.headers.forEach((v, n) => { headers[n.toLowerCase()] = v; });
      }
      answers.push({ host, https: { headers } });
      times.push({ host, ms: runs.sort((a, b) => a - b)[1] });
    } catch (e) { answers.push({ host, error: e && e.name === 'TimeoutError' ? 'timed out' : String((e && e.message) || e) }); }
  }));
  let widget = null;
  try {
    const res = await fetchFn(SPEED.widgetUrl, { headers: { 'user-agent': UA }, cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    widget = { kb: (await res.arrayBuffer()).byteLength / 1024 };
  } catch { widget = null; }
  return [await zoneCheck(env), evaluateHeaders(answers.sort((a, b) => a.host.localeCompare(b.host))), evaluateSpeed(times, widget)];
}
