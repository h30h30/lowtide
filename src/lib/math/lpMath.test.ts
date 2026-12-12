import { describe, expect, it } from "vitest";
import {
  analyzeWeekendGaps,
  computeDilutedFeeYield,
  computeImpermanentLoss,
  computeReserveSkew,
  computeVolumeDecay,
  evaluatePoolRisk,
  simulateLpVsHodl,
  type OhlcvCandle,
} from "./lpMath";

describe("Lowtide LP Math Engine", () => {
  it("computes deposit dilution accurately (hand-verified example 1)", () => {
    // Pool TVL = $100,000, User deposits $100,000 -> user gets 50% of fees, APR is cut in half
    // 30d Volume = $1,000,000, Fee = 0.25% => Total pool fees = $2,500
    // User fees = $2,500 * (100k / 200k) = $1,250
    const res = computeDilutedFeeYield({
      periodVolumeUsd: 1_000_000,
      feePct: 0.25,
      tvlUsd: 100_000,
      depositUsd: 100_000,
      periodDays: 30,
    });

    expect(res.totalPoolFeesUsd).toBeCloseTo(2500, 6);
    expect(res.userShareOfPool).toBeCloseTo(0.5, 6);
    expect(res.userFeesUsd).toBeCloseTo(1250, 6);
    expect(res.dilutionDragPct).toBeCloseTo(50, 6);
    expect(res.dilutedAprPct).toBeCloseTo(res.undilutedAprPct * 0.5, 6);
  });

  it("matches exact textbook impermanent loss values", () => {
    expect(computeImpermanentLoss(1)).toBeCloseTo(0, 8);
    expect(computeImpermanentLoss(2)).toBeCloseTo(-0.057190958, 6); // -5.72% at 2x
    expect(computeImpermanentLoss(4)).toBeCloseTo(-0.2, 8); // -20.00% at 4x
    expect(computeImpermanentLoss(0.25)).toBeCloseTo(-0.2, 8); // symmetric at 0.25x
  });

  it("simulates LP vs 50/50 HODL for stable-quoted pair (hand-verified example 2)", () => {
    // $1,000 deposit into Token/USDC where Token doubles ($10 -> $20), fees earned = $40
    // HODL = $500 * 2 + $500 * 1 = $1,500
    // LP before fees = $1,000 * sqrt(2 * 1) = $1,414.21356
    // IL = -$85.78644 (-5.719%)
    // LP total = $1,454.21356 => Net vs HODL = -$45.78644
    const sim = simulateLpVsHodl({
      depositUsd: 1000,
      baseStartUsd: 10,
      baseEndUsd: 20,
      quoteStartUsd: 1,
      quoteEndUsd: 1,
      feesEarnedUsd: 40,
    });

    expect(sim.hodlValueUsd).toBeCloseTo(1500, 4);
    expect(sim.lpValueBeforeFeesUsd).toBeCloseTo(1414.2136, 3);
    expect(sim.impermanentLossUsd).toBeCloseTo(-85.7864, 3);
    expect(sim.netVsHodlUsd).toBeCloseTo(-45.7864, 3);
    expect(sim.totalReturnPct).toBeCloseTo(45.4214, 3);
  });

  it("handles volatile quote pairs (e.g. MEME/SOL) without USD-quote distortion (example 3)", () => {
    // Both MEME and SOL rise +50% in USD => relative ratio r = 1 => IL must be 0!
    const sim = simulateLpVsHodl({
      depositUsd: 1000,
      baseStartUsd: 0.01,
      baseEndUsd: 0.015,
      quoteStartUsd: 100,
      quoteEndUsd: 150,
      feesEarnedUsd: 25,
    });

    expect(sim.impermanentLossPct).toBeCloseTo(0, 6);
    expect(sim.impermanentLossUsd).toBeCloseTo(0, 6);
    expect(sim.hodlValueUsd).toBeCloseTo(1500, 4);
    expect(sim.lpTotalValueUsd).toBeCloseTo(1525, 4);
    expect(sim.netVsHodlUsd).toBeCloseTo(25, 4);
  });

  it("flags stablecoin reserve skew as an early depeg signal", () => {
    const balanced = computeReserveSkew(520_000, 480_000);
    expect(balanced.status).toBe("balanced");

    const skewed = computeReserveSkew(820_000, 180_000);
    expect(skewed.baseSharePct).toBeCloseTo(82, 4);
    expect(skewed.skewFromBalancedPct).toBeCloseTo(32, 4);
    expect(skewed.status).toBe("critical");
  });

  it("computes volume decay and half-life honestly", () => {
    // Peak = 1,000,000 on day 0; decays to 250,000 over 4 days => half-life = 2 days
    const candles: OhlcvCandle[] = [
      { timestampSec: 1, open: 1, high: 1, low: 1, close: 1, volumeUsd: 1_000_000 },
      { timestampSec: 2, open: 1, high: 1, low: 1, close: 1, volumeUsd: 700_000 },
      { timestampSec: 3, open: 1, high: 1, low: 1, close: 1, volumeUsd: 500_000 },
      { timestampSec: 4, open: 1, high: 1, low: 1, close: 1, volumeUsd: 250_000 },
      { timestampSec: 5, open: 1, high: 1, low: 1, close: 1, volumeUsd: 250_000 },
    ];
    const decay = computeVolumeDecay(candles);
    expect(decay.decayFromPeakPct).toBeCloseTo(75, 4);
    expect(decay.halfLifeDays).toBeCloseTo(2, 4);
  });

  it("detects weekend gap IL exceeding thin weekend fees on tokenized stocks", () => {
    // Build hourly candles spanning Fri Dec 4 2026 15:00 ET (20:00 UTC) through Mon Dec 7 2026 10:00 ET (15:00 UTC)
    const startUtc = Date.UTC(2026, 11, 4, 20, 0, 0) / 1000; // Fri 15:00 ET (EST = UTC-5)
    const candles: OhlcvCandle[] = [];
    for (let h = 0; h < 70; h++) {
      const ts = startUtc + h * 3600;
      const isMondayOpenOrLater = h >= 67; // Mon 10:00 ET = 15:00 UTC (67h after Fri 20:00 UTC)
      const price = isMondayOpenOrLater ? 115 : 100; // +15% Monday gap
      candles.push({
        timestampSec: ts,
        open: price,
        high: price,
        low: price,
        close: price,
        volumeUsd: isMondayOpenOrLater ? 100_000 : 500, // thin weekend volume
      });
    }

    const gap = analyzeWeekendGaps({
      hourlyCandles: candles,
      feePct: 0.25,
      tvlUsd: 1_000_000,
      depositUsd: 1_000,
    });

    expect(gap.events.length).toBe(1);
    expect(gap.events[0].gapMovePct).toBeCloseTo(15, 3);
    expect(gap.events[0].gapIlBps).toBeLessThan(-20); // ~ -24.4 bps IL
    expect(gap.verdict).toBe("gap_exceeded_fees");
  });

  it("flags anomalous fake-TVL Solana pools as critical", () => {
    const audit = evaluatePoolRisk({
      lane: "degen",
      tvlUsd: 644_810_046_449,
      vol24hUsd: 629_083_431,
      isConcentrated: true,
      feeSource: "dex_default",
    });
    expect(audit.level).toBe("critical");
    expect(audit.flags.some((f) => f.includes("Anomalous TVL"))).toBe(true);
  });
});
