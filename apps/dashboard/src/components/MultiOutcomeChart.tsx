'use client';

import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { cn } from '@/lib/utils';

/* ── Types ───────────────────────────────────────────────────────── */

interface HistoryPoint { t: number; p: number; }

interface OutcomeData {
  label: string;
  shortLabel: string;
  color: string;
  tokenId: string;
  history: HistoryPoint[];
  currentPrice: number;
}

interface Market {
  id: string;
  question: string;
  slug: string;
  outcomes?: string;
  outcomePrices?: string;
  volume?: string | number;
  volumeNum?: number;
  clobTokenIds?: string;
  groupItemTitle?: string;
  image?: string;
}

interface MultiOutcomeChartProps {
  markets: Market[];
  eventTitle: string;
  eventVolume?: number;
  eventEndDate?: string;
}

type Interval = '1h' | '6h' | '1d' | '1w' | '1m' | 'max';

/* ── Color palette ───────────────────────────────────────────────── */

const COLORS = [
  '#0093fd', '#f97316', '#eab308', '#22c55e',
  '#a855f7', '#ec4899', '#06b6d4', '#ef4444',
  '#84cc16', '#6366f1', '#f43f5e', '#14b8a6',
];

/* ── Config ──────────────────────────────────────────────────────── */

const MAX_VISIBLE = 8;
const MIN_PRICE = 0.02;   // hide outcomes below 2%
const MAX_PRICE = 0.98;   // hide resolved outcomes above 98%

/* ── Helpers ─────────────────────────────────────────────────────── */

