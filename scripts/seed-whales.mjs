// Refreshes the whale watchlist: top-50 all-time-profit Polymarket wallets, plus any in config/whales.txt.
import { readFileSync } from 'node:fs';
import { get } from '../src/http.js';

const SOURCES = [
  'https://data-api.polymarket.com/v1/leaderboard?category=OVERALL&timePeriod=ALL&orderBy=PNL&limit=50',
  'https://data-api.polymarket.com/v1/leaderboard?timePeriod=all&orderBy=PNL&limit=50',
  'https://lb-api.polymarket.com/profit?window=all&limit=50',
];

function manual() {
  try {
    return readFileSync(new URL('../config/whales.txt', import.meta.url), 'utf8').split('\n')
      .map((l) => l.replace(/#.*/, '').trim()).filter((l) => /^0x[0-9a-fA-F]{40}/.test(l))
      .map((l) => { const [wallet, ...name] = l.split(/\s+/); return { wallet: wallet.toLowerCase(), name: name.join(' ') || null, pnl: null }; });
  } catch { return []; }
}

export async function seedWhales(db, limit = 50) {
  let board = [], used = null;
  const errors = [];
  for (const url of SOURCES) {
    try {
      const j = await (await get(url, { accept: 'application/json', retries: 1 })).json();
      const list = Array.isArray(j) ? j : j.data || j.leaderboard || [];
      board = list.map((r) => ({
        wallet: String(r.proxyWallet || r.wallet || r.address || '').toLowerCase(),
        name: r.userName || r.name || r.pseudonym || null,
        pnl: Number(r.pnl ?? r.amount ?? r.profit) || null,
      })).filter((r) => /^0x[0-9a-f]{40}$/.test(r.wallet));
      if (board.length) { used = url; break; }
    } catch (e) { errors.push(`${url}: ${e.message}`); }
  }
  const seen = new Set();
  const list = [...manual(), ...board.sort((a, b) => (b.pnl ?? 0) - (a.pnl ?? 0))]
    .filter((w) => !seen.has(w.wallet) && seen.add(w.wallet)).slice(0, limit);
  if (!list.length) throw new Error(`No whale wallets found. ${errors.join(' | ')}`);
  const now = Date.now();
  for (const [i, w] of list.entries()) {
    await db.prepare(`INSERT INTO whales(wallet,name,pnl,rank,updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(wallet) DO UPDATE SET name=excluded.name, pnl=excluded.pnl, rank=excluded.rank, updated_at=excluded.updated_at`)
      .bind(w.wallet, w.name, w.pnl, i + 1, now).run();
  }
  await db.prepare('DELETE FROM whales WHERE updated_at<?').bind(now).run();
  return { wallets: list.length, source: used || 'config/whales.txt only', top: list.slice(0, 3).map((w) => w.name || w.wallet) };
}
