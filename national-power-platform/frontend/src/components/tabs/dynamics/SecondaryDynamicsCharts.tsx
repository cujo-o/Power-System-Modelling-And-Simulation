'use client';

import React, { useState, useMemo, useRef } from 'react';
import { ChevronDown, ChevronUp, Download, Image as ImageIcon } from 'lucide-react';
import { TooltipBadge } from '@/components/ui/TooltipBadge';
import { DynamicSimResult, MultiMachineResult } from '@/types/grid';

const SVG_WIDTH = 920;
const SVG_HEIGHT = 270;
const PAD_LEFT = 95;
const PAD_RIGHT = 35;
const PAD_TOP = 28;
const PAD_BOTTOM = 42;

const MACHINE_COLORS = [
  '#0284c7', '#059669', '#d97706', '#dc2626', '#7c3aed',
  '#ea580c', '#0d9488', '#db2777', '#2563eb', '#9333ea',
  '#16a34a', '#b45309', '#4f46e5', '#0891b2', '#c026d3',
];

const mapX = (t: number, maxT: number) =>
  PAD_LEFT + (t / Math.max(0.1, maxT)) * (SVG_WIDTH - PAD_LEFT - PAD_RIGHT);

const mapLinearY = (val: number, minVal: number, maxVal: number) => {
  const span = Math.max(1e-6, maxVal - minVal);
  const clamped = Math.max(minVal, Math.min(maxVal, val));
  return PAD_TOP + ((maxVal - clamped) / span) * (SVG_HEIGHT - PAD_TOP - PAD_BOTTOM);
};

function buildSeriesPath(
  time: number[],
  series: number[],
  maxT: number,
  minVal: number,
  maxVal: number
): string {
  return time
    .map(
      (t, i) =>
        `${i === 0 ? 'M' : 'L'} ${mapX(t, maxT)} ${mapLinearY(series[i] ?? 0, minVal, maxVal)}`
    )
    .join(' ');
}

function serializeSvg(svgEl: SVGSVGElement, height = SVG_HEIGHT): string {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(SVG_WIDTH));
  clone.setAttribute('height', String(height));
  return new XMLSerializer().serializeToString(clone);
}

function downloadSvg(svgEl: SVGSVGElement | null, filename: string, height = SVG_HEIGHT) {
  if (!svgEl) return;
  const blob = new Blob([serializeSvg(svgEl, height)], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.svg`;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadPng(svgEl: SVGSVGElement | null, filename: string, height = SVG_HEIGHT) {
  if (!svgEl) return;
  const svgStr = serializeSvg(svgEl, height);
  const canvas = document.createElement('canvas');
  canvas.width = 2200;
  canvas.height = Math.round((height / SVG_WIDTH) * 2200);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const img = new Image();
  const url = URL.createObjectURL(new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' }));
  img.onload = () => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `${filename}.png`;
    a.click();
    URL.revokeObjectURL(url);
  };
  img.src = url;
}

/** Fallback finite-difference derivative df/dt when an older backend omits `rocof_protected`. */
function deriveRocof(time: number[], freq: number[]): number[] {
  if (time.length === 0) return [];
  return time.map((t, i) => {
    if (i === 0) return 0;
    const dt = Math.max(1e-3, t - time[i - 1]);
    return Number((((freq[i] ?? 50) - (freq[i - 1] ?? 50)) / dt).toFixed(3));
  });
}

/** Fallback rotor speed deviation Δf = dδ / (360·dt) when an older backend omits `speeds`. */
function deriveSpeedHz(time: number[], anglesDeg: number[]): number[] {
  if (time.length === 0) return [];
  return time.map((t, i) => {
    if (i === 0) return 0;
    const dt = Math.max(1e-3, t - time[i - 1]);
    return Number((((anglesDeg[i] ?? 0) - (anglesDeg[i - 1] ?? 0)) / (360 * dt)).toFixed(3));
  });
}

interface CollapsibleCardProps {
  title: string;
  tooltip: string;
  dotColor: string;
  summaryBadge: string;
  defaultOpen?: boolean;
  onExportPng?: () => void;
  onExportSvg?: () => void;
  children: React.ReactNode;
}

const CollapsibleChartCard: React.FC<CollapsibleCardProps> = ({
  title,
  tooltip,
  dotColor,
  summaryBadge,
  defaultOpen = false,
  onExportPng,
  onExportSvg,
  children,
}) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((prev) => !prev);
          }
        }}
        className={`w-full px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50/70 transition cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#500b50]/30 ${
          open ? 'rounded-t-2xl' : 'rounded-2xl'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
          <h3 className="text-sm font-bold text-slate-900 tracking-tight flex items-center min-w-0">
            <span className="truncate">{title}</span>
            <TooltipBadge content={tooltip} />
          </h3>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-mono text-[11px] font-bold">
            {summaryBadge}
          </span>

          {open && onExportPng && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onExportPng();
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 transition"
            >
              <ImageIcon className="h-3 w-3 text-cyan-600" />
              <span>PNG</span>
            </button>
          )}
          {open && onExportSvg && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onExportSvg();
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 transition"
            >
              <Download className="h-3 w-3 text-emerald-600" />
              <span>SVG</span>
            </button>
          )}

          <span className="p-1 rounded-lg text-slate-500">
            {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </span>
        </div>
      </div>

      {open && <div className="px-5 pb-5 pt-2 border-t border-slate-100">{children}</div>}
    </div>
  );
};

