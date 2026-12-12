import fallbackSnapshot from "../data/fallback-snapshot.json";
import { PINNED_POOLS, RISK_THRESHOLDS, resolveFeeTier, type Lane, type SafeCategory } from "./config";
import {
  analyzeWeekendGaps,
  computeReserveSkew,
  computeVolumeDecay,
  type OhlcvCandle,
} from "./math/lpMath";
import type { DailyPricePoint, LiquidityEventsSummary, PoolRecord, PoolsApiResponse } from "./types";

const CG_BASE = "https://pro-api.coingecko.com/api/v3";
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

const STABLE_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
]);

let memoryCache: { expiresAt: number; payload: PoolsApiResponse } | null = null;

function getApiKey(): string | null {
  const key = process.env.COINGECKO_API_KEY?.trim();
  return key && key.length > 5 ? key : null;
}

async function cgFetch<T>(path: string, apiKey: string): Promise<T> {
  const res = await fetch(`${CG_BASE}${path}`, {
    headers: { accept: "application/json", "x-cg-pro-api-key": apiKey },
    cache: "no-store",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`CoinGecko ${res.status} on ${path}: ${body.slice(0, 180)}`);
  }
  return res.json() as Promise<T>;
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function readH24(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "object" && "h24" in (val as Record<string, unknown>)) {
    const n = Number((val as Record<string, unknown>).h24);
    return Number.isFinite(n) ? n : null;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseOhlcvList(raw: unknown): OhlcvCandle[] {
  if (!Array.isArray(raw)) return [];
  const candles: OhlcvCandle[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) continue;
    candles.push({
      timestampSec: num(row[0]),
      open: num(row[1]),
      high: num(row[2]),
      low: num(row[3]),
      close: num(row[4]),
      volumeUsd: num(row[5]),
    });
  }
  return candles.sort((a, b) => a.timestampSec - b.timestampSec);
}

async function fetchOhlcv(
  poolAddress: string,
  timeframe: "day" | "hour",
  limit: number,
  currency: "usd" | "token",
  apiKey: string
): Promise<OhlcvCandle[]> {
  try {
    const json = await cgFetch<{ data?: { attributes?: { ohlcv_list?: unknown } } }>(
      `/onchain/networks/solana/pools/${poolAddress}/ohlcv/${timeframe}?aggregate=1&limit=${limit}&currency=${currency}&include_empty_intervals=true`,
      apiKey
    );
    return parseOhlcvList(json?.data?.attributes?.ohlcv_list);
  } catch {
    return [];
  }
}

async function fetchLiquidityEvents(poolAddress: string, dex: string, apiKey: string): Promise<LiquidityEventsSummary> {
  if (dex !== "pumpswap" && dex !== "meteora-damm-v2") {
    return { supported: false, eventCount: 0, addedUsd: 0, removedUsd: 0, netFlowUsd: 0, latestEventAt: null };
  }
  try {
    const json = await cgFetch<{
      data?: Array<{ attributes?: { kind?: string; volume_in_usd?: string; block_timestamp?: string } }>;
    }>(`/onchain/networks/solana/pools/${poolAddress}/liquidity_events`, apiKey);
    const items = json.data ?? [];
    let addedUsd = 0;
    let removedUsd = 0;
    for (const item of items) {
      const kind = item.attributes?.kind;
      const usd = num(item.attributes?.volume_in_usd, 0);
      if (kind === "add") addedUsd += usd;
      else if (kind === "remove") removedUsd += usd;
    }
    return {
      supported: true,
      eventCount: items.length,
      addedUsd,
      removedUsd,
      netFlowUsd: addedUsd - removedUsd,
      latestEventAt: items[0]?.attributes?.block_timestamp ?? null,
    };
  } catch {
    return { supported: false, eventCount: 0, addedUsd: 0, removedUsd: 0, netFlowUsd: 0, latestEventAt: null };
  }
}

export async function fetchSolPriceUsd(apiKey: string | null): Promise<number> {
  if (!apiKey) return (fallbackSnapshot as PoolsApiResponse).solPriceUsd || 60;
  try {
    const res = await cgFetch<{ solana?: { usd?: number } }>("/simple/price?ids=solana&vs_currencies=usd", apiKey);
    return num(res?.solana?.usd, 60);
  } catch {
    return (fallbackSnapshot as PoolsApiResponse).solPriceUsd || 60;
  }
}

interface PoolRawItem {
  id: string;
  attributes: Record<string, unknown>;
  relationships?: {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
}

interface IncludedItem {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
}

export async function buildLivePoolsPayload(apiKey: string): Promise<PoolsApiResponse> {
  const pinnedMap = new Map(PINNED_POOLS.map((p) => [p.address, p]));

  // 1. Discover Degen pools via Megafilter (sane TVL ceiling prevents $644B fake-TVL noise)
  const [megaGeneral, megaPump, solPriceUsd] = await Promise.all([
    cgFetch<{ data?: PoolRawItem[] }>(
      `/onchain/pools/megafilter?page=1&networks=solana&dexes=raydium,orca,meteora,pumpswap&reserve_in_usd_min=${RISK_THRESHOLDS.minSaneTvlUsd}&reserve_in_usd_max=${RISK_THRESHOLDS.maxSaneTvlUsd}&h24_volume_usd_min=50000&pool_created_hour_min=${RISK_THRESHOLDS.minDegenPoolAgeHours}&sort=h24_volume_usd_desc`,
      apiKey
    ).catch(() => ({ data: [] as PoolRawItem[] })),
    cgFetch<{ data?: PoolRawItem[] }>(
      `/onchain/pools/megafilter?page=1&networks=solana&dexes=pumpswap&reserve_in_usd_min=30000&reserve_in_usd_max=50000000&h24_volume_usd_min=25000&pool_created_hour_min=${RISK_THRESHOLDS.minDegenPoolAgeHours}&sort=h24_volume_usd_desc`,
      apiKey
    ).catch(() => ({ data: [] as PoolRawItem[] })),
    fetchSolPriceUsd(apiKey),
  ]);

  const discoveredDegenAddresses: string[] = [];
  const seen = new Set<string>(PINNED_POOLS.map((p) => p.address));

  const candidates = [...(megaPump.data ?? []).slice(0, 3), ...(megaGeneral.data ?? [])];
  for (const item of candidates) {
    const addr = String(item.attributes?.address ?? "");
    const tvl = num(item.attributes?.reserve_in_usd);
    const name = String(item.attributes?.name ?? "");
    if (!addr || seen.has(addr)) continue;
    if (tvl < RISK_THRESHOLDS.minSaneTvlUsd || tvl > RISK_THRESHOLDS.maxSaneTvlUsd) continue;
    // Skip standard SOL/USDC major pools in Degen lane to keep Degen focused on high-turnover volatile pairs
    const MAJORS = new Set(["SOL", "WSOL", "USDC", "USDT", "USDG", "PYUSD", "USDS", "WBTC", "CBBTC", "TBTC", "WETH", "ETH", "MSOL", "JITOSOL", "BSOL"]);
    const [symA, symB] = name.split("/").map((s) => s.trim().split(/\s+/)[0].toUpperCase());
    if (MAJORS.has(symA) && MAJORS.has(symB)) continue;
    seen.add(addr);
    discoveredDegenAddresses.push(addr);
    if (discoveredDegenAddresses.length >= 6) break;
  }

  const allAddresses = [...PINNED_POOLS.map((p) => p.address), ...discoveredDegenAddresses];

  // 2. Fetch full pool attributes + reserve composition + buy/sell volume breakdown in one batched call
  const multi = await cgFetch<{ data?: PoolRawItem[]; included?: IncludedItem[] }>(
    `/onchain/networks/solana/pools/multi/${allAddresses.join(",")}?include=base_token,quote_token,dex&include_composition=true&include_volume_breakdown=true`,
    apiKey
  );

  const includedMap = new Map<string, IncludedItem>();
  for (const inc of multi.included ?? []) {
    includedMap.set(inc.id, inc);
  }

  // 3. Enrich each pool with OHLCV, weekend gap audit (stocks), and liquidity events (PumpSwap)
  const poolRecords: PoolRecord[] = await Promise.all(
    (multi.data ?? []).map(async (item) => {
      const a = item.attributes;
      const address = String(a.address ?? "");
      const pinnedCfg = pinnedMap.get(address);

      const dexId = item.relationships?.dex?.data?.id ?? pinnedCfg?.dex ?? "unknown";
      const baseId = item.relationships?.base_token?.data?.id ?? "";
      const quoteId = item.relationships?.quote_token?.data?.id ?? "";
      const baseInc = includedMap.get(baseId)?.attributes;
      const quoteInc = includedMap.get(quoteId)?.attributes;

      const baseMint = String(baseInc?.address ?? baseId.replace(/^solana_/, ""));
      const quoteMint = String(quoteInc?.address ?? quoteId.replace(/^solana_/, ""));
      const poolName = String(a.name ?? pinnedCfg?.label ?? "Unknown Pool");
      const [fallbackBase, fallbackQuote] = poolName.split("/").map((s) => s.trim());
      const baseSymbol = String(baseInc?.symbol ?? fallbackBase ?? "BASE");
      const quoteSymbol = String(quoteInc?.symbol ?? fallbackQuote ?? "QUOTE");
      const isStableQuote = STABLE_MINTS.has(quoteMint) || quoteSymbol === "USDC" || quoteSymbol === "USDT";

      const lane: Lane = pinnedCfg ? pinnedCfg.lane : "degen";
      const category: SafeCategory | undefined = pinnedCfg?.category;

      const tvlUsd = num(a.reserve_in_usd);
      const volObj = a.volume_usd as Record<string, unknown> | undefined;
      const vol24hUsd = num(volObj?.h24);
      const buyVol24hUsd = readH24(a.buy_volume_usd);
      const sellVol24hUsd = readH24(a.sell_volume_usd);
      const basePriceUsd = num(a.base_token_price_usd, 1);
      const quotePriceUsd = num(a.quote_token_price_usd, 1);

      const resolvedFee = resolveFeeTier(dexId, a.pool_fee_percentage as string | null | undefined);
      const feePct = pinnedCfg && resolvedFee.source === "dex_default" ? pinnedCfg.defaultFeePct : resolvedFee.feePct;
      const isConcentrated = pinnedCfg ? pinnedCfg.isConcentrated : resolvedFee.isConcentrated;

      const poolCreatedAt = typeof a.pool_created_at === "string" ? a.pool_created_at : null;
      const poolAgeHours = poolCreatedAt
        ? Math.max(0, (Date.now() - new Date(poolCreatedAt).getTime()) / 3_600_000)
        : null;

      const baseLiqRaw = a.base_token_liquidity_usd;
      const quoteLiqRaw = a.quote_token_liquidity_usd;
      const baseLiquidityUsd = baseLiqRaw !== null && baseLiqRaw !== undefined ? num(baseLiqRaw) : null;
      const quoteLiquidityUsd = quoteLiqRaw !== null && quoteLiqRaw !== undefined ? num(quoteLiqRaw) : null;
      const reserveSkew =
        baseLiquidityUsd !== null && quoteLiquidityUsd !== null && baseLiquidityUsd + quoteLiquidityUsd > 0
          ? computeReserveSkew(baseLiquidityUsd, quoteLiquidityUsd)
          : null;

      // Fetch daily USD candles (+ token-denominated candles if quote token is volatile, e.g. SOL)
      const [usdCandles, tokenCandles, hourlyCandles, liquidityEvents] = await Promise.all([
        fetchOhlcv(address, "day", 31, "usd", apiKey),
        isStableQuote ? Promise.resolve([] as OhlcvCandle[]) : fetchOhlcv(address, "day", 31, "token", apiKey),
        category === "stock" ? fetchOhlcv(address, "hour", 360, "usd", apiKey) : Promise.resolve([] as OhlcvCandle[]),
        fetchLiquidityEvents(address, dexId, apiKey),
      ]);

      const tokenCandleMap = new Map(tokenCandles.map((c) => [c.timestampSec, c]));

      const history30d: DailyPricePoint[] = usdCandles
        .filter((c) => c.close > 0)
        .map((c) => {
          if (isStableQuote) {
            return {
              timestampSec: c.timestampSec,
              baseUsd: c.close,
              quoteUsd: 1,
              volumeUsd: c.volumeUsd,
            };
          }
          const tok = tokenCandleMap.get(c.timestampSec);
          const derivedQuoteUsd = tok && tok.close > 0 ? c.close / tok.close : quotePriceUsd;
          return {
            timestampSec: c.timestampSec,
            baseUsd: c.close,
            quoteUsd: derivedQuoteUsd > 0 ? derivedQuoteUsd : quotePriceUsd,
            volumeUsd: c.volumeUsd,
          };
        });

      const maxDepeg30dPct =
        category === "stable" && usdCandles.length > 0
          ? Math.max(
              ...usdCandles.map((c) =>
                Math.max(Math.abs(c.high - 1) * 100, Math.abs(c.low - 1) * 100, Math.abs(c.close - 1) * 100)
              )
            )
          : null;

      const volumeDecay = computeVolumeDecay(usdCandles);

      const weekendGap =
        category === "stock" && hourlyCandles.length >= 48
          ? analyzeWeekendGaps({
              hourlyCandles,
              feePct,
              tvlUsd,
              depositUsd: 1000,
            })
          : null;

      return {
        address,
        name: poolName,
        dex: dexId,
        lane,
        category,
        pinned: Boolean(pinnedCfg),
        selectionReason: pinnedCfg
          ? `Pinned benchmark: ${pinnedCfg.note}`
          : "Auto-discovered via CoinGecko Megafilter (Solana, TVL $25K-$250M, Vol24h >= $50K, Age >= 72h)",
        isConcentrated,
        baseSymbol,
        quoteSymbol,
        baseMint,
        quoteMint,
        isStableQuote,
        tvlUsd,
        vol24hUsd,
        buyVol24hUsd,
        sellVol24hUsd,
        basePriceUsd,
        quotePriceUsd,
        feePct,
        feeSource: resolvedFee.source,
        lockedLiquidityPct:
          a.locked_liquidity_percentage !== null && a.locked_liquidity_percentage !== undefined
            ? num(a.locked_liquidity_percentage)
            : null,
        poolCreatedAt,
        poolAgeHours,
        baseLiquidityUsd,
        quoteLiquidityUsd,
        reserveSkew,
        maxDepeg30dPct,
        history30d,
        volumeDecay,
        weekendGap,
        liquidityEvents,
      };
    })
  );

  // Order: pinned pools first in declared order, then discovered Degen pools by 24h volume/TVL turnover
  const pinnedOrder = new Map(PINNED_POOLS.map((p, idx) => [p.address, idx]));
  poolRecords.sort((a, b) => {
    const pa = pinnedOrder.get(a.address);
    const pb = pinnedOrder.get(b.address);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return b.vol24hUsd / Math.max(b.tvlUsd, 1) - a.vol24hUsd / Math.max(a.tvlUsd, 1);
  });

  return {
    dataSource: "live",
    fetchedAt: new Date().toISOString(),
    solPriceUsd,
    pools: poolRecords,
  };
}

export async function getPoolsData(forceRefresh = false): Promise<PoolsApiResponse> {
  if (!forceRefresh && memoryCache && Date.now() < memoryCache.expiresAt) {
    return memoryCache.payload;
  }

  const apiKey = getApiKey();
  if (!apiKey) {
    const snap = fallbackSnapshot as unknown as PoolsApiResponse;
    return {
      dataSource: "snapshot",
      fetchedAt: snap.fetchedAt || new Date().toISOString(),
      solPriceUsd: snap.solPriceUsd || 60,
      pools: snap.pools ?? [],
      warning: "COINGECKO_API_KEY not configured — serving verified Solana snapshot.",
    };
  }

  try {
    const payload = await buildLivePoolsPayload(apiKey);
    memoryCache = { expiresAt: Date.now() + CACHE_TTL_MS, payload };
    return payload;
  } catch (err) {
    const snap = fallbackSnapshot as unknown as PoolsApiResponse;
    return {
      dataSource: "snapshot",
      fetchedAt: snap.fetchedAt || new Date().toISOString(),
      solPriceUsd: snap.solPriceUsd || 60,
      pools: snap.pools ?? [],
      warning: `Live CoinGecko fetch failed (${err instanceof Error ? err.message : "unknown"}) — serving verified snapshot.`,
    };
  }
}