function parseArr<T>(raw: string | undefined): T[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

function extractName(q: string): string {
  return q.replace(/^Will\s+/i, '').replace(/\s+win\s+the\s+.*$/i, '')
    .replace(/\s+be\s+the\s+.*$/i, '').replace(/\?$/, '').trim();
}

/**
 * Finds the longest common prefix among an array of strings
 * and strips it from all labels, returning the unique suffix for each.
 * Falls back to the original labels if they're all too short after stripping.
 */
function smartShortLabels(labels: string[]): string[] {
  if (labels.length <= 1) return labels;

  // Find common prefix (word-boundary aware)
  let prefix = labels[0];
  for (let i = 1; i < labels.length; i++) {
    while (labels[i].indexOf(prefix) !== 0 && prefix.length > 0) {
      prefix = prefix.slice(0, prefix.lastIndexOf(' '));
    }
    if (prefix.length === 0) break;
  }

  // Strip common prefix
  if (prefix.length > 3) {
    const shorts = labels.map(l => l.slice(prefix.length).trim());
    // Only use short labels if they're meaningful (not empty)
    if (shorts.every(s => s.length > 0)) return shorts;
  }

  return labels;
}

function fmtVol(v: number): string {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

function fmtDate(s?: string): string {
  if (!s) return '';
  try { return new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
  catch { return ''; }
}

/* ── Component ───────────────────────────────────────────────────── */

export function MultiOutcomeChart({ markets, eventTitle, eventVolume, eventEndDate }: MultiOutcomeChartProps) {
  const [interval, setInterval_] = useState<Interval>('1m');
  const [outcomes, setOutcomes] = useState<OutcomeData[]>([]);
  const [loading, setLoading] = useState(true);
  const [hover, setHover] = useState<{
    x: number; t: number;
    values: { label: string; shortLabel: string; color: string; price: number }[];
  } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  // Build outcome list — filter to top outcomes, compute smart labels
  const { visibleOutcomes, hiddenCount } = useMemo(() => {
    const all = markets
      .map((m, idx) => {
        const tids = parseArr<string>(m.clobTokenIds);
        const prices = parseArr<string>(m.outcomePrices);
        const yesToken = tids[0];
        if (!yesToken) return null;
        return {
          label: m.groupItemTitle || extractName(m.question),
          shortLabel: '', // filled below
          tokenId: yesToken,
          currentPrice: prices[0] ? parseFloat(prices[0]) : 0,
          color: COLORS[idx % COLORS.length],
        };
      })
      .filter(Boolean) as { label: string; shortLabel: string; tokenId: string; currentPrice: number; color: string }[];

    const sorted = [...all].sort((a, b) => b.currentPrice - a.currentPrice);
    // Filter out near-zero AND resolved (near-100%) outcomes — both are useless
    const filtered = sorted.filter(o => o.currentPrice >= MIN_PRICE && o.currentPrice <= MAX_PRICE);
    const visible = filtered.slice(0, MAX_VISIBLE);

    // Compute smart short labels from only visible outcomes
    const shortLabels = smartShortLabels(visible.map(o => o.label));
    visible.forEach((o, i) => { o.shortLabel = shortLabels[i]; });

    return { visibleOutcomes: visible, hiddenCount: all.length - visible.length };
  }, [markets]);

  // Fetch history
  const fetchAll = useCallback(async () => {
    if (visibleOutcomes.length === 0) return;
    setLoading(true);
    const results = await Promise.all(
      visibleOutcomes.map(async (o) => {
        try {
          const res = await fetch(`/api/polymarket/history?token_id=${encodeURIComponent(o.tokenId)}&interval=${interval}`);
          const data = await res.json();
          return { ...o, history: (data.history || []) as HistoryPoint[] };
        } catch {
          return { ...o, history: [] as HistoryPoint[] };
        }
      })
    );
    setOutcomes(results);
    setLoading(false);
  }, [visibleOutcomes, interval]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  const sortedOutcomes = useMemo(
    () => [...outcomes].sort((a, b) => b.currentPrice - a.currentPrice),
    [outcomes]
  );

  const INTERVALS: Interval[] = ['1h', '6h', '1d', '1w', '1m', 'max'];

  // ── Chart geometry (wide aspect ratio so chart stays compact) ────
  const W = 800;
  const H = 260;
  const PAD = { top: 18, right: 58, bottom: 28, left: 42 };
  const cw = W - PAD.left - PAD.right;
  const ch = H - PAD.top - PAD.bottom;

  const allPts = outcomes.flatMap(o => o.history);
  const minT = allPts.length ? Math.min(...allPts.map(p => p.t)) : 0;
  const maxT = allPts.length ? Math.max(...allPts.map(p => p.t)) : 1;
  const rawMinP = allPts.length ? Math.min(...allPts.map(p => p.p)) : 0;
  const rawMaxP = allPts.length ? Math.max(...allPts.map(p => p.p)) : 1;
  const pPad = (rawMaxP - rawMinP) * 0.08 || 0.03;
  const minP = Math.max(0, rawMinP - pPad);
  const maxP = Math.min(1, rawMaxP + pPad);
  const pRange = maxP - minP || 0.01;
  const tRange = maxT - minT || 1;

  const toX = (t: number) => PAD.left + ((t - minT) / tRange) * cw;
  const toY = (p: number) => PAD.top + ch - ((p - minP) / pRange) * ch;

  // SVG paths
  const paths = useMemo(() => {
    return outcomes.map(o => {
      if (o.history.length < 2) return { ...o, d: '' };
      const d = o.history
        .map((h, i) => `${i === 0 ? 'M' : 'L'}${toX(h.t).toFixed(1)},${toY(h.p).toFixed(1)}`)
        .join(' ');
      return { ...o, d };
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcomes, minT, maxT, minP, maxP]);

  // Axis ticks
  const yTicks = useMemo(() => {
    const n = 5;
    return Array.from({ length: n }, (_, i) => minP + (pRange * i) / (n - 1));
  }, [minP, pRange]);

  const xTicks = useMemo(() => {
    const n = 5;
    return Array.from({ length: n }, (_, i) => minT + (tRange * i) / (n - 1));
  }, [minT, tRange]);

  // End-of-line percentage pills — de-overlap vertically, clamped to chart bounds
  const endPills = useMemo(() => {
    const pills = sortedOutcomes
      .filter(o => o.history.length > 0)
      .map(o => {
        const last = o.history[o.history.length - 1];
        return { ...o, rawY: toY(last.p), finalY: toY(last.p) };
      });
    pills.sort((a, b) => a.rawY - b.rawY);

    const GAP = 12;
    const minY = PAD.top;
    const maxY = PAD.top + ch - 2; // keep within chart area

    // Forward pass: push down if overlapping
    for (let i = 1; i < pills.length; i++) {
      if (pills[i].finalY - pills[i - 1].finalY < GAP) {
        pills[i].finalY = pills[i - 1].finalY + GAP;
      }
    }

    // Clamp last pill to maxY, then backward pass: push up if overflowing
    if (pills.length > 0) {
      const last = pills[pills.length - 1];
      if (last.finalY > maxY) last.finalY = maxY;

      for (let i = pills.length - 2; i >= 0; i--) {
        if (pills[i + 1].finalY - pills[i].finalY < GAP) {
          pills[i].finalY = pills[i + 1].finalY - GAP;
        }
      }

      // Final clamp: ensure nothing above minY
      if (pills[0].finalY < minY) {
        pills[0].finalY = minY;
        for (let i = 1; i < pills.length; i++) {
          if (pills[i].finalY - pills[i - 1].finalY < GAP) {
            pills[i].finalY = pills[i - 1].finalY + GAP;
          }
        }
      }
    }

    return pills;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedOutcomes, minP, maxP, ch]);

  // Hover
  const handleMouseMove = useCallback((e: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg || outcomes.length === 0) return;
    const rect = svg.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * W;
    const targetT = minT + ((mx - PAD.left) / cw) * tRange;

    const values = outcomes
      .map(o => {
        if (o.history.length === 0) return null;
        let closest = o.history[0], dist = Infinity;
        for (const h of o.history) {
          const d = Math.abs(h.t - targetT);
          if (d < dist) { dist = d; closest = h; }
        }
        return { label: o.label, shortLabel: o.shortLabel, color: o.color, price: closest.p, t: closest.t };
      })
      .filter(Boolean) as { label: string; shortLabel: string; color: string; price: number; t: number }[];

    if (values.length > 0) {
      setHover({ x: toX(values[0].t), t: values[0].t, values: values.sort((a, b) => b.price - a.price) });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcomes, minT, tRange, cw]);

  const formatXLabel = useCallback((t: number) => {
    const d = new Date(t * 1000);
    if (interval === '1h' || interval === '6h' || interval === '1d') {
      return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }, [interval]);

  const hasData = outcomes.some(o => o.history.length >= 2);

  // ── Render ─────────────────────────────────────────────────────
  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden">
      {/* Legend */}
      <div className="px-4 py-2.5 border-b border-border">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {sortedOutcomes.map((o) => (
            <div key={o.tokenId} className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: o.color }} />
              <span className="text-[11px] text-white/80 leading-tight">
                {o.shortLabel}
              </span>
              <span className="text-[11px] font-bold font-mono" style={{ color: o.color }}>
                {(o.currentPrice * 100).toFixed(0)}%
              </span>
            </div>
          ))}
          {hiddenCount > 0 && (
            <span className="text-[10px] text-muted/40 italic">+{hiddenCount} more</span>
          )}
        </div>

        {(eventVolume != null && eventVolume > 0 || eventEndDate) && (
          <div className="flex items-center gap-3 mt-1 text-[9px] text-muted/40">
            {eventVolume != null && eventVolume > 0 && <span>{fmtVol(eventVolume)} Vol.</span>}
            {eventEndDate && <span>{fmtDate(eventEndDate)}</span>}
          </div>
        )}
      </div>

      {/* Interval selector */}
      <div className="flex items-center gap-0.5 px-4 py-1.5 border-b border-white/[0.04]">
        {INTERVALS.map((iv) => (
          <button
            key={iv}
            onClick={() => setInterval_(iv)}
            className={cn(
              'px-2.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider transition-colors',
              interval === iv ? 'bg-white/10 text-white' : 'text-muted/50 hover:text-white/70'
            )}
          >
            {iv === 'max' ? 'ALL' : iv.toUpperCase()}
          </button>
        ))}
      </div>

      {/* Chart */}
      <div className="max-h-[320px] overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center h-48">
            <div className="text-xs text-muted animate-pulse">Loading price history...</div>
          </div>
        ) : !hasData ? (
          <div className="flex items-center justify-center h-48">
            <div className="text-xs text-muted">Not enough data for this interval.</div>
          </div>
        ) : (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            className="w-full block"
            preserveAspectRatio="xMinYMin meet"
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHover(null)}
          >
            {/* Grid */}
            {yTicks.map((p, i) => (
              <line key={`yg${i}`} x1={PAD.left} y1={toY(p)} x2={W - PAD.right} y2={toY(p)}
                stroke="rgba(255,255,255,0.05)" strokeWidth="0.5" />
            ))}

            {/* Y labels */}
            {yTicks.map((p, i) => (
              <text key={`yl${i}`} x={PAD.left - 6} y={toY(p) + 3}
                textAnchor="end" fill="rgba(255,255,255,0.25)" fontSize="8" fontFamily="monospace">
                {(p * 100).toFixed(0)}%
              </text>
            ))}

            {/* X labels */}
            {xTicks.map((t, i) => (
              <text key={`xl${i}`} x={toX(t)} y={H - 6}
                textAnchor="middle" fill="rgba(255,255,255,0.25)" fontSize="8">
                {formatXLabel(t)}
              </text>
            ))}

            {/* Lines (lowest price on bottom → highest renders on top) */}
            {[...paths].sort((a, b) => a.currentPrice - b.currentPrice).map((o) => (
              o.d && (
                <path key={o.tokenId} d={o.d} fill="none" stroke={o.color}
                  strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
              )
            ))}

            {/* End-of-line: connector line + percentage pill */}
            {endPills.map((o) => {
              const lineEndX = W - PAD.right;
              const pillX = lineEndX + 3;
              const pct = `${(o.currentPrice * 100).toFixed(0)}%`;
              const pillW = pct.length > 3 ? 34 : 28;
              return (
                <g key={`pill-${o.tokenId}`}>
                  <line
                    x1={lineEndX} y1={o.rawY}
                    x2={pillX} y2={o.finalY}
                    stroke={o.color} strokeWidth="0.5" strokeOpacity={0.25}
                  />
                  <rect
                    x={pillX} y={o.finalY - 5.5}
                    width={pillW} height={11} rx={3}
                    fill={o.color} fillOpacity={0.12}
                  />
                  <text
                    x={pillX + pillW / 2} y={o.finalY + 3}
                    textAnchor="middle"
                    fill={o.color} fontSize="7.5" fontWeight="bold" fontFamily="monospace"
                  >
                    {pct}
                  </text>
                </g>
              );
            })}

            {/* Hover crosshair */}
            {hover && (
              <>
                <line x1={hover.x} y1={PAD.top} x2={hover.x} y2={PAD.top + ch}
                  stroke="rgba(255,255,255,0.2)" strokeWidth="0.5" strokeDasharray="3,3" />
                {hover.values.map((v, i) => (
                  <circle key={i} cx={hover.x} cy={toY(v.price)} r="3"
                    fill={v.color} stroke="#15191d" strokeWidth="1.5" />
                ))}
              </>
            )}
          </svg>
        )}
      </div>

      {/* Hover tooltip */}
      {hover && (
        <div className="px-4 py-2 border-t border-white/[0.04] bg-white/[0.015]">
          <div className="text-[9px] text-muted/40 mb-1.5 font-mono">
            {new Date(hover.t * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-1">
            {hover.values.map((v, i) => (
              <div key={i} className="flex items-center gap-1.5 min-w-0">
                <span className="w-2 h-2 rounded-sm shrink-0" style={{ backgroundColor: v.color }} />
                <span className="text-[10px] text-white/60 truncate">{v.shortLabel}</span>
                <span className="text-[10px] font-bold font-mono ml-auto shrink-0" style={{ color: v.color }}>
                  {(v.price * 100).toFixed(1)}%
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