interface LumpedSecondaryChartsProps {
  dynResult: DynamicSimResult;
  freqMaxT: number;
  freqTicks: number[];
}

export const LumpedSecondaryCharts: React.FC<LumpedSecondaryChartsProps> = ({
  dynResult,
  freqMaxT,
  freqTicks,
}) => {
  const rocofSvgRef = useRef<SVGSVGElement | null>(null);
  const powerSvgRef = useRef<SVGSVGElement | null>(null);
  const [hoverRocofTime, setHoverRocofTime] = useState<number | null>(null);
  const [hoverPowerTime, setHoverPowerTime] = useState<number | null>(null);

  const rocofProt = useMemo(
    () =>
      dynResult.rocof_protected && dynResult.rocof_protected.length === dynResult.time.length
        ? dynResult.rocof_protected
        : deriveRocof(dynResult.time, dynResult.f_protected),
    [dynResult]
  );

  const rocofUnmit = useMemo(
    () =>
      dynResult.rocof_unmitigated && dynResult.rocof_unmitigated.length === dynResult.time.length
        ? dynResult.rocof_unmitigated
        : deriveRocof(dynResult.time, dynResult.f_unmitigated),
    [dynResult]
  );

  const rocofBounds = useMemo(() => {
    const all = [...rocofProt, ...rocofUnmit, -0.6, 0.4];
    const minV = Math.floor(Math.min(...all) * 5) / 5 - 0.1;
    const maxV = Math.ceil(Math.max(...all) * 5) / 5 + 0.1;
    return { min: Math.max(-4.0, minV), max: Math.min(4.0, maxV) };
  }, [rocofProt, rocofUnmit]);

  const rocofYTicks = useMemo(() => {
    const count = 4;
    return Array.from({ length: count + 1 }, (_, i) =>
      Number((rocofBounds.min + ((rocofBounds.max - rocofBounds.min) / count) * i).toFixed(2))
    );
  }, [rocofBounds]);

  const rocofProtPath = useMemo(
    () =>
      dynResult.time
        .map(
          (t, i) =>
            `${i === 0 ? 'M' : 'L'} ${mapX(t, freqMaxT)} ${mapLinearY(
              rocofProt[i] ?? 0,
              rocofBounds.min,
              rocofBounds.max
            )}`
        )
        .join(' '),
    [dynResult.time, rocofProt, freqMaxT, rocofBounds]
  );

  const rocofUnmitPath = useMemo(
    () =>
      dynResult.time
        .map(
          (t, i) =>
            `${i === 0 ? 'M' : 'L'} ${mapX(t, freqMaxT)} ${mapLinearY(
              rocofUnmit[i] ?? 0,
              rocofBounds.min,
              rocofBounds.max
            )}`
        )
        .join(' '),
    [dynResult.time, rocofUnmit, freqMaxT, rocofBounds]
  );

  const rocofHover = useMemo(() => {
    if (hoverRocofTime === null || dynResult.time.length === 0) return null;
    let best = 0;
    let minDiff = Infinity;
    dynResult.time.forEach((t, i) => {
      const d = Math.abs(t - hoverRocofTime);
      if (d < minDiff) {
        minDiff = d;
        best = i;
      }
    });
    const t = dynResult.time[best];
    const prot = rocofProt[best] ?? 0;
    const unmit = rocofUnmit[best] ?? 0;
    return {
      time: t,
      prot,
      unmit,
      x: mapX(t, freqMaxT),
      yProt: mapLinearY(prot, rocofBounds.min, rocofBounds.max),
    };
  }, [hoverRocofTime, dynResult.time, rocofProt, rocofUnmit, freqMaxT, rocofBounds]);

  const pMech = useMemo(() => dynResult.p_mech_mw ?? dynResult.time.map(() => 0), [dynResult]);
  const pShed = useMemo(() => dynResult.p_shed_mw ?? dynResult.time.map(() => 0), [dynResult]);
  const pDist = useMemo(
    () => dynResult.p_dist_mw ?? dynResult.time.map((t) => (t >= 0.5 ? 650 : 0)),
    [dynResult]
  );

  const maxPowerMw = useMemo(() => {
    const peak = Math.max(100, ...pMech, ...pShed, ...pDist);
    return Math.ceil(peak / 100) * 100 + 50;
  }, [pMech, pShed, pDist]);

  const powerYTicks = useMemo(
    () => [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(maxPowerMw * f)),
    [maxPowerMw]
  );

  const pMechPath = useMemo(
    () => buildSeriesPath(dynResult.time, pMech, freqMaxT, 0, maxPowerMw),
    [pMech, dynResult.time, freqMaxT, maxPowerMw]
  );
  const pShedPath = useMemo(
    () => buildSeriesPath(dynResult.time, pShed, freqMaxT, 0, maxPowerMw),
    [pShed, dynResult.time, freqMaxT, maxPowerMw]
  );
  const pDistPath = useMemo(
    () => buildSeriesPath(dynResult.time, pDist, freqMaxT, 0, maxPowerMw),
    [pDist, dynResult.time, freqMaxT, maxPowerMw]
  );

  const powerHover = useMemo(() => {
    if (hoverPowerTime === null || dynResult.time.length === 0) return null;
    let best = 0;
    let minDiff = Infinity;
    dynResult.time.forEach((t, i) => {
      const d = Math.abs(t - hoverPowerTime);
      if (d < minDiff) {
        minDiff = d;
        best = i;
      }
    });
    const t = dynResult.time[best];
    return {
      time: t,
      x: mapX(t, freqMaxT),
      mech: pMech[best] ?? 0,
      shed: pShed[best] ?? 0,
      dist: pDist[best] ?? 0,
    };
  }, [hoverPowerTime, dynResult.time, pMech, pShed, pDist, freqMaxT]);

  const minRocof = Math.min(...rocofProt, dynResult.initial_rocof);
  const peakGov = Math.max(0, ...pMech);

  return (
    <div className="space-y-4">
      {/* Collapsible Graph 1: RoCoF (df/dt) */}
      <CollapsibleChartCard
        title="Rate of Change of Frequency: df/dt (RoCoF)"
        tooltip="Instantaneous frequency derivative in Hz/s. Exceeding -0.50 Hz/s indicates low system inertia and risks tripping RoCoF protection relays."
        dotColor="#500b50"
        summaryBadge={`Peak: ${minRocof.toFixed(2)} Hz/s`}
        onExportPng={() => downloadPng(rocofSvgRef.current, 'RoCoF_Response')}
        onExportSvg={() => downloadSvg(rocofSvgRef.current, 'RoCoF_Response')}
      >
        <div className="relative overflow-x-auto select-none">
          <svg
            ref={rocofSvgRef}
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            className="w-full h-auto min-w-[780px] overflow-visible"
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const mouseX = ((e.clientX - rect.left) / rect.width) * SVG_WIDTH;
              if (mouseX >= PAD_LEFT && mouseX <= SVG_WIDTH - PAD_RIGHT) {
                const t = ((mouseX - PAD_LEFT) / (SVG_WIDTH - PAD_LEFT - PAD_RIGHT)) * freqMaxT;
                setHoverRocofTime(Math.max(0, Math.min(freqMaxT, t)));
              }
            }}
            onMouseLeave={() => setHoverRocofTime(null)}
          >
            <rect x="0" y="0" width={SVG_WIDTH} height={SVG_HEIGHT} fill="#ffffff" />

            {rocofYTicks.map((val) => {
              const y = mapLinearY(val, rocofBounds.min, rocofBounds.max);
              return (
                <g key={val}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={y}
                    stroke="#e2e8f0"
                    strokeWidth="1"
                  />
                  <text
                    x={PAD_LEFT - 10}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize="10"
                    fill="#64748b"
                    fontFamily="monospace"
                  >
                    {val.toFixed(2)} Hz/s
                  </text>
                </g>
              );
            })}

            {/* 0.00 Hz/s equilibrium line */}
            <line
              x1={PAD_LEFT}
              y1={mapLinearY(0, rocofBounds.min, rocofBounds.max)}
              x2={SVG_WIDTH - PAD_RIGHT}
              y2={mapLinearY(0, rocofBounds.min, rocofBounds.max)}
              stroke="#64748b"
              strokeWidth="1.3"
            />

            {/* Grid Code -0.50 Hz/s limit */}
            {rocofBounds.min <= -0.5 && (
              <g>
                <line
                  x1={PAD_LEFT}
                  y1={mapLinearY(-0.5, rocofBounds.min, rocofBounds.max)}
                  x2={SVG_WIDTH - PAD_RIGHT}
                  y2={mapLinearY(-0.5, rocofBounds.min, rocofBounds.max)}
                  stroke="#f43f5e"
                  strokeWidth="1.4"
                  strokeDasharray="5 4"
                />
                <text
                  x={SVG_WIDTH - PAD_RIGHT - 4}
                  y={mapLinearY(-0.5, rocofBounds.min, rocofBounds.max) - 5}
                  textAnchor="end"
                  fontSize="9"
                  fill="#e11d48"
                  fontFamily="monospace"
                  fontWeight="bold"
                >
                  Grid Code Limit (-0.50 Hz/s)
                </text>
              </g>
            )}

            {freqTicks.map((tVal) => {
              const x = mapX(tVal, freqMaxT);
              return (
                <g key={tVal}>
                  <line
                    x1={x}
                    y1={PAD_TOP}
                    x2={x}
                    y2={SVG_HEIGHT - PAD_BOTTOM}
                    stroke="#f1f5f9"
                    strokeWidth="1"
                  />
                  <text
                    x={x}
                    y={SVG_HEIGHT - PAD_BOTTOM + 16}
                    textAnchor="middle"
                    fontSize="10"
                    fill="#64748b"
                    fontFamily="monospace"
                  >
                    {tVal}s
                  </text>
                </g>
              );
            })}

            <path
              d={rocofUnmitPath}
              fill="none"
              stroke="#dc2626"
              strokeWidth="2"
              strokeDasharray="6 4"
              opacity="0.75"
            />
            <path d={rocofProtPath} fill="none" stroke="#500b50" strokeWidth="2.6" />

            {rocofHover && (
              <g pointerEvents="none">
                <line
                  x1={rocofHover.x}
                  y1={PAD_TOP}
                  x2={rocofHover.x}
                  y2={SVG_HEIGHT - PAD_BOTTOM}
                  stroke="#64748b"
                  strokeWidth="1.2"
                  strokeDasharray="3 3"
                />
                <circle
                  cx={rocofHover.x}
                  cy={rocofHover.yProt}
                  r="4.5"
                  fill="#500b50"
                  stroke="#ffffff"
                  strokeWidth="2"
                />
              </g>
            )}
          </svg>

          {rocofHover && (
            <div
              className="absolute z-20 pointer-events-none rounded-xl border border-slate-200 bg-white/95 backdrop-blur-md shadow-lg p-2.5 text-[11px] font-mono space-y-1"
              style={{
                left: `${Math.min(76, Math.max(12, (rocofHover.x / SVG_WIDTH) * 100))}%`,
                top: '10px',
              }}
            >
              <span className="font-bold text-slate-800 block border-b pb-1">
                t = {rocofHover.time.toFixed(2)}s
              </span>
              <div className="flex justify-between gap-4 text-[#500b50] font-bold">
                <span>Protected df/dt:</span>
                <span>{rocofHover.prot.toFixed(3)} Hz/s</span>
              </div>
              <div className="flex justify-between gap-4 text-rose-600">
                <span>Unmitigated:</span>
                <span>{rocofHover.unmit.toFixed(3)} Hz/s</span>
              </div>
            </div>
          )}
        </div>

        <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-5 text-[11px] text-slate-600">
          <span className="flex items-center gap-2">
            <span className="h-1 w-5 bg-[#500b50] rounded-full" />
            <span className="font-medium">Protected RoCoF</span>
          </span>
          <span className="flex items-center gap-2">
            <span className="h-0.5 w-5 border-b-2 border-dashed border-rose-600" />
            <span className="font-medium">Unmitigated RoCoF</span>
          </span>
        </div>
      </CollapsibleChartCard>

      {/* Collapsible Graph 2: Active Power Balance (Governor Pickup & UFLS Shedding) */}
      <CollapsibleChartCard
        title="Active Power Balance: Governor Pickup & UFLS Shedding"
        tooltip="Compares the initiating generation deficit against turbine-governor mechanical pickup (ΔP_m) and automatic UFLS load relief over time."
        dotColor="#0284c7"
        summaryBadge={`Gov Peak: +${peakGov.toFixed(0)} MW • UFLS: ${dynResult.total_shed_mw} MW`}
        onExportPng={() => downloadPng(powerSvgRef.current, 'Power_Balance_Response')}
        onExportSvg={() => downloadSvg(powerSvgRef.current, 'Power_Balance_Response')}
      >
        <div className="relative overflow-x-auto select-none">
          <svg
            ref={powerSvgRef}
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            className="w-full h-auto min-w-[780px] overflow-visible"
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const mouseX = ((e.clientX - rect.left) / rect.width) * SVG_WIDTH;
              if (mouseX >= PAD_LEFT && mouseX <= SVG_WIDTH - PAD_RIGHT) {
                const t = ((mouseX - PAD_LEFT) / (SVG_WIDTH - PAD_LEFT - PAD_RIGHT)) * freqMaxT;
                setHoverPowerTime(Math.max(0, Math.min(freqMaxT, t)));
              }
            }}
            onMouseLeave={() => setHoverPowerTime(null)}
          >
            <rect x="0" y="0" width={SVG_WIDTH} height={SVG_HEIGHT} fill="#ffffff" />

            {powerYTicks.map((mw) => {
              const y = mapLinearY(mw, 0, maxPowerMw);
              return (
                <g key={mw}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={y}
                    stroke="#e2e8f0"
                    strokeWidth="1"
                  />
                  <text
                    x={PAD_LEFT - 10}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize="10"
                    fill="#64748b"
                    fontFamily="monospace"
                  >
                    {mw} MW
                  </text>
                </g>
              );
            })}

            {freqTicks.map((tVal) => {
              const x = mapX(tVal, freqMaxT);
              return (
                <g key={tVal}>
                  <line
                    x1={x}
                    y1={PAD_TOP}
                    x2={x}
                    y2={SVG_HEIGHT - PAD_BOTTOM}
                    stroke="#f1f5f9"
                    strokeWidth="1"
                  />
                  <text
                    x={x}
                    y={SVG_HEIGHT - PAD_BOTTOM + 16}
                    textAnchor="middle"
                    fontSize="10"
                    fill="#64748b"
                    fontFamily="monospace"
                  >
                    {tVal}s
                  </text>
                </g>
              );
            })}

            <path
              d={pDistPath}
              fill="none"
              stroke="#dc2626"
              strokeWidth="2"
              strokeDasharray="6 4"
            />
            <path d={pShedPath} fill="none" stroke="#d97706" strokeWidth="2.4" />
            <path d={pMechPath} fill="none" stroke="#059669" strokeWidth="2.8" />

            {powerHover && (
              <line
                x1={powerHover.x}
                y1={PAD_TOP}
                x2={powerHover.x}
                y2={SVG_HEIGHT - PAD_BOTTOM}
                stroke="#64748b"
                strokeWidth="1.2"
                strokeDasharray="3 3"
                pointerEvents="none"
              />
            )}
          </svg>

          {powerHover && (
            <div
              className="absolute z-20 pointer-events-none rounded-xl border border-slate-200 bg-white/95 backdrop-blur-md shadow-lg p-2.5 text-[11px] font-mono space-y-1"
              style={{
                left: `${Math.min(76, Math.max(12, (powerHover.x / SVG_WIDTH) * 100))}%`,
                top: '10px',
              }}
            >
              <span className="font-bold text-slate-800 block border-b pb-1">
                t = {powerHover.time.toFixed(2)}s
              </span>
              <div className="flex justify-between gap-4 text-rose-600">
                <span>Deficit ΔP:</span>
                <span>{powerHover.dist.toFixed(0)} MW</span>
              </div>
              <div className="flex justify-between gap-4 text-emerald-700 font-bold">
                <span>Governor ΔP_m:</span>
                <span>+{powerHover.mech.toFixed(1)} MW</span>
              </div>
              <div className="flex justify-between gap-4 text-amber-700 font-bold">
                <span>UFLS Shed:</span>
                <span>+{powerHover.shed.toFixed(1)} MW</span>
              </div>
            </div>
          )}
        </div>

        <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-5 text-[11px] text-slate-600">
          <span className="flex items-center gap-2">
            <span className="h-1 w-5 bg-emerald-600 rounded-full" />
            <span className="font-medium">Turbine-Governor Pickup (ΔP_m)</span>
          </span>
          <span className="flex items-center gap-2">
            <span className="h-1 w-5 bg-amber-500 rounded-full" />
            <span className="font-medium">Cumulative UFLS Load Shed</span>
          </span>
          <span className="flex items-center gap-2">
            <span className="h-0.5 w-5 border-b-2 border-dashed border-rose-600" />
            <span className="font-medium">Generation Deficit Step</span>
          </span>
        </div>
      </CollapsibleChartCard>
    </div>
  );
};

