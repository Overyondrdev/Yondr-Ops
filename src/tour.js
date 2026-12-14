// Tour progress (handbook 13 "Tours"; public/yondr-tour.js is the page side): which version of this portal's tour
// each person has seen, by login. One additive table; only the email key, the tour id, a version and two times.
//   GET  /api/tour?tour=<id>               -> { tour, seen_version, completed_at }   (null = never seen)
//   POST /api/tour { tour, seen_version, done }  (signed in, CSRF like every change) -> { ok: true }
// The version only ever goes up (a replay or an older page can't take it back). Staging resets empty it.
export const TOUR_TABLE = `CREATE TABLE IF NOT EXISTS tour_progress (
    email TEXT NOT NULL,
    tour_id TEXT NOT NULL,
    seen_version INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (email, tour_id)
  )`;
const TOUR_ID = /^[a-z][a-z0-9-]{0,39}$/;
const who = (email) => String(email || '').trim().toLowerCase();

/** { status, body } for GET /api/tour. */
export async function tourGet(db, email, url) {
  const tour = new URL(url).searchParams.get('tour') || '';
  if (!TOUR_ID.test(tour)) return { status: 400, body: { error: 'Unknown tour.' } };
  const row = await db.prepare('SELECT seen_version, completed_at FROM tour_progress WHERE email = ? AND tour_id = ?').bind(who(email), tour).first();
  return { status: 200, body: { tour, seen_version: row ? row.seen_version : null, completed_at: row ? row.completed_at : null } };
}

/** { status, body } for POST /api/tour (the caller has already checked the sign-in and CSRF). */
export async function tourSave(db, email, b) {
  const tour = String((b && b.tour) || '');
  const v = b && b.seen_version;
  if (!TOUR_ID.test(tour) || !Number.isInteger(v) || v < 0 || v > 10000) return { status: 400, body: { error: 'Send { tour, seen_version }.' } };
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO tour_progress (email, tour_id, seen_version, completed_at, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (email, tour_id) DO UPDATE SET seen_version = MAX(seen_version, excluded.seen_version),
    completed_at = COALESCE(excluded.completed_at, completed_at), updated_at = excluded.updated_at`)
    .bind(who(email), tour, v, b.done ? now : null, now).run();
  return { status: 200, body: { ok: true } };
}
