// Bot 3 — Polymarket whale consensus: >= N tracked wallets buy the same outcome within the window.
import { get } from './http.js';
import { insertEvent } from './events.js';

// Polymarket Data API v2 (v1 was retired Nov 2026). Timestamps are epoch seconds.
const ACTIVITY = (w, start) =>
  `https://data-api.polymarket.com/v2/activity?user=${w}&type=TRADE&start=${start}&limit=200&sort_by=TIMESTAMP&sort_direction=DESC`;

export function normTrade(t, wallet) {
  const ts = Number(t.timestamp);
  const price = Number(t.price) || 0;
  const size = Number(t.size) || 0;
  const asset = t.token_id || t.asset || null;
  return {
    tx: `${t.transaction_hash || t.transactionHash || ''}:${asset || ''}:${size}:${wallet}`,
    wallet,
    condition_id: t.condition_id || t.conditionId || null,
    outcome: t.outcome || String(t.outcome_index ?? t.outcomeIndex ?? ''),
    side: String(t.side || '').toUpperCase(),
    price,
    usdc: Number(t.usdc_size ?? t.usdcSize) || price * size,
    ts,
    title: t.title || null,
    event_slug: t.event_slug || t.eventSlug || t.slug || null,
    asset,
  };
}

// Sliding-window consensus over BUY trades (sorted by ts).
export function findConsensus(trades, minWallets, windowSec, names = {}) {
  const groups = new Map();
  for (const t of trades) {
    if (t.side !== 'BUY' || !t.condition_id) continue;
    const k = `${t.condition_id}|${t.outcome}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const out = [];
  for (const [k, list] of groups) {
    list.sort((a, b) => a.ts - b.ts);
    for (let i = 0; i < list.length; i++) {
      const win = list.filter((t) => t.ts >= list[i].ts && t.ts <= list[i].ts + windowSec);
      const wallets = [...new Set(win.map((t) => t.wallet))];
      if (wallets.length >= minWallets) {
        const usd = win.reduce((s, t) => s + t.usdc, 0);
        const shares = win.reduce((s, t) => s + (t.price ? t.usdc / t.price : 0), 0);
        const first = win[0];
        const [cond, outcome] = k.split('|');
        const day = new Date(first.ts * 1000).toISOString().slice(0, 10);
        out.push({
          id: `whale:${cond}:${outcome}:${day}`,
          kind: 'whale',
          ticker: null,
          issuer: first.title,
          person: wallets.map((w) => names[w] || `${w.slice(0, 6)}…${w.slice(-4)}`).join(', '),
          role: `${wallets.length} top wallets`,
          usd_low: Math.round(usd),
          usd_high: Math.round(usd),
          price: shares ? usd / shares : first.price,
          trade_date: new Date(first.ts * 1000).toISOString(),
          filed_date: day,
          url: first.event_slug ? `https://polymarket.com/event/${first.event_slug}` : 'https://polymarket.com',
          extra: { n: wallets.length, wallets, outcome, asset: first.asset, cond,
            spanMin: Math.round((win[win.length - 1].ts - first.ts) / 60) },
        });
        break;
      }
    }
  }
  return out;
}

export async function runWhales(db, c, part, parts = 2) {
  const { results: whales } = await db.prepare('SELECT wallet,name,last_ts FROM whales ORDER BY rank').all();
  if (!whales.length) return { note: 'whale list empty — run the seed-whales workflow' };
  const mine = whales.filter((_, i) => i % parts === part);
  const now = Math.floor(Date.now() / 1000);
  const stmts = [];
  let trades = 0, errors = 0;
  for (const w of mine) {
    const start = w.last_ts ? Math.max(w.last_ts + 1, now - 6 * 3600) : now - 30 * 60;
    try {
      const r = await get(ACTIVITY(w.wallet, start), { accept: 'application/json', timeoutMs: 10000 });
      const j = await r.json();
      const items = Array.isArray(j) ? j : j?.data;
      let maxTs = w.last_ts || start - 1;
      for (const raw of Array.isArray(items) ? items : []) {
        const t = normTrade(raw, w.wallet);
        if (!t.ts || t.ts < start) continue;
        maxTs = Math.max(maxTs, t.ts);
        trades++;
        stmts.push(db.prepare('INSERT OR IGNORE INTO whale_trades(tx,wallet,condition_id,outcome,side,price,usdc,ts,title,event_slug,asset) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
          .bind(t.tx, t.wallet, t.condition_id, t.outcome, t.side, t.price, t.usdc, t.ts, t.title, t.event_slug, t.asset));
      }
      stmts.push(db.prepare('UPDATE whales SET last_ts=? WHERE wallet=?').bind(maxTs, w.wallet));
    } catch {
      errors++;
    }
  }
  if (stmts.length) await db.batch(stmts);

  const { results: recent } = await db
    .prepare("SELECT * FROM whale_trades WHERE side='BUY' AND ts>=? ORDER BY ts")
    .bind(now - 3 * c.whaleWindowSec).all();
  const names = Object.fromEntries(whales.map((w) => [w.wallet, w.name]));
  const found = findConsensus(recent, c.whaleMin, c.whaleWindowSec, names);
  if (found.length) await db.batch(found.map((ev) => insertEvent(db, ev)));
  return { wallets: mine.length, trades, errors, consensus: found.length };
}
