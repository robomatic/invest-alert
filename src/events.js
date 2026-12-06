export const EVENT_COLS = ['id', 'kind', 'ticker', 'issuer', 'issuer_cik', 'person', 'role', 'committees', 'sector',
  'usd_low', 'usd_high', 'price', 'shares', 'trade_date', 'filed_date', 'url', 'extra', 'created_at', 'status'];

export function eventRow(ev) {
  return EVENT_COLS.map((k) => {
    if (k === 'created_at') return ev.created_at || Date.now();
    if (k === 'status') return ev.status || 'new';
    const v = ev[k];
    if (v === undefined) return null;
    return v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
  });
}

export function insertEvent(db, ev) {
  return db.prepare(`INSERT OR IGNORE INTO events(${EVENT_COLS.join(',')}) VALUES (${EVENT_COLS.map(() => '?').join(',')})`)
    .bind(...eventRow(ev));
}

export const parseJson = (s, d = null) => {
  if (s == null || typeof s === 'object') return s ?? d;
  try { return JSON.parse(s); } catch { return d; }
};
