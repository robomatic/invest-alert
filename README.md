# invest-alert — Insider & Whale Monitor

Read-only monitor of public disclosures. No brokerage or wallet credentials anywhere. Sends Telegram alerts only for events scoring **80+/100**.

| Bot | What it watches | Where it runs | How often |
|---|---|---|---|
| 1 Form 4 | SEC EDGAR current Form 4 feed → code **P** buys by CEO / CFO / director ≥ `MIN_INSIDER_USD`; drops grants (A), exercises (M), amendments and 10b5-1 trades | Cloudflare Worker (free) | every 5 min |
| 2 Congress | House clerk PTR PDFs + Senate eFD PTRs → stock purchases, member committees, $ range, filing lag | GitHub Actions | hourly at :17 |
| 3 Whales | 50 top all-time-profit Polymarket wallets → ≥3 buy the same outcome within 15 min | Cloudflare Worker (2 halves) | every 5 min |
| 4 Score | 0–100 convergence score (`src/score.js`); kills < `SCORE_CUTOFF` | Worker | every 5 min |
| 5 Brief | 5-line Telegram message (`src/brief.js`) | Worker | on alert |

State lives in Cloudflare **D1** (SQLite): `filings` (every seen filing ID — prevents duplicate alerts), `events`, `whales`, `whale_trades`, `issuers`, `runs` (job log).

## Settings
Edit `wrangler.toml` `[vars]` and push — the deploy workflow redeploys:
`MIN_INSIDER_USD`, `PRIORITY_SECTORS`, `SCORE_CUTOFF`, `WHALE_MIN_WALLETS`, `WHALE_WINDOW_MIN`.
Sector definitions: `src/sectors.js`. Scoring weights: `src/score.js`. Extra whale wallets: `config/whales.txt`.

## Scoring (defaults)
- **Insider:** 40 base · CEO +15 / CFO +12 / director +8 · size +5 / +12 (≥$1M) / +20 (≥$5M) · cluster of 2 execs in 7 days +25 (3+: +30) · congress bought same ticker in 30 days +15 · priority sector +5
- **Congress:** 35 base · range low ≥$15K +5 / ≥$50K +10 / ≥$250K +20 / ≥$1M +30 · member's committee oversees the stock's priority sector +30 · other members bought within 14 days +20 · insiders buying within 30 days +20
- **Whales:** 70 base · +5 per wallet beyond 3 (max +20) · ≥$25K combined +10 / ≥$100K +15

## Workflows
- `deploy-worker` — on push: tests, deploys the Worker, pushes Telegram secrets to it.
- `congress-hourly` — Bot 2, plus a health check that warns on Telegram if the Worker stops succeeding.
- `seed-whales-weekly` — refreshes the 50-wallet watchlist.
- `replay-test` — replays the last N days through the same code and sends a TEST summary. Run manually from the Actions tab.

Repo secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.

## Known limits
- Congress amounts are ranges by law; filings can lag trades by up to 45 days. Scanned paper filings are skipped (link only in the stats).
- Free Worker plan: 10 ms CPU and 50 outbound requests per run, so Form 4s are processed 15 per run from a queue.
- GitHub scheduled runs can be delayed; that only affects the hourly congress job.
- Prices come from free public quote pages (Stooq, then Yahoo); a line shows `n/a` if both fail.

Not investment advice.
