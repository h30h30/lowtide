# Lowtide — Honest Solana LP Yield & Risk Auditor

Lowtide compares Solana **Safe Lane** pools (stablecoins, Ondo RWA, tokenized NYSE stocks) and **Degen Lane** pools (high-turnover volatile pairs) using one transparent math engine. Instead of showing headline APRs that assume zero impermanent loss, infinite liquidity depth, and permanent volume, Lowtide calculates what actually remained over the past 7, 14, or 30 days after **deposit dilution**, **realized IL**, **reserve skew**, **volume decay**, and **NYSE weekend gap risk**.

- **Live Demo:** `https://YOUR-VERCEL-URL.vercel.app` *(update after Vercel deploy)*
- **Demo Video (<= 3 min):** `https://YOUR-VIDEO-LINK` *(update after recording)*

---

## Screenshots

> Add 2–4 screenshots into `docs/screenshots/` (`safe-lane.png`, `degen-lane.png`, `wallet-paper.png`) before final submission.

| Safe Lane (Stables, RWA & NYSE Gap Audit) | Degen Lane (Risk-First Reality Check) |
|---|---|
| ![Safe Lane](docs/screenshots/safe-lane.png) | ![Degen Lane](docs/screenshots/degen-lane.png) |

---

## Key Features

1. **Two Lanes, One Ruler:** Same fee-dilution and LP-vs-50/50-HODL formulas applied across both Safe Lane and Degen Lane so comparisons stay fair.
2. **Live Deposit Dilution (`Deposit / (TVL + Deposit)`):** Adjust deposit size or load a Solana wallet/treasury balance to immediately see how adding capital dilutes pro-rata fee yield in thin pools.
3. **Solana Idle-Capital Scanner (Read-Only RPC):** Connect Phantom/Solflare, paste any Solana mainnet address, or click **Load Sample Treasury** to read idle `SOL`, SPL, and Token-2022 balances via Solana RPC and price them dynamically with CoinGecko.
4. **Asset-Specific Risk Signals:**
   - **Stablecoins:** Live reserve split (`base_token_liquidity_usd` vs `quote_token_liquidity_usd`) as an early depeg signal alongside 30-day max price deviation from `$1.00`.
   - **Tokenized Stocks (`NVDAx/USDC`, `TSLAx/USDC`):** Hourly OHLCV comparison of NYSE market-hours vs. weekend volume and whether weekend fee yield covered Monday-open gap IL.
   - **Degen Pools:** Risk verdict displayed before APR, 30-day volume decay and half-life from peak, 24h buy/sell flow breakdown, and PumpSwap onchain add/remove `liquidity_events`.
5. **Paper LP Tracker:** Save paper LP positions in `localStorage` and revisit later to measure live performance against 50/50 HODL and reserve-skew drift.

---

## How CoinGecko API Is Used

All CoinGecko requests run server-side in Next.js Route Handlers (`src/lib/coingecko.ts`, `src/lib/solana.ts`) with `x-cg-pro-api-key` and a 15-minute in-memory cache plus a verified Solana snapshot fallback (`src/data/fallback-snapshot.json`).

- **`GET /onchain/pools/megafilter`:** Auto-discovers Solana Degen Lane candidates across Raydium, Orca, Meteora, and PumpSwap with explicit sanity bounds (`TVL $25K–$250M` to filter stale/fake TVL anomalies, `24h Vol >= $50K`, `Age >= 72h`).
- **`GET /onchain/networks/solana/pools/multi/{addresses}?include=base_token,quote_token,dex&include_composition=true&include_volume_breakdown=true`:** Fetches live reserves, base/quote reserve composition for depeg skew detection, 24h buy/sell volume breakdown, and fee metadata.
- **`GET /onchain/networks/solana/pools/{address}/ohlcv/day`** (`currency=usd` and `currency=token` for volatile-quoted pairs like `Punch / SOL`) **with `include_empty_intervals=true`:** Powers 7D/14D/30D LP-vs-HODL curves, realized IL, and volume decay.
- **`GET /onchain/networks/solana/pools/{address}/ohlcv/hour?include_empty_intervals=true`:** Powers the NYSE market-hours vs. weekend gap audit on tokenized stocks.
- **`GET /onchain/networks/solana/pools/{address}/liquidity_events`:** Tracks live onchain liquidity additions and removals on supported PumpSwap pools.
- **`GET /onchain/networks/solana/tokens/multi/{addresses}` & `GET /simple/price`:** Dynamically resolves SPL and Token-2022 token symbols and live USD prices for scanned Solana wallets.

