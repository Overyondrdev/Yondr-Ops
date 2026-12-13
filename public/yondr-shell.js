// Yondr UI kit: the collapsible sidebar shell for every signed-in portal (owner's decision, 12 Dec 2026; handbook 13
// "UI kit"). Pairs with yondr-ui.css (same folder). No dependencies, no inline styles or scripts (strict CSP), works as a
// classic <script> or as an ES module import (it sets globalThis.YondrShell either way).
//
//   <body class="y-app"><div class="y-shell"><aside class="y-sb" id="y-sidebar"></aside>
//     <div class="y-main"><main id="main" class="y-page">…</main></div></div>
//   <script src="/yondr-shell.js"></script>
//   const shell = YondrShell.mount({
//     tool: 'Requests', home: '/', logo: { light: '/brand/yondr-dark-green.svg', dark: '/brand/yondr-off-white.svg' },
//     toolIcon: 'requests',                                                 // the portal's icon tile beside its name (needs yondr-icons.js)
//     search: { label: 'Search', kbd: '/', onClick: openSearch },          // or href
//     action: { label: 'New request', icon: 'plus', href: '/new' },        // the one solid Dark Green button
//     groups: [{ items: [{ id: 'home', label: 'Home', icon: 'home', href: '/' },
//                        { id: 'approvals', label: 'Approvals', icon: 'approve', href: '/approvals', count: 2, countLabel: '2 to approve' }] },
//              { label: 'Projects', items: [{ id: 'p1', label: 'Pouch 3', color: 'moss', href: '/p/1' }] }],
//     foot: [{ id: 'tour', label: 'Tour', icon: 'help', onClick: startTour }],
//     me: { email, name, role, href: '/me' },                             // avatar via yondr-avatar.js when loaded
//     active: 'home', user: email,                                          // user: whose collapsed choice to remember
//     onSelect: (item, event) => {},                                        // optional, for single-page apps
//   });
//   shell.setActive('approvals'); shell.setCount('approvals', 3); shell.collapse(true); shell.openDrawer();
//
// A portal that renders its own sidebar markup (same classes; handbook 13 has the contract) calls
// YondrShell.wire({ user }) instead: it adds the rail, drawer, "[" shortcut and remembered choice to that markup.
//
// Behaviour: expanded (248 px) or a 64 px icon rail with tooltips and Lichen count dots; the choice is remembered per
// person in localStorage (any failure ignored); with no saved choice it starts collapsed below 1024 px; at 720 px and
// below it is a slide-over drawer (focus moves in, Tab stays inside, Escape or the scrim closes it, focus returns to the
// menu button, the page behind is inert). "[" toggles it (not while typing). aria-expanded on both toggles. Motion is
// CSS only and off under prefers-reduced-motion.
//
// Source of truth: overyondr-website-v1/scripts/shared/yondr-shell.js. Keep copies identical (each tool's CI compares).
(function (root) {
  'use strict';
  const PHONE = '(max-width: 720px)';
  const NARROW = '(max-width: 1023px)';
  const KEY = 'yondr-ui.rail.';

  // A small line-icon set (24 × 24, stroke). Unknown names draw nothing.
  const ICONS = {
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    chevL: '<path d="m15 6-6 6 6 6"/>',
    chevR: '<path d="m9 6 6 6-6 6"/>',
    chevD: '<path d="m6 9 6 6 6-6"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    checkc: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.2 2.4 2.4 4.6-4.8"/>',
    home: '<path d="m4 11 8-7 8 7v9H4Z"/><path d="M10 20v-5h4v5"/>',
    inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5.5 5h13L21 13v6H3v-6Z"/>',
    approve: '<path d="M9 12.5 11 14.5 15.5 10"/><path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6Z"/>',
    queue: '<path d="M4 6h16M4 12h16M4 18h10"/>',
    route: '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.5"/>',
    help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.5a2.5 2.5 0 0 1 4.8.8c0 1.7-2.4 2.2-2.4 3.7M12 17h.01"/>',
    board: '<rect x="3.5" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="10" rx="1.5"/><rect x="16.5" y="4" width="4" height="13" rx="1.5"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
    cal: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>',
    grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="m4 18 5-5 4 4 3-3 4 4"/>',
    book: '<path d="M5 4.5h10a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3Z"/><path d="M5 17a3 3 0 0 1 3-3h10"/>',
    bookmark: '<path d="M6.5 4h11v16l-5.5-4-5.5 4Z"/>',
    chart: '<path d="M4 20h16M7 16v-5M12 16V7M17 16v-8"/>',
    sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    chat: '<path d="M21 12a8 8 0 0 1-11.8 7L4 20l1-4.7A8 8 0 1 1 21 12Z"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15Z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    filter: '<path d="M4 5h16l-6 7.5V19l-4 1.5v-8Z"/>',
    flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
    pulse: '<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>',
    shield: '<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6Z"/>',
    database: '<ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
    wrench: '<path d="M14.5 6.5a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3l7.5-7.5"/><path d="M14.5 6.5 17 4l3 3-2.5 2.5"/>',
    sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>',
    pen: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    signout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
    arrowL: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
    arrowR: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    dots: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  };
  const COLORS = new Set(['moss', 'forest', 'lichen', 'sage', 'stone', 'offwhite']);

  /** HTML-escape any value. Pure. */
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }
  /** Only http(s), root-relative, hash or query links; anything else (javascript:, data:) becomes '#'. Pure. */
  function safeHref(h) {
    const s = String(h == null ? '' : h).trim();
    if (!s) return '';
    if (/^(\/(?!\/)|#|\?)/.test(s)) return s;
    return /^https:\/\//i.test(s) ? s : '#';
  }
  /** An inline SVG icon as markup (aria-hidden). Pure. */
  function icon(name, cls) {
    const p = ICONS[name];
    return p ? `<svg class="y-i${cls ? ' ' + esc(cls) : ''}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${p}</svg>` : '';
  }
  /** A short, stable, non-reversible key for a person (their choice is remembered under it). Pure. */
  function personKey(user) {
    let h = 0x811c9dc5;
    for (const c of String(user || 'anyone').toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    return KEY + h.toString(36);
  }

  /** The tool's name in the sidebar header and the phone menu bar, with its portal icon tile when yondr-icons.js is loaded. */
  function toolHTML(c, home) {
    const I = root.YondrIcons;
    const tile = c.toolIcon && I && typeof I.tile === 'function' ? I.tile(String(c.toolIcon), { size: 'xs' }) : '';
    return tile ? `<a class="y-sb-tool y-sb-tool--ic" href="${esc(home)}">${tile}<span>${esc(c.tool)}</span></a>` : `<a class="y-sb-tool" href="${esc(home)}">${esc(c.tool)}</a>`;
  }

  function itemHTML(it, active) {
    const on = it.id != null && String(it.id) === String(active);
    const count = it.count != null && it.count !== '' && Number(it.count) !== 0 ? String(it.count) : '';
    const tip = it.label + (count ? ` · ${it.countLabel || count}` : '');
    const lead = it.color && COLORS.has(it.color) ? `<span class="y-sb-sq" data-c="${it.color}"></span>` : icon(it.icon || '');
    const cnt = count ? `<span class="y-sb-cnt" aria-hidden="true">${esc(count)}</span><span class="y-vh">, ${esc(it.countLabel || count)}</span>` : '';
    const attrs = `class="y-sb-i${it.quiet ? ' y-sb-quiet' : ''}" data-y-id="${esc(it.id)}" data-y-tip="${esc(tip)}"${on ? ' aria-current="page"' : ''}`;
    const inner = `${lead}<span class="y-sb-lb">${esc(it.label)}</span>${cnt}`;
    const href = safeHref(it.href);
    return href ? `<a ${attrs} href="${esc(href)}">${inner}</a>` : `<button type="button" ${attrs}>${inner}</button>`;
  }

  /**
   * The sidebar's inner markup for a config (everything escaped; hrefs limited to safe ones). Pure, so it is tested in
   * Node and portals can render it on the server.
   */
  function sidebarHTML(cfg, state) {
    const c = cfg || {};
    const rail = !!(state && state.rail);
    const logo = c.logo || {};
    const home = safeHref(c.home || '/') || '/';
    const imgs = (logo.light ? `<img class="y-light-only" src="${esc(safeHref(logo.light))}" alt="">` : '') + (logo.dark ? `<img class="y-dark-only" src="${esc(safeHref(logo.dark))}" alt="">` : '');
    let h = `<div class="y-sb-top"><a class="y-sb-logo" href="${esc(safeHref(c.portalHome || 'https://overyondrdev.com/'))}" aria-label="Yondr Dev Portal — all portals">${imgs}</a>`;
    if (c.tool) h += toolHTML(c, home);
    h += `<button type="button" class="y-sb-close" aria-label="Close menu">${icon('x', 'y-i--sm')}</button></div>`;
    if (c.search) {
      const s = c.search, href = safeHref(s.href);
      const inner = `${icon('search', 'y-i--sm')}<span class="y-sb-lb">${esc(s.label || 'Search')}</span>${s.kbd ? `<span class="y-kbd" aria-hidden="true">${esc(s.kbd)}</span>` : ''}`;
      const a = `class="y-sb-search" data-y-id="search" data-y-tip="${esc(s.label || 'Search')}"`;
      h += href ? `<a ${a} href="${esc(href)}">${inner}</a>` : `<button type="button" ${a}>${inner}</button>`;
    }
    if (c.action) {
      const a = c.action, href = safeHref(a.href);
      const inner = `${icon(a.icon || 'plus', 'y-i--sm')}<span class="y-sb-lb">${esc(a.label)}</span>`;
      const at = `class="y-sb-action" data-y-id="action" data-y-tip="${esc(a.label)}"`;
      h += href ? `<a ${at} href="${esc(href)}">${inner}</a>` : `<button type="button" ${at}>${inner}</button>`;
    }
    h += `<nav class="y-sb-nav" aria-label="${esc(c.navLabel || (c.tool ? c.tool + ' sections' : 'Sections'))}">`;
    for (const g of c.groups || []) {
      if (g.label) h += `<p class="y-sb-h">${esc(g.label)}</p>`;
      for (const it of g.items || []) h += itemHTML(it, c.active);
    }
    h += '</nav><div class="y-sb-foot">';
    for (const it of c.foot || []) h += itemHTML(it, c.active);
    if (c.me) {
      const m = c.me, href = safeHref(m.href);
      const av = `<span class="y-av y-av--lg" data-y-av="${esc(String(m.email || '').toLowerCase())}" data-y-name="${esc(m.name || '')}" aria-hidden="true"></span>`;
      const inner = `${av}<span class="y-sb-lb"><span>${esc(m.name || m.email || '')}</span>${m.role ? `<small>${esc(m.role)}</small>` : ''}</span>`;
      const at = `class="y-sb-me" data-y-tip="${esc(m.name || m.email || '')}"`;
      h += href ? `<a ${at} href="${esc(href)}">${inner}</a>` : `<div ${at}>${inner}</div>`;
    }
    h += `<button type="button" class="y-sb-toggle" aria-controls="${esc(c.id || 'y-sidebar')}" aria-expanded="${rail ? 'false' : 'true'}" data-y-tip="${rail ? 'Expand sidebar' : 'Collapse sidebar'} ( [ )">`;
    h += `${icon('chevL', 'y-i--sm')}<span class="y-sb-lb">${rail ? 'Expand' : 'Collapse'}</span><span class="y-kbd" aria-hidden="true">[</span></button></div>`;
    return h;
  }

  /** Menu bar for phones (logo, tool name, the button that opens the drawer). Pure. */
  function mbarHTML(cfg) {
    const c = cfg || {};
    const logo = c.logo || {};
    const imgs = (logo.light ? `<img class="y-light-only" src="${esc(safeHref(logo.light))}" alt="">` : '') + (logo.dark ? `<img class="y-dark-only" src="${esc(safeHref(logo.dark))}" alt="">` : '');
    return `<button type="button" class="y-btn y-btn--icon y-btn--sm y-mbar-menu" aria-controls="${esc(c.id || 'y-sidebar')}" aria-expanded="false" aria-label="Menu">${icon('menu', 'y-i--sm')}</button>` +
      `<a class="y-sb-logo" href="${esc(safeHref(c.portalHome || 'https://overyondrdev.com/'))}" aria-label="Yondr Dev Portal — all portals">${imgs}</a>` +
      (c.tool ? toolHTML(c, safeHref(c.home || '/') || '/') : '') + '<div class="y-mbar-end"></div>';
  }

  // ---------------------------------------------------------------- browser behaviour
  function readRail(user) {
    try {
      const v = root.localStorage.getItem(personKey(user));
      return v === '1' ? true : v === '0' ? false : null;
    } catch { return null; }
  }
  function saveRail(user, rail) {
    try { root.localStorage.setItem(personKey(user), rail ? '1' : '0'); } catch { /* private mode, blocked storage: not remembered */ }
  }
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const typing = (t) => !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''));

  /**
   * Wire behaviour onto sidebar markup that follows the contract (rendered by mount() or by the portal itself).
   * Returns { collapse(bool?), isCollapsed(), openDrawer(), closeDrawer(), destroy() }.
   */
  function wire(opts) {
    const o = opts || {};
    const doc = root.document;
    const html = doc.documentElement;
    const sb = o.sidebar || doc.querySelector('.y-sb');
    if (!sb) throw new Error('YondrShell: no .y-sb element');
    if (!sb.id) sb.id = 'y-sidebar';
    const shellEl = sb.closest('.y-shell') || doc.body;
    const main = shellEl.querySelector('.y-main');
    let mbar = main && main.querySelector('.y-mbar');
    if (main && !mbar && o.cfg) {
      mbar = doc.createElement('header');
      mbar.className = 'y-mbar';
      mbar.innerHTML = mbarHTML(Object.assign({}, o.cfg, { id: sb.id }));
      main.prepend(mbar);
    }
    let scrim = shellEl.querySelector('.y-scrim-side');
    if (!scrim) {
      scrim = doc.createElement('div');
      scrim.className = 'y-scrim-side';
      scrim.setAttribute('aria-hidden', 'true');
      shellEl.append(scrim);
    }
    const menuBtn = mbar && mbar.querySelector('.y-mbar-menu');
    const phone = root.matchMedia ? root.matchMedia(PHONE) : { matches: false };
    const narrow = root.matchMedia ? root.matchMedia(NARROW) : { matches: false };
    const saved = readRail(o.user);
    let rail = saved == null ? !!narrow.matches : saved;
    let open = false;
    let lastFocus = null;

    function paintToggle() {
      const t = sb.querySelector('.y-sb-toggle');
      if (!t) return;
      t.setAttribute('aria-expanded', rail ? 'false' : 'true');
      t.setAttribute('aria-label', rail ? 'Expand sidebar' : 'Collapse sidebar');
      t.dataset.yTip = (rail ? 'Expand sidebar' : 'Collapse sidebar') + ' ( [ )';
      const lb = t.querySelector('.y-sb-lb');
      if (lb) lb.textContent = rail ? 'Expand' : 'Collapse';
    }
    function apply() {
      html.classList.toggle('y-rail', rail);
      paintToggle();
    }
    function collapse(v) {
      rail = v == null ? !rail : !!v;
      saveRail(o.user, rail);
      apply();
      if (o.onToggle) o.onToggle(rail);
      return rail;
    }
    function trap(e) {
      if (!open) return;
      if (e.key === 'Escape') { e.preventDefault(); closeDrawer(); return; }
      if (e.key !== 'Tab') return;
      const f = [...sb.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === doc.activeElement);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    function openDrawer() {
      if (!phone.matches || open) return;
      open = true;
      lastFocus = doc.activeElement;
      html.classList.add('y-drawer-open');
      if (menuBtn) menuBtn.setAttribute('aria-expanded', 'true');
      if (main) main.inert = true;
      sb.setAttribute('role', 'dialog');
      sb.setAttribute('aria-modal', 'true');
      const target = sb.querySelector('[aria-current]') || sb.querySelector(FOCUSABLE);
      if (target) { target.focus(); if (doc.activeElement !== target && root.requestAnimationFrame) root.requestAnimationFrame(() => target.focus()); }
    }
    function closeDrawer() {
      if (!open) return;
      open = false;
      html.classList.remove('y-drawer-open');
      if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
      if (main) main.inert = false;
      sb.removeAttribute('role');
      sb.removeAttribute('aria-modal');
      (menuBtn || lastFocus || doc.body).focus();
    }
    const onKey = (e) => {
      trap(e);
      if (e.key === '[' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(e.target)) {
        e.preventDefault();
        if (phone.matches) open ? closeDrawer() : openDrawer();
        else collapse();
      }
    };
    const onClick = (e) => {
      const t = e.target.closest ? e.target : null;
      if (!t) return;
      if (t.closest('.y-sb-toggle')) { collapse(); return; }
      if (t.closest('.y-sb-close') || t === scrim) { closeDrawer(); return; }
      if (menuBtn && t.closest('.y-mbar-menu')) { open ? closeDrawer() : openDrawer(); return; }
      const hit = t.closest('.y-sb [data-y-id]');
      if (hit && sb.contains(hit)) {
        if (o.onSelect) o.onSelect(hit.dataset.yId, e);
        if (open && !e.defaultPrevented && hit.tagName === 'A') closeDrawer();
        else if (open && o.onSelect) closeDrawer();
      }
    };
    const onPhone = () => { if (!phone.matches) closeDrawer(); };
    doc.addEventListener('keydown', onKey);
    doc.addEventListener('click', onClick);
    if (phone.addEventListener) phone.addEventListener('change', onPhone);
    apply();
    return {
      collapse, isCollapsed: () => rail, openDrawer, closeDrawer, sidebar: sb,
      destroy() {
        doc.removeEventListener('keydown', onKey);
        doc.removeEventListener('click', onClick);
        if (phone.removeEventListener) phone.removeEventListener('change', onPhone);
        html.classList.remove('y-rail', 'y-drawer-open');
      },
    };
  }

  /** Render the sidebar from a config into .y-sb, then wire it. Returns wire()'s API plus setActive and setCount. */
  function mount(cfg) {
    const c = Object.assign({}, cfg);
    const doc = root.document;
    const sb = c.sidebar || doc.querySelector('.y-sb');
    if (!sb) throw new Error('YondrShell: add <aside class="y-sb" id="y-sidebar"> to the page');
    if (!sb.id) sb.id = c.id || 'y-sidebar';
    c.id = sb.id;
    if (!sb.hasAttribute('aria-label')) sb.setAttribute('aria-label', 'Main');
    const pre = readRail(c.user);
    const narrow = root.matchMedia ? root.matchMedia(NARROW).matches : false;
    sb.innerHTML = sidebarHTML(c, { rail: pre == null ? narrow : pre });
    const find = (id) => sb.querySelector(`[data-y-id="${String(id).replace(/["\\]/g, '\\$&')}"]`);
    const items = new Map();
    for (const g of c.groups || []) for (const it of g.items || []) items.set(String(it.id), it);
    for (const it of c.foot || []) items.set(String(it.id), it);
    const api = wire({
      sidebar: sb, cfg: c, user: c.user, onToggle: c.onToggle,
      onSelect: (id, e) => {
        const it = items.get(String(id)) || (id === 'search' ? c.search : id === 'action' ? c.action : null);
        if (it && typeof it.onClick === 'function') it.onClick(e);
        if (c.onSelect) c.onSelect(it || { id }, e);
      },
    });
    if (root.YondrAvatar && c.me) root.YondrAvatar.paint(sb);
    api.setActive = (id) => {
      c.active = id;
      for (const el of sb.querySelectorAll('.y-sb-i[aria-current]')) el.removeAttribute('aria-current');
      const el = id != null && find(id);
      if (el) el.setAttribute('aria-current', 'page');
    };
    api.setCount = (id, n) => {
      const it = items.get(String(id));
      const el = find(id);
      if (!it || !el) return;
      it.count = n;
      const tmp = doc.createElement('div');
      tmp.innerHTML = itemHTML(it, c.active);
      el.replaceWith(tmp.firstChild);
    };
    return api;
  }

  const api = { mount, wire, sidebarHTML, mbarHTML, icon, esc, safeHref, personKey, ICONS };
  root.YondrShell = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
