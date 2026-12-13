# Lowtide — Honest Solana LP Yield & Risk Auditor

> **TL;DR:** Headline LP APRs hide impermanent loss, deposit dilution, and decaying volume. Built for **Solana LPs, traders, and DAO treasuries**, Lowtide audits Safe Lane (stables, RWA, LSTs, BTC pairs, tokenized stocks) and Degen Lane pools with one transparent math engine to show what actually remained vs. 50/50 HODL.

- **Live App:** https://lowtide-beta.vercel.app
- **Demo Video:** https://drive.google.com/file/d/11sGCiE7zRsXmjUZUaKno-qe1HJZaqtyQ/view
- **License:** [MIT](LICENSE)

---

## Screenshots

| Safe Lane (Stables, LST, BTC & NYSE Gap Audit) | Degen Lane (Risk-First Reality Check) |
|---|---|
| ![Safe Lane](docs/screenshots/safe-lane.png) | ![Degen Lane](docs/screenshots/degen-lane.png) |

| Solana RPC Idle-Capital Scanner & Treasury Stress Test |
|---|
| ![Solana Wallet Scanner](docs/screenshots/wallet-scan.png) |

---

## Key Features

1. **Two Lanes, One Ruler:** Applies identical deposit-dilution and LP-vs-50/50-HODL math across Safe Lane and Degen Lane so yields stay directly comparable.
2. **Live Deposit Dilution:** Entering a custom amount—or loading an actual Solana wallet/treasury—recalculates every pool's diluted fee share (`Deposit / (TVL + Deposit)`) in real time.
3. **Read-Only Solana RPC Wallet & Treasury Scanner:** Connect Phantom/Solflare, paste any Solana mainnet address, or click **Load Sample Treasury** to scan idle `SOL`, SPL, and Token-2022 balances and resolve token symbols and USD prices dynamically via CoinGecko.
4. **Asset-Specific Risk Audits & Interactive Tooltips:** Every risk badge includes a hover breakdown of the exact triggered flags (including CLMM tick-skew notes for stablecoin pools):
   - **Stablecoins (`USDT/USDC`, `PYUSD/USDC`):** Live reserve composition skew as an early depeg signal alongside 30-day max price deviation from `$1.00`.
   - **Tokenized NYSE Stocks (`NVDAx/USDC`, `TSLAx/USDC`):** Hourly OHLCV comparison of NYSE market-hours vs. off-hours volume and whether weekend fee yield covered Monday-open gap IL.
   - **LSTs & BTC Pairs (`JitoSOL/SOL`, `mSOL/SOL`, `cbBTC/WBTC`, `cbBTC/USDC`):** Non-USD quote pairs use token-denominated OHLCV (`currency=token`) to separate relative-pair IL from USD price moves, alongside live reserve composition.
   - **Degen Pools:** Risk verdict displayed ahead of APR, 30-day volume decay and half-life from peak, 24h buy/sell flow breakdown, and PumpSwap onchain `liquidity_events`.
5. **Paper LP Tracker (Source-Tagged):** Open local simulated LP positions in `localStorage` without wallet signing or onchain deposits. Positions are automatically tagged by capital source (`SANDBOX`, scanned `WALLET`, or `SAMPLE TREASURY`) with dedicated filter tabs to track live LP vs. 50/50 HODL performance and reserve-skew drift.

---

## How CoinGecko API Is Used

All CoinGecko requests execute server-side in Next.js Route Handlers (`src/lib/coingecko.ts`, `src/lib/solana.ts`) using `x-cg-pro-api-key`. Responses are cached at the Vercel CDN edge (`Cache-Control: public, s-maxage=900, stale-while-revalidate=300`) with an in-memory fallback and a verified Solana snapshot (`src/data/fallback-snapshot.json`, timestamp displayed in the footer alongside the live/snapshot status badge).

- **`GET /onchain/pools/megafilter`:** Discovers active Solana Degen Lane pools across Raydium, Orca, Meteora, and PumpSwap with sanity bounds (`TVL $25K–$250M` to filter stale/fake TVL anomalies, `24h Vol >= $50K`, `Age >= 72h`) while excluding major-to-major pairs.
- **`GET /onchain/networks/solana/pools/multi/{addresses}?include=base_token,quote_token,dex&include_composition=true&include_volume_breakdown=true`:** Fetches reserves, base/quote liquidity composition for reserve skew, 24h buy/sell volume breakdown, and fee metadata.
- **`GET /onchain/networks/solana/pools/{address}/ohlcv/day`** (`currency=usd`, plus `currency=token` for volatile-quoted pairs such as `Punch / SOL`) **with `include_empty_intervals=true`:** Powers 7D/14D/30D LP-vs-HODL curves, realized IL, and volume decay.
- **`GET /onchain/networks/solana/pools/{address}/ohlcv/hour?include_empty_intervals=true`:** Powers the NYSE hours vs. Monday-open weekend gap audit on tokenized stocks.
- **`GET /onchain/networks/solana/pools/{address}/liquidity_events`:** Surfaces onchain liquidity additions and removals on supported PumpSwap pools.
- **`GET /onchain/networks/solana/tokens/multi/{addresses}` & `GET /simple/price`:** Dynamically resolves SPL and Token-2022 symbols and USD prices for scanned Solana wallets.

