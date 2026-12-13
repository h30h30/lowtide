"use client";

import { useEffect, useMemo, useState } from "react";
import fallbackSnapshot from "../data/fallback-snapshot.json";
import {
  computePoolAudit,
  fmtPct,
  fmtSignedUsd,
  fmtUsd,
  shortAddress,
  type ComputedPoolAudit,
  type PaperPosition,
  type WindowDays,
} from "../lib/clientMetrics";
import { SAMPLE_TREASURY_WALLET, type RiskLevel } from "../lib/config";
import { simulateLpVsHodl, type RiskAuditResult } from "../lib/math/lpMath";
import type { PoolRecord, PoolsApiResponse, WalletScanResponse } from "../lib/types";
import { EquityChart } from "./EquityChart";
import { LowtideLogo } from "./LowtideLogo";

const PAPER_STORAGE_KEY = "lowtide_paper_positions_v1";

function fmtKpiUsd(val: number, signed = false): string {
  const abs = Math.abs(val);
  if (abs >= 1_000_000) {
    const sign = val < 0 ? "-" : signed && val > 0 ? "+" : "";
    if (abs >= 1_000_000_000) return sign + "$" + (abs / 1_000_000_000).toFixed(2) + "B";
    return sign + "$" + (abs / 1_000_000).toFixed(2) + "M";
  }
  return signed ? fmtSignedUsd(val) : fmtUsd(val);
}

type TaggedPaperPosition = PaperPosition & {
  sourceKind?: "sandbox" | "wallet" | "treasury";
  sourceAddress?: string | null;
};

type ActiveTab = "safe" | "degen" | "paper";

interface SolanaBrowserProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey?: { toString: () => string } }>;
  publicKey?: { toString: () => string };
}

function getRiskBadgeClasses(level: RiskLevel): string {
  switch (level) {
    case "low":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
    case "medium":
      return "border-amber-500/40 bg-amber-500/10 text-amber-300";
    case "high":
      return "border-orange-500/40 bg-orange-500/15 text-orange-300";
    case "critical":
      return "border-rose-500/50 bg-rose-500/15 text-rose-300";
  }
}

function fmtUtcIso(iso: string): string {
  if (!iso || iso.length < 16) return iso;
  return `${iso.slice(0, 16).replace("T", " ")} UTC`;
}

function RiskBadgeTooltip({
  risk,
  pool,
  compact = false,
  align = "right",
}: {
  risk: RiskAuditResult;
  pool: PoolRecord;
  compact?: boolean;
  align?: "left" | "right";
}) {
  const isStableClmm = pool.category === "stable" && pool.isConcentrated;
  return (
    <span className="group/risk relative inline-flex shrink-0 items-center">
      <span
        className={`inline-flex cursor-help items-center gap-1 rounded-full border font-mono ${
          compact ? "px-2 py-0.5 text-[10px] uppercase" : "px-2.5 py-0.5 text-xs"
        } ${getRiskBadgeClasses(risk.level)}`}
      >
        <span>{compact ? `${risk.level} risk` : risk.headline}</span>
        <span className="opacity-70" aria-hidden="true">ⓘ</span>
      </span>

      <span
        role="tooltip"
        className={`pointer-events-none invisible absolute top-full z-50 mt-2 w-72 rounded-xl border border-slate-700 bg-slate-950/95 p-3 text-left font-sans text-[11px] leading-relaxed text-slate-200 opacity-0 shadow-2xl shadow-black/70 backdrop-blur transition-all duration-150 group-hover/risk:visible group-hover/risk:opacity-100 ${
          align === "right" ? "right-0" : "left-0"
        }`}
      >
        <span className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
          Why {risk.level} risk?
        </span>
        {risk.flags.length === 0 ? (
          <span className="block text-emerald-300">
            No elevated structural risk flags triggered under current thresholds.
          </span>
        ) : (
          <span className="block space-y-1">
            {risk.flags.map((f, idx) => (
              <span key={idx} className="flex items-start gap-1.5 text-slate-300">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-amber-400" />
                <span>{f}</span>
              </span>
            ))}
          </span>
        )}
        {isStableClmm && (risk.level === "critical" || risk.level === "high") && (
          <span className="mt-2 block border-t border-slate-800 pt-1.5 text-[10px] text-slate-400">
            Note: In CLMM stablecoin pools, reserves skew sharply near tick edges and brief OHLCV wicks can occur even while the $1 peg holds — inspect reserve split &amp; 30d deviation below.
          </span>
        )}
      </span>
    </span>
  );
}

