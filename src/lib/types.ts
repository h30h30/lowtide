import type { Lane, SafeCategory } from "./config";
import type { OhlcvCandle, ReserveSkewResult, VolumeDecayResult, WeekendGapSummary } from "./math/lpMath";

export interface DailyPricePoint {
  timestampSec: number;
  baseUsd: number;
  quoteUsd: number;
  volumeUsd: number;
}

export interface LiquidityEventsSummary {
  supported: boolean;
  eventCount: number;
  addedUsd: number;
  removedUsd: number;
  netFlowUsd: number;
  latestEventAt: string | null;
}

export interface PoolRecord {
  address: string;
  name: string;
  dex: string;
  lane: Lane;
  category?: SafeCategory;
  pinned: boolean;
  selectionReason: string;
  isConcentrated: boolean;

  baseSymbol: string;
  quoteSymbol: string;
  baseMint: string;
  quoteMint: string;
  isStableQuote: boolean;

  tvlUsd: number;
  vol24hUsd: number;
  buyVol24hUsd: number | null;
  sellVol24hUsd: number | null;
  basePriceUsd: number;
  quotePriceUsd: number;
  feePct: number;
  feeSource: "api" | "dex_default";
  lockedLiquidityPct: number | null;
  poolCreatedAt: string | null;
  poolAgeHours: number | null;

  baseLiquidityUsd: number | null;
  quoteLiquidityUsd: number | null;
  reserveSkew: ReserveSkewResult | null;
  maxDepeg30dPct: number | null;

  history30d: DailyPricePoint[];
  volumeDecay: VolumeDecayResult;
  weekendGap: WeekendGapSummary | null;
  liquidityEvents: LiquidityEventsSummary;
}

export interface PoolsApiResponse {
  dataSource: "live" | "snapshot";
  fetchedAt: string;
  solPriceUsd: number;
  pools: PoolRecord[];
  warning?: string;
}

export interface WalletTokenBalance {
  symbol: string;
  mint: string;
  amount: number;
  priceUsd: number;
  valueUsd: number;
}

export interface WalletScanResponse {
  address: string;
  rpcEndpoint: string;
  scannedAt: string;
  totalIdleUsd: number;
  balances: WalletTokenBalance[];
}

export type RawCandle = OhlcvCandle;