Data attribution is displayed in the app footer linking directly to [CoinGecko API](https://www.coingecko.com/en/api).

---

## How Solana Is Used

- **Solana Mainnet RPC Integration (`src/lib/solana.ts`, `src/app/api/wallet/route.ts`):** Executes read-only `getBalance` and `getTokenAccountsByOwner` (SPL Token and Token-2022 programs) calls against Solana mainnet to inspect real idle balances of any wallet or treasury.
- **Browser Wallet Support (`Phantom` / `Solflare`):** One-click read-only wallet connect (no transaction signing or custody) that feeds the user's actual idle capital directly into Lowtide's deposit-dilution engine.
- **Solana DEX Coverage:** Audits live Solana pools across Raydium CLMM, Orca, Meteora, PumpSwap, and Byreal.

---

## Formulas, Explicit Assumptions & Hand-Verified Math

All calculations live in `src/lib/math/lpMath.ts` and are covered by unit tests in `src/lib/math/lpMath.test.ts` (`npm test`).

### Core Formulas
- **Diluted Fee Share:** `UserFees = (PeriodVolume * FeeRate) * (Deposit / (TVL + Deposit))`
- **Constant-Product Full-Range IL:** `IL(r) = (2 * sqrt(r)) / (1 + r) - 1`, where `r = (P_base / P_quote)_end / (P_base / P_quote)_start`
- **LP vs. 50/50 HODL:** `HODL = Deposit * ((m_base + m_quote) / 2)` vs. `LP_Total = Deposit * sqrt(m_base * m_quote) + UserFees`

### Hand-Verified Examples (Tested in `npm test`)
1. **Deposit Dilution:** Pool `TVL = $100,000`, `Deposit = $100,000`, `30D Volume = $1,000,000`, `Fee = 0.25%`. Total pool fees = `$2,500`. User share = `100k / (100k + 100k) = 50%` → User fees = **`$1,250`** (headline APR is cut exactly in half; `50%` dilution drag).
2. **Stable-Quoted Pair (`Token / USDC`):** `$1,000` deposit where Token doubles (`$10 -> $20`) and fees = `$40`. `HODL = $1,500.00`; `LP before fees = $1,000 * sqrt(2) = $1,414.21`; `IL = -$85.79 (-5.72%)`; `LP total = $1,454.21` → **Net vs HODL = `-$45.79`**.
3. **Volatile-Quoted Pair (`MEME / SOL`):** Both `MEME` and `SOL` rise `+50%` in USD (`r = 1.5 / 1.5 = 1.0`). Using CoinGecko `currency=token`, `IL = 0.00%` (avoiding USD-quote distortion). With `$25` fees, `HODL = $1,500.00` and `LP = $1,525.00` → **Net vs HODL = `+$25.00`**.

### Explicit Limitations
- Historical fee backtests use **current pool TVL** because OHLCV endpoints do not expose historical TVL.
- For **CLMM/DLMM** pools (Orca, Raydium CLMM, Meteora), fee yield is a pro-rata pool average and IL is the full-range constant-product floor; narrow tick ranges amplify both fees and IL.
- When `pool_fee_percentage` is `null` in CoinGecko's response, Lowtide displays an editable DEX default fee tier labeled clearly in the UI.
- Entry/exit swap slippage and external reward token emissions are excluded. All outputs are backward-looking estimates — **not financial advice**.

---

## Local Setup & Running Tests

```bash
git clone https://github.com/h30h30/lowtide.git
cd lowtide
npm install
cp .env.example .env.local
# Add your COINGECKO_API_KEY in .env.local (optional: app falls back to verified snapshot if omitted)
npm test
npm run dev
```

Open `http://localhost:3000`.

### Environment Variables (`.env.example`)
- `COINGECKO_API_KEY` — CoinGecko Pro / Analyst API key (server-side only; never exposed to the browser or committed to Git).
- `SOLANA_RPC_URL` — Optional custom Solana mainnet RPC endpoint (defaults to `https://api.mainnet-beta.solana.com`).