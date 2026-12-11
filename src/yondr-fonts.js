// The Yondr brand fonts (Exposure and Milling, 205TF) for a signed-in *.overyondrdev.com tool. Copy this file
// (unchanged) next to the tool's yondr-session.js copy, and yondr-type.css (same folder here) into the tool's public
// files. Handbook 13 "Brand type" has the recipe; owner's decision of 11 Dec 2026 in handbook 10.
//
//   import { serveFont } from './yondr-fonts.js';
//   // AFTER the sign-in check, before the app's catch-all route:
//   if (url.pathname.startsWith('/fonts/')) return (await serveFont(request, env, { signedIn: !!user })) || notFound();
//
// The font files are licensed and the repositories are public, so they are never committed: they live in the private
// R2 bucket `yondr-v1-licensed-fonts` (key = the path without its leading slash), bound read-only as YONDR_FONTS in
// production and staging. Only the files listed here are served, GET and HEAD only, same-origin only (no CORS header,
// Cross-Origin-Resource-Policy: same-origin), and only to a signed-in person: never on a public page.
//
// Source of truth: overyondr-website-v1/scripts/shared/fonts.js. Keep copies identical (each tool's CI compares).

/** The supplied 205TF web files (woff2), by published path. The hash in the name changes when the file does. */
export const YONDR_FONT_FILES = Object.freeze([
  '/fonts/205tf-exposure-20-61ae5f52.woff2', // Exposure [-20]: H1
  '/fonts/205tf-exposure-20italic-99a9c477.woff2',
  '/fonts/205tf-exposure-30-eff83a20.woff2', // Exposure [-30]
  '/fonts/205tf-exposure-30italic-875b3fca.woff2',
  '/fonts/205tf-exposure-50-d8bdf740.woff2', // Exposure [-50]: sub head / eyebrow, buttons
  '/fonts/205tf-exposure-50italic-4aaa8510.woff2',
  '/fonts/205tf-milling-triplex1mm-98ffbd27.woff2', // Milling Triplex 1mm: body
  '/fonts/205tf-milling-triplex1mmitalic-db9f7198.woff2',
  '/fonts/205tf-milling-triplex1-5mm-0f69044f.woff2', // Milling Triplex 1.5mm: H2, bold
  '/fonts/205tf-milling-triplex2-5mm-059ca168.woff2', // Milling Triplex 2.5mm: extra bold
]);
const KNOWN = new Set(YONDR_FONT_FILES);

/** True for a path this helper serves. */
export const isYondrFont = (pathname) => KNOWN.has(pathname);

/**
 * The font at the request's path, or null (unknown path, wrong method, not signed in, no binding, not uploaded):
 * the caller then answers its normal 404. `signedIn` must come from the tool's own sign-in check.
 */
export async function serveFont(request, env, { signedIn = false, binding = 'YONDR_FONTS' } = {}) {
  const { pathname } = new URL(request.url);
  const bucket = env && env[binding];
  if (!signedIn || !bucket || !KNOWN.has(pathname)) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const obj = await bucket.get(pathname.slice(1), { onlyIf: request.headers });
  if (!obj) return null;
  const headers = new Headers({
    'content-type': 'font/woff2',
    // Hashed names never change content, so the browser keeps them; private: only the signed-in person's browser.
    'cache-control': 'private, max-age=31536000, immutable',
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'x-robots-tag': 'noindex',
    etag: obj.httpEtag,
  });
  if (!('body' in obj)) return new Response(null, { status: 304, headers }); // If-None-Match matched
  if (request.method === 'HEAD') obj.body.cancel();
  headers.set('content-length', String(obj.size));
  return new Response(request.method === 'HEAD' ? null : obj.body, { status: 200, headers });
}
