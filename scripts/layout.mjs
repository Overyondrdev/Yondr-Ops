// Layout check: "previews and text never overlap; leave room for the feedback tab" (Yondr UI, handbook 13).
// A copy of asset-library e2e/layout.mjs without its @playwright/test import, and with two fixes: visually hidden
// text inside a heading or link (`.sr`) is not counted as reaching the edge or being clipped, and a box is "clipped"
// only when its text is cut (not when a decorative ::after bleeds out of it). It needs no dependency:
// scripts/layout-check.mjs drives it with a globally installed Playwright.
//
// It looks at the page as rendered right now and reports four kinds of problem:
//   1. horizontal scroll (the page is wider than the viewport);
//   2. overlap: text inside a card/tile whose glyphs intersect an image, canvas, svg, video or preview region
//      ([data-preview]) of that same card. Text *inside* a preview region is the preview itself and is not counted;
//   3. clipping: a visible heading, label, button, link or pill whose text is cut off (wider than its box, or outside
//      an `overflow: hidden` ancestor) without `text-overflow: ellipsis`;
//   4. the feedback tab: a heading, link, button, field or label reaching into the strip at the right edge where the
//      feedback widget's tab sits (pass `tabStrip: { wide: 0, narrow: 0 }` on a page without the widget).
// Deterministic: it measures boxes, never pixels or screenshots.

/** Defaults; pass your own in `opts` (a portal's card classes differ). */
export const LAYOUT_DEFAULTS = {
  // Containers inside which text and previews must not share space.
  cards: '[data-card], .card, .tile, .cat, .vcard, .soon-tile, .swatch-card, .qrow, .preset, .kpi, .tip, .file-row, .suggest a',
  // What counts as a preview (besides <img>, <canvas>, <svg>, <video>).
  previews: '[data-preview]',
  // Small things laid over a preview on purpose, each with its own solid background (status pills, a checkbox, a
  // copy-link button). Text inside these is not counted as overlapping.
  overlays: '.badges, .sel, .tile-copy, [data-overlay]',
  // Width of the strip the feedback tab needs at the right edge (its launcher is ~40 px wide, ~32 px at ≤ 480 px).
  tabStrip: { wide: 44, narrow: 34, narrowMax: 480 },
  // Ignore these entirely (e.g. the staging ribbon, the widget itself).
  ignore: '#yondr-feedback, .stg-ribbon, [data-layout-ignore]',
};

