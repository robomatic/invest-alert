// Bot 1 — SEC Form 4 open-market purchases (code P) by a CEO, CFO or director.
import { get, decodeXml, today } from './http.js';
import { issuerByCik } from './issuers.js';
import { insertEvent } from './events.js';

const FEED = (start) =>
  `https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=4&company=&dateb=&owner=include&start=${start}&count=100&output=atom`;

// Atom "current filings" feed -> Map(accession -> full-submission .txt URL). Skips 4/A amendments.
export function parseFeed(xml) {
  const out = new Map();
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml))) {
    const e = m[1];
    const title = decodeXml((e.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '').trim();
    if (!/^4\s/.test(title)) continue;
    const href = (e.match(/<link[^>]*href="([^"]+)"/) || [])[1];
    const acc = (e.match(/accession-number=(\d{10}-\d{2}-\d{6})/) || [])[1];
    const cik = href && (href.match(/\/data\/(\d+)\//) || [])[1];
    if (acc && cik) out.set(acc, submissionUrl(cik, acc));
  }
  return out;
}

export const submissionUrl = (cik, acc) =>
  `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, '')}/${acc}.txt`;
export const indexUrl = (cik, acc) =>
  `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, '')}/${acc}-index.htm`;

const val = (s, t) => {
  const m = s.match(new RegExp(`<${t}>\\s*(?:<value>\\s*)?([^<]*)`));
  return m ? decodeXml(m[1].trim()) : '';
};
const blocks = (s, t) => s.match(new RegExp(`<${t}>[\\s\\S]*?<\\/${t}>`, 'g')) || [];
const truthy = (v) => /^(1|true)$/i.test(String(v).trim());
const num = (v) => Number(String(v).replace(/[$,]/g, '')) || 0;

export function parseForm4(txt) {
  const xs = txt.indexOf('<ownershipDocument');
  if (xs < 0) return null;
  const xe = txt.indexOf('</ownershipDocument>', xs);
  const x = txt.slice(xs, xe > 0 ? xe : undefined);
  const docType = val(x, 'documentType');
  return {
    docType,
    issuerCik: val(x, 'issuerCik'),
    issuer: val(x, 'issuerName'),
    ticker: val(x, 'issuerTradingSymbol').toUpperCase(),
    aff10b5One: truthy(val(x, 'aff10b5One')),
    owners: blocks(x, 'reportingOwner').map((o) => ({
      name: val(o, 'rptOwnerName'),
      cik: val(o, 'rptOwnerCik'),
      isDirector: truthy(val(o, 'isDirector')),
      isOfficer: truthy(val(o, 'isOfficer')),
      title: val(o, 'officerTitle'),
    })),
    txs: blocks(x, 'nonDerivativeTransaction').map((t) => ({
      code: val(t, 'transactionCode'),
      shares: num(val(t, 'transactionShares')),
      price: num(val(t, 'transactionPricePerShare')),
      ad: val(t, 'transactionAcquiredDisposedCode'),
      date: val(t, 'transactionDate').slice(0, 10),
    })),
    footnotes: (blocks(x, 'footnotes')[0] || '').replace(/<[^>]+>/g, ' '),
  };
}

export function roleOf(o) {
  const t = o.title || '';
  const roles = [];
  if (/chief\s+executive|\bc\.?e\.?o\b/i.test(t) && !/former/i.test(t)) roles.push('CEO');
  if (/chief\s+financial|\bc\.?f\.?o\b/i.test(t) && !/former/i.test(t)) roles.push('CFO');
  if (o.isDirector) roles.push('Director');
  return roles;
}

export function prettyName(raw) {
  const parts = String(raw).trim().split(/\s+/);
  if (parts.length < 2 || /\b(inc|llc|lp|ltd|trust|fund|corp|partners|capital)\b/i.test(raw)) return raw;
  const [last, ...rest] = parts;
  const cap = (w) => (w.length <= 2 && /^[A-Z.]+$/.test(w) ? w : w[0] + w.slice(1).toLowerCase());
  return [...rest, last].map(cap).join(' ');
}

// Mentions of 10b5-1 that are not "not pursuant to a 10b5-1 plan".
function mentions10b51(text) {
  const re = /10b5-1/gi;
  let m;
  while ((m = re.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 60), m.index);
    if (!/\bnot\b/i.test(before)) return true;
  }
  return false;
}

// Returns an insider event object, or {skip: reason}.
export function toInsiderEvent(doc, acc, minUsd) {
  if (!doc) return { skip: 'no xml' };
  if (doc.docType && doc.docType !== '4') return { skip: 'amendment' };
  const buys = doc.txs.filter((t) => t.code === 'P' && t.ad !== 'D' && t.shares > 0 && t.price > 0);
  if (!buys.length) return { skip: 'no P' };
  if (doc.aff10b5One || mentions10b51(doc.footnotes)) return { skip: '10b5-1' };
  const owner = doc.owners.find((o) => roleOf(o).length);
  if (!owner) return { skip: 'role' };
  const usd = buys.reduce((s, t) => s + t.shares * t.price, 0);
  if (usd < minUsd) return { skip: 'size' };
  const shares = buys.reduce((s, t) => s + t.shares, 0);
  const dates = buys.map((t) => t.date).filter(Boolean).sort();
  return {
    id: `insider:${acc}`,
    kind: 'insider',
    ticker: doc.ticker || null,
    issuer: doc.issuer,
    issuer_cik: String(Number(doc.issuerCik)),
    person: prettyName(owner.name),
    role: roleOf(owner).join(' & '),
    usd_low: Math.round(usd),
    usd_high: Math.round(usd),
    price: usd / shares,
    shares,
    trade_date: dates[0] || today(),
    filed_date: today(),
    url: indexUrl(doc.issuerCik, acc),
    extra: { acc, lastTradeDate: dates[dates.length - 1] },
  };
}

// Worker job: read the feed, queue new filings in D1, process a batch.
export async function runForm4(db, c) {
  const now = Date.now();
  const feed = new Map();
  for (const start of [0, 100]) {
    const r = await get(FEED(start), { ua: c.ua, accept: 'application/atom+xml' });
    for (const [k, v] of parseFeed(await r.text())) feed.set(k, v);
  }
  if (feed.size) {
    await db.batch([...feed].map(([acc, url]) =>
      db.prepare('INSERT OR IGNORE INTO filings(id,source,url,added_at) VALUES (?,?,?,?)').bind(`f4:${acc}`, 'form4', url, now)));
  }
  const { results: queue } = await db
    .prepare("SELECT id,url,tries FROM filings WHERE source='form4' AND done=0 ORDER BY added_at LIMIT ?")
    .bind(c.form4Batch).all();
  const stmts = [];
  let parsed = 0, qualified = 0, errors = 0;
  for (const q of queue) {
    try {
      const r = await get(q.url, { ua: c.ua });
      const ev = toInsiderEvent(parseForm4(await r.text()), q.id.slice(3), c.minInsiderUsd);
      parsed++;
      if (!ev.skip) {
        qualified++;
        const iss = await issuerByCik(db, ev.issuer_cik, c.ua);
        ev.sector = iss?.sector || null;
        if (!ev.ticker && iss?.ticker) ev.ticker = iss.ticker;
        stmts.push(insertEvent(db, ev));
      }
      stmts.push(db.prepare('UPDATE filings SET done=1 WHERE id=?').bind(q.id));
    } catch (e) {
      errors++;
      stmts.push(db.prepare('UPDATE filings SET tries=tries+1, done=CASE WHEN tries>=3 THEN 2 ELSE 0 END WHERE id=?').bind(q.id));
    }
  }
  if (stmts.length) await db.batch(stmts);
  return { feed: feed.size, batch: queue.length, parsed, qualified, errors };
}
