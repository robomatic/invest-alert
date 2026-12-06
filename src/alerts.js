// Scores pending events, sends 80+ to Telegram, records the rest as killed.
import { scoreEvent } from './score.js';
import { buildBrief } from './brief.js';
import { sendTelegram } from './telegram.js';

export async function loadContext(db, tickers, sinceMs) {
  const list = [...new Set(tickers.filter(Boolean))];
  if (!list.length) return [];
  const out = [];
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50);
    const { results } = await db
      .prepare(`SELECT id,kind,ticker,person,trade_date FROM events WHERE created_at>? AND ticker IN (${chunk.map(() => '?').join(',')})`)
      .bind(sinceMs, ...chunk).all();
    out.push(...results);
  }
  return out;
}

export async function runScore(env, db, c, { limit = 15 } = {}) {
  const { results: pending } = await db
    .prepare("SELECT * FROM events WHERE status='new' ORDER BY created_at LIMIT ?").bind(limit).all();
  if (!pending.length) return { scored: 0 };
  const ctx = await loadContext(db, pending.map((e) => e.ticker), Date.now() - 60 * 86400000);
  const stmts = [];
  let alerts = 0, killed = 0, failed = 0;
  for (const ev of pending) {
    const s = scoreEvent(ev, ctx, c);
    let status = s.score >= c.cutoff ? 'alert' : 'killed';
    let alertedAt = null;
    if (status === 'alert') {
      try {
        await sendTelegram(env, await buildBrief(ev, s));
        alertedAt = Date.now();
        alerts++;
      } catch (e) {
        status = 'send_failed';
        failed++;
      }
    } else killed++;
    stmts.push(db.prepare('UPDATE events SET status=?, score=?, reasons=?, alerted_at=? WHERE id=?')
      .bind(status, s.score, s.why.join('; '), alertedAt, ev.id));
  }
  await db.batch(stmts);
  return { scored: pending.length, alerts, killed, failed };
}

export async function logged(db, job, fn) {
  const t0 = Date.now();
  let ok = 1, info;
  try {
    info = await fn();
  } catch (e) {
    ok = 0;
    info = { error: String(e?.message || e).slice(0, 500) };
  }
  try {
    await db.prepare('INSERT INTO runs(job,started_at,ms,ok,info) VALUES (?,?,?,?,?)')
      .bind(job, t0, Date.now() - t0, ok, JSON.stringify(info ?? {})).run();
  } catch { /* logging must never break a run */ }
  return { ok, info };
}
