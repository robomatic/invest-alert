CREATE TABLE IF NOT EXISTS filings (id TEXT PRIMARY KEY, source TEXT NOT NULL, url TEXT, done INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS filings_queue ON filings(source, done, added_at);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, ticker TEXT, issuer TEXT, issuer_cik TEXT, person TEXT, role TEXT, committees TEXT, sector TEXT, usd_low REAL, usd_high REAL, price REAL, shares REAL, trade_date TEXT, filed_date TEXT, url TEXT, extra TEXT, created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'new', score INTEGER, reasons TEXT, alerted_at INTEGER);
CREATE INDEX IF NOT EXISTS events_status ON events(status, created_at);
CREATE INDEX IF NOT EXISTS events_ticker ON events(ticker, kind, trade_date);
CREATE TABLE IF NOT EXISTS issuers (cik TEXT PRIMARY KEY, ticker TEXT, name TEXT, sic INTEGER, sector TEXT, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS issuers_ticker ON issuers(ticker);
CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT NOT NULL, started_at INTEGER NOT NULL, ms INTEGER, ok INTEGER, info TEXT);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
