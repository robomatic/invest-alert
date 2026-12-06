import { get } from './http.js';
import { sectorForSic } from './sectors.js';

// Returns {cik, ticker, name, sic, sector}, cached in D1 table `issuers`.
export async function issuerByCik(db, cik, ua) {
  cik = String(Number(cik));
  if (!cik || cik === 'NaN') return null;
  const hit = await db.prepare('SELECT * FROM issuers WHERE cik=?').bind(cik).first();
  if (hit) return hit;
  try {
    const r = await get(`https://data.sec.gov/submissions/CIK${cik.padStart(10, '0')}.json`, { ua, accept: 'application/json' });
    const j = await r.json();
    const row = {
      cik,
      ticker: (j.tickers && j.tickers[0]) || null,
      name: j.name || null,
      sic: Number(j.sic) || null,
      sector: sectorForSic(j.sic),
    };
    await db.prepare('INSERT OR REPLACE INTO issuers(cik,ticker,name,sic,sector,updated_at) VALUES (?,?,?,?,?,?)')
      .bind(row.cik, row.ticker, row.name, row.sic, row.sector, Date.now()).run();
    return row;
  } catch {
    return { cik, ticker: null, name: null, sic: null, sector: null };
  }
}
