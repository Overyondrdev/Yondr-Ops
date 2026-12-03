// Layout check: "previews and text never overlap; leave room for the feedback tab" (Yondr UI, handbook 13).
//
// CANONICAL COPY. This file (overyondr-website-v1 scripts/layout.mjs) is the one to change. The other repositories
// keep byte-identical copies: yondr-ops scripts/layout.mjs; asset-library, digital-ads-portal, yondr-feedback,
// marketing-request-portal and christmass-cards e2e/layout.mjs. Change it here first, then copy it unchanged.
// No app imports and no dependencies: it takes a Playwright `page` (from @playwright/test or a global Playwright).
//
//   import { expectCleanLayout, layoutProblems, LAYOUT_DEFAULTS } from './layout.mjs';
//   await expectCleanLayout(page, 'home at 375');           // throws a readable list of problems
//   const problems = await layoutProblems(page, { cards: `${LAYOUT_DEFAULTS.cards}, .col` });
//
// It looks at the page as rendered right now and reports five kinds of problem:
//   1. horizontal scroll (the page is wider than the viewport);
//   2. overlap: text inside a card/tile whose glyphs intersect an image, canvas, svg, video or preview region
//      ([data-preview]) of that same card. Text *inside* a preview region is the preview itself and is not counted;
//      text cut off by its own box (a line clamp) counts only as far as it is shown;
//   3. clipping: a visible heading, label, button, link or pill whose text is cut off (wider than its box, or outside
//      an `overflow: hidden` ancestor) without `text-overflow: ellipsis`. Only text counts (a decorative ::after
//      bleeding out of a tile is fine), and text inside a scroll box is reachable by scrolling, so not clipped;
//   4. the feedback tab: a heading, link, button, field or label reaching into the strip at the right edge where the
//      feedback widget's tab sits. Content in normal flow is checked horizontally only (scrolling can bring anything
//      level with the tab), fixed/sticky content against the tab's real position. Modal dialogs are above the tab.
//      Text cut by its own ellipsis counts only as far as it is shown.
//      Pass `tabStrip: { wide: 0, narrow: 0 }` on a page without the widget;
//   5. spill: something in a card, tile or column (`cards`) sticking out of it sideways, so it lies on its neighbour.
// Visually hidden text (`.sr` / `.visually-hidden`: absolute with `clip` or `clip-path: inset(50%)`) is never counted.
//
// `root`: a shadow host's selector (e.g. '#yondr-feedback') checks inside that Shadow DOM instead of the page: the
// feedback widget's own panel, tab and toolbar. Its launcher tab is then checked against the widget's other parts.
// Deterministic: it measures boxes, never pixels or screenshots.

/** Defaults; pass your own in `opts` (a portal's card classes differ). */
export const LAYOUT_DEFAULTS = {
  // Containers inside which text and previews must not share space, and out of which nothing may spill.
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
  // A shadow host's selector to check inside instead of the page ('' = the page).
  root: '',
};

