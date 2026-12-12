// Yondr UI kit: avatars for every signed-in portal (owner's decision, 12 Dec 2026: "everyone's Google avatar in the
// system; if they don't have one, their first and last initials"; handbook 13 "UI kit"). Pairs with yondr-ui.css.
// No dependencies, no inline styles (strict CSP); works as a classic <script> or an ES module import (it sets
// globalThis.YondrAvatar either way).
//
//   YondrAvatar.html('sam.rivers@overyondr.com', { name: 'Sam Rivers', size: 'sm' })  // markup string (escaped)
//   YondrAvatar.el(email, { size: 'lg', label: 'Sam Rivers' })                        // an element (label = on its own)
//   await YondrAvatar.load();      // once per page: directory names and Google photos from auth.overyondrdev.com
//   YondrAvatar.paint(container);  // after rendering new avatars (load() paints the whole page itself)
//
// Where photos come from: yondr-auth keeps each person's Google profile photo when they sign in and serves them to
// signed-in staff (GET /api/people/photos, credentialed CORS for https://*.overyondrdev.com; PLATFORM.md §8). Names come
// from the people directory (GET /api/people). Both are cached for the tab for 15 minutes. Without either (signed out,
// staging's test sign-in, offline, someone who hasn't signed in since 11 Dec 2026, an image that fails) the avatar
// shows initials: from the directory name, else the name the portal passed, else the email's local part split on
// "." "_" or "-" (sam.rivers -> SR; a single word gives one letter), on a brand tint picked from the email, so a
// person always gets the same colour.
//
// The portal's CSP needs:  img-src https://lh3.googleusercontent.com   connect-src https://auth.overyondrdev.com
// Images load with referrerpolicy="no-referrer", lazily; the <img> has alt="" because the avatar itself carries the
// name (role="img" + aria-label when `label` is given) or is aria-hidden next to a written name.
//
// Source of truth: overyondr-website-v1/scripts/shared/yondr-avatar.js. Keep copies identical (each tool's CI compares).
(function (root) {
  'use strict';
  const AUTH = 'https://auth.overyondrdev.com';
  const PHOTO_HOST = 'lh3.googleusercontent.com';
  const CACHE_KEY = 'yondr-ui.people.v1';
  const CACHE_MS = 15 * 60_000;
  const TINTS = 6;
  const SIZES = new Set(['xs', 'sm', 'md', 'lg']);

  const photos = new Map(); // email -> url
  const names = new Map(); // email -> directory name
  const broken = new Set();
  let loading = null;

  const norm = (e) => String(e == null ? '' : e).trim().toLowerCase();
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  /** Only https images on Google's photo host are ever shown. Pure. */
  function safePhoto(url) {
    try {
      const u = new URL(String(url || ''));
      return u.protocol === 'https:' && u.hostname === PHOTO_HOST && !u.username && !u.password && !u.port ? u.href : '';
    } catch { return ''; }
  }

  /** First and last initials: "Sam Rivers" -> "SR", "Ana María de la Cruz" -> "AC", "sam.rivers@…" -> "SR", "sam@…" -> "S". Pure. */
  function initials(name, email) {
    const letters = (s) => String(s || '').replace(/\([^)]*\)/g, ' ').split(/[\s._\-,]+/).map((w) => (w.match(/\p{L}|\p{N}/u) || [''])[0]).filter(Boolean);
    let parts = letters(name);
    if (!parts.length) parts = letters(String(email || '').replace(/@.*/, '').replace(/\+.*/, ''));
    if (!parts.length) return '?';
    return (parts[0] + (parts.length > 1 ? parts[parts.length - 1] : '')).toLocaleUpperCase('en');
  }

  /** The brand tint (0–5) for an address: the same person always gets the same colour. Pure (FNV-1a). */
  function tint(email) {
    let h = 0x811c9dc5;
    for (const c of norm(email)) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    return h % TINTS;
  }

  /** The name to draw initials from: the directory's, else the one given. */
  const nameOf = (email, given) => names.get(norm(email)) || given || '';
  /** The photo to show, or '' (none, or it failed in this tab). */
  const photoOf = (email) => { const e = norm(email); return e && !broken.has(e) ? photos.get(e) || '' : ''; };

  /**
   * Avatar markup (all values escaped). opts: name, size (xs|sm|md|lg), label (accessible name when the avatar stands
   * alone; otherwise it is hidden from screen readers next to a written name), cls (extra classes).
   */
  function html(email, opts) {
    const o = opts || {};
    const e = norm(email);
    const size = SIZES.has(o.size) ? ` y-av--${o.size}` : '';
    const src = photoOf(e);
    const a11y = o.label ? `role="img" aria-label="${esc(o.label)}"` : 'aria-hidden="true"';
    const img = src ? `<img class="y-av-img" src="${esc(src)}" alt="" referrerpolicy="no-referrer" loading="lazy" decoding="async" data-for="${esc(e)}">` : '';
    return `<span class="y-av${size}${src ? ' has-photo' : ''}${o.cls ? ' ' + esc(o.cls) : ''}" data-y-av="${esc(e)}" data-y-name="${esc(o.name || '')}" data-tint="${tint(e)}" ${a11y}>` +
      `<span class="y-av-ini">${esc(initials(nameOf(e, o.name), e))}</span>${img}</span>`;
  }

  /** The same, as an element. */
  function el(email, opts) {
    const t = root.document.createElement('template');
    t.innerHTML = html(email, opts);
    return t.content.firstChild;
  }

  function photoImg(email, src) {
    const img = root.document.createElement('img');
    img.className = 'y-av-img';
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.dataset.for = email;
    img.src = src;
    return img;
  }

  /**
   * Bring every avatar under `scope` up to date: fill empty ones (a portal can write just
   * <span class="y-av" data-y-av="email" data-y-name="Name" aria-hidden="true"></span>), set its tint, redraw initials
   * from the directory name, and lay the photo over them.
   */
  function paint(scope) {
    const doc = root.document;
    if (!doc) return;
    for (const a of (scope || doc).querySelectorAll('.y-av[data-y-av]')) {
      const e = norm(a.dataset.yAv);
      if (!a.dataset.tint) a.dataset.tint = String(tint(e));
      let ini = a.querySelector('.y-av-ini');
      if (!ini) { ini = doc.createElement('span'); ini.className = 'y-av-ini'; a.prepend(ini); }
      ini.textContent = initials(nameOf(e, a.dataset.yName), e);
      const src = photoOf(e);
      const img = a.querySelector('.y-av-img');
      if (src && !img) { a.classList.add('has-photo'); a.append(photoImg(e, src)); }
      else if (src && img && img.getAttribute('src') !== src) img.src = src;
      if (!a.hasAttribute('role') && !a.hasAttribute('aria-hidden')) a.setAttribute('aria-hidden', 'true');
    }
  }

  /** Replace the known photos ({ email: url }) and names ({ email: name }); bad photo addresses are ignored. */
  function set({ photos: p, names: n } = {}) {
    if (p) { photos.clear(); for (const [k, v] of Object.entries(p)) { const u = safePhoto(v); if (u) photos.set(norm(k), u); } }
    if (n) { names.clear(); for (const [k, v] of Object.entries(n)) if (v) names.set(norm(k), String(v).slice(0, 120)); }
  }

  function readCache() {
    try {
      const c = JSON.parse(root.sessionStorage.getItem(CACHE_KEY) || 'null');
      return c && Date.now() - c.at < CACHE_MS ? c : null;
    } catch { return null; }
  }
  function writeCache() {
    try { root.sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), photos: Object.fromEntries(photos), names: Object.fromEntries(names) })); } catch { /* not cached */ }
  }
  async function getJSON(fetchFn, url, timeoutMs) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetchFn(url, { credentials: 'include', headers: { accept: 'application/json' }, signal: ctrl && ctrl.signal });
      const d = await res.json().catch(() => null); // read it either way, so the request finishes
      return res.ok ? d : null;
    } catch { return null; } finally { if (timer) clearTimeout(timer); }
  }

  /**
   * Load directory names and Google photos once per page (never throws; without them everyone keeps their initials),
   * then paint the page. opts: auth (origin), fetchFn, timeoutMs, names (false to skip the directory call).
   */
  function load(opts) {
    if (loading) return loading;
    const o = opts || {};
    const auth = o.auth || AUTH;
    const fetchFn = o.fetchFn || root.fetch;
    loading = (async () => {
      const cached = o.fetchFn ? null : readCache();
      if (cached) set(cached);
      else if (fetchFn) {
        const [p, d] = await Promise.all([
          getJSON(fetchFn, `${auth}/api/people/photos`, o.timeoutMs || 5000),
          o.names === false ? null : getJSON(fetchFn, `${auth}/api/people`, o.timeoutMs || 5000),
        ]);
        const nm = {};
        for (const person of (d && d.people) || []) if (person && person.email && person.name) nm[person.email] = person.name;
        const ph = Object.assign({}, p && p.photos);
        for (const person of (d && d.people) || []) if (person && person.email && person.photo && !ph[person.email]) ph[person.email] = person.photo;
        set({ photos: ph, names: nm });
        if (p || d) writeCache();
      }
      paint();
      return { photos: photos.size, names: names.size };
    })();
    return loading;
  }

  /** A photo failed (removed, offline, blocked): forget it for this tab and show the initials again. */
  function onError(e) {
    const t = e.target;
    if (!t || t.tagName !== 'IMG' || !t.classList.contains('y-av-img')) return;
    broken.add(norm(t.dataset.for));
    if (t.parentElement) t.parentElement.classList.remove('has-photo');
    t.remove();
  }
  if (root.document) root.document.addEventListener('error', onError, true);

  root.YondrAvatar = { html, el, paint, load, set, initials, tint, safePhoto, photoOf, nameOf, _reset() { photos.clear(); names.clear(); broken.clear(); loading = null; } };
})(typeof globalThis !== 'undefined' ? globalThis : this);
