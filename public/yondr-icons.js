// Yondr UI kit: the portal icons (one family for every tool; final, owner 13 Dec 2026; handbook 13 "Portal icons"). A 24 px
// grid, 1.75 stroke, round caps and joins, and one solid "pin" dot in every glyph (r 1.5): the lock pin of the Yondr
// pouch, the family's signature. Home is the closed pouch, the pin as its stud (r 1.75); it is a drawn abstraction of the
// pouch, not official brand art (no official pouch icon exists in the brand files), pending the brand team. Requests is a
// brief: a page with a plus and a spark. Deck Builder is a slide on an easel with a rising line, the pin at its peak.
//
//   YondrIcons.line('tasks', { size: 20 })   // <svg> in currentColor (inline glyph)
//   YondrIcons.tile('tasks', { size: 'sm' }) // <span class="y-ptile" data-p="tasks"><svg…></span> (the coloured tile)
//   YondrIcons.names                         // every icon name
//
// Tile colours live in yondr-icons.css (same folder): no inline styles (strict CSP). Paths live here, once. An icon with
// `art` (Home) draws that filled, two-tone glyph in its tile instead of the line glyph (colours as SVG attributes).
// No dependencies; works as a classic <script> or an ES module import (it sets globalThis.YondrIcons either way).
// To swap an icon, change its path here (and its colours in yondr-icons.css): every page that uses the map follows.
// Source of truth: overyondr-website-v1/scripts/shared/yondr-icons.js. Keep copies identical.
(function (root) {
  'use strict';
  const ICONS = {
    home: { label: "Home", d: '<path d="M6 9a6 6 0 0 1 12 0l1 10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z"/><path d="M6.1 10c0 2.4 1.9 3.4 3.2 3.7M17.9 10c0 2.4-1.9 3.4-3.2 3.7"/><circle class="pin" cx="12" cy="14" r="1.75"/>',
      art: '<path d="M6 9a6 6 0 0 1 12 0l1 10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z" fill="#1C300B"/><path d="M6 9a6 6 0 0 1 12 0l.1 1c0 4.5-12.2 4.5-12.2 0Z" fill="#4F6B35"/><circle cx="12" cy="13.4" r="1.75" fill="#DAFF6B" stroke="#1C300B" stroke-width="1"/>' },
    requests: { label: "Requests", d: '<path d="M13 6H6.5A2.5 2.5 0 0 0 4 8.5v9A2.5 2.5 0 0 0 6.5 20h7a2.5 2.5 0 0 0 2.5-2.5V10"/><path d="M10 10.5v5M7.5 13h5"/><path d="M19 1.75v1M19 7.25v1M15.75 5h1M21.25 5h1"/><circle class="pin" cx="19" cy="5" r="1.5"/>' },
    tasks: { label: "Tasks", d: '<path d="M8.6 5.2 16.9 3.6a1.8 1.8 0 0 1 2.1 1.4l1.7 8.6"/><rect x="4" y="7.2" width="12.8" height="13.3" rx="2.4"/><path d="m7.6 14.1 2.3 2.3 4-4.4"/><circle class="pin" cx="18.9" cy="7.4" r="1.5"/>' },
    library: { label: "Asset Library", d: '<path d="M8 4.2h10a2.2 2.2 0 0 1 2.2 2.2v10"/><rect x="3.8" y="7.8" width="12.8" height="12.4" rx="2.2"/><path d="m6.2 18 3.4-3.6 2.4 2.2 1.4-1.4 1.8 2"/><circle class="pin" cx="12.9" cy="11.6" r="1.5"/>' },
    ads: { label: "Ad Library", d: '<rect x="3.5" y="4.2" width="17" height="12" rx="2.2"/><path d="M8.5 16.2v4M15.5 16.2v4M6.5 20.2h11"/><path d="M10.6 7.9v4.6l3.8-2.3Z"/><circle class="pin" cx="17.2" cy="7.5" r="1.5"/>' },
    website: { label: "Website review", d: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.4"/><path d="M3.5 8.6h17"/><path d="M12 18s-3.3-2.7-3.3-5.2a3.3 3.3 0 0 1 6.6 0C15.3 15.3 12 18 12 18Z"/><circle class="pin" cx="12" cy="12.8" r="1.5"/>' },
    feedback: { label: "Feedback", d: '<path d="M5.3 4.8h13.4a2.3 2.3 0 0 1 2.3 2.3v7.6a2.3 2.3 0 0 1-2.3 2.3H11l-4.2 3.2v-3.2H5.3A2.3 2.3 0 0 1 3 14.7V7.1a2.3 2.3 0 0 1 2.3-2.3Z"/><circle class="pin" cx="12" cy="10.9" r="1.5"/>' },
    schedule: { label: "Brand Schedule", d: '<rect x="3.5" y="5" width="17" height="15" rx="2.4"/><path d="M8 3v3.6M16 3v3.6M3.5 9.4h17"/><path d="M10.2 13.4h6.3M9.8 16.8h4.6"/><circle class="pin" cx="7.3" cy="13.4" r="1.5"/>' },
    cards: { label: "Christmas cards", d: '<rect x="3.5" y="8" width="17" height="12" rx="2.2"/><path d="m3.9 9.2 8.1 5.6 8.1-5.6"/><path d="M15.6 7.6c-.1-2.3 1.1-3.8 3.6-4.1.2 2.4-1.2 3.9-3.6 4.1Z"/><circle class="pin" cx="13.2" cy="5.4" r="1.5"/>' },
    status: { label: "Platform status", d: '<circle cx="12" cy="12" r="8.6"/><path d="M5.8 12.6h2.4l1.6-3.4 2.6 6.6 1.6-3.2h2"/><circle class="pin" cx="17.6" cy="12.6" r="1.5"/>' },
    builder: { label: "Deck Builder", d: '<rect x="3.5" y="4" width="17" height="11.5" rx="2.2"/><path d="M12 15.5 8.6 20.6M12 15.5l3.4 5.1"/><path d="m6.8 12.2 2.7-2.7 2.3 1.9 3.6-3.6"/><circle class="pin" cx="17" cy="7.4" r="1.5"/>' },
    ops: { label: "Ops", d: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.6"/><path d="M6.6 13h2.2l1.5-3.2 2.4 6 1.5-2.8h1.6"/><circle class="pin" cx="17.2" cy="13" r="1.5"/>' },
  };
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const SIZES = new Set(['xs', 'sm', 'md', 'lg']);
  /** The glyph's markup, the pin solid. Unknown names draw nothing. Pure. */
  function paths(name) {
    const i = ICONS[name];
    return i ? i.d.replace(/class="pin"/g, 'class="pin" fill="currentColor" stroke="none"') : '';
  }
  /** An inline line icon (aria-hidden) in currentColor. Pure. */
  function line(name, opts) {
    const o = opts || {};
    const p = paths(name);
    if (!p) return '';
    const s = Number(o.size) > 0 ? Number(o.size) : 24;
    return `<svg class="y-pic${o.cls ? ' ' + esc(o.cls) : ''}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${p}</svg>`;
  }
  /** The coloured tile (xs 24, sm 28, md 40, lg 52 px; colours from yondr-icons.css; Home's filled art). Pure. */
  function tile(name, opts) {
    const o = opts || {};
    if (!ICONS[name]) return '';
    const size = SIZES.has(o.size) ? o.size : 'md';
    const art = ICONS[name].art;
    const glyph = art ? `<svg class="y-pic y-pic--art" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${art}</svg>` : line(name);
    return `<span class="y-ptile y-ptile--${size}${o.cls ? ' ' + esc(o.cls) : ''}" data-p="${esc(name)}" aria-hidden="true">${glyph}</span>`;
  }
  const label = (name) => (ICONS[name] ? ICONS[name].label : '');
  root.YondrIcons = { line, tile, label, paths, names: Object.keys(ICONS), ICONS };
})(typeof globalThis !== 'undefined' ? globalThis : this);
