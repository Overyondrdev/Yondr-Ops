// Security and speed posture (src/posture.js; owner, 25 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHeaders, evaluateSpeed, evaluateZone, postureChecks } from '../src/posture.js';

const GOOD_ZONE = { always_use_https: 'on', min_tls_version: '1.2', ssl: 'full', security_header: { strict_transport_security: { enabled: true, max_age: 15552000, include_subdomains: true } } };

test('zone: the settings set on 25 Dec 2026 pass; each weakening is named with where to fix it', () => {
  assert.equal(evaluateZone(GOOD_ZONE).ok, true);
  const bad = evaluateZone({ ...GOOD_ZONE, always_use_https: 'off', min_tls_version: '1.0', ssl: 'flexible', security_header: { strict_transport_security: { enabled: false } } });
  assert.equal(bad.ok, false);
  assert.equal(bad.event, 'config_drift');
  assert.match(bad.detail, /Always Use HTTPS is off/);
  assert.match(bad.detail, /Minimum TLS version is 1\.0/);
  assert.match(bad.detail, /HSTS is off/);
  assert.match(bad.detail, /flexible/);
  assert.match(evaluateZone({ ...GOOD_ZONE, security_header: { strict_transport_security: { enabled: true, max_age: 300, include_subdomains: false } } }).detail, /at least 6 months.*subdomains/s);
});

test('headers: HSTS + nosniff on every site and http:// redirected; a gap names the site', () => {
  const ok = { host: 'a.overyondrdev.com', https: { headers: { 'strict-transport-security': 'max-age=1', 'x-content-type-options': 'nosniff' } }, http: { status: 301, location: 'https://a.overyondrdev.com/' } };
  assert.equal(evaluateHeaders([ok]).ok, true);
  const r = evaluateHeaders([ok, { host: 'b.overyondrdev.com', https: { headers: {} }, http: { status: 302, location: 'https://auth.overyondrdev.com/login?return=http%3A' } }, { host: 'c.overyondrdev.com', https: { headers: ok.https.headers }, http: { status: 200 } }]);
  assert.equal(r.ok, false);
  assert.match(r.detail, /b\.overyondrdev\.com: missing Strict-Transport-Security and X-Content-Type-Options/);
  assert.match(r.detail, /c\.overyondrdev\.com: http:\/\/ is not redirected/);
  assert.match(r.title, /2 sites/);
});

test('speed: slow sites and an oversized widget are flagged; fast and light passes', () => {
  assert.equal(evaluateSpeed([{ host: 'a', ms: 300 }], { kb: 173 }).ok, true);
  const r = evaluateSpeed([{ host: 'a', ms: 300 }, { host: 'b', ms: 2400 }], { kb: 300 });
  assert.equal(r.ok, false);
  assert.match(r.detail, /b 2\.4 s/);
  assert.match(r.detail, /widget is 300 KB/);
});

test('postureChecks: probes each host three times over https and once over http; no token → zone check skipped', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push(url);
    if (url.startsWith('http://')) return new Response(null, { status: 301, headers: { location: url.replace('http://', 'https://') } });
    if (url.endsWith('widget.js')) return new Response('x'.repeat(2048));
    return new Response(null, { status: 302, headers: { location: 'https://auth.overyondrdev.com/login', 'strict-transport-security': 'max-age=15552000', 'x-content-type-options': 'nosniff' } });
  };
  const [zone, headers, speed] = await postureChecks({}, { fetchFn, hosts: ['a.overyondrdev.com', 'b.overyondrdev.com'] });
  assert.equal(zone.ok, null);
  assert.equal(headers.ok, true);
  assert.equal(speed.ok, true);
  assert.equal(calls.filter((u) => u === 'https://a.overyondrdev.com/').length, 3);
  assert.equal(calls.filter((u) => u === 'http://a.overyondrdev.com/').length, 1);
});
