"use client";

import { useState } from "react";
import { fmtSignedUsd, fmtUsd, type EquitySeriesPoint } from "../lib/clientMetrics";

export function EquityChart({ series }: { series: EquitySeriesPoint[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (series.length < 2) {
    return (
      <div className="flex h-44 items-center justify-center rounded-xl border border-slate-800 bg-slate-950/60 text-xs text-slate-400">
        Insufficient daily OHLCV candles to render historical curve.
      </div>
    );
  }

  const width = 560;
  const height = 190;
  const padL = 58;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const allVals = series.flatMap((p) => [p.lpUsd, p.hodlUsd]);
  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const span = Math.max(rawMax - rawMin, rawMax * 0.01, 1);
  const minVal = Math.max(0, rawMin - span * 0.12);
  const maxVal = rawMax + span * 0.12;

  const xAt = (i: number) => padL + (i / (series.length - 1)) * plotW;
  const yAt = (v: number) => padT + (1 - (v - minVal) / (maxVal - minVal)) * plotH;

  const lpPath = series
    .map((p, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(p.lpUsd).toFixed(1)}`)
    .join(" ");
  const hodlPath = series
    .map((p, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(p.hodlUsd).toFixed(1)}`)
    .join(" ");

  const activeIdx = hoverIdx ?? series.length - 1;
  const active = series[activeIdx];
  const lpBeatHodl = series[series.length - 1].lpUsd >= series[series.length - 1].hodlUsd;
  const lpStroke = lpBeatHodl ? "#34d399" : "#fb7185";

  const yTicks = [maxVal, (maxVal + minVal) / 2, minVal];

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-slate-200">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: lpStroke }} />
            LP (Fees + IL): <strong className="font-mono">{fmtUsd(active.lpUsd)}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-400">
            <span className="h-0.5 w-3 border-t-2 border-dashed border-slate-400" />
            50/50 HODL: <strong className="font-mono text-slate-200">{fmtUsd(active.hodlUsd)}</strong>
          </span>
        </div>
        <div className="font-mono text-[11px] text-slate-400">
          {active.label} · Net vs HODL:{" "}
          <span className={active.lpUsd - active.hodlUsd >= 0 ? "text-emerald-400" : "text-rose-400"}>
            {fmtSignedUsd(active.lpUsd - active.hodlUsd)}
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-44 w-full select-none overflow-visible"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {yTicks.map((t, idx) => {
          const y = yAt(t);
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#1e293b" strokeWidth="1" />
              <text
                x={padL - 8}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-500 font-mono text-[10px]"
              >
                {fmtUsd(t, t >= 100_000)}
              </text>
            </g>
          );
        })}

        <path d={hodlPath} fill="none" stroke="#94a3b8" strokeWidth="1.75" strokeDasharray="5 4" />
        <path d={lpPath} fill="none" stroke={lpStroke} strokeWidth="2.25" />

        {/* Crosshair */}
        <line
          x1={xAt(activeIdx)}
          y1={padT}
          x2={xAt(activeIdx)}
          y2={height - padB}
          stroke="#334155"
          strokeDasharray="3 3"
        />
        <circle cx={xAt(activeIdx)} cy={yAt(active.hodlUsd)} r="3.5" fill="#94a3b8" />
        <circle cx={xAt(activeIdx)} cy={yAt(active.lpUsd)} r="4" fill={lpStroke} />

        {/* X axis labels */}
        <text x={padL} y={height - 6} className="fill-slate-500 font-mono text-[10px]">
          {series[0].label}
        </text>
        <text
          x={padL + plotW / 2}
          y={height - 6}
          textAnchor="middle"
          className="fill-slate-500 font-mono text-[10px]"
        >
          {series[Math.floor(series.length / 2)].label}
        </text>
        <text
          x={width - padR}
          y={height - 6}
          textAnchor="end"
          className="fill-slate-500 font-mono text-[10px]"
        >
          {series[series.length - 1].label}
        </text>

        {/* Invisible hover columns */}
        {series.map((_, i) => {
          const colW = plotW / series.length;
          return (
            <rect
              key={i}
              x={xAt(i) - colW / 2}
              y={padT}
              width={colW}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(i)}
            />
          );
        })}
      </svg>
    </div>
  );
}