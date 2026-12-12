import { RISK_THRESHOLDS, type RiskLevel } from "../config";

export interface OhlcvCandle {
  timestampSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
}

export interface DilutedFeeResult {
  totalPoolFeesUsd: number;
  userShareOfPool: number; // 0..1
  userFeesUsd: number;
  undilutedPeriodReturnPct: number;
  dilutedPeriodReturnPct: number;
  undilutedAprPct: number;
  dilutedAprPct: number;
  dilutionDragPct: number; // % reduction in APR caused by user's own deposit
}

/**
 * Pro-rata pool fee estimate accounting for deposit dilution:
 * UserFees = (PeriodVolume * FeeRate) * (Deposit / (TVL + Deposit))
 */
export function computeDilutedFeeYield(params: {
  periodVolumeUsd: number;
  feePct: number; // e.g., 0.25 for 0.25%
  tvlUsd: number;
  depositUsd: number;
  periodDays: number;
}): DilutedFeeResult {
  const { periodVolumeUsd, feePct, tvlUsd, depositUsd, periodDays } = params;
  if (tvlUsd <= 0 || depositUsd <= 0 || periodDays <= 0 || feePct < 0 || periodVolumeUsd < 0) {
    return {
      totalPoolFeesUsd: 0,
      userShareOfPool: 0,
      userFeesUsd: 0,
      undilutedPeriodReturnPct: 0,
      dilutedPeriodReturnPct: 0,
      undilutedAprPct: 0,
      dilutedAprPct: 0,
      dilutionDragPct: 0,
    };
  }

  const feeRate = feePct / 100;
  const totalPoolFeesUsd = periodVolumeUsd * feeRate;
  const postDepositTvl = tvlUsd + depositUsd;
  const userShareOfPool = depositUsd / postDepositTvl;
  const userFeesUsd = totalPoolFeesUsd * userShareOfPool;

  const undilutedPeriodReturn = totalPoolFeesUsd / tvlUsd;
  const dilutedPeriodReturn = userFeesUsd / depositUsd;
  const annualizeFactor = 365 / periodDays;

  const undilutedAprPct = undilutedPeriodReturn * annualizeFactor * 100;
  const dilutedAprPct = dilutedPeriodReturn * annualizeFactor * 100;
  const dilutionDragPct = (depositUsd / postDepositTvl) * 100;

  return {
    totalPoolFeesUsd,
    userShareOfPool,
    userFeesUsd,
    undilutedPeriodReturnPct: undilutedPeriodReturn * 100,
    dilutedPeriodReturnPct: dilutedPeriodReturn * 100,
    undilutedAprPct,
    dilutedAprPct,
    dilutionDragPct,
  };
}

/**
 * Standard full-range constant-product impermanent loss:
 * IL(r) = 2 * sqrt(r) / (1 + r) - 1, where r = (P_base/P_quote)_end / (P_base/P_quote)_start
 * Always <= 0 (returned as a decimal fraction, e.g., -0.05719 for -5.72%).
 */
export function computeImpermanentLoss(priceRatio: number): number {
  if (!Number.isFinite(priceRatio) || priceRatio <= 0) return 0;
  return (2 * Math.sqrt(priceRatio)) / (1 + priceRatio) - 1;
}

export interface LpVsHodlResult {
  depositUsd: number;
  hodlValueUsd: number;
  lpValueBeforeFeesUsd: number;
  feesEarnedUsd: number;
  lpTotalValueUsd: number;
  impermanentLossPct: number; // e.g., -5.72
  impermanentLossUsd: number; // <= 0
  netVsHodlUsd: number; // Fees + IL (positive = LP beat HODL)
  netVsHodlPct: number;
  totalReturnPct: number; // (lpTotalValueUsd - depositUsd) / depositUsd * 100
  hodlReturnPct: number;
}

/**
 * Exact 50/50 LP vs. 50/50 HODL comparison in USD.
 * Works identically for stable-quoted pairs (quoteEnd = quoteStart = 1)
 * and volatile-quoted pairs (e.g., MEME / SOL where both tokens move in USD).
 */