/** Measure the page; returns a list of problems (empty when the layout is clean). */
export async function layoutProblems(page, opts = {}) {
  const o = { ...LAYOUT_DEFAULTS, ...opts, tabStrip: { ...LAYOUT_DEFAULTS.tabStrip, ...(opts.tabStrip || {}) } };
  return page.evaluate((o) => {
    const out = [];
    const R = o.root ? document.querySelector(o.root)?.shadowRoot : document;
    if (!R) return [`layout: no shadow root at ${o.root}`];
    if (o.root) o.ignore = '[data-layout-ignore]';
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const T = 1; // tolerance in px (sub-pixel rounding)
    const name = (el) => {
      const id = el.id ? `#${el.id}` : '';
      const cls =
        typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : '';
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
        if (s.position === 'absolute' && ((s.clip && s.clip !== 'auto') || /^inset\(50%/.test(s.clipPath))) return false; // visually hidden (.sr)
      }
      return true;
    };
    const hit = (a, b) => a.left < b.right - T && b.left < a.right - T && a.top < b.bottom - T && b.top < a.bottom - T;
    // Glyph boxes of the element's own text (not its children's), one per line.
    const textRects = (el) => {
      const rects = [];
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !n.textContent.trim()) continue;
        const r = document.createRange();
        r.selectNodeContents(n);
        for (const x of r.getClientRects()) if (x.width > 1 && x.height > 1) rects.push(x);
      }
      return rects;
    };
    // The part of a box you can see: cut by every overflow:hidden/clip/scroll ancestor (and by the element's own
    // overflow box with `self`, e.g. text cut by its own ellipsis or line clamp).
    const shownRect = (el, box = el.getBoundingClientRect(), self = false) => {
      let { left, top, right, bottom } = box;
      for (let a = self ? el : el.parentElement; a && a !== document.body; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (!/hidden|clip|auto|scroll/.test(s.overflowX + s.overflowY)) continue;
        const r = a.getBoundingClientRect();
        if (s.overflowX !== 'visible') {
          left = Math.max(left, r.left);
          right = Math.min(right, r.right);
        }
        if (s.overflowY !== 'visible') {
          top = Math.max(top, r.top);
          bottom = Math.min(bottom, r.bottom);
        }
      }
      return { left, top, right, bottom };
    };
    // Text of an element and its visible descendants (visually hidden text, e.g. `.sr` / `.visually-hidden`, is skipped).
    const textOwners = (el) => [el, ...[...el.querySelectorAll('*')].filter(visible)];
    const ownText = (el) => textOwners(el).flatMap(textRects);
    const textEls = (root) =>
      [...root.querySelectorAll('*')].filter(
        (e) => !['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(e.tagName) && textRects(e).length && visible(e),
      );

    // 1. Horizontal scroll
    const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    if (sw > vw + T) {
      const wide = [...document.body.querySelectorAll('*')]
        .filter((e) => visible(e) && e.getBoundingClientRect().right > vw + T && !e.closest('dialog:not([open])'))
        .filter((e) => !e.parentElement || e.parentElement.getBoundingClientRect().right <= vw + T)
        .slice(0, 3)
        .map(name);
      out.push(`horizontal scroll: page is ${sw}px wide in a ${vw}px viewport${wide.length ? ` (${wide.join(', ')})` : ''}`);
    }

    // 2. Text over previews, within one card
    const MEDIA = `img, canvas, svg, video, picture, ${o.previews}`;
    for (const card of R.querySelectorAll(o.cards)) {
      if (!visible(card)) continue;
      const media = [...card.querySelectorAll(MEDIA)].filter(
        (m) =>
          visible(m) && !m.closest(o.overlays) && !(m.tagName === 'svg' && m.closest(o.previews) !== null && m.closest(o.previews) !== m),
      );
      if (!media.length) continue;
      for (const t of textEls(card)) {
        if (t.closest(o.previews) || t.closest(o.overlays) || t.closest('svg')) continue; // the preview's own text, or an overlay pill
        for (const m of media) {
          if (m.contains(t) || t.contains(m)) continue;
          const mr = shownRect(m);
          if (
            textRects(t)
              .map((r) => shownRect(t, r, true))
              .some((r) => hit(r, mr))
          ) {
            out.push(`overlap: ${name(t)} lies on ${name(m)} in ${name(card)}`);
            break;
          }
        }
      }
    }

    // 3. Clipped headings, labels and controls
    const KEY =
      'h1, h2, h3, h4, h5, h6, label, legend, th, button, a, summary, .btn, .chip, .pill, .count, [role="tab"], [data-clip-check]';
    for (const el of R.querySelectorAll(KEY)) {
      if (!visible(el) || el.closest('dialog:not([open])')) continue;
      const s = getComputedStyle(el);
      if (s.textOverflow === 'ellipsis' || (s.webkitLineClamp !== 'none' && s.webkitLineClamp)) continue;
      // Wider than its own box: only text counts (a decorative ::before/::after bleeding out of a tile is fine).
      if (s.display !== 'inline' && s.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + T) {
        const box = el.getBoundingClientRect();
        if (ownText(el).some((r) => r.left < box.left - T || r.right > box.right + T)) {
          out.push(`clipped: ${name(el)} needs ${el.scrollWidth}px, has ${el.clientWidth}px`);
          continue;
        }
      }
      // Text cut off by an overflow:hidden/clip ancestor.
      const rects = ownText(el);
      if (!rects.length) continue;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const as = getComputedStyle(a);
        if (/auto|scroll/.test(as.overflowX + as.overflowY)) break; // inside a scroll box: reachable by scrolling, not cut off
        if (!/hidden|clip/.test(as.overflowX + as.overflowY)) continue;
        if (as.textOverflow === 'ellipsis') break;
        const ar = a.getBoundingClientRect();
        const cutX = /hidden|clip/.test(as.overflowX) && rects.some((r) => r.left < ar.left - T || r.right > ar.right + T);
        const cutY = /hidden|clip/.test(as.overflowY) && rects.some((r) => r.top < ar.top - T || r.bottom > ar.bottom + T);
        if (cutX || cutY) {
          out.push(`clipped: ${name(el)} is cut off by ${name(a)}`);
          break;
        }
      }
    }

    // 4. The feedback tab's strip at the right edge
    const strip = vw <= o.tabStrip.narrowMax ? o.tabStrip.narrow : o.tabStrip.wide;
    const host = document.getElementById('yondr-feedback');
    const launcher = host && host.shadowRoot && host.shadowRoot.querySelector('.launcher');
    let tab = launcher && getComputedStyle(launcher).display !== 'none' ? launcher.getBoundingClientRect() : null;
    if (!tab || tab.width < 2) tab = { left: vw - strip, right: vw, top: vh / 2 - 110, bottom: vh / 2 + 110 }; // where it sits
    const stripLeft = Math.min(tab.left, vw - strip);
    const IMPORTANT =
      'h1, h2, h3, h4, a, button, input, select, textarea, label, summary, .btn, .chip, .pill, [role="button"], [role="tab"]';
    const pinned = (el) => {
      for (let e = el; e && e !== document.body; e = e.parentElement) {
        const p = getComputedStyle(e).position;
        if (p === 'fixed' || p === 'sticky') return true;
      }
      return false;
    };
    const seen = new Set();
    for (const el of R.querySelectorAll(IMPORTANT)) {
      if (!visible(el) || el.closest('dialog[open], dialog:not([open])')) continue;
      if (o.root && (!launcher || !tab.width || launcher.contains(el) || el.contains(launcher))) continue; // the widget: only its tab vs its other parts
      if ([...seen].some((s) => s.contains(el))) continue;
      // What matters is what you read or press: the glyphs (headings, links) or the control's box (buttons, fields),
      // each as you see it: cut by its own element's overflow too (a title ending in an ellipsis).
      const isControl =
        /^(BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(el.tagName) || el.matches('.btn, .chip, .pill, [role="button"], [role="tab"]');
      const shown = (isControl ? [shownRect(el)] : textOwners(el).flatMap((d) => textRects(d).map((r) => shownRect(d, r, true)))).filter(
        (b) => b.right - b.left > T && b.bottom - b.top > T,
      ); // scrolled-away parts don't count
      if (!shown.length) continue;
      const under = pinned(el) ? shown.some((r) => hit(r, tab)) : shown.some((r) => r.right > stripLeft + T && r.left < vw);
      if (under) {
        seen.add(el);
        out.push(
          `under the feedback tab: ${name(el)} reaches x=${Math.round(Math.max(...shown.map((b) => b.right)))} (tab strip starts at ${Math.round(stripLeft)})`,
        );
      }
    }

    // 5. Spill: something inside a card or column sticking out of it sideways (e.g. a card wider than its board column,
    // so it lies on the next one). Things that scroll or are clipped inside the card are covered by check 3.
    const inFlow = (el, stop) => {
      for (let e = el; e && e !== stop; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (s.position === 'absolute' || s.position === 'fixed') return false;
        if (e !== el && s.overflowX !== 'visible') return false;
      }
      return true;
    };
    for (const box of R.querySelectorAll(o.cards)) {
      if (!visible(box) || box.closest('dialog:not([open])') || getComputedStyle(box).overflowX !== 'visible') continue;
      const br = box.getBoundingClientRect();
      for (const d of box.querySelectorAll('*')) {
        if (!visible(d) || !inFlow(d, box)) continue;
        const r = d.getBoundingClientRect();
        if (r.right > br.right + T || r.left < br.left - T) {
          out.push(`spill: ${name(d)} sticks out of ${name(box)} by ${Math.round(Math.max(r.right - br.right, br.left - r.left))}px`);
          break;
        }
      }
    }
    return [...new Set(out)];
  }, o);
}

/** Throw when the layout has problems; `label` says where (page and width) in the message. */
export async function expectCleanLayout(page, label, opts) {
  const problems = await layoutProblems(page, opts);
  if (problems.length) throw new Error(`layout problems on ${label}:\n  ${problems.join('\n  ')}`);
}