Attribution linking to [CoinGecko API](https://www.coingecko.com/en/api) is shown in the application footer.

---

## How Solana Is Used

- **Solana Mainnet RPC (`src/lib/solana.ts`, `src/app/api/wallet/route.ts`):** Executes read-only `getBalance` and `getTokenAccountsByOwner` calls across both the SPL Token (`Tokenkeg...`) and Token-2022 (`TokenzQd...`) programs to value real idle capital in any Solana wallet or treasury.
- **Browser Wallet Support:** Read-only Phantom and Solflare connection (no signing, no custody) feeds live idle capital directly into the deposit-dilution engine.
- **Solana DEX Coverage:** Audits pools across Raydium CLMM, Orca, Meteora, PumpSwap, and Byreal.

---

## Formulas, Risk Thresholds & Hand-Verified Math

All calculations are isolated in `src/lib/math/lpMath.ts` and covered by 8 Vitest unit tests (`src/lib/math/lpMath.test.ts`).

### Core Formulas
- **Diluted Fee Share:** `UserFees = (PeriodVolume * FeeRate) * (Deposit / (TVL + Deposit))`
- **Constant-Product Full-Range IL:** `IL(r) = (2 * sqrt(r)) / (1 + r) - 1`, where `r = (P_base / P_quote)_end / (P_base / P_quote)_start`
- **LP vs. 50/50 HODL:** `HODL = Deposit * ((m_base + m_quote) / 2)` vs. `LP_Total = Deposit * sqrt(m_base * m_quote) + UserFees`
- **Stablecoin Reserve Skew (Early Depeg Signal):** `Skew = |BaseSharePct - 50%|` (elevated warning at `>= 20%`, critical at `>= 30%`, paired with 30D max price deviation from `$1.00` at `>= 0.5%` / `>= 1.5%`).
- **Volume Decay & Half-Life:** `DecayPct = ((V_peak - V_recent2d) / V_peak) * 100` and `HalfLifeDays = (DaysSincePeak * ln(2)) / ln(V_peak / V_recent2d)` (flagged at `>= 60%` high, `>= 80%` critical).
- **NYSE Weekend Gap Verdict:** For each Friday 16:00 ET close to Monday 09:30 ET open window, `NetWeekendBps = WeekendFeeYieldBps + GapILBps`. Average `>= 0 bps` yields `fees_covered_gap`; `< 0 bps` yields `gap_exceeded_fees`.

### Hand-Verified Examples (Tested in `npm test`)
1. **Deposit Dilution:** `TVL = $100,000`, `Deposit = $100,000`, `30D Volume = $1,000,000`, `Fee = 0.25%`. Total pool fees = `$2,500`; user share = `50%` -> User fees = **`$1,250`** (`50%` dilution drag).
2. **Stable-Quoted Pair (`Token / USDC`):** `$1,000` deposit, Token doubles (`$10 -> $20`), fees = `$40`. `HODL = $1,500.00`, `LP before fees = $1,414.21`, `IL = -$85.79 (-5.72%)`, `LP total = $1,454.21` -> **Net vs HODL = `-$45.79`**.
3. **Volatile-Quoted Pair (`MEME / SOL`):** Both `MEME` and `SOL` rise `+50%` in USD (`r = 1.0`). Using CoinGecko `currency=token`, `IL = 0.00%`. With `$25` fees, `HODL = $1,500.00` and `LP = $1,525.00` -> **Net vs HODL = `+$25.00`**.

### Explicit Limitations (Shown Inline in UI)
- Historical fee backtests use **current pool TVL** (labeled `current TVL` inline) because OHLCV endpoints do not expose historical TVL.
- **CLMM/DLMM pools** (Orca, Raydium CLMM, Meteora) report pro-rata pool average fees and a full-range constant-product IL floor (labeled `full-range floor (CLMM)` inline); tight tick ranges amplify both fees and IL. Constant-product pools such as PumpSwap (`Punch / SOL`) are labeled `exact full-range AMM`.
- When CoinGecko returns `pool_fee_percentage = null`, Lowtide falls back to an editable DEX default fee tier clearly tagged in the UI.
- Swap slippage and external reward emissions are excluded. All outputs are backward-looking estimates — **not financial advice**.

---

## Tech Stack & Project Structure

- **Stack:** Next.js 16 (App Router, Turbopack), TypeScript, Tailwind CSS, Vitest, CoinGecko Pro/Analyst API, Solana JSON-RPC.

```text
src/
├── app/
│   ├── api/pools/route.ts     # CoinGecko pool audit endpoint + Vercel CDN cache headers
│   ├── api/wallet/route.ts    # Read-only Solana RPC idle-balance endpoint
│   ├── icon.svg               # Lowtide receding-tide SVG favicon
│   └── page.tsx               # App entry
├── components/
│   ├── LowtideApp.tsx         # Safe Lane, Degen Lane, Wallet Scanner, Paper LP Tracker
│   ├── LowtideLogo.tsx        # Lowtide brand mark component
│   └── EquityChart.tsx        # Interactive SVG LP vs. 50/50 HODL chart
├── data/
│   └── fallback-snapshot.json # Verified Solana snapshot fallback
└── lib/
    ├── math/lpMath.ts         # Pure LP math & risk audit engine
    ├── math/lpMath.test.ts    # 8 Vitest unit tests (hand-verified examples)
    ├── coingecko.ts           # Server-side CoinGecko data pipeline
    ├── solana.ts              # SPL + Token-2022 RPC scanner + dynamic token resolution
    └── config.ts              # Risk thresholds, fee fallbacks & pinned Solana pools
```

---

## Local Setup & Tests

```bash
git clone https://github.com/h30h30/lowtide.git
cd lowtide
npm install
cp .env.example .env.local
# Set COINGECKO_API_KEY in .env.local (optional: falls back to verified snapshot if omitted)
npm test
npm run dev
```

Open `http://localhost:3000`.

### Environment Variables (`.env.example`)
- `COINGECKO_API_KEY` — CoinGecko Pro / Analyst API key (server-side only; never exposed client-side or committed).
- `SOLANA_RPC_URL` — Optional custom Solana mainnet RPC URL (defaults to `https://api.mainnet-beta.solana.com`).