export function simulateLpVsHodl(params: {
  depositUsd: number;
  baseStartUsd: number;
  baseEndUsd: number;
  quoteStartUsd: number;
  quoteEndUsd: number;
  feesEarnedUsd: number;
}): LpVsHodlResult {
  const { depositUsd, baseStartUsd, baseEndUsd, quoteStartUsd, quoteEndUsd, feesEarnedUsd } = params;
  if (depositUsd <= 0 || baseStartUsd <= 0 || baseEndUsd <= 0 || quoteStartUsd <= 0 || quoteEndUsd <= 0) {
    return {
      depositUsd,
      hodlValueUsd: depositUsd,
      lpValueBeforeFeesUsd: depositUsd,
      feesEarnedUsd: 0,
      lpTotalValueUsd: depositUsd,
      impermanentLossPct: 0,
      impermanentLossUsd: 0,
      netVsHodlUsd: 0,
      netVsHodlPct: 0,
      totalReturnPct: 0,
      hodlReturnPct: 0,
    };
  }

  const mBase = baseEndUsd / baseStartUsd;
  const mQuote = quoteEndUsd / quoteStartUsd;
  const relativeRatio = mBase / mQuote;

  const hodlValueUsd = depositUsd * ((mBase + mQuote) / 2);
  const lpValueBeforeFeesUsd = depositUsd * Math.sqrt(mBase * mQuote);
  const impermanentLossFrac = computeImpermanentLoss(relativeRatio);
  const impermanentLossUsd = lpValueBeforeFeesUsd - hodlValueUsd;
  const lpTotalValueUsd = lpValueBeforeFeesUsd + feesEarnedUsd;
  const netVsHodlUsd = lpTotalValueUsd - hodlValueUsd;

  return {
    depositUsd,
    hodlValueUsd,
    lpValueBeforeFeesUsd,
    feesEarnedUsd,
    lpTotalValueUsd,
    impermanentLossPct: impermanentLossFrac * 100,
    impermanentLossUsd,
    netVsHodlUsd,
    netVsHodlPct: (netVsHodlUsd / hodlValueUsd) * 100,
    totalReturnPct: ((lpTotalValueUsd - depositUsd) / depositUsd) * 100,
    hodlReturnPct: ((hodlValueUsd - depositUsd) / depositUsd) * 100,
  };
}

export interface ReserveSkewResult {
  baseSharePct: number;
  quoteSharePct: number;
  skewFromBalancedPct: number; // 0 = 50/50, 30 = 80/20
  status: "balanced" | "elevated" | "critical";
}

export function computeReserveSkew(baseLiquidityUsd: number, quoteLiquidityUsd: number): ReserveSkewResult {
  const total = baseLiquidityUsd + quoteLiquidityUsd;
  if (total <= 0) {
    return { baseSharePct: 50, quoteSharePct: 50, skewFromBalancedPct: 0, status: "balanced" };
  }
  const baseSharePct = (baseLiquidityUsd / total) * 100;
  const quoteSharePct = (quoteLiquidityUsd / total) * 100;
  const skewFromBalancedPct = Math.abs(baseSharePct - 50);

  let status: ReserveSkewResult["status"] = "balanced";
  if (skewFromBalancedPct >= RISK_THRESHOLDS.stableSkewCriticalPct) status = "critical";
  else if (skewFromBalancedPct >= RISK_THRESHOLDS.stableSkewWarningPct) status = "elevated";

  return { baseSharePct, quoteSharePct, skewFromBalancedPct, status };
}

export interface VolumeDecayResult {
  peakDailyVolumeUsd: number;
  recentAvgDailyVolumeUsd: number;
  decayFromPeakPct: number; // 0..100
  daysSincePeak: number;
  halfLifeDays: number | null; // null if volume is growing or at peak
}

/**
 * Measures how fast a pool's daily volume has faded since its peak (honest Volume Decay, not fake APR Decay).
 * Expects daily candles ordered oldest -> newest.
 */
export function computeVolumeDecay(dailyCandles: OhlcvCandle[]): VolumeDecayResult {
  if (dailyCandles.length < 2) {
    const v = dailyCandles[0]?.volumeUsd ?? 0;
    return {
      peakDailyVolumeUsd: v,
      recentAvgDailyVolumeUsd: v,
      decayFromPeakPct: 0,
      daysSincePeak: 0,
      halfLifeDays: null,
    };
  }

  let peakIdx = 0;
  let peakVol = -1;
  for (let i = 0; i < dailyCandles.length; i++) {
    if (dailyCandles[i].volumeUsd > peakVol) {
      peakVol = dailyCandles[i].volumeUsd;
      peakIdx = i;
    }
  }

  const tail = dailyCandles.slice(-2);
  const recentAvg = tail.reduce((acc, c) => acc + c.volumeUsd, 0) / tail.length;
  const daysSincePeak = dailyCandles.length - 1 - peakIdx;

  if (peakVol <= 0 || recentAvg >= peakVol || daysSincePeak <= 0) {
    return {
      peakDailyVolumeUsd: Math.max(0, peakVol),
      recentAvgDailyVolumeUsd: Math.max(0, recentAvg),
      decayFromPeakPct: 0,
      daysSincePeak,
      halfLifeDays: null,
    };
  }

  const decayFromPeakPct = ((peakVol - recentAvg) / peakVol) * 100;
  const safeRecent = Math.max(recentAvg, 1e-6);
  const halfLifeDays = (daysSincePeak * Math.LN2) / Math.log(peakVol / safeRecent);

  return {
    peakDailyVolumeUsd: peakVol,
    recentAvgDailyVolumeUsd: recentAvg,
    decayFromPeakPct,
    daysSincePeak,
    halfLifeDays,
  };
}

