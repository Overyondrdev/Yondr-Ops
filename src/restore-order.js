// Statement ordering for restoring a backup into an empty D1 database with foreign keys enforced. Pure functions,
// shared by the backup writer (src/backups.js) and the restore drill (src/drill.js).

// A SQL identifier: "double quoted", `backticked`, [bracketed] or bare. Four capture groups, read with pick().
const NAME = '(?:"((?:[^"]|"")+)"|`([^`]+)`|\\[([^\\]]+)\\]|([\\w$]+))';
const pick = (m, i) => (m[i] && m[i].replace(/""/g, '"')) || m[i + 1] || m[i + 2] || m[i + 3];

/** Tables a CREATE TABLE statement references through foreign keys (other than itself). Pure. */
export function referencedTables(createSql) {
  const out = new Set();
  const re = new RegExp(String.raw`\bREFERENCES\s+` + NAME, 'gi');
  for (let m; (m = re.exec(createSql));) out.add(pick(m, 1));
  return [...out];
}

/** Order table names so a table comes after the tables it references (cycles keep their original order). Pure. */
export function parentsFirst(tables) {
  const refs = new Map(tables.map((t) => [t.name, t.refs.filter((r) => r !== t.name)]));
  const done = new Set(); const seen = new Set(); const out = [];
  const visit = (n) => {
    if (done.has(n) || !refs.has(n)) return;
    if (seen.has(n)) return; // a cycle: leave the rest to deferred foreign-key checks
    seen.add(n);
    for (const r of refs.get(n)) visit(r);
    done.add(n); out.push(n);
  };
  for (const t of tables) visit(t.name);
  return out;
}

/**
 * Put a backup's statements in an order that restores into an empty database with foreign keys on: every CREATE TABLE
 * first, then each table's rows with referenced (parent) tables before the tables that point to them, then indexes,
 * views and triggers. Works for backups written before the dump itself used this order. Pure.
 */
export function restoreOrder(statements) {
  const creates = []; const inserts = new Map(); const rest = [];
  const insertRe = new RegExp(String.raw`^INSERT\s+INTO\s+` + NAME, 'i');
  for (const s of statements) {
    if (/^CREATE\s+TABLE\b/i.test(s)) { creates.push(s); continue; }
    const m = insertRe.exec(s);
    if (m) { const t = pick(m, 1); if (!inserts.has(t)) inserts.set(t, []); inserts.get(t).push(s); continue; }
    rest.push(s);
  }
  const createRe = new RegExp(String.raw`^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?` + NAME, 'i');
  const names = creates.map((c) => pick(createRe.exec(c), 1));
  const order = parentsFirst(creates.map((c, i) => ({ name: names[i], refs: referencedTables(c) })));
  for (const t of inserts.keys()) if (!order.includes(t)) order.push(t);
  return [...creates, ...order.flatMap((t) => inserts.get(t) || []), ...rest];
}