export function LowtideApp() {
  const initialData = fallbackSnapshot as unknown as PoolsApiResponse;

  const [payload, setPayload] = useState<PoolsApiResponse>({
    dataSource: "snapshot",
    fetchedAt: initialData.fetchedAt || "",
    solPriceUsd: initialData.solPriceUsd || 58,
    pools: initialData.pools ?? [],
  });
  const [loadingPools, setLoadingPools] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>("safe");
  const [depositUsd, setDepositUsd] = useState<number>(1000);
  const [depositInput, setDepositInput] = useState<string>("1000");
  const [windowDays, setWindowDays] = useState<WindowDays>(30);
  const [selectedAddress, setSelectedAddress] = useState<string>(
    initialData.pools?.[0]?.address ?? ""
  );
  const [feeOverrides, setFeeOverrides] = useState<Record<string, number>>({});
  const [showMethodology, setShowMethodology] = useState<boolean>(false);

  const [walletInput, setWalletInput] = useState<string>("");
  const [walletData, setWalletData] = useState<WalletScanResponse | null>(null);
  const [walletLoading, setWalletLoading] = useState<boolean>(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  const [paperPositions, setPaperPositions] = useState<TaggedPaperPosition[]>([]);
  const [paperNotice, setPaperNotice] = useState<string | null>(null);
  const [paperFilter, setPaperFilter] = useState<"all" | "wallet" | "sandbox">("all");

  async function fetchPools(forceRefresh = false) {
    setLoadingPools(true);
    try {
      const res = await fetch(`/api/pools${forceRefresh ? "?refresh=1" : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as PoolsApiResponse;
      if (data.pools && data.pools.length > 0) {
        setPayload(data);
        setSelectedAddress((prev) =>
          data.pools.some((p) => p.address === prev) ? prev : data.pools[0].address
        );
      }
    } catch {
      // Keep verified snapshot loaded
    } finally {
      setLoadingPools(false);
    }
  }

  useEffect(() => {
    fetchPools(false);
    try {
      const raw = localStorage.getItem(PAPER_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as TaggedPaperPosition[];
        if (Array.isArray(parsed)) setPaperPositions(parsed);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  function savePaperPositions(next: TaggedPaperPosition[]) {
    setPaperPositions(next);
    try {
      localStorage.setItem(PAPER_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }

  function applyDeposit(amount: number) {
    const clean = Math.max(1, Math.round(amount));
    setDepositUsd(clean);
    setDepositInput(String(clean));
  }

  async function scanWallet(address: string) {
    const clean = address.trim();
    if (!clean) return;
    setWalletLoading(true);
    setWalletError(null);
    try {
      const res = await fetch(`/api/wallet?address=${encodeURIComponent(clean)}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to read Solana RPC");
      setWalletData(data as WalletScanResponse);
      setWalletInput(clean);
      if (data.totalIdleUsd > 0 && data.totalIdleUsd <= 2_000_000) {
        applyDeposit(data.totalIdleUsd);
      }
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : "Solana RPC scan failed");
    } finally {
      setWalletLoading(false);
    }
  }

  async function connectSolanaWallet() {
    setWalletError(null);
    const w = window as unknown as {
      phantom?: { solana?: SolanaBrowserProvider };
      solflare?: SolanaBrowserProvider;
      solana?: SolanaBrowserProvider;
    };
    const provider = w.phantom?.solana ?? w.solflare ?? w.solana;
    if (!provider) {
      setWalletError("No Phantom/Solflare extension detected. Paste any Solana address or click Load Sample Treasury.");
      return;
    }
    try {
      const resp = await provider.connect();
      const pubkey = resp?.publicKey?.toString() ?? provider.publicKey?.toString();
      if (!pubkey) throw new Error("Wallet connected without a public key.");
      await scanWallet(pubkey);
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : "Wallet connection cancelled.");
    }
  }

  const auditedPools = useMemo(() => {
    return payload.pools.map((pool) =>
      computePoolAudit(pool, depositUsd, windowDays, feeOverrides[pool.address])
    );
  }, [payload.pools, depositUsd, windowDays, feeOverrides]);

  const safePools = useMemo(() => auditedPools.filter((a) => a.pool.lane === "safe"), [auditedPools]);
  const degenPools = useMemo(() => auditedPools.filter((a) => a.pool.lane === "degen"), [auditedPools]);
  const visiblePools = activeTab === "safe" ? safePools : activeTab === "degen" ? degenPools : [];

  const selectedAudit: ComputedPoolAudit | null = useMemo(() => {
    const exact = auditedPools.find((a) => a.pool.address === selectedAddress);
    if (exact && (activeTab === "paper" || exact.pool.lane === activeTab)) return exact;
    return visiblePools[0] ?? auditedPools[0] ?? null;
  }, [auditedPools, selectedAddress, activeTab, visiblePools]);

  function openPaperPosition(audit: ComputedPoolAudit) {
    const sampleTreasury = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
    const sourceKind: "sandbox" | "wallet" | "treasury" = walletData?.address
      ? walletData.address === sampleTreasury
        ? "treasury"
        : "wallet"
      : "sandbox";
    const sourceAddress = walletData?.address ?? null;
    const pos: TaggedPaperPosition = {
      id: `${audit.pool.address}-${Date.now()}`,
      poolAddress: audit.pool.address,
      poolName: audit.pool.name,
      dex: audit.pool.dex,
      lane: audit.pool.lane,
      depositUsd,
      feePct: audit.effectiveFeePct,
      entryAt: new Date().toISOString(),
      entryBaseUsd: audit.pool.basePriceUsd || 1,
      entryQuoteUsd: audit.pool.quotePriceUsd || 1,
      entryTvlUsd: audit.pool.tvlUsd,
      entrySkewPct: audit.pool.reserveSkew?.skewFromBalancedPct ?? null,
      sourceKind,
      sourceAddress,
    };
    savePaperPositions([pos, ...paperPositions]);
    setPaperNotice(`Opened ${fmtUsd(depositUsd)} Paper LP in ${audit.pool.name}. Track it anytime in My Paper LP Positions.`);
    setTimeout(() => setPaperNotice(null), 4500);
  }

  function removePaperPosition(id: string) {
    savePaperPositions(paperPositions.filter((p) => p.id !== id));
  }

  const poolByAddress = useMemo(
    () => new Map<string, PoolRecord>(payload.pools.map((p) => [p.address, p])),
    [payload.pools]
  );

  const walletPaperCount = useMemo(
    () => paperPositions.filter((pos) => pos.sourceKind === "wallet" || pos.sourceKind === "treasury").length,
    [paperPositions]
  );
  const sandboxPaperCount = paperPositions.length - walletPaperCount;
  const filteredPaperPositions = useMemo(() => {
    if (paperFilter === "wallet") {
      return paperPositions.filter((pos) => pos.sourceKind === "wallet" || pos.sourceKind === "treasury");
    }
    if (paperFilter === "sandbox") {
      return paperPositions.filter((pos) => !pos.sourceKind || pos.sourceKind === "sandbox");
    }
    return paperPositions;
  }, [paperPositions, paperFilter]);

  return (
    <div className="min-h-screen bg-[#070b12] text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#070b12]/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <LowtideLogo className="h-9 w-9 shrink-0" />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold tracking-tight text-white">Lowtide</h1>
                <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-slate-300">
                  Solana LP Auditor
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Two lanes, one honest ruler: net LP return after dilution, IL & hidden pool risk.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] ${
                payload.dataSource === "live"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-300"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  payload.dataSource === "live" ? "bg-emerald-400" : "bg-amber-400"
                }`}
              />
              {payload.dataSource === "live" ? "Live CoinGecko API" : "Verified Snapshot"}
              {payload.solPriceUsd > 0 ? ` · SOL ${fmtUsd(payload.solPriceUsd)}` : ""}
            </span>

            <button
              type="button"
              onClick={() => fetchPools(true)}
              disabled={loadingPools}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 transition hover:border-slate-500 disabled:opacity-50"
            >
              {loadingPools ? "Syncing..." : "Refresh"}
            </button>

            <button
              type="button"
              onClick={() => setShowMethodology((v) => !v)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-cyan-300 transition hover:border-cyan-500/50"
            >
              {showMethodology ? "Hide Formulas" : "Method & Assumptions"}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-6">
        {payload.warning && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            {payload.warning}
          </div>
        )}

        {paperNotice && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
            {paperNotice}
          </div>
        )}

        {/* Capital + Solana RPC Idle Wallet Bar */}
        <section className="grid gap-4 rounded-2xl border border-slate-800 bg-slate-900/50 p-4 lg:grid-cols-12">
          <div className="space-y-2.5 lg:col-span-5">
            <div className="flex items-center justify-between">
              <label htmlFor="deposit-input" className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Your LP Deposit (Live Dilution)
              </label>
              <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 font-mono text-[11px]">
                {([7, 14, 30] as WindowDays[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setWindowDays(d)}
                    className={`rounded-md px-2.5 py-1 transition ${
                      windowDays === d
                        ? "bg-cyan-500/20 text-cyan-200"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {d}D
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-sm text-slate-400">
                  $
                </span>
                <input
                  id="deposit-input"
                  type="number"
                  min={1}
                  step={100}
                  value={depositInput}
                  onChange={(e) => {
                    setDepositInput(e.target.value);
                    const n = Number(e.target.value);
                    if (Number.isFinite(n) && n > 0) setDepositUsd(n);
                  }}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pl-7 pr-3 font-mono text-sm text-white outline-none focus:border-cyan-400"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {[1000, 10000, 100000, 1000000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => applyDeposit(preset)}
                    className={`rounded-lg border px-2 py-2 font-mono text-[11px] transition ${
                      depositUsd === preset
                        ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-200"
                        : "border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                    }`}
                  >
                    {fmtUsd(preset, true)}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-[11px] text-slate-400">
              Every pool&apos;s fee share updates live as <span className="font-mono text-slate-300">Deposit / (TVL + Deposit)</span>. Try $1M to watch thin pools dilute.
            </p>
          </div>

          <div className="space-y-2.5 border-t border-slate-800 pt-3 lg:col-span-7 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Solana Wallet / Treasury Idle Capital (Read-Only RPC)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={connectSolanaWallet}
                  className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/20"
                >
                  Connect Wallet
                </button>
                <button
                  type="button"
                  onClick={() => scanWallet(SAMPLE_TREASURY_WALLET)}
                  disabled={walletLoading}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-slate-500"
                >
                  Load Sample Treasury
                </button>
              </div>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                placeholder="Paste any Solana mainnet address to read idle SOL / USDC / USDT / USDY..."
                value={walletInput}
                onChange={(e) => setWalletInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") scanWallet(walletInput);
                }}
                className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-400"
              />
              <button
                type="button"
                onClick={() => scanWallet(walletInput)}
                disabled={walletLoading || !walletInput.trim()}
                className="rounded-xl bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-white disabled:opacity-40"
              >
                {walletLoading ? "Scanning..." : "Scan RPC"}
              </button>
            </div>

            {walletError && <p className="text-xs text-rose-400">{walletError}</p>}

            {walletData && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-slate-400">{shortAddress(walletData.address)}</span>
                  <span className="font-mono font-semibold text-emerald-300">
                    Idle: {fmtUsd(walletData.totalIdleUsd, true)}
                  </span>
                  {walletData.balances.slice(0, 4).map((b) => (
                    <span key={b.symbol} className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      {b.symbol}: {fmtUsd(b.valueUsd, true)}
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  {walletData.totalIdleUsd > 1_000_000 ? (
                    <>
                      <button
                        type="button"
                        onClick={() => applyDeposit(walletData.totalIdleUsd * 0.001)}
                        className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] text-cyan-200 hover:bg-cyan-500/20"
                      >
                        Use 0.1% ({fmtUsd(walletData.totalIdleUsd * 0.001, true)})
                      </button>
                      <button
                        type="button"
                        onClick={() => applyDeposit(walletData.totalIdleUsd * 0.01)}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-200 hover:border-slate-500"
                      >
                        Use 1% ({fmtUsd(walletData.totalIdleUsd * 0.01, true)})
                      </button>
                      <button
                        type="button"
                        onClick={() => applyDeposit(walletData.totalIdleUsd)}
                        className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 font-mono text-[10px] text-rose-200 hover:bg-rose-500/20"
                      >
                        100% Whale Stress
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => applyDeposit(walletData.totalIdleUsd)}
                      className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] text-cyan-200 hover:bg-cyan-500/20"
                    >
                      Apply Idle Balance
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>

        {showMethodology && (
          <section className="grid gap-4 rounded-2xl border border-cyan-500/30 bg-slate-900/70 p-4 text-xs text-slate-300 md:grid-cols-3">
            <div>
              <h3 className="mb-1.5 font-semibold text-white">1. Formulas (Verified in Vitest)</h3>
              <ul className="space-y-1 font-mono text-[11px] text-slate-300">
                <li>• User Share = Deposit / (TVL + Deposit)</li>
                <li>• Diluted Fees = (PeriodVol × FeeRate) × UserShare</li>
                <li>• IL(r) = 2√r / (1 + r) − 1 (full-range constant product)</li>
                <li>• Volatile quotes (e.g. SOL) use CoinGecko currency=token ratio</li>
              </ul>
            </div>
            <div>
              <h3 className="mb-1.5 font-semibold text-white">2. Explicit Model Limitations</h3>
              <ul className="space-y-1 text-[11px] text-slate-400">
                <li>• Historical fee backtest uses current pool TVL (CoinGecko OHLCV does not expose historical TVL).</li>
                <li>• CLMM/DLMM pools (Orca, Raydium CLMM, Meteora) show pro-rata pool average fees & full-range floor IL; tight tick ranges amplify both fees and IL.</li>
                <li>• Entry/exit swap slippage and external incentive emissions are excluded.</li>
              </ul>
            </div>
            <div>
              <h3 className="mb-1.5 font-semibold text-white">3. Selection & Data Attribution</h3>
              <p className="text-[11px] text-slate-400">
                Safe Lane tracks pinned Solana stablecoin, Ondo RWA, and tokenized NYSE stock benchmarks. Degen Lane auto-discovers high-turnover Solana pools via CoinGecko Megafilter (TVL $25K–$250M ceiling to strip fake-TVL anomalies, Age ≥ 72h). All metrics are backward-looking estimates — not financial advice.
              </p>
            </div>
          </section>
        )}

        {/* Lane Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveTab("safe");
                if (safePools[0]) setSelectedAddress(safePools[0].pool.address);
              }}
              className={`rounded-xl border px-4 py-2 text-sm font-medium transition ${
                activeTab === "safe"
                  ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-200"
                  : "border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200"
              }`}
            >
              Safe Lane · Stables, LST, BTC & Stocks ({safePools.length})
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab("degen");
                if (degenPools[0]) setSelectedAddress(degenPools[0].pool.address);
              }}
              className={`rounded-xl border px-4 py-2 text-sm font-medium transition ${
                activeTab === "degen"
                  ? "border-rose-400/50 bg-rose-500/15 text-rose-200"
                  : "border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200"
              }`}
            >
              Degen Lane · High-APR Reality Check ({degenPools.length})
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("paper")}
              className={`rounded-xl border px-4 py-2 text-sm font-medium transition ${
                activeTab === "paper"
                  ? "border-cyan-400/50 bg-cyan-500/15 text-cyan-200"
                  : "border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200"
              }`}
            >
              My Paper LP Positions ({paperPositions.length})
            </button>
          </div>

          <span className="font-mono text-[11px] text-slate-500">
            Showing {windowDays}D historical backtest · {fmtUsd(depositUsd)} deposit
          </span>
        </div>

        {/* Main Content Area */}
        {activeTab === "paper" ? (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-slate-900/50 px-3.5 py-2.5 text-xs">
              <p className="text-slate-400">
                Local browser simulation (no wallet signature or onchain deposit). Positions are tagged by capital source:{" "}
                <span className="font-mono text-slate-200">SANDBOX</span> vs. scanned{" "}
                <span className="font-mono text-emerald-300">WALLET</span> /{" "}
                <span className="font-mono text-amber-300">TREASURY</span>.
              </p>
              {paperPositions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPaperFilter("all")}
                    className={`rounded-lg border px-2.5 py-1 transition ${
                      paperFilter === "all"
                        ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-200"
                        : "border-slate-700/80 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    All ({paperPositions.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaperFilter("wallet")}
                    className={`rounded-lg border px-2.5 py-1 transition ${
                      paperFilter === "wallet"
                        ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-200"
                        : "border-slate-700/80 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Wallet / Treasury ({walletPaperCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaperFilter("sandbox")}
                    className={`rounded-lg border px-2.5 py-1 transition ${
                      paperFilter === "sandbox"
                        ? "border-slate-400/60 bg-slate-700/40 text-slate-100"
                        : "border-slate-700/80 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Sandbox ({sandboxPaperCount})
                  </button>
                </div>
              )}
            </div>
            {paperPositions.length === 0 ? (
              <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-10 text-center">
                <p className="text-sm font-medium text-slate-200">No live Paper LP positions saved yet.</p>
                <p className="mt-1 text-xs text-slate-400">
                  Select any pool in Safe Lane or Degen Lane and click &ldquo;Open Paper LP&rdquo; to track real LP vs. 50/50 HODL performance across visits.
                </p>
              </div>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {filteredPaperPositions.length === 0 && (
                  <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-400 md:col-span-2">
                    No Paper LP positions match this filter yet.
                  </div>
                )}
                {filteredPaperPositions.map((pos) => {
                  const live = poolByAddress.get(pos.poolAddress);
                  const elapsedHours = Math.max(0.1, (Date.now() - new Date(pos.entryAt).getTime()) / 3_600_000);
                  const elapsedDays = elapsedHours / 24;
                  const liveTvl = live?.tvlUsd ?? pos.entryTvlUsd;
                  const estVol = (live?.vol24hUsd ?? 0) * elapsedDays;
                  const estFees =
                    liveTvl + pos.depositUsd > 0
                      ? estVol * (pos.feePct / 100) * (pos.depositUsd / (liveTvl + pos.depositUsd))
                      : 0;
                  const sim = simulateLpVsHodl({
                    depositUsd: pos.depositUsd,
                    baseStartUsd: pos.entryBaseUsd,
                    baseEndUsd: live?.basePriceUsd ?? pos.entryBaseUsd,
                    quoteStartUsd: pos.entryQuoteUsd,
                    quoteEndUsd: live?.quotePriceUsd ?? pos.entryQuoteUsd,
                    feesEarnedUsd: estFees,
                  });
                  const currentSkew = live?.reserveSkew?.skewFromBalancedPct ?? null;

                  return (
                    <div key={pos.id} className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="font-semibold text-white">{pos.poolName}</h3>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                              {pos.dex}
                            </span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-cyan-300">
                              {pos.lane}
                            </span>
                            {pos.sourceKind === "treasury" ? (
                              <span className="rounded border border-amber-400/30 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                                SAMPLE TREASURY
                              </span>
                            ) : pos.sourceKind === "wallet" && pos.sourceAddress ? (
                              <span className="rounded border border-emerald-400/30 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                                WALLET · {pos.sourceAddress.slice(0, 4)}...{pos.sourceAddress.slice(-4)}
                              </span>
                            ) : (
                              <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                                SANDBOX
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                            Opened {fmtUtcIso(pos.entryAt)} · Deposit {fmtUsd(pos.depositUsd)} · Fee {pos.feePct}%
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => removePaperPosition(pos.id)}
                          className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-400 hover:border-rose-500/50 hover:text-rose-300"
                        >
                          Close
                        </button>
                      </div>

                      <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3 font-mono text-xs">
                        <div>
                          <div className="text-[10px] text-slate-500">Est. Fees Accrued</div>
                          <div className="text-emerald-300">{fmtSignedUsd(sim.feesEarnedUsd)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500">Impermanent Loss</div>
                          <div className="text-rose-300">{fmtSignedUsd(sim.impermanentLossUsd)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500">Net vs 50/50 HODL</div>
                          <div className={sim.netVsHodlUsd >= 0 ? "text-emerald-300" : "text-rose-300"}>
                            {fmtSignedUsd(sim.netVsHodlUsd)}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                        <span>
                          LP Value: <strong className="font-mono text-white">{fmtUsd(sim.lpTotalValueUsd)}</strong> vs HODL{" "}
                          <strong className="font-mono text-slate-200">{fmtUsd(sim.hodlValueUsd)}</strong>
                        </span>
                        {currentSkew !== null && (
                          <span className="font-mono">
                            Reserve skew now: {currentSkew.toFixed(1)}%
                            {pos.entrySkewPct !== null ? ` (entry: ${pos.entrySkewPct.toFixed(1)}%)` : ""}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          <section className="grid gap-5 lg:grid-cols-12">
            {/* Left Column: Pool List */}
            <div className="space-y-3 lg:col-span-5">
              {activeTab === "degen" && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  <strong>Risk-First Ordering:</strong> Headline APR assumes zero IL, constant volume, and zero deposit dilution. Risk verdict is shown first on every Degen pool.
                </div>
              )}

              {visiblePools.map((audit) => {
                const { pool, fees, sim, risk } = audit;
                const isSelected = selectedAudit?.pool.address === pool.address;
                const netPositive = sim.netVsHodlUsd >= 0;

                return (
                  <button
                    key={pool.address}
                    type="button"
                    onClick={() => setSelectedAddress(pool.address)}
                    className={`w-full rounded-2xl border p-4 text-left transition ${
                      isSelected
                        ? "border-cyan-400/70 bg-slate-900 shadow-lg shadow-cyan-950/30"
                        : "border-slate-800 bg-slate-900/50 hover:border-slate-700 hover:bg-slate-900/80"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-white">{pool.name}</span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                            {pool.dex}
                          </span>
                          {pool.category && (
                            <span className="rounded bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] uppercase text-cyan-300">
                              {pool.category}
                            </span>
                          )}
                          {pool.pinned && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                              PINNED
                            </span>
                          )}
                        </div>
                        <div className="mt-1 font-mono text-[11px] text-slate-400">
                          TVL {fmtUsd(pool.tvlUsd, true)} · 24h Vol {fmtUsd(pool.vol24hUsd, true)}
                        </div>
                      </div>

                      <RiskBadgeTooltip risk={risk} pool={pool} compact align="right" />
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl border border-slate-800/80 bg-slate-950/60 p-2.5 font-mono">
                      <div>
                        <div className="text-[10px] text-slate-500">
                          Net vs HODL ({audit.actualDays}D)
                        </div>
                        <div className={`text-xs font-semibold ${netPositive ? "text-emerald-300" : "text-rose-300"}`}>
                          {fmtSignedUsd(sim.netVsHodlUsd)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">Diluted Fee APR</div>
                        <div className="text-xs text-slate-200">{fmtPct(fees.dilutedAprPct)}</div>
                        {fees.dilutionDragPct >= 1 && (
                          <div className="text-[9px] text-amber-300">
                            −{fees.dilutionDragPct.toFixed(1)}% drag
                          </div>
                        )}
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">Realized IL</div>
                        <div className="text-xs text-rose-300">{fmtPct(sim.impermanentLossPct)}</div>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1 text-[11px]">
                      {pool.lane === "safe" && pool.weekendGap && (
                        <span
                          className={
                            pool.weekendGap.verdict === "fees_covered_gap"
                              ? "text-emerald-300"
                              : "text-rose-300"
                          }
                        >
                          NYSE Gap Audit:{" "}
                          {pool.weekendGap.verdict === "fees_covered_gap"
                            ? `Weekend fees covered gap (${pool.weekendGap.avgWeekendNetBps >= 0 ? "+" : ""}${pool.weekendGap.avgWeekendNetBps.toFixed(1)} bps)`
                            : `Gap exceeded fees (${pool.weekendGap.avgWeekendNetBps.toFixed(1)} bps)`}
                        </span>
                      )}
                      {pool.lane === "safe" && pool.category === "stable" && pool.reserveSkew && (
                        <span className="text-slate-300">
                          Reserve Split: {pool.baseSymbol} {pool.reserveSkew.baseSharePct.toFixed(0)}% / {pool.quoteSymbol}{" "}
                          {pool.reserveSkew.quoteSharePct.toFixed(0)}%
                        </span>
                      )}
                      {pool.lane === "safe" && pool.category === "rwa" && (
                        <span className="text-amber-300">
                          Low swap turnover — fees barely offset idle RWA yield
                        </span>
                      )}
                      {pool.lane === "safe" && pool.category === "lst" && (
                        <span className="text-cyan-300/90">
                          Correlated LST pair — staking yield drives gradual rate drift
                        </span>
                      )}
                      {pool.lane === "safe" && pool.category === "btc" && pool.reserveSkew && (
                        <span className="text-slate-300">
                          Reserve Split: {pool.baseSymbol} {pool.reserveSkew.baseSharePct.toFixed(0)}% / {pool.quoteSymbol}{" "}
                          {pool.reserveSkew.quoteSharePct.toFixed(0)}%
                        </span>
                      )}
                      {pool.lane === "degen" && (
                        <>
                          <span className="text-slate-400">
                            Vol decay: <strong className="font-mono text-amber-300">−{pool.volumeDecay.decayFromPeakPct.toFixed(0)}%</strong>
                            {pool.volumeDecay.halfLifeDays
                              ? ` (half-life ${pool.volumeDecay.halfLifeDays.toFixed(1)}d)`
                              : ""}
                          </span>
                          {pool.liquidityEvents.supported && (
                            <span className="font-mono text-[10px] text-cyan-300">
                              {pool.liquidityEvents.eventCount} liq events
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Right Column: Full Audit Inspector */}
            <div className="lg:col-span-7">
              {selectedAudit ? (
                <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-xl font-semibold text-white">{selectedAudit.pool.name}</h2>
                        <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono text-xs uppercase text-slate-300">
                          {selectedAudit.pool.dex}
                        </span>
                        <RiskBadgeTooltip risk={selectedAudit.risk} pool={selectedAudit.pool} align="left" />
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-slate-400">
                        Pool {shortAddress(selectedAudit.pool.address)} · {selectedAudit.pool.selectionReason}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => openPaperPosition(selectedAudit)}
                      className="rounded-xl bg-cyan-400 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-300"
                    >
                      + Open Paper LP ({fmtUsd(depositUsd, true)})
                    </button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                      <div className="text-[11px] text-slate-400">Diluted Fees ({selectedAudit.actualDays}D)</div>
                      <div className="mt-1 font-mono text-base font-semibold text-emerald-300">
                        <span className="block truncate" title={fmtSignedUsd(selectedAudit.sim.feesEarnedUsd)}>{fmtKpiUsd(selectedAudit.sim.feesEarnedUsd, true)}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                        Headline {fmtPct(selectedAudit.fees.undilutedAprPct)} → Diluted {fmtPct(selectedAudit.fees.dilutedAprPct)} APR · current TVL
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                      <div className="text-[11px] text-slate-400">Impermanent Loss</div>
                      <div className="mt-1 font-mono text-base font-semibold text-rose-300">
                        <span className="block truncate" title={fmtSignedUsd(selectedAudit.sim.impermanentLossUsd)}>
                          {fmtKpiUsd(selectedAudit.sim.impermanentLossUsd, true)}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                        {fmtPct(selectedAudit.sim.impermanentLossPct)} vs HODL · {selectedAudit.pool.isConcentrated ? "full-range floor (CLMM)" : "exact full-range AMM"}
                      </div>
                    </div>

                    <div className="min-w-0 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                      <div className="text-[11px] text-slate-400">LP Final vs HODL</div>
                      <div
                        className="mt-1 truncate font-mono text-base font-semibold text-white"
                        title={fmtUsd(selectedAudit.sim.lpTotalValueUsd)}
                      >
                        {fmtKpiUsd(selectedAudit.sim.lpTotalValueUsd)}
                      </div>
                      <div
                        className="mt-0.5 truncate font-mono text-[10px] text-slate-400"
                        title={fmtUsd(selectedAudit.sim.hodlValueUsd)}
                      >
                        HODL: {fmtKpiUsd(selectedAudit.sim.hodlValueUsd)} ({fmtPct(selectedAudit.sim.hodlReturnPct, true)})
                      </div>
                    </div>

                    <div
                      className={`min-w-0 rounded-xl border p-3 ${
                        selectedAudit.sim.netVsHodlUsd >= 0
                          ? "border-emerald-500/40 bg-emerald-500/10"
                          : "border-rose-500/40 bg-rose-500/10"
                      }`}
                    >
                      <div className="text-[11px] text-slate-300">Net LP Edge vs HODL</div>
                      <div
                        className={`mt-1 truncate font-mono text-base font-bold ${
                          selectedAudit.sim.netVsHodlUsd >= 0 ? "text-emerald-300" : "text-rose-300"
                        }`}
                        title={fmtSignedUsd(selectedAudit.sim.netVsHodlUsd)}
                      >
                        {fmtKpiUsd(selectedAudit.sim.netVsHodlUsd, true)}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-300">
                        {fmtPct(selectedAudit.sim.netVsHodlPct, true)} relative edge
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/50 px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-slate-400">Pool Fee Tier:</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        max="5"
                        value={selectedAudit.effectiveFeePct}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v >= 0) {
                            setFeeOverrides((prev) => ({ ...prev, [selectedAudit.pool.address]: v }));
                          }
                        }}
                        className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-white outline-none focus:border-cyan-400"
                      />
                      <span className="font-mono text-slate-400">%</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {feeOverrides[selectedAudit.pool.address] !== undefined
                          ? "custom override"
                          : selectedAudit.pool.feeSource === "api"
                            ? "CoinGecko API"
                            : "editable DEX default"}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-400">
                      Pool share after deposit:{" "}
                      <strong className="text-slate-200">{(selectedAudit.fees.userShareOfPool * 100).toFixed(3)}%</strong>
                      {" · "}
                      {selectedAudit.pool.isConcentrated ? "CLMM/DLMM pro-rata avg" : "Constant-product full range"}
                    </span>
                  </div>

                  <EquityChart series={selectedAudit.series} />

                  <div className="grid gap-3 md:grid-cols-2">
                    {selectedAudit.pool.reserveSkew && (
                      <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-200">
                            {selectedAudit.pool.category === "stable" ? "Live Reserve Split (Early Depeg Signal)" : "Live Reserve Split (Pool Composition)"}
                          </span>
                          <span
                            className={`font-mono text-[10px] uppercase ${
                              selectedAudit.pool.reserveSkew.status === "critical"
                                ? "text-rose-400"
                                : selectedAudit.pool.reserveSkew.status === "elevated"
                                  ? "text-amber-300"
                                  : "text-emerald-300"
                            }`}
                          >
                            {selectedAudit.pool.reserveSkew.status}
                          </span>
                        </div>
                        <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-800">
                          <div
                            className="bg-cyan-400"
                            style={{ width: `${selectedAudit.pool.reserveSkew.baseSharePct}%` }}
                          />
                          <div
                            className="bg-indigo-400"
                            style={{ width: `${selectedAudit.pool.reserveSkew.quoteSharePct}%` }}
                          />
                        </div>
                        <div className="flex justify-between font-mono text-[11px] text-slate-400">
                          <span>
                            {selectedAudit.pool.baseSymbol}: {selectedAudit.pool.reserveSkew.baseSharePct.toFixed(1)}% (
                            {fmtUsd(selectedAudit.pool.baseLiquidityUsd ?? 0, true)})
                          </span>
                          <span>
                            {selectedAudit.pool.quoteSymbol}: {selectedAudit.pool.reserveSkew.quoteSharePct.toFixed(1)}% (
                            {fmtUsd(selectedAudit.pool.quoteLiquidityUsd ?? 0, true)})
                          </span>
                        </div>
                        {selectedAudit.pool.maxDepeg30dPct !== null && (
                          <div className="font-mono text-[11px] text-slate-400">
                            30D max price deviation from $1.00:{" "}
                            <strong className="text-slate-200">{selectedAudit.pool.maxDepeg30dPct.toFixed(3)}%</strong>
                          </div>
                        )}
                      </div>
                    )}

                    {selectedAudit.pool.weekendGap && (
                      <div className="space-y-2 rounded-xl border border-cyan-500/30 bg-cyan-950/20 p-3.5 md:col-span-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-cyan-200">
                            NYSE Hours vs. Weekend Gap Audit (Hourly OHLCV)
                          </span>
                          <span className="font-mono text-[11px] text-slate-300">
                            Avg Net Weekend:{" "}
                            <strong
                              className={
                                selectedAudit.pool.weekendGap.avgWeekendNetBps >= 0
                                  ? "text-emerald-300"
                                  : "text-rose-300"
                              }
                            >
                              {selectedAudit.pool.weekendGap.avgWeekendNetBps >= 0 ? "+" : ""}
                              {selectedAudit.pool.weekendGap.avgWeekendNetBps.toFixed(2)} bps
                            </strong>
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                          <div className="rounded-lg bg-slate-950/70 p-2">
                            <div className="text-slate-500">NYSE Open Avg Hourly Vol</div>
                            <div className="text-slate-200">
                              {fmtUsd(selectedAudit.pool.weekendGap.marketHoursAvgHourlyVolUsd, true)}/hr
                            </div>
                          </div>
                          <div className="rounded-lg bg-slate-950/70 p-2">
                            <div className="text-slate-500">Off-Hours / Weekend Avg Vol</div>
                            <div className="text-slate-200">
                              {fmtUsd(selectedAudit.pool.weekendGap.offHoursAvgHourlyVolUsd, true)}/hr
                            </div>
                          </div>
                        </div>
                        {selectedAudit.pool.weekendGap.events.length > 0 && (
                          <div className="space-y-1 font-mono text-[11px]">
                            {selectedAudit.pool.weekendGap.events.map((ev, i) => (
                              <div
                                key={i}
                                className="flex flex-wrap items-center justify-between gap-2 rounded bg-slate-950/60 px-2.5 py-1.5 text-slate-300"
                              >
                                <span>
                                  Mon {new Date(ev.mondayOpenTs * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })} gap:{" "}
                                  <strong>{fmtPct(ev.gapMovePct, true)}</strong>
                                </span>
                                <span>
                                  Wknd Fees <span className="text-emerald-300">+{ev.weekendFeeYieldBps.toFixed(2)} bps</span> · Gap IL{" "}
                                  <span className="text-rose-300">{ev.gapIlBps.toFixed(2)} bps</span> · Net{" "}
                                  <strong className={ev.netWeekendBps >= 0 ? "text-emerald-300" : "text-rose-300"}>
                                    {ev.netWeekendBps >= 0 ? "+" : ""}
                                    {ev.netWeekendBps.toFixed(2)} bps
                                  </strong>
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-200">Volume Decay (30D Peak → Now)</span>
                        <span className="font-mono text-[11px] text-amber-300">
                          −{selectedAudit.pool.volumeDecay.decayFromPeakPct.toFixed(0)}%
                        </span>
                      </div>
                      <div className="space-y-1 font-mono text-[11px] text-slate-400">
                        <div>
                          Peak daily vol: <strong className="text-slate-200">{fmtUsd(selectedAudit.pool.volumeDecay.peakDailyVolumeUsd, true)}</strong>
                        </div>
                        <div>
                          Recent 2D avg: <strong className="text-slate-200">{fmtUsd(selectedAudit.pool.volumeDecay.recentAvgDailyVolumeUsd, true)}</strong>
                          {selectedAudit.pool.volumeDecay.halfLifeDays
                            ? ` · Half-life: ${selectedAudit.pool.volumeDecay.halfLifeDays.toFixed(1)}d`
                            : " · Volume holding/rising"}
                        </div>
                        {selectedAudit.pool.buyVol24hUsd !== null && selectedAudit.pool.sellVol24hUsd !== null && (
                          <div>
                            24h Flow: <span className="text-emerald-300">Buy {fmtUsd(selectedAudit.pool.buyVol24hUsd, true)}</span> /{" "}
                            <span className="text-rose-300">Sell {fmtUsd(selectedAudit.pool.sellVol24hUsd, true)}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {selectedAudit.pool.liquidityEvents.supported && (
                      <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 md:col-span-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-cyan-200">
                            Onchain Liquidity Add/Remove Events (CoinGecko Analyst)
                          </span>
                          <span className="font-mono text-[11px] text-slate-400">
                            {selectedAudit.pool.liquidityEvents.eventCount} recent events
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 font-mono text-xs">
                          <div>
                            <div className="text-[10px] text-slate-500">Added</div>
                            <div className="text-emerald-300">+{fmtUsd(selectedAudit.pool.liquidityEvents.addedUsd, true)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-500">Removed</div>
                            <div className="text-rose-300">−{fmtUsd(selectedAudit.pool.liquidityEvents.removedUsd, true)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-500">Net Flow</div>
                            <div
                              className={
                                selectedAudit.pool.liquidityEvents.netFlowUsd >= 0
                                  ? "text-emerald-300"
                                  : "text-rose-300"
                              }
                            >
                              {fmtSignedUsd(selectedAudit.pool.liquidityEvents.netFlowUsd)}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3.5">
                    <div className="mb-2 text-xs font-medium text-slate-200">Audit Flags & Assumptions</div>
                    {selectedAudit.risk.flags.length === 0 ? (
                      <p className="text-xs text-emerald-300">No elevated structural risk flags triggered under current thresholds.</p>
                    ) : (
                      <ul className="space-y-1.5 text-xs text-slate-300">
                        {selectedAudit.risk.flags.map((flag, idx) => (
                          <li key={idx} className="flex items-start gap-2">
                            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                            <span>{flag}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-10 text-center text-sm text-slate-400">
                  Select a pool to inspect its full yield and risk breakdown.
                </div>
              )}
            </div>
          </section>
        )}
      </main>

      <footer className="mt-10 border-t border-slate-800/80 bg-[#06090f] py-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 text-xs text-slate-400 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              Onchain pool, OHLCV, reserve composition & liquidity data provided by{" "}
              <a
                href="https://www.coingecko.com/en/api"
                target="_blank"
                rel="noreferrer"
                className="font-medium text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
              >
                CoinGecko API
              </a>
              .
            </span>
            {payload.fetchedAt && (
              <span className="font-mono text-[11px] text-slate-500">
                Snapshot: {fmtUtcIso(payload.fetchedAt)}
              </span>
            )}
          </div>
          <span className="text-[11px] text-slate-500">
            Backward-looking estimates only · Not financial advice · Built for Solana
          </span>
        </div>
      </footer>
    </div>
  );
}