function getNewYorkDayAndHour(timestampSec: number): { weekday: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(timestampSec * 1000));

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    weekday: map.weekday, // Mon, Tue, Wed, Thu, Fri, Sat, Sun
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
  };
}

export function isNyseMarketOpen(timestampSec: number): boolean {
  const { weekday, hour, minute } = getNewYorkDayAndHour(timestampSec);
  if (weekday === "Sat" || weekday === "Sun") return false;
  const totalMinutes = hour * 60 + minute;
  return totalMinutes >= 9 * 60 + 30 && totalMinutes < 16 * 60;
}

export interface WeekendGapEvent {
  fridayCloseTs: number;
  mondayOpenTs: number;
  fridayClosePrice: number;
  mondayOpenPrice: number;
  weekendVolumeUsd: number;
  weekendFeeYieldBps: number; // basis points (100 bps = 1%)
  gapMovePct: number;
  gapIlBps: number; // <= 0
  netWeekendBps: number; // weekendFeeYieldBps + gapIlBps
}

export interface WeekendGapSummary {
  marketHoursAvgHourlyVolUsd: number;
  offHoursAvgHourlyVolUsd: number;
  events: WeekendGapEvent[];
  avgWeekendNetBps: number;
  verdict: "fees_covered_gap" | "gap_exceeded_fees" | "insufficient_data";
}

/**
 * Compares weekend fee accumulation against Monday NYSE open gap IL on tokenized stock pools.
 * Expects hourly candles ordered oldest -> newest (fetched with include_empty_intervals=true).
 */
export function analyzeWeekendGaps(params: {
  hourlyCandles: OhlcvCandle[];
  feePct: number;
  tvlUsd: number;
  depositUsd: number;
}): WeekendGapSummary {
  const { hourlyCandles, feePct, tvlUsd, depositUsd } = params;
  if (hourlyCandles.length < 48 || tvlUsd <= 0) {
    return {
      marketHoursAvgHourlyVolUsd: 0,
      offHoursAvgHourlyVolUsd: 0,
      events: [],
      avgWeekendNetBps: 0,
      verdict: "insufficient_data",
    };
  }

  let marketVolSum = 0;
  let marketCount = 0;
  let offVolSum = 0;
  let offCount = 0;

  for (const c of hourlyCandles) {
    if (isNyseMarketOpen(c.timestampSec)) {
      marketVolSum += c.volumeUsd;
      marketCount++;
    } else {
      offVolSum += c.volumeUsd;
      offCount++;
    }
  }

  const events: WeekendGapEvent[] = [];
  const feeRate = feePct / 100;
  const postTvl = tvlUsd + Math.max(0, depositUsd);

  let activeFridayClose: OhlcvCandle | null = null;
  let weekendVolAccum = 0;

  for (const c of hourlyCandles) {
    const ny = getNewYorkDayAndHour(c.timestampSec);
    const totalMin = ny.hour * 60 + ny.minute;

    // Track last candle before Friday 16:00 ET close
    if (ny.weekday === "Fri" && totalMin >= 15 * 60 && totalMin < 16 * 60) {
      activeFridayClose = c;
      weekendVolAccum = 0;
      continue;
    }

    if (activeFridayClose) {
      const isWeekendWindow =
        (ny.weekday === "Fri" && totalMin >= 16 * 60) ||
        ny.weekday === "Sat" ||
        ny.weekday === "Sun" ||
        (ny.weekday === "Mon" && totalMin < 9 * 60 + 30);

      if (isWeekendWindow) {
        weekendVolAccum += c.volumeUsd;
      } else if (ny.weekday === "Mon" && totalMin >= 9 * 60 + 30 && totalMin <= 11 * 60) {
        const ratio = c.open / activeFridayClose.close;
        const gapMovePct = (ratio - 1) * 100;
        const gapIlBps = computeImpermanentLoss(ratio) * 10_000;
        const weekendFeeYieldBps = ((weekendVolAccum * feeRate) / postTvl) * 10_000;
        const netWeekendBps = weekendFeeYieldBps + gapIlBps;

        events.push({
          fridayCloseTs: activeFridayClose.timestampSec,
          mondayOpenTs: c.timestampSec,
          fridayClosePrice: activeFridayClose.close,
          mondayOpenPrice: c.open,
          weekendVolumeUsd: weekendVolAccum,
          weekendFeeYieldBps,
          gapMovePct,
          gapIlBps,
          netWeekendBps,
        });

        activeFridayClose = null;
        weekendVolAccum = 0;
      } else {
        // Missed Monday open window; reset
        activeFridayClose = null;
        weekendVolAccum = 0;
      }
    }
  }

  const avgWeekendNetBps =
    events.length > 0 ? events.reduce((s, e) => s + e.netWeekendBps, 0) / events.length : 0;

  const verdict: WeekendGapSummary["verdict"] =
    events.length === 0
      ? "insufficient_data"
      : avgWeekendNetBps >= 0
        ? "fees_covered_gap"
        : "gap_exceeded_fees";

  return {
    marketHoursAvgHourlyVolUsd: marketCount > 0 ? marketVolSum / marketCount : 0,
    offHoursAvgHourlyVolUsd: offCount > 0 ? offVolSum / offCount : 0,
    events,
    avgWeekendNetBps,
    verdict,
  };
}

