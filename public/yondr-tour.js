// Yondr tour: one short tutorial per portal (owner's request, 13 Dec 2026; handbook 13 "Tours"). Pairs with
// yondr-tour.css (same folder). No dependencies, no inline styles or scripts (strict CSP; positions are CSS custom
// properties set through the CSSOM), works as a classic <script> or an ES module import (sets globalThis.YondrTour).
//
//   const tour = YondrTour.create({
//     id: 'assets', version: 2,                       // the portal's tour id and tourVersion (a whole number)
//     steps: [{ id: 'search', target: '[data-tour=search]', title: 'Find anything', body: 'Search by name…',
//               since: 1, major: true, roles: ['admin'],      // roles: optional; since: the version that added it
//               before: async () => openPage('/a/1') }],     // optional: open the page the step points at first
//                                                            // (return false to skip the step)
//     roles: ['viewer'],                               // the signed-in person's roles (for steps with roles)
//     user: email,                                     // whose local fallback to use
//     api: '/api/tour', headers: { 'X-Yondr-Assets': '1' },   // GET ?tour=<id>, POST { tour, seen_version, done }
//   });
//   tour.auto();   // on page load: the full tour on a first visit, or a mini tour of new steps, once each
//   tour.start();  // the "Tour" button: replay the full tour any time
//   End-to-end tests that are not about the tour set localStorage 'yondr-tour.off' = '1': auto() then shows nothing.
//
// Rules (handbook 13 "Tours"): never forced (Skip and Escape always close it, and both count as seen); shown on a first
// visit, tracked by login in the portal's own database (tour_progress), localStorage only as a fallback; a step with
// `since` above what the person has seen comes back once as a mini tour; only `major` steps (the default) join the full
// tour; a missing target is skipped; a target that is there but hidden (the phone drawer) gets the card without a
// spotlight. The spotlight is a soft Dark Green (ink in dark mode) 2 px outline, never Lichen; the page outside is
// dimmed. A step pointing into the UI kit's sidebar opens it while it is the rail. At 720 px and below the card is a
// bottom card. Keyboard: Tab stays in the card, Escape closes, ← → step.
// Motion only under prefers-reduced-motion: no-preference (CSS).
//
// Source of truth: overyondr-website-v1/scripts/shared/yondr-tour.js. Keep copies identical (each tool's CI compares).
(function (root) {
  'use strict';
  const PHONE = '(max-width: 720px)';
  const LS = 'yondr-tour.';
  const TOUR_ID = /^[a-z][a-z0-9-]{0,39}$/;

  // ---------------------------------------------------------------- pure parts (tested in Node)
  const whole = (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
  const since = (s) => whole(s.since) || 1;

  function allowed(step, roles) {
    if (!Array.isArray(step.roles) || !step.roles.length) return true;
    const mine = new Set((roles || []).map((r) => String(r).toLowerCase()));
    return step.roles.some((r) => mine.has(String(r).toLowerCase()));
  }

  /** Problems with a tour config (an empty list means it is fine). */
  function validate(cfg) {
    const out = [];
    if (!cfg || typeof cfg !== 'object') return ['no config'];
    if (!TOUR_ID.test(String(cfg.id || ''))) out.push('id: lowercase letters, digits and dashes, up to 40');
    if (!(whole(cfg.version) >= 1)) out.push('version: a whole number from 1');
    if (!Array.isArray(cfg.steps) || !cfg.steps.length) out.push('steps: at least one');
    const ids = new Set();
    for (const s of cfg.steps || []) {
      if (!s || !s.id) { out.push('a step without an id'); continue; }
      if (ids.has(s.id)) out.push(`step ${s.id}: the id is used twice`);
      ids.add(s.id);
      if (!s.title || !s.body) out.push(`step ${s.id}: needs a title and a body`);
      if (s.since != null && !(whole(s.since) >= 1)) out.push(`step ${s.id}: since must be a whole number from 1`);
      if (since(s) > (whole(cfg.version) || 0)) out.push(`step ${s.id}: since ${since(s)} is above the tour version`);
    }
    return out;
  }

  /**
   * What to show. mode 'auto' (page load) or 'full' (the Tour button).
   * seen: the version the person has seen (null = never). Returns { kind: 'full'|'mini'|null, steps, record }:
   * record = the version to store even when nothing is shown (nothing new for this person's roles).
   */
  function plan(steps, { seen = null, version = 1, roles = [], mode = 'auto' } = {}) {
    const mine = (steps || []).filter((s) => s && allowed(s, roles));
    const full = mine.filter((s) => s.major !== false);
    const seenV = whole(seen);
    if (mode === 'full' || seenV == null) return { kind: full.length ? 'full' : null, steps: full, record: full.length ? null : version };
    if (seenV >= version) return { kind: null, steps: [], record: null };
    const fresh = mine.filter((s) => since(s) > seenV);
    return fresh.length ? { kind: 'mini', steps: fresh, record: null } : { kind: null, steps: [], record: version };
  }

  /**
   * Where the card goes beside a target rect (desktop). Returns { x, y, side }. r: the target's rect (or null),
   * card: { w, h }, view: { w, h }. Order: right, below, above, left; always kept 16 px inside the window.
   */
  function place(r, card, view) {
    const m = 16, gap = 14;
    const clampX = (x) => Math.max(m, Math.min(x, view.w - card.w - m));
    const clampY = (y) => Math.max(m, Math.min(y, view.h - card.h - m));
    if (!r) return { x: clampX((view.w - card.w) / 2), y: clampY((view.h - card.h) / 2), side: 'none' };
    if (r.right + gap + card.w <= view.w - m) return { x: r.right + gap, y: clampY(r.top), side: 'right' };
    if (r.bottom + gap + card.h <= view.h - m) return { x: clampX(r.left), y: r.bottom + gap, side: 'below' };
    if (r.top - gap - card.h >= m) return { x: clampX(r.left), y: r.top - gap - card.h, side: 'above' };
    if (r.left - gap - card.w >= m) return { x: r.left - gap - card.w, y: clampY(r.top), side: 'left' };
    return { x: clampX(view.w - card.w - m), y: clampY(view.h - card.h - m), side: 'none' };
  }

  /** A short, non-reversible key per person for the local fallback (the email is never stored). */
  function personKey(email) {
    let h = 2166136261;
    for (const ch of String(email || '').trim().toLowerCase()) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
    return h.toString(36);
  }

  // ---------------------------------------------------------------- the tour
  function create(cfg) {
    const problems = validate(cfg);
    if (problems.length) throw new Error('YondrTour: ' + problems.join('; '));
    const doc = root.document;
    const api = cfg.api || '/api/tour';
    const fetchFn = cfg.fetchFn || (root.fetch && root.fetch.bind(root));
    const lsKey = LS + cfg.id + '.' + personKey(cfg.user);
    let seen; // undefined = not loaded yet
    let ui = null;

    const readLocal = () => { try { const v = root.localStorage.getItem(lsKey); return v == null ? null : whole(Number(v)); } catch { return null; } };
    const writeLocal = (v) => { try { root.localStorage.setItem(lsKey, String(v)); } catch { /* private mode: not remembered */ } };

    async function load() {
      if (seen !== undefined) return seen;
      try {
        const r = await fetchFn(`${api}?tour=${encodeURIComponent(cfg.id)}`, { credentials: 'same-origin', headers: { accept: 'application/json' } });
        if (!r.ok) throw new Error(String(r.status));
        const d = await r.json();
        seen = whole(d && d.seen_version);
        const local = readLocal();
        if (local != null && (seen == null || local > seen)) seen = local; // a save that failed earlier still counts
        if (seen != null) writeLocal(seen);
      } catch { seen = readLocal(); }
      return seen;
    }

    async function save(version, done) {
      if (seen == null || version > seen) seen = version;
      writeLocal(seen);
      try {
        await fetchFn(api, {
          method: 'POST', credentials: 'same-origin',
          headers: Object.assign({ 'content-type': 'application/json', accept: 'application/json' }, cfg.headers || {}),
          body: JSON.stringify({ tour: cfg.id, seen_version: version, done: !!done }),
        });
      } catch { /* kept locally; sent again next time */ }
    }

    async function auto() {
      if (ui) return false;
      try { if (root.localStorage.getItem(LS + 'off') === '1') return false; } catch { /* no storage: shown as usual */ }
      await load();
      const p = plan(cfg.steps, { seen, version: cfg.version, roles: cfg.roles, mode: 'auto' });
      if (p.record) { await save(p.record, false); return false; }
      if (!p.kind) return false;
      return open(p.steps, p.kind);
    }

    function start() {
      if (ui) close(false);
      const p = plan(cfg.steps, { version: cfg.version, roles: cfg.roles, mode: 'full' });
      return p.kind ? open(p.steps, 'full') : false;
    }

    // -------- the DOM
    const visible = (el) => {
      if (!el || !el.getClientRects().length) return false;
      const b = el.getBoundingClientRect();
      if (b.width < 1 || b.height < 1) return false;
      return !el.closest('[inert], [hidden], [aria-hidden=true]');
    };
    function resolve(step) {
      if (!step.target) return { el: null };
      let list = [];
      try { list = [...doc.querySelectorAll(step.target)]; } catch { return null; }
      if (!list.length) return null; // missing: skip the step
      return { el: list.find(visible) || null };
    }

    function open(steps, kind) {
      if (!doc || !doc.body) return false;
      // A step with before() (it opens the page it points at) is checked when it is reached; the rest now.
      const live = steps.filter((s) => typeof s.before === 'function' || resolve(s));
      if (!live.length) return false;
      save(cfg.version, false); // shown once = seen (Skip counts as seen)
      const back = doc.activeElement;
      const wrap = doc.createElement('div');
      wrap.className = 'yt-root';
      wrap.setAttribute('data-yondr-tour', cfg.id);
      wrap.innerHTML = `<div class="yt-block" data-yt-block></div><div class="yt-ring" data-yt-ring hidden></div>
        <section class="yt-card" role="dialog" aria-modal="true" aria-labelledby="yt-title" aria-describedby="yt-body" tabindex="-1">
          <p class="yt-count" data-yt-count></p><h2 class="yt-title" id="yt-title" data-yt-title></h2><p class="yt-body" id="yt-body" data-yt-body></p>
          <div class="yt-foot"><button type="button" class="yt-btn yt-btn--quiet" data-yt-skip>Skip</button><span class="yt-grow"></span>
          <button type="button" class="yt-btn" data-yt-back>Back</button><button type="button" class="yt-btn yt-btn--primary" data-yt-next>Next</button></div>
        </section><p class="yt-vh" aria-live="polite" data-yt-live></p>`;
      doc.body.appendChild(wrap);
      doc.documentElement.classList.add('yt-open');
      const $ = (s) => wrap.querySelector(s);
      const card = $('.yt-card'), ring = $('[data-yt-ring]');
      const phone = root.matchMedia ? root.matchMedia(PHONE) : { matches: false };
      let i = 0, target = null, raf = 0, peeked = false;

      const setVar = (el, k, v) => el.style.setProperty(k, Math.round(v) + 'px');
      function layout() {
        raf = 0;
        const vw = root.innerWidth, vh = root.innerHeight;
        if (target && !target.isConnected) { const again = resolve(live[i]); target = again ? again.el : null; } // the page redrew it
        const r = target && visible(target) ? target.getBoundingClientRect() : null;
        ring.hidden = !r;
        wrap.classList.toggle('yt-nospot', !r);
        if (r) {
          const pad = 4;
          const top = Math.max(4, r.top - pad), left = Math.max(4, r.left - pad);
          const bottom = Math.min(vh - 4, r.bottom + pad), right = Math.min(vw - 4, r.right + pad);
          setVar(ring, '--yt-rx', left); setVar(ring, '--yt-ry', top);
          setVar(ring, '--yt-rw', Math.max(8, right - left)); setVar(ring, '--yt-rh', Math.max(8, bottom - top));
        }
        if (phone.matches) {
          // A bottom card; it moves to the top only when the target sits where the card would be.
          const ch = card.offsetHeight;
          wrap.classList.toggle('yt-top', !!r && r.bottom > vh - ch - 24 && r.top > ch + 24);
          return;
        }
        wrap.classList.remove('yt-top');
        const p = place(r, { w: card.offsetWidth, h: card.offsetHeight }, { w: vw, h: vh });
        setVar(card, '--yt-cx', p.x); setVar(card, '--yt-cy', p.y);
        card.setAttribute('data-side', p.side);
      }
      const relayout = () => { if (!raf) raf = root.requestAnimationFrame(layout); };

      let busy = false;
      async function show(n, dir) {
        if (busy || !ui) return;
        busy = true;
        let res = null;
        try {
          for (; n >= 0 && n < live.length; n += dir || 1) { // a step whose target is gone is skipped
            const st = live[n];
            if (typeof st.before === 'function') {
              wrap.classList.add('yt-wait');
              try {
                if ((await st.before(st)) === false) continue;
                // The page it opened may still be drawing: give its target up to 4 s to appear.
                for (let t = 0; t < 40 && !resolve(st) && ui; t++) await new Promise((r) => root.setTimeout(r, 100));
              } catch { continue; } finally { wrap.classList.remove('yt-wait'); }
              if (!ui) return;
            }
            res = resolve(st);
            if (res) break;
          }
        } finally { busy = false; }
        if (!res) { if (n < 0 && i >= 0 && dir < 0) return; close(true); return; }
        i = n;
        const s = live[i];
        target = res.el;
        // A step about the UI kit's sidebar opens it (labels showing) while the sidebar is the rail (yondr-shell.js).
        const peek = !!target && !phone.matches && !!target.closest('.y-sb') && !doc.documentElement.classList.contains('y-docked');
        if (peek !== peeked) { doc.documentElement.classList.toggle('y-peek', peek); peeked = peek; if (peek) root.setTimeout(relayout, 230); }
        if (target && visible(target)) {
          const b = target.getBoundingClientRect();
          const room = phone.matches ? root.innerHeight * 0.55 : root.innerHeight;
          if (b.top < 0 || b.bottom > room) target.scrollIntoView({ block: phone.matches ? 'start' : 'center', inline: 'nearest' });
        }
        const total = live.length;
        $('[data-yt-count]').textContent = (kind === 'mini' ? 'New · ' : '') + `${i + 1} of ${total}`;
        $('[data-yt-title]').textContent = s.title;
        $('[data-yt-body]').textContent = s.body;
        $('[data-yt-back]').hidden = i === 0;
        $('[data-yt-next]').textContent = i === total - 1 ? (total === 1 ? 'Got it' : 'Done') : 'Next';
        $('[data-yt-skip]').hidden = i === total - 1;
        $('[data-yt-live]').textContent = `Step ${i + 1} of ${total}. ${s.title}. ${s.body}`;
        layout();
        $('[data-yt-next]').focus({ preventScroll: true });
      }

      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); return; }
        if (e.key === 'ArrowRight' && !e.altKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); show(i + 1, 1); return; }
        if (e.key === 'ArrowLeft' && !e.altKey && !e.metaKey && !e.ctrlKey && i > 0) { e.preventDefault(); show(i - 1, -1); return; }
        if (e.key === 'Tab') {
          const f = [...card.querySelectorAll('button')].filter((b) => !b.hidden);
          if (!f.length) return;
          const a = f.indexOf(doc.activeElement);
          if (e.shiftKey && a <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
          else if (!e.shiftKey && (a === f.length - 1 || a === -1)) { e.preventDefault(); f[0].focus(); }
        }
        e.stopPropagation(); // the page's own shortcuts wait until the tour is closed
      }
      function onClick(e) {
        const t = e.target;
        if (t.closest('[data-yt-skip]')) close(false);
        else if (t.closest('[data-yt-next]')) show(i + 1, 1);
        else if (t.closest('[data-yt-back]')) show(i - 1, -1);
        else if (t.closest('[data-yt-block]') || t === ring) card.focus({ preventScroll: true }); // the dimmed page does nothing
      }
      function onFocusIn(e) { if (!wrap.contains(e.target)) $('[data-yt-next]').focus({ preventScroll: true }); }

      doc.addEventListener('keydown', onKey, true);
      doc.addEventListener('focusin', onFocusIn, true);
      wrap.addEventListener('click', onClick);
      root.addEventListener('resize', relayout);
      root.addEventListener('scroll', relayout, true);

      function close(done) {
        if (!ui) return;
        ui = null;
        doc.removeEventListener('keydown', onKey, true);
        doc.removeEventListener('focusin', onFocusIn, true);
        root.removeEventListener('resize', relayout);
        root.removeEventListener('scroll', relayout, true);
        if (raf) root.cancelAnimationFrame(raf);
        wrap.remove();
        doc.documentElement.classList.remove('yt-open');
        if (peeked) doc.documentElement.classList.remove('y-peek');
        if (done) save(cfg.version, true);
        if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
        if (typeof cfg.onClose === 'function') cfg.onClose({ done: !!done, kind });
      }
      ui = { close };
      show(0, 1);
      root.requestAnimationFrame(() => wrap.classList.add('yt-moves')); // glide between steps, not into the first one
      if (typeof cfg.onOpen === 'function') cfg.onOpen({ kind, steps: live.map((s) => s.id) });
      return true;
    }

    function close(done) { if (ui) ui.close(!!done); }

    return {
      auto, start, close, load,
      isOpen: () => !!ui,
      seenVersion: () => (seen === undefined ? null : seen),
    };
  }

  root.YondrTour = { create, plan, validate, place, personKey, allowed };
})(typeof window !== 'undefined' ? window : globalThis);