/** Measure the page; returns a list of problems (empty when the layout is clean). */
export async function layoutProblems(page, opts = {}) {
  const o = { ...LAYOUT_DEFAULTS, ...opts, tabStrip: { ...LAYOUT_DEFAULTS.tabStrip, ...(opts.tabStrip || {}) } };
  return page.evaluate((o) => {
    const out = [];
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const T = 1; // tolerance in px (sub-pixel rounding)
    const name = (el) => {
      const id = el.id ? `#${el.id}` : '';
      const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : '';
      const txt = (el.textContent || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      return `<${el.tagName.toLowerCase()}${id}${cls}>${txt ? ` "${txt}"` : ''}`;
    };
    const ignored = (el) => !!el.closest(o.ignore);
    const visible = (el) => {
      if (ignored(el)) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      for (let e = el; e; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
        if (s.clip && s.clip !== 'auto' && s.position === 'absolute') return false; // visually hidden (.sr)
      }
      return true;
    };
    const hit = (a, b) => a.left < b.right - T && b.left < a.right - T && a.top < b.bottom - T && b.top < a.bottom - T;
    // Glyph boxes of the element's own text (not its children's), one per line.
    const textRects = (el) => {
      const rects = [];
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !n.textContent.trim()) continue;
        const r = document.createRange(); r.selectNodeContents(n);
        for (const x of r.getClientRects()) if (x.width > 1 && x.height > 1) rects.push(x);
      }
      return rects;
    };
    // The part of an element you can see: its box cut by every overflow:hidden/clip ancestor.
    const shownRect = (el, box = el.getBoundingClientRect()) => {
      let { left, top, right, bottom } = box;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (!/hidden|clip|auto|scroll/.test(s.overflowX + s.overflowY)) continue;
        const r = a.getBoundingClientRect();
        if (s.overflowX !== 'visible') { left = Math.max(left, r.left); right = Math.min(right, r.right); }
        if (s.overflowY !== 'visible') { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
      }
      return { left, top, right, bottom };
    };
    // Text of an element and its visible descendants (visually hidden text, e.g. `.sr` / `.visually-hidden`, is skipped).
    const ownText = (el) => [el, ...[...el.querySelectorAll('*')].filter(visible)].flatMap(textRects);
    const textEls = (root) => [...root.querySelectorAll('*')].filter((e) => !['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(e.tagName) && textRects(e).length && visible(e));

    // 1. Horizontal scroll
    const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    if (sw > vw + T) {
      const wide = [...document.body.querySelectorAll('*')].filter((e) => visible(e) && e.getBoundingClientRect().right > vw + T && !e.closest('dialog:not([open])'))
        .filter((e) => !e.parentElement || e.parentElement.getBoundingClientRect().right <= vw + T).slice(0, 3).map(name);
      out.push(`horizontal scroll: page is ${sw}px wide in a ${vw}px viewport${wide.length ? ` (${wide.join(', ')})` : ''}`);
    }

    // 2. Text over previews, within one card
    const MEDIA = `img, canvas, svg, video, picture, ${o.previews}`;
    for (const card of document.querySelectorAll(o.cards)) {
      if (!visible(card)) continue;
      const media = [...card.querySelectorAll(MEDIA)].filter((m) => visible(m) && !m.closest(o.overlays) && !(m.tagName === 'svg' && m.closest(o.previews) !== null && m.closest(o.previews) !== m));
      if (!media.length) continue;
      for (const t of textEls(card)) {
        if (t.closest(o.previews) || t.closest(o.overlays) || t.closest('svg')) continue; // the preview's own text, or an overlay pill
        for (const m of media) {
          if (m.contains(t) || t.contains(m)) continue;
          const mr = shownRect(m);
          if (textRects(t).some((r) => hit(r, mr))) { out.push(`overlap: ${name(t)} lies on ${name(m)} in ${name(card)}`); break; }
        }
      }
    }

    // 3. Clipped headings, labels and controls
    const KEY = 'h1, h2, h3, h4, h5, h6, label, legend, th, button, a, summary, .btn, .chip, .pill, .count, [role="tab"], [data-clip-check]';
    for (const el of document.querySelectorAll(KEY)) {
      if (!visible(el) || el.closest('dialog:not([open])')) continue;
      const s = getComputedStyle(el);
      if (s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none' && s.webkitLineClamp) continue;
      // Wider than its own box: only text counts (a decorative ::before/::after bleeding out of a tile is fine).
      if (s.display !== 'inline' && s.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + T) {
        const box = el.getBoundingClientRect();
        if (ownText(el).some((r) => r.left < box.left - T || r.right > box.right + T)) { out.push(`clipped: ${name(el)} needs ${el.scrollWidth}px, has ${el.clientWidth}px`); continue; }
      }
      // Text cut off by an overflow:hidden/clip ancestor.
      const rects = ownText(el);
      if (!rects.length) continue;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const as = getComputedStyle(a);
        if (!/hidden|clip/.test(as.overflowX + as.overflowY)) continue;
        if (as.textOverflow === 'ellipsis') break;
        const ar = a.getBoundingClientRect();
        const cutX = /hidden|clip/.test(as.overflowX) && rects.some((r) => r.left < ar.left - T || r.right > ar.right + T);
        const cutY = /hidden|clip/.test(as.overflowY) && rects.some((r) => r.top < ar.top - T || r.bottom > ar.bottom + T);
        if (cutX || cutY) { out.push(`clipped: ${name(el)} is cut off by ${name(a)}`); break; }
      }
    }

    // 4. The feedback tab's strip at the right edge
    const strip = vw <= o.tabStrip.narrowMax ? o.tabStrip.narrow : o.tabStrip.wide;
    const host = document.getElementById('yondr-feedback');
    const launcher = host && host.shadowRoot && host.shadowRoot.querySelector('.launcher');
    let tab = launcher && getComputedStyle(launcher).display !== 'none' ? launcher.getBoundingClientRect() : null;
    if (!tab || tab.width < 2) tab = { left: vw - strip, right: vw, top: vh / 2 - 110, bottom: vh / 2 + 110 }; // where it sits
    const stripLeft = Math.min(tab.left, vw - strip);
    const IMPORTANT = 'h1, h2, h3, h4, a, button, input, select, textarea, label, summary, .btn, .chip, .pill, [role="button"], [role="tab"]';
    const pinned = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const p = getComputedStyle(e).position; if (p === 'fixed' || p === 'sticky') return true; } return false; };
    const seen = new Set();
    for (const el of document.querySelectorAll(IMPORTANT)) {
      if (!visible(el) || el.closest('dialog[open], dialog:not([open])')) continue;
      if ([...seen].some((s) => s.contains(el))) continue;
      // What matters is what you read or press: the glyphs (headings, links) or the control's box (buttons, fields).
      const isControl = /^(BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(el.tagName) || el.matches('.btn, .chip, .pill, [role="button"], [role="tab"]');
      const boxes = isControl ? [el.getBoundingClientRect()] : ownText(el);
      const shown = boxes.map((b) => shownRect(el, b)).filter((b) => b.right - b.left > T && b.bottom - b.top > T); // scrolled-away parts don't count
      if (!shown.length) continue;
      const under = pinned(el)
        ? shown.some((r) => hit(r, tab))
        : shown.some((r) => r.right > stripLeft + T && r.left < vw);
      if (under) { seen.add(el); out.push(`under the feedback tab: ${name(el)} reaches x=${Math.round(Math.max(...shown.map((b) => b.right)))} (tab strip starts at ${Math.round(stripLeft)})`); }
    }
    return [...new Set(out)];
  }, o);
}

/** Throw when the layout has problems; `label` says where (page and width) in the message. */
export async function expectCleanLayout(page, label, opts) {
  const problems = await layoutProblems(page, opts);
  if (problems.length) throw new Error(`layout problems on ${label}:\n  ${problems.join('\n  ')}`);
}
