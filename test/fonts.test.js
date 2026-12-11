// The brand fonts (Exposure, Milling; 205TF): served from the read-only YONDR_FONTS bucket at /fonts/*, only to a
// signed-in person (any staff member: /status is for all signed-in staff), only known files, same-origin only
// (src/yondr-fonts.js; overyondr-website-v1 handbook 13 "Brand type").
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { YONDR_FONT_FILES } from '../src/yondr-fonts.js';
import { FILES } from '../src/static.generated.js';
import { callWorker, makeEnv, STAFF } from './helpers.js';

const FONT = '/fonts/205tf-milling-triplex1mm-98ffbd27.woff2';

/** A read-only R2 bucket holding the font files (four bytes each). */
function fontBucket() {
  const m = new Map(YONDR_FONT_FILES.map((f) => [f.slice(1), new Uint8Array([119, 79, 70, 50])]));
  return { async get(key) { const b = m.get(key); return b ? { size: b.byteLength, body: new Response(b).body, httpEtag: `"${b.byteLength}"` } : null; } };
}
const env = () => makeEnv({ YONDR_FONTS: fontBucket() });

test('a signed-in staff member (not only admins) gets a brand font, same-origin and cached privately; no CORS', async () => {
  const { res, status } = await callWorker(env(), worker, FONT, { as: STAFF });
  assert.equal(status, 200);
  assert.equal(res.headers.get('content-type'), 'font/woff2');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(res.headers.get('content-disposition'), null);
});

test('signed out: the sign-in redirect, never the font or the type stylesheet', async () => {
  for (const p of [FONT, '/yondr-type.css']) {
    const { res, status } = await callWorker(env(), worker, p, { as: null });
    assert.equal(status, 302);
    assert.match(res.headers.get('location'), /^https:\/\/auth\.overyondrdev\.com\/login/);
  }
});

test('unknown files, other methods and a missing bucket answer 404 (or 405)', async () => {
  assert.equal((await callWorker(env(), worker, '/fonts/205tf-milling-other.woff2')).status, 404);
  assert.equal((await callWorker(env(), worker, '/fonts/')).status, 404);
  assert.equal((await callWorker(env(), worker, FONT, { method: 'POST' })).status, 405);
  assert.equal((await callWorker(makeEnv(), worker, FONT)).status, 404);
});

test('the dashboard (and /status) load the shared type stylesheet first; every font it names is served here', async () => {
  for (const p of ['/', '/status']) {
    const { text } = await callWorker(env(), worker, p, { as: STAFF });
    const type = text.indexOf('<link rel="stylesheet" href="/yondr-type.css?v=');
    assert.ok(type > 0 && type < text.indexOf('<link rel="stylesheet" href="/app.css?v='), p);
  }
  const css = await callWorker(env(), worker, '/yondr-type.css', { as: STAFF });
  assert.equal(css.status, 200);
  assert.match(css.res.headers.get('content-type'), /text\/css/);
  const urls = [...css.text.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 10);
  for (const u of urls) assert.ok(YONDR_FONT_FILES.includes(u), u);
  assert.deepEqual(Object.keys(FILES).filter((p) => /(milling|205tf|exposure)/i.test(p)), [], 'no 205TF file bundled');
});
