// Bot 5 — the 5-line Telegram brief.
import { esc, daysBetween } from './http.js';
import { parseJson } from './events.js';
import { currentPrice, closeOn, polymarketMid } from './prices.js';

const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const px = (n, d = 2) => (n == null ? 'n/a' : `$${Number(n).toFixed(d)}`);
const pct = (a, b) => (a && b ? ` (${b >= a ? '+' : ''}${(((b - a) / a) * 100).toFixed(1)}%)` : '');

export async function buildBrief(ev, scored, { tag = '', prices = true } = {}) {
  const x = parseJson(ev.extra, {}) || {};
  const sig = `${esc(scored.signal)} · score <b>${scored.score}</b>`;
  let lines;
  if (ev.kind === 'insider') {
    const now = prices ? await currentPrice(ev.ticker) : null;
    lines = [
      `🟢 <b>${esc(ev.person)}</b> — ${esc(ev.role)}, ${esc(ev.issuer)} (${esc(ev.ticker || 'n/a')})`,
      `💵 Bought ${money(ev.usd_low)} — ${Math.round(ev.shares).toLocaleString('en-US')} sh, open market, ${esc(ev.trade_date)}`,
      `📈 Entry ${px(ev.price)} → now ${px(now)}${pct(ev.price, now)}`,
      `🔗 ${sig}`,
      `📄 <a href="${esc(ev.url)}">SEC Form 4 filing</a>`,
    ];
  } else if (ev.kind === 'congress') {
    const committees = (parseJson(ev.committees, []) || []).map((c) => c.name).join(', ') || 'no committee data';
    const entry = prices ? await closeOn(ev.ticker, ev.trade_date) : null;
    const now = prices ? await currentPrice(ev.ticker) : null;
    const range = ev.usd_high ? `${money(ev.usd_low)} – ${money(ev.usd_high)}` : `over ${money(ev.usd_low)}`;
    const lag = ev.filed_date && ev.trade_date ? daysBetween(ev.trade_date, ev.filed_date) : null;
    lines = [
      `🏛 <b>${esc(ev.person)}</b> — ${esc(committees)}`,
      `💵 ${range} purchase of ${esc(ev.ticker)} (${esc(ev.issuer || '')}) on ${esc(ev.trade_date)} · filed ${lag ?? '?'} days later`,
      `📈 Close on trade date ${px(entry)} → now ${px(now)}${pct(entry, now)}`,
      `🔗 ${sig}`,
      `📄 <a href="${esc(ev.url)}">Official disclosure</a>`,
    ];
  } else {
    const now = prices ? await polymarketMid(x.asset) : null;
    lines = [
      `🐋 <b>${x.n} top wallets</b> bought "${esc(x.outcome)}" — ${esc(ev.issuer)}`,
      `💵 ${money(ev.usd_low)} combined within ${x.spanMin} min (${esc(ev.person)})`,
      `📈 Avg entry ${Number(ev.price).toFixed(3)} → now ${now == null ? 'n/a' : now.toFixed(3)}${pct(ev.price, now)}`,
      `🔗 ${sig}`,
      `📄 <a href="${esc(ev.url)}">Polymarket market</a>`,
    ];
  }
  return (tag ? `${tag}\n` : '') + lines.join('\n');
}
