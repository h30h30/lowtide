import {
  computeDilutedFeeYield,
  evaluatePoolRisk,
  simulateLpVsHodl,
  type DilutedFeeResult,
  type LpVsHodlResult,
  type RiskAuditResult,
} from "./math/lpMath";
import type { PoolRecord } from "./types";

export type WindowDays = 7 | 14 | 30;

export interface EquitySeriesPoint {
  timestampSec: number;
  label: string;
  lpUsd: number;
  hodlUsd: number;
  feesUsd: number;
}

export interface ComputedPoolAudit {
  pool: PoolRecord;
  effectiveFeePct: number;
  actualDays: number;
  periodVolumeUsd: number;
  fees: DilutedFeeResult;
  sim: LpVsHodlResult;
  risk: RiskAuditResult;
  series: EquitySeriesPoint[];
}

export interface PaperPosition {
  id: string;
  poolAddress: string;
  poolName: string;
  dex: string;
  lane: "safe" | "degen";
  depositUsd: number;
  feePct: number;
  entryAt: string;
  entryBaseUsd: number;
  entryQuoteUsd: number;
  entryTvlUsd: number;
  entrySkewPct: number | null;
}

export function computePoolAudit(
  pool: PoolRecord,
  depositUsd: number,
  windowDays: WindowDays,
  feeOverridePct?: number
): ComputedPoolAudit {
  const effectiveFeePct =
    feeOverridePct !== undefined && Number.isFinite(feeOverridePct) && feeOverridePct >= 0
      ? feeOverridePct
      : pool.feePct;

  const history = pool.history30d;
  const sliceLen = Math.min(history.length, windowDays + 1);
  const slice = sliceLen >= 2 ? history.slice(history.length - sliceLen) : history;
  const actualDays = slice.length >= 2 ? slice.length - 1 : windowDays;

  const periodVolumeUsd =
    slice.length >= 2
      ? slice.slice(1).reduce((sum, p) => sum + Math.max(0, p.volumeUsd), 0)
      : pool.vol24hUsd * windowDays;

  const fees = computeDilutedFeeYield({
    periodVolumeUsd,
    feePct: effectiveFeePct,
    tvlUsd: pool.tvlUsd,
    depositUsd,
    periodDays: actualDays,
  });

  const startPt = slice[0];
  const endPt = slice[slice.length - 1];

  const baseStartUsd = startPt?.baseUsd > 0 ? startPt.baseUsd : pool.basePriceUsd || 1;
  const baseEndUsd = endPt?.baseUsd > 0 ? endPt.baseUsd : pool.basePriceUsd || 1;
  const quoteStartUsd = startPt?.quoteUsd > 0 ? startPt.quoteUsd : pool.quotePriceUsd || 1;
  const quoteEndUsd = endPt?.quoteUsd > 0 ? endPt.quoteUsd : pool.quotePriceUsd || 1;

  const sim = simulateLpVsHodl({
    depositUsd,
    baseStartUsd,
    baseEndUsd,
    quoteStartUsd,
    quoteEndUsd,
    feesEarnedUsd: fees.userFeesUsd,
  });

  const series: EquitySeriesPoint[] = [];
  if (slice.length >= 2) {
    let cumVol = 0;
    const feeRate = effectiveFeePct / 100;
    const userShare = pool.tvlUsd + depositUsd > 0 ? depositUsd / (pool.tvlUsd + depositUsd) : 0;

    slice.forEach((pt, idx) => {
      if (idx > 0) cumVol += Math.max(0, pt.volumeUsd);
      const cumFees = cumVol * feeRate * userShare;
      const daySim = simulateLpVsHodl({
        depositUsd,
        baseStartUsd,
        baseEndUsd: pt.baseUsd > 0 ? pt.baseUsd : baseStartUsd,
        quoteStartUsd,
        quoteEndUsd: pt.quoteUsd > 0 ? pt.quoteUsd : quoteStartUsd,
        feesEarnedUsd: cumFees,
      });
      const dt = new Date(pt.timestampSec * 1000);
      series.push({
        timestampSec: pt.timestampSec,
        label: dt.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
        lpUsd: daySim.lpTotalValueUsd,
        hodlUsd: daySim.hodlValueUsd,
        feesUsd: cumFees,
      });
    });
  }

  const risk = evaluatePoolRisk({
    lane: pool.lane,
    tvlUsd: pool.tvlUsd,
    vol24hUsd: pool.vol24hUsd,
    isConcentrated: pool.isConcentrated,
    feeSource: feeOverridePct !== undefined ? "api" : pool.feeSource,
    stableSkewPct: pool.category === "stable" ? pool.reserveSkew?.skewFromBalancedPct : undefined,
    maxDepegPct: pool.maxDepeg30dPct ?? undefined,
    volumeDecayPct: pool.volumeDecay.decayFromPeakPct,
    netVsHodlUsd: sim.netVsHodlUsd,
    poolAgeHours: pool.poolAgeHours ?? undefined,
  });

  return {
    pool,
    effectiveFeePct,
    actualDays,
    periodVolumeUsd,
    fees,
    sim,
    risk,
    series,
  };
}

export function fmtUsd(n: number, compact = false): string {
  if (!Number.isFinite(n)) return "$0.00";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (compact) {
    if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
    if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
    if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  }
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: abs >= 100 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function fmtSignedUsd(n: number): string {
  if (!Number.isFinite(n)) return "$0.00";
  const prefix = n > 0 ? "+" : n < 0 ? "-" : "";
  return `${prefix}$${Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function fmtPct(n: number, signed = false): string {
  if (!Number.isFinite(n)) return "0.00%";
  const prefix = signed && n > 0 ? "+" : "";
  const abs = Math.abs(n);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return `${prefix}${n.toFixed(digits)}%`;
}

export function shortAddress(addr: string): string {
  if (!addr || addr.length < 10) return addr;
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`;
}