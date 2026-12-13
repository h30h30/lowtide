export type Lane = "safe" | "degen";
export type SafeCategory = "stable" | "rwa" | "stock" | "lst" | "btc";
export type RiskLevel = "low" | "medium" | "high" | "critical";

export interface PinnedPoolConfig {
  address: string;
  label: string;
  lane: Lane;
  category?: SafeCategory;
  dex: string;
  isConcentrated: boolean;
  defaultFeePct: number; // e.g., 0.05 means 0.05%
  note: string;
}

export const RISK_THRESHOLDS = {
  // Anomaly detection (catches fake $644B / $1.85B TVL pools seen on Solana)
  maxSaneTvlUsd: 250_000_000,
  minSaneTvlUsd: 25_000,
  suspiciousVolToTvlRatio: 50, // >50x daily volume/TVL flags wash-trading or drained TVL

  // Stablecoin reserve skew & depeg (0 = 50/50 split, 30 = 80/20 split)
  stableSkewWarningPct: 20,
  stableSkewCriticalPct: 30,
  stableDepegWarningPct: 0.5, // 0.5% off $1.00
  stableDepegCriticalPct: 1.5,

  // Degen risk thresholds
  minDegenPoolAgeHours: 72,
  highVolumeDecayPct: 60, // >60% drop from peak volume
  criticalVolumeDecayPct: 80,
  highTopHolderPct: 35,
  lowGtScore: 50,
} as const;

// Transparent fallback fee tiers (in %) when CoinGecko returns pool_fee_percentage = null
export const DEX_DEFAULT_FEE_PCT: Record<string, { feePct: number; isConcentrated: boolean }> = {
  "raydium-clmm": { feePct: 0.25, isConcentrated: true },
  raydium: { feePct: 0.25, isConcentrated: false },
  orca: { feePct: 0.05, isConcentrated: true },
  meteora: { feePct: 0.2, isConcentrated: true },
  pumpswap: { feePct: 0.25, isConcentrated: false },
  byreal: { feePct: 0.01, isConcentrated: true },
};

export function resolveFeeTier(dexId: string, apiFeePct: string | number | null | undefined) {
  if (apiFeePct !== null && apiFeePct !== undefined && apiFeePct !== "") {
    const parsed = Number(apiFeePct);
    if (Number.isFinite(parsed) && parsed > 0) {
      return {
        feePct: parsed,
        source: "api" as const,
        isConcentrated: DEX_DEFAULT_FEE_PCT[dexId]?.isConcentrated ?? false,
      };
    }
  }
  const fallback = DEX_DEFAULT_FEE_PCT[dexId] ?? { feePct: 0.25, isConcentrated: false };
  return {
    feePct: fallback.feePct,
    source: "dex_default" as const,
    isConcentrated: fallback.isConcentrated,
  };
}

// Verified Solana pools pinned for README hand-calculations, regression tests, and demo stability
export const PINNED_POOLS: PinnedPoolConfig[] = [
  {
    address: "23XoPQqGw9WMsLoqTu8HMzJLD6RnXsufbKyWPLJywsCT",
    label: "USDT / USDC",
    lane: "safe",
    category: "stable",
    dex: "byreal",
    isConcentrated: true,
    defaultFeePct: 0.01,
    note: "High-turnover Solana stablecoin pair for depeg skew monitoring.",
  },
  {
    address: "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6",
    label: "NVDAx / USDC",
    lane: "safe",
    category: "stock",
    dex: "raydium-clmm",
    isConcentrated: true,
    defaultFeePct: 0.25,
    note: "Tokenized Nvidia stock on Solana — used for NYSE vs. Weekend gap audit.",
  },
  {
    address: "8aDaBQkTrS6HVMjyc6EZebgdiaXhLYGriDWKWWp1NpFF",
    label: "TSLAx / USDC",
    lane: "safe",
    category: "stock",
    dex: "raydium-clmm",
    isConcentrated: true,
    defaultFeePct: 0.25,
    note: "Tokenized Tesla stock on Solana — used for NYSE vs. Weekend gap audit.",
  },
  {
    address: "AGXrswVDRoUf62UX9voTXv6TCGw6fBUEwDpyUd9YdZfD",
    label: "USDY / USDC",
    lane: "safe",
    category: "rwa",
    dex: "orca",
    isConcentrated: true,
    defaultFeePct: 0.01,
    note: "Ondo USDY yield-bearing RWA pool — illustrates low swap-fee turnover vs TVL.",
  },
  {
    address: "9tXiuRRw7kbejLhZXtxDxYs2REe43uH2e7k1kocgdM9B",
    label: "PYUSD / USDC",
    lane: "safe",
    category: "stable",
    dex: "orca",
    isConcentrated: true,
    defaultFeePct: 0.01,
    note: "PayPal USD (Token-2022) stablecoin pool on Orca — monitored for reserve skew and depeg.",
  },
  {
    address: "Hp53XEtt4S8SvPCXarsLSdGfZBuUr5mMmZmX2DRNXQKp",
    label: "JitoSOL / SOL",
    lane: "safe",
    category: "lst",
    dex: "orca",
    isConcentrated: true,
    defaultFeePct: 0.01,
    note: "Correlated Solana LST pair — staking yield causes a gradual upward JitoSOL/SOL rate drift.",
  },
  {
    address: "8EzbUfvcRT1Q6RL462ekGkgqbxsPmwC5FMLQZhSPMjJ3",
    label: "mSOL / SOL",
    lane: "safe",
    category: "lst",
    dex: "raydium-clmm",
    isConcentrated: true,
    defaultFeePct: 0.01,
    note: "Marinade mSOL / WSOL 0.01% CLMM pool — correlated LST benchmark with gradual staking-yield drift.",
  },
  {
    address: "4v8ufj8Hj7UvFgtofQJAtzUud5xomwZfEqfCTHZ4wM72",
    label: "cbBTC / WBTC",
    lane: "safe",
    category: "btc",
    dex: "orca",
    isConcentrated: true,
    defaultFeePct: 0.01,
    note: "Correlated wrapped BTC pair on Solana — near-zero price IL, audited for reserve balance.",
  },
  {
    address: "HxA6SKW5qA4o12fjVgTpXdq2YnZ5Zv1s7SB4FFomsyLM",
    label: "cbBTC / USDC",
    lane: "safe",
    category: "btc",
    dex: "orca",
    isConcentrated: true,
    defaultFeePct: 0.05,
    note: "Coinbase cbBTC / USDC blue-chip benchmark — volatile BTC exposure vs. USDC with real IL.",
  },
  {
    address: "A6KHMiFzn9AM7VKBtVP4fZNY9bCo2jP63R9dphaW1vrq",
    label: "Punch / SOL",
    lane: "degen",
    dex: "pumpswap",
    isConcentrated: false,
    defaultFeePct: 0.25,
    note: "PumpSwap pool with live liquidity add/remove event tracking.",
  },
];

// Public Solana mints for wallet idle-balance scanning
export const SOLANA_TRACKED_MINTS = [
  { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, fallbackPriceUsd: 1 },
  { symbol: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6, fallbackPriceUsd: 1 },
  { symbol: "USDY", mint: "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6", decimals: 6, fallbackPriceUsd: 1.08 },
] as const;

// Sample public treasury wallet so judges can test Solana RPC reading in 1 click
export const SAMPLE_TREASURY_WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