interface MultiMachineSecondaryChartsProps {
  mmResult: MultiMachineResult;
  mmMaxT: number;
  mmTicks: number[];
  breakerDuration: number;
  hoveredGenId: number | string | null;
}

export const MultiMachineSecondaryCharts: React.FC<MultiMachineSecondaryChartsProps> = ({
  mmResult,
  mmMaxT,
  mmTicks,
  breakerDuration,
  hoveredGenId,
}) => {
  const speedSvgRef = useRef<SVGSVGElement | null>(null);
  const cctSvgRef = useRef<SVGSVGElement | null>(null);
  const [hoverSpeedTime, setHoverSpeedTime] = useState<number | null>(null);

  const speedCurves = useMemo(() => {
    if (!mmResult.time || mmResult.time.length === 0) return [];
    return mmResult.trajectories.map((gen, idx) => {
      const series =
        gen.speeds && gen.speeds.length === mmResult.time.length
          ? gen.speeds
          : deriveSpeedHz(mmResult.time, gen.angles);
      return {
        id: gen.id,
        name: gen.name,
        color: MACHINE_COLORS[idx % MACHINE_COLORS.length],
        series,
      };
    });
  }, [mmResult]);

  const speedLimit = useMemo(() => {
    let maxAbs = 0.5;
    speedCurves.forEach((c) => {
      c.series.forEach((v) => {
        const a = Math.abs(v);
        if (a > maxAbs) maxAbs = a;
      });
    });
    return Math.min(5.0, Math.ceil(maxAbs * 4) / 4 + 0.15);
  }, [speedCurves]);

  const speedYTicks = useMemo(
    () => [-1, -0.5, 0, 0.5, 1].map((f) => Number((speedLimit * f).toFixed(2))),
    [speedLimit]
  );

  const speedPaths = useMemo(
    () =>
      speedCurves.map((c) => ({
        ...c,
        d: mmResult.time
          .map(
            (t, i) =>
              `${i === 0 ? 'M' : 'L'} ${mapX(t, mmMaxT)} ${mapLinearY(
                c.series[i] ?? 0,
                -speedLimit,
                speedLimit
              )}`
          )
          .join(' '),
      })),
    [speedCurves, mmResult.time, mmMaxT, speedLimit]
  );

  const speedHover = useMemo(() => {
    if (hoverSpeedTime === null || mmResult.time.length === 0) return null;
    let best = 0;
    let minDiff = Infinity;
    mmResult.time.forEach((t, i) => {
      const d = Math.abs(t - hoverSpeedTime);
      if (d < minDiff) {
        minDiff = d;
        best = i;
      }
    });
    const t = mmResult.time[best];
    return {
      time: t,
      x: mapX(t, mmMaxT),
      values: speedCurves.slice(0, 6).map((c) => ({
        id: c.id,
        name: c.name,
        color: c.color,
        df: c.series[best] ?? 0,
      })),
    };
  }, [hoverSpeedTime, mmResult.time, mmMaxT, speedCurves]);

  // Sorted plant CCT bars (shortest / most vulnerable stations first)
  const sortedMachines = useMemo(
    () => [...mmResult.machines].sort((a, b) => a.cct_ms - b.cct_ms).slice(0, 14),
    [mmResult.machines]
  );

  const barRowHeight = 24;
  const cctSvgHeight = Math.max(170, 56 + sortedMachines.length * barRowHeight);
  const cctPadLeft = 175;
  const cctPadRight = 55;
  const cctMaxMs = 400;
  const mapCctX = (ms: number) =>
    cctPadLeft + (Math.min(cctMaxMs, Math.max(0, ms)) / cctMaxMs) * (SVG_WIDTH - cctPadLeft - cctPadRight);

  return (
    <div className="space-y-4">
      {/* Collapsible Graph 1: Generator Rotor Speed Deviations (Δf_i) */}
      <CollapsibleChartCard
        title="Generator Rotor Speed Deviations: Δfᵢ(t)"
        tooltip="Instantaneous frequency deviation (ω/2π) of each synchronous generator relative to 50 Hz during and after the 3-phase fault."
        dotColor="#0284c7"
        summaryBadge={`Peak Swing: ±${(speedLimit - 0.15).toFixed(2)} Hz`}
        onExportPng={() => downloadPng(speedSvgRef.current, 'MultiMachine_Speed_Deviations')}
        onExportSvg={() => downloadSvg(speedSvgRef.current, 'MultiMachine_Speed_Deviations')}
      >
        <div className="relative overflow-x-auto select-none">
          <svg
            ref={speedSvgRef}
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            className="w-full h-auto min-w-[780px] overflow-visible"
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const mouseX = ((e.clientX - rect.left) / rect.width) * SVG_WIDTH;
              if (mouseX >= PAD_LEFT && mouseX <= SVG_WIDTH - PAD_RIGHT) {
                const t = ((mouseX - PAD_LEFT) / (SVG_WIDTH - PAD_LEFT - PAD_RIGHT)) * mmMaxT;
                setHoverSpeedTime(Math.max(0, Math.min(mmMaxT, t)));
              }
            }}
            onMouseLeave={() => setHoverSpeedTime(null)}
          >
            <rect x="0" y="0" width={SVG_WIDTH} height={SVG_HEIGHT} fill="#ffffff" />

            {speedYTicks.map((val) => {
              const y = mapLinearY(val, -speedLimit, speedLimit);
              const isZero = Math.abs(val) < 1e-4;
              return (
                <g key={val}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={y}
                    stroke={isZero ? '#64748b' : '#e2e8f0'}
                    strokeWidth={isZero ? 1.4 : 1}
                  />
                  <text
                    x={PAD_LEFT - 10}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize="10"
                    fill={isZero ? '#334155' : '#64748b'}
                    fontFamily="monospace"
                    fontWeight={isZero ? 'bold' : 'normal'}
                  >
                    {val > 0 ? `+${val.toFixed(2)}` : val.toFixed(2)} Hz
                  </text>
                </g>
              );
            })}

            {mmTicks.map((tVal) => {
              const x = mapX(tVal, mmMaxT);
              return (
                <g key={tVal}>
                  <line
                    x1={x}
                    y1={PAD_TOP}
                    x2={x}
                    y2={SVG_HEIGHT - PAD_BOTTOM}
                    stroke="#f1f5f9"
                    strokeWidth="1"
                  />
                  <text
                    x={x}
                    y={SVG_HEIGHT - PAD_BOTTOM + 16}
                    textAnchor="middle"
                    fontSize="10"
                    fill="#64748b"
                    fontFamily="monospace"
                  >
                    {tVal.toFixed(1)}s
                  </text>
                </g>
              );
            })}

            {mmResult.fault_start_s !== undefined && mmResult.fault_clear_s !== undefined && (
              <rect
                x={mapX(mmResult.fault_start_s, mmMaxT)}
                y={PAD_TOP}
                width={Math.max(
                  6,
                  mapX(mmResult.fault_clear_s, mmMaxT) - mapX(mmResult.fault_start_s, mmMaxT)
                )}
                height={SVG_HEIGHT - PAD_TOP - PAD_BOTTOM}
                fill="#fef08a"
                fillOpacity="0.45"
                stroke="#eab308"
                strokeWidth="1"
              />
            )}

            {speedPaths.map((curve) => {
              const isHov = hoveredGenId === curve.id;
              const hasActive = hoveredGenId !== null;
              return (
                <path
                  key={curve.id}
                  d={curve.d}
                  fill="none"
                  stroke={curve.color}
                  strokeWidth={isHov ? 3.2 : 1.8}
                  strokeOpacity={hasActive ? (isHov ? 1.0 : 0.15) : 0.85}
                />
              );
            })}

            {speedHover && (
              <line
                x1={speedHover.x}
                y1={PAD_TOP}
                x2={speedHover.x}
                y2={SVG_HEIGHT - PAD_BOTTOM}
                stroke="#64748b"
                strokeWidth="1.2"
                strokeDasharray="3 3"
                pointerEvents="none"
              />
            )}
          </svg>

          {speedHover && (
            <div
              className="absolute z-20 pointer-events-none rounded-xl border border-slate-200 bg-white/95 backdrop-blur-md shadow-lg p-2.5 text-[11px] font-mono space-y-1"
              style={{
                left: `${Math.min(76, Math.max(12, (speedHover.x / SVG_WIDTH) * 100))}%`,
                top: '10px',
              }}
            >
              <span className="font-bold text-slate-800 block border-b pb-1">
                t = {speedHover.time.toFixed(2)}s
              </span>
              {speedHover.values.map((v) => (
                <div key={v.id} className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-1.5 truncate max-w-[125px]">
                    <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: v.color }} />
                    <span className="truncate">{v.name}</span>
                  </span>
                  <span className="font-bold">
                    {v.df >= 0 ? `+${v.df.toFixed(2)}` : v.df.toFixed(2)} Hz
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </CollapsibleChartCard>

      {/* Collapsible Graph 2: Critical Clearing Time (CCT) Margin Bar Chart */}
      {sortedMachines.length > 0 && (
        <CollapsibleChartCard
          title="Critical Clearing Time (CCT) Margin by Generating Station"
          tooltip="Compares each generator's Critical Clearing Time against the selected breaker clearing time (t_clear) and the 150 ms primary protection target."
          dotColor="#059669"
          summaryBadge={`Min CCT: ${mmResult.lowest_cct_ms} ms • Clearing: ${breakerDuration} ms`}
          onExportPng={() => downloadPng(cctSvgRef.current, 'Plant_CCT_Margins', cctSvgHeight)}
          onExportSvg={() => downloadSvg(cctSvgRef.current, 'Plant_CCT_Margins', cctSvgHeight)}
        >
          <div className="overflow-x-auto select-none">
            <svg
              ref={cctSvgRef}
              viewBox={`0 0 ${SVG_WIDTH} ${cctSvgHeight}`}
              className="w-full h-auto min-w-[760px]"
            >
              <rect x="0" y="0" width={SVG_WIDTH} height={cctSvgHeight} fill="#ffffff" />

              {[0, 100, 150, 200, 300, 400].map((ms) => {
                const x = mapCctX(ms);
                const isTarget = ms === 150;
                return (
                  <g key={ms}>
                    <line
                      x1={x}
                      y1={24}
                      x2={x}
                      y2={cctSvgHeight - 26}
                      stroke={isTarget ? '#94a3b8' : '#e2e8f0'}
                      strokeWidth={isTarget ? 1.3 : 1}
                      strokeDasharray={isTarget ? '4 3' : undefined}
                    />
                    <text
                      x={x}
                      y={cctSvgHeight - 10}
                      textAnchor="middle"
                      fontSize="10"
                      fill="#64748b"
                      fontFamily="monospace"
                    >
                      {ms}ms
                    </text>
                  </g>
                );
              })}

              {sortedMachines.map((m, idx) => {
                const y = 30 + idx * barRowHeight;
                const barW = Math.max(4, mapCctX(m.cct_ms) - cctPadLeft);
                const isSlipped = m.status === 'POLE SLIP' || breakerDuration > m.cct_ms;
                const isTight = !isSlipped && m.cct_ms - breakerDuration < 40;
                const fill = isSlipped ? '#dc2626' : isTight ? '#d97706' : '#059669';
                return (
                  <g key={m.id}>
                    <text
                      x={cctPadLeft - 10}
                      y={y + 12}
                      textAnchor="end"
                      fontSize="10.5"
                      fontWeight="700"
                      fill="#1e293b"
                      fontFamily="system-ui, sans-serif"
                    >
                      {m.name.length > 22 ? `${m.name.slice(0, 21)}…` : m.name}
                    </text>
                    <rect
                      x={cctPadLeft}
                      y={y + 2}
                      width={barW}
                      height={14}
                      rx="3"
                      fill={fill}
                      fillOpacity="0.88"
                    />
                    <text
                      x={cctPadLeft + barW + 6}
                      y={y + 12.5}
                      fontSize="9.5"
                      fontFamily="monospace"
                      fontWeight="bold"
                      fill={fill}
                    >
                      {m.cct_ms} ms
                    </text>
                  </g>
                );
              })}

              {/* Active breaker clearing time vertical reference marker */}
              <g>
                <line
                  x1={mapCctX(breakerDuration)}
                  y1={18}
                  x2={mapCctX(breakerDuration)}
                  y2={cctSvgHeight - 26}
                  stroke="#500b50"
                  strokeWidth="2"
                  strokeDasharray="5 3"
                />
                <text
                  x={mapCctX(breakerDuration) + 5}
                  y={16}
                  fontSize="9.5"
                  fontFamily="monospace"
                  fontWeight="bold"
                  fill="#500b50"
                >
                  t_clear = {breakerDuration} ms
                </text>
              </g>
            </svg>
          </div>
        </CollapsibleChartCard>
      )}
    </div>
  );
};