export interface RiskAuditInput {
  lane: "safe" | "degen";
  tvlUsd: number;
  vol24hUsd: number;
  isConcentrated: boolean;
  feeSource: "api" | "dex_default";
  stableSkewPct?: number;
  maxDepegPct?: number;
  volumeDecayPct?: number;
  netVsHodlUsd?: number;
  poolAgeHours?: number;
}

export interface RiskAuditResult {
  level: RiskLevel;
  headline: string;
  flags: string[];
}

export function evaluatePoolRisk(input: RiskAuditInput): RiskAuditResult {
  const flags: string[] = [];
  let score = 0;

  if (input.tvlUsd > RISK_THRESHOLDS.maxSaneTvlUsd) {
    flags.push("Anomalous TVL (> $250M) — likely stale or misreported reserve");
    score += 4;
  } else if (input.tvlUsd < RISK_THRESHOLDS.minSaneTvlUsd) {
    flags.push("Thin liquidity (< $25K) — high deposit dilution & exit risk");
    score += 2;
  }

  if (input.tvlUsd > 0 && input.vol24hUsd / input.tvlUsd > RISK_THRESHOLDS.suspiciousVolToTvlRatio) {
    flags.push("Extreme 24h Volume/TVL (>50x) — possible wash volume or drained TVL");
    score += 3;
  }

  if (input.isConcentrated) {
    flags.push("Concentrated Liquidity (CLMM/DLMM) — real yield & IL depend on chosen tick range");
  }

  if (input.feeSource === "dex_default") {
    flags.push("Fee tier not returned by API — using editable DEX default");
  }

  if (input.lane === "safe") {
    if ((input.stableSkewPct ?? 0) >= RISK_THRESHOLDS.stableSkewCriticalPct) {
      flags.push(`Severe reserve skew (${input.stableSkewPct?.toFixed(1)}% off 50/50) — early depeg signal`);
      score += 3;
    } else if ((input.stableSkewPct ?? 0) >= RISK_THRESHOLDS.stableSkewWarningPct) {
      flags.push(`Elevated reserve skew (${input.stableSkewPct?.toFixed(1)}% off 50/50)`);
      score += 1;
    }

    if ((input.maxDepegPct ?? 0) >= RISK_THRESHOLDS.stableDepegCriticalPct) {
      flags.push(`30d max depeg of ${input.maxDepegPct?.toFixed(2)}% from $1.00`);
      score += 3;
    } else if ((input.maxDepegPct ?? 0) >= RISK_THRESHOLDS.stableDepegWarningPct) {
      flags.push(`30d peg deviation of ${input.maxDepegPct?.toFixed(2)}%`);
      score += 1;
    }
  } else {
    // Degen lane starts with elevated baseline risk
    score += 2;
    if ((input.volumeDecayPct ?? 0) >= RISK_THRESHOLDS.criticalVolumeDecayPct) {
      flags.push(`Volume collapsed ${input.volumeDecayPct?.toFixed(0)}% from peak`);
      score += 3;
    } else if ((input.volumeDecayPct ?? 0) >= RISK_THRESHOLDS.highVolumeDecayPct) {
      flags.push(`Volume down ${input.volumeDecayPct?.toFixed(0)}% from peak`);
      score += 2;
    }

    if (input.poolAgeHours !== undefined && input.poolAgeHours < RISK_THRESHOLDS.minDegenPoolAgeHours) {
      flags.push("Very young pool (< 72h) — insufficient history");
      score += 2;
    }
  }

  if (input.netVsHodlUsd !== undefined && input.netVsHodlUsd < 0) {
    flags.push("Historical LP underperformed 50/50 HODL after IL");
    score += 1;
  }

  let level: RiskLevel = "low";
  if (score >= 5) level = "critical";
  else if (score >= 3) level = "high";
  else if (score >= 1) level = "medium";

  const headlineMap: Record<RiskLevel, string> = {
    low: "Low Structural Risk",
    medium: "Moderate Risk — Review Assumptions",
    high: "High Risk — Verify Decay & IL",
    critical: "Critical Risk — Headline APR Likely Misleading",
  };

  return { level, headline: headlineMap[level], flags };
}
