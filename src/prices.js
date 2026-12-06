import { get } from './http.js';

const UA = 'Mozilla/5.0 (compatible; InvestAlert/1.0)';
const stooqSym = (t) => `${t.toLowerCase().replace(/\./g, '-')}.us`;
const yahooSym = (t) => t.toUpperCase().replace(/\./g, '-');

export async function currentPrice(ticker) {
  if (!ticker) return null;
  try {
    const r = await get(`https://stooq.com/q/l/?s=${stooqSym(ticker)}&f=sd2t2c&h&e=csv`, { ua: UA, timeoutMs: 8000 });
    const line = (await r.text()).trim().split('\n')[1] || '';
    const close = Number(line.split(',')[3]);
    if (close > 0) return close;
  } catch { /* try next source */ }
  try {
    const r = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${yahooSym(ticker)}?range=1d&interval=1d`, { ua: UA, timeoutMs: 8000 });
    const p = (await r.json())?.chart?.result?.[0]?.meta?.regularMarketPrice;
    if (p > 0) return p;
  } catch { /* give up */ }
  return null;
}

// Closing price on (or just before) a date, for congress trades which have no price.
export async function closeOn(ticker, date) {
  if (!ticker || !date) return null;
  const d2 = new Date(Date.parse(date) + 86400000);
  const d1 = new Date(Date.parse(date) - 6 * 86400000);
  const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
  try {
    const r = await get(`https://stooq.com/q/d/l/?s=${stooqSym(ticker)}&i=d&d1=${ymd(d1)}&d2=${ymd(d2)}`, { ua: UA, timeoutMs: 8000 });
    const rows = (await r.text()).trim().split('\n').slice(1).map((l) => l.split(','));
    const ok = rows.filter((x) => x[0] <= date && Number(x[4]) > 0);
    if (ok.length) return Number(ok[ok.length - 1][4]);
  } catch { /* try next source */ }
  try {
    const p1 = Math.floor(d1 / 1000), p2 = Math.floor(d2 / 1000);
    const r = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${yahooSym(ticker)}?period1=${p1}&period2=${p2}&interval=1d`, { ua: UA, timeoutMs: 8000 });
    const res = (await r.json())?.chart?.result?.[0];
    const ts = res?.timestamp || [];
    const cl = res?.indicators?.quote?.[0]?.close || [];
    let best = null;
    ts.forEach((t, i) => { if (new Date(t * 1000).toISOString().slice(0, 10) <= date && cl[i] > 0) best = cl[i]; });
    return best;
  } catch { return null; }
}

export async function polymarketMid(asset) {
  if (!asset) return null;
  try {
    const r = await get(`https://clob.polymarket.com/midpoint?token_id=${asset}`, { accept: 'application/json', timeoutMs: 8000 });
    const m = Number((await r.json())?.mid);
    return m > 0 ? m : null;
  } catch { return null; }
}
