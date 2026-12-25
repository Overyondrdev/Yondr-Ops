// One class, two layouts: the check behind the owner's screenshot of 25 Dec 2026 (the comment thread's name, text, spot and
// Agree buttons squeezed side by side). The Conversation tab had reused the class `.rv-msg` with `display: flex` further
// down app.css, silently overriding the thread's `.rv-msg { display: grid }`. This finds a bare class selector
// (`.name`, alone in its selector) given two different `display` values in the same @media context of one stylesheet.
// Pure: a CSS string in, problems out. Used by scripts/check.mjs; tested by test/css-conflicts.test.js.

/** @returns {{ cls: string, ctx: string, first: { line: number, display: string }, second: { line: number, display: string } }[]} */
export function layoutConflicts(css) {
  const src = String(css || '').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')); // keep line numbers
  const seen = new Map(); // `${ctx}|${cls}` -> { line, display }
  const out = [];
  const stack = []; // open blocks: { at: '@media …' | null }
  let i = 0; let start = 0;
  const lineAt = (pos) => src.slice(0, pos).split('\n').length;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '{') {
      const head = src.slice(start, i).trim();
      if (head.startsWith('@')) { stack.push({ at: head.replace(/\s+/g, ' ') }); start = i + 1; i++; continue; }
      const end = src.indexOf('}', i);
      if (end < 0) break;
      const body = src.slice(i + 1, end);
      const m = /(?:^|;)\s*display\s*:\s*([^;!]+)/.exec(body);
      if (m && m[1].trim() !== 'none') { // hiding (display: none) isn't a second layout
        const display = m[1].trim();
        const ctx = stack.map((s) => s.at).filter(Boolean).join(' ');
        for (const sel of head.split(',').map((x) => x.trim())) {
          if (!/^\.[\w-]+$/.test(sel)) continue;
          const key = `${ctx}|${sel}`;
          const line = lineAt(start + src.slice(start, i).search(/\S/));
          const prev = seen.get(key);
          if (prev && prev.display !== display) out.push({ cls: sel, ctx, first: prev, second: { line, display } });
          else if (!prev) seen.set(key, { line, display });
        }
      }
      i = end + 1; start = i; continue;
    }
    if (ch === '}') { stack.pop(); i++; start = i; continue; }
    if (ch === ';' && !stack.length) { start = i + 1; } // @import / @charset at the top level
    i++;
  }
  return out;
}
