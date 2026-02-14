'use client';

import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { cn } from '@/lib/utils';

/* ── Types ───────────────────────────────────────────────────────── */

interface PricePoint {
  t: number;   // timestamp ms
  p: number;   // price 0-1
}

interface OrderLevel {
  price: string;
  size: string;
}

interface OrderbookSnapshot {
  bids: OrderLevel[];
  asks: OrderLevel[];
  last_trade_price: string | null;
  spread: string | null;
}

interface LiveCryptoChartProps {
  yesTokenId: string;
  noTokenId: string;
  endDate?: string;
  eventTitle?: string;
  outcomes?: string[];
}

/* ── Helpers ─────────────────────────────────────────────────────── */

function formatCountdown(ms: number): { min: string; sec: string } {
  if (ms <= 0) return { min: '00', sec: '00' };
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return { min: m.toString().padStart(2, '0'), sec: s.toString().padStart(2, '0') };
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true,
  });
}

function fmtSize(s: string): string {
  const n = parseFloat(s);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toFixed(0);
}

function fmtTotal(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}

/* ── Component ───────────────────────────────────────────────────── */

export function LiveCryptoChart({
  yesTokenId,
  noTokenId,
  endDate,
  eventTitle,
  outcomes,
}: LiveCryptoChartProps) {
  // Chart data built from live orderbook polling
  const [livePoints, setLivePoints] = useState<PricePoint[]>([]);
  // Also try to load history from CLOB (slow, background)
  const [historyPoints, setHistoryPoints] = useState<PricePoint[]>([]);
  const [yesBook, setYesBook] = useState<OrderbookSnapshot | null>(null);
  const [noBook, setNoBook] = useState<OrderbookSnapshot | null>(null);
  const [countdown, setCountdown] = useState<{ min: string; sec: string }>({ min: '--', sec: '--' });
  const [isExpired, setIsExpired] = useState(false);
  const [hover, setHover] = useState<{ x: number; y: number; point: PricePoint } | null>(null);
  const [bookError, setBookError] = useState<string | null>(null);
  const [fetchCount, setFetchCount] = useState(0);
  const svgRef = useRef<SVGSVGElement>(null);

  const upLabel = outcomes?.[0] || 'Up';
  const downLabel = outcomes?.[1] || 'Down';
  const endTime = useMemo(() => endDate ? new Date(endDate).getTime() : 0, [endDate]);

  // ── Fetch order books from Polymarket CLOB (FAST — ~3s) ───────
  const fetchBooks = useCallback(async () => {
    const fetchOne = async (tokenId: string): Promise<OrderbookSnapshot | null> => {
      try {
        const res = await fetch(`/api/polymarket/orderbook?token_id=${encodeURIComponent(tokenId)}`);
        if (!res.ok) {
          setBookError(`HTTP ${res.status}`);
          return null;
        }
        const data = await res.json();
        if (data.error) {
          setBookError(data.error);
          return null;
        }
        const bids = (data.bids || []).sort(
          (a: OrderLevel, b: OrderLevel) => parseFloat(b.price) - parseFloat(a.price)
        );
        const asks = (data.asks || []).sort(
          (a: OrderLevel, b: OrderLevel) => parseFloat(a.price) - parseFloat(b.price)
        );
        const topBid = bids[0] ? parseFloat(bids[0].price) : null;
        const topAsk = asks[0] ? parseFloat(asks[0].price) : null;
        const spread = topBid != null && topAsk != null
          ? ((topAsk - topBid) * 100).toFixed(0) + 'c'
          : null;
        setBookError(null);
        return { bids, asks, last_trade_price: data.last_trade_price || null, spread };
      } catch (err) {
        setBookError(err instanceof Error ? err.message : 'Fetch failed');
        return null;
      }
    };

    const [yes, no] = await Promise.all([fetchOne(yesTokenId), fetchOne(noTokenId)]);
    if (yes) {
      setYesBook(yes);
      // Build chart point from the mid-price or last trade
      const lastTrade = yes.last_trade_price ? parseFloat(yes.last_trade_price) : null;
      const topBid = yes.bids[0] ? parseFloat(yes.bids[0].price) : null;
      const topAsk = yes.asks[0] ? parseFloat(yes.asks[0].price) : null;
      const midPrice = topBid != null && topAsk != null ? (topBid + topAsk) / 2 : null;
      const chartPrice = lastTrade ?? midPrice;

      if (chartPrice != null && chartPrice > 0) {
        const now = Date.now();
        setLivePoints(prev => {
          // Only add if at least 2 seconds since last point
          if (prev.length > 0 && now - prev[prev.length - 1].t < 2000) return prev;
          const next = [...prev, { t: now, p: chartPrice }];
          if (next.length > 300) next.shift();
          return next;
        });
      }
    }
    if (no) setNoBook(no);
    setFetchCount(c => c + 1);
  }, [yesTokenId, noTokenId]);

  // ── Fetch price history (SLOW — background, ~30-40s) ──────────
  const fetchHistory = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/polymarket/history?token_id=${encodeURIComponent(yesTokenId)}&interval=1h`
      );
      const data = await res.json();
      if (data.history && data.history.length > 0) {
        // Convert epoch seconds to ms for consistency
        setHistoryPoints(data.history.map((h: { t: number; p: number }) => ({
          t: h.t * 1000,
          p: h.p,
        })));
      }
    } catch {
      // History is optional — chart works from live data alone
    }
  }, [yesTokenId]);

  // ── Polling: books every 3s (fast), history once in background ──
  useEffect(() => {
    fetchBooks();
    fetchHistory(); // fire and forget — may take 30-40s
    const bookIv = setInterval(fetchBooks, 3000);
    return () => clearInterval(bookIv);
  }, [fetchBooks, fetchHistory]);

  // ── Countdown timer ───────────────────────────────────────────
  useEffect(() => {
    if (!endTime) return;
    const tick = () => {
      const remaining = endTime - Date.now();
      if (remaining <= 0) { setIsExpired(true); setCountdown({ min: '00', sec: '00' }); }
      else { setIsExpired(false); setCountdown(formatCountdown(remaining)); }
    };
    tick();
    const iv = setInterval(tick, 1000);
    return () => clearInterval(iv);
  }, [endTime]);

  // ── Merge history + live points for chart ─────────────────────
  const chartPoints = useMemo(() => {
    if (historyPoints.length > 0 && livePoints.length > 0) {
      // History first, then live points that are newer than history
      const lastHistT = historyPoints[historyPoints.length - 1].t;
      const newLive = livePoints.filter(p => p.t > lastHistT);
      return [...historyPoints, ...newLive];
    }
    if (historyPoints.length > 0) return historyPoints;
    return livePoints;
  }, [historyPoints, livePoints]);

  // ── Derived prices ────────────────────────────────────────────
  const yesPrice = yesBook?.last_trade_price ? parseFloat(yesBook.last_trade_price) : (
    chartPoints.length > 0 ? chartPoints[chartPoints.length - 1].p : null
  );
  const noPrice = noBook?.last_trade_price ? parseFloat(noBook.last_trade_price) : (
    yesPrice != null ? 1 - yesPrice : null
  );

  // ── SVG chart ─────────────────────────────────────────────────
  const W = 700;
  const H = 180;
  const PAD = { top: 12, right: 55, bottom: 22, left: 8 };
  const cw = W - PAD.left - PAD.right;
  const ch = H - PAD.top - PAD.bottom;

  const chartData = useMemo(() => {
    if (chartPoints.length < 2) return null;

    const minT = chartPoints[0].t;
    const maxT = chartPoints[chartPoints.length - 1].t;
    const allP = chartPoints.map(h => h.p);
    let minP = Math.min(...allP);
    let maxP = Math.max(...allP);

    const padding = (maxP - minP) * 0.2 || 0.05;
    minP = Math.max(0, minP - padding);
    maxP = Math.min(1, maxP + padding);
    const pRange = maxP - minP || 0.1;
    const tRange = maxT - minT || 1;

    const toX = (t: number) => PAD.left + ((t - minT) / tRange) * cw;
    const toY = (p: number) => PAD.top + ch - ((p - minP) / pRange) * ch;

    const pathD = chartPoints.map((h, i) =>
      `${i === 0 ? 'M' : 'L'}${toX(h.t).toFixed(1)},${toY(h.p).toFixed(1)}`
    ).join(' ');

    const fillD = pathD
      + ` L${toX(maxT).toFixed(1)},${(PAD.top + ch).toFixed(1)}`
      + ` L${toX(minT).toFixed(1)},${(PAD.top + ch).toFixed(1)} Z`;

    const yTicks = Array.from({ length: 5 }, (_, i) => minP + (pRange * i) / 4);
    const xTicks = Array.from({ length: 4 }, (_, i) => minT + (tRange * i) / 3);

    const halfY = toY(0.5);
    const halfInRange = 0.5 >= minP && 0.5 <= maxP;

    const last = chartPoints[chartPoints.length - 1];
    return {
      pathD, fillD, yTicks, xTicks,
      lastX: toX(last.t), lastY: toY(last.p),
      halfY, halfInRange, toX, toY,
    };
  }, [chartPoints, cw, ch]);

  const handleMouseMove = useCallback((e: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg || !chartData || chartPoints.length < 2) return;
    const rect = svg.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * W;
    let closest = chartPoints[0];
    let closestDist = Infinity;
    for (const h of chartPoints) {
      const d = Math.abs(chartData.toX(h.t) - mx);
      if (d < closestDist) { closestDist = d; closest = h; }
    }
    setHover({ x: chartData.toX(closest.t), y: chartData.toY(closest.p), point: closest });
  }, [chartData, chartPoints]);

  const isUpFavored = yesPrice != null && yesPrice >= 0.5;
  const lineColor = isUpFavored ? '#22c55e' : '#ef4444';

  return (
    <div className="rounded-xl border border-border bg-[#141a1f] overflow-hidden">
      {/* ── Price Header ──────────────────────────────────────────── */}
      <div className="px-4 py-3 border-b border-white/5">
        <div className="flex items-center gap-4">
          {/* Up price */}
          <div className="flex-1">
            <div className="flex items-center gap-2 mb-0.5">
              <span className="w-2 h-2 rounded-full bg-green-500" />
              <span className="text-[10px] uppercase tracking-wider text-muted font-bold">{upLabel}</span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black text-green-400 font-mono tabular-nums">
                {yesPrice != null ? `${(yesPrice * 100).toFixed(0)}` : '--'}
                <span className="text-sm">c</span>
              </span>
              {yesBook?.spread && (
                <span className="text-[10px] text-muted">Spread {yesBook.spread}</span>
              )}
            </div>
          </div>

          {/* Down price */}
          <div className="flex-1">
            <div className="flex items-center gap-2 mb-0.5">
              <span className="w-2 h-2 rounded-full bg-red-500" />
              <span className="text-[10px] uppercase tracking-wider text-muted font-bold">{downLabel}</span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black text-red-400 font-mono tabular-nums">
                {noPrice != null ? `${(noPrice * 100).toFixed(0)}` : '--'}
                <span className="text-sm">c</span>
              </span>
              {noBook?.spread && (
                <span className="text-[10px] text-muted">Spread {noBook.spread}</span>
              )}
            </div>
          </div>

          {/* Live status */}
          <div className="text-right">
            <div className="flex items-center gap-1.5 mb-1">
              <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
              <span className="text-[10px] text-green-400 font-bold">LIVE</span>
              <span className="text-[9px] text-muted">Polymarket CLOB</span>
            </div>
            <div className="text-[9px] text-muted/50 font-mono">
              {fetchCount} updates
            </div>
          </div>

          {/* Countdown */}
          {endTime > 0 && (
            <div className="shrink-0 ml-1">
              <div className={cn(
                'flex items-center gap-0.5 rounded-lg px-3 py-1.5 border',
                isExpired ? 'bg-red-500/20 border-red-500/40' : 'bg-white/5 border-white/10'
              )}>
                <div className={cn('text-2xl font-black font-mono tabular-nums', isExpired ? 'text-red-400' : 'text-white')}>
                  {countdown.min}
                </div>
                <div className={cn('text-2xl font-black animate-pulse', isExpired ? 'text-red-400' : 'text-[#f7931a]')}>:</div>
                <div className={cn('text-2xl font-black font-mono tabular-nums', isExpired ? 'text-red-400' : 'text-white')}>
                  {countdown.sec}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Live Chart ────────────────────────────────────────────── */}
      <div className="px-2 py-1" style={{ height: 200 }}>
        {chartPoints.length < 2 ? (
          <div className="w-full h-full flex items-center justify-center">
            <div className="text-center">
              <div className="w-6 h-6 border-2 border-accent/30 border-t-accent rounded-full animate-spin mx-auto mb-2" />
              <div className="text-xs text-muted animate-pulse mb-1">
                {fetchCount === 0 ? 'Connecting to Polymarket CLOB...' : 'Collecting live data...'}
              </div>
              <div className="text-[10px] text-muted/50">
                {fetchCount > 0 ? `${fetchCount} orderbook snapshots · chart appears after 2+ points` : 'Fetching orderbook...'}
              </div>
              {bookError && (
                <div className="text-[10px] text-red-400 mt-1">Error: {bookError}</div>
              )}
            </div>
          </div>
        ) : chartData ? (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            className="w-full h-full"
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHover(null)}
          >
            <defs>
              <linearGradient id="liveClobGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={lineColor} stopOpacity="0.25" />
                <stop offset="100%" stopColor={lineColor} stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Grid */}
            {chartData.yTicks.map((p, i) => (
              <line key={`yg-${i}`} x1={PAD.left} y1={chartData.toY(p)} x2={W - PAD.right} y2={chartData.toY(p)}
                stroke="rgba(255,255,255,0.04)" strokeWidth="0.5" strokeDasharray="4,4" />
            ))}

            {/* 50% line */}
            {chartData.halfInRange && (
              <>
                <line x1={PAD.left} y1={chartData.halfY} x2={W - PAD.right} y2={chartData.halfY}
                  stroke="rgba(255,255,255,0.12)" strokeWidth="1" strokeDasharray="6,4" />
                <text x={W - PAD.right + 4} y={chartData.halfY + 3}
                  fill="rgba(255,255,255,0.4)" fontSize="8" fontFamily="monospace">50c</text>
              </>
            )}

            {/* Y-axis labels */}
            {chartData.yTicks.map((p, i) => (
              <text key={`yl-${i}`} x={W - PAD.right + 4} y={chartData.toY(p) + 3}
                fill="rgba(255,255,255,0.3)" fontSize="8" fontFamily="monospace">
                {(p * 100).toFixed(0)}c
              </text>
            ))}

            {/* X-axis labels */}
            {chartData.xTicks.map((t, i) => (
              <text key={`xl-${i}`} x={chartData.toX(t)} y={H - 4}
                textAnchor="middle" fill="rgba(255,255,255,0.25)" fontSize="8" fontFamily="monospace">
                {formatTime(t)}
              </text>
            ))}

            {/* Fill + line */}
            <path d={chartData.fillD} fill="url(#liveClobGrad)" />
            <path d={chartData.pathD} fill="none" stroke={lineColor} strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round" />

            {/* Pulsing dot */}
            <circle cx={chartData.lastX} cy={chartData.lastY} r="6" fill={lineColor} opacity="0.2">
              <animate attributeName="r" values="6;10;6" dur="2s" repeatCount="indefinite" />
              <animate attributeName="opacity" values="0.2;0.05;0.2" dur="2s" repeatCount="indefinite" />
            </circle>
            <circle cx={chartData.lastX} cy={chartData.lastY} r="3.5" fill={lineColor} stroke="#141a1f" strokeWidth="1.5" />

            {/* Hover */}
            {hover && (
              <>
                <line x1={hover.x} y1={PAD.top} x2={hover.x} y2={PAD.top + ch}
                  stroke="rgba(255,255,255,0.15)" strokeWidth="0.5" strokeDasharray="3,3" />
                <circle cx={hover.x} cy={hover.y} r="4" fill={lineColor} stroke="#fff" strokeWidth="1.5" />
                <rect x={hover.x - 25} y={hover.y - 20} width={50} height={15} rx={4}
                  fill="rgba(0,0,0,0.85)" stroke="rgba(255,255,255,0.15)" strokeWidth="0.5" />
                <text x={hover.x} y={hover.y - 10} textAnchor="middle" fill="#fff"
                  fontSize="9" fontWeight="bold" fontFamily="monospace">
                  {(hover.point.p * 100).toFixed(1)}c
                </text>
              </>
            )}
          </svg>
        ) : null}
      </div>

      {/* Hover bar */}
      {hover && (
        <div className="px-4 py-1 border-t border-white/5 flex items-center justify-between text-[10px] bg-white/[0.02]">
          <span className="text-muted font-mono">{formatTime(hover.point.t)}</span>
          <span className="font-mono font-bold" style={{ color: lineColor }}>
            {upLabel} {(hover.point.p * 100).toFixed(1)}c
          </span>
          <span className="font-mono text-muted">
            {downLabel} {((1 - hover.point.p) * 100).toFixed(1)}c
          </span>
        </div>
      )}

      {/* ── Order Book ────────────────────────────────────────────── */}
      <div className="border-t border-white/5">
        <div className="px-4 py-2 border-b border-white/5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-white">Order Book</span>
            {yesBook && (
              <span className="text-[10px] text-muted font-mono">
                {fmtTotal(
                  yesBook.bids.reduce((s, b) => s + parseFloat(b.price) * parseFloat(b.size), 0)
                  + yesBook.asks.reduce((s, a) => s + parseFloat(a.price) * parseFloat(a.size), 0)
                )} Vol.
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-[9px] text-muted">
            <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
            Live · 3s
            {bookError && <span className="text-red-400 ml-1">({bookError})</span>}
          </div>
        </div>

        <div className="grid grid-cols-2 divide-x divide-white/5">
          <BookColumn data={yesBook} label={`Trade ${upLabel}`} accentClass="text-green-400" bgClass="bg-green-500" />
          <BookColumn data={noBook} label={`Trade ${downLabel}`} accentClass="text-red-400" bgClass="bg-red-500" />
        </div>
      </div>

      {/* ── Footer ────────────────────────────────────────────────── */}
      <div className="px-4 py-1.5 border-t border-white/5 flex items-center justify-between text-[9px] text-muted/50">
        <span>clob.polymarket.com</span>
        <span>{chartPoints.length} chart pts · {fetchCount} fetches</span>
      </div>
    </div>
  );
}

/* ── Book Column ─────────────────────────────────────────────────── */

function BookColumn({
  data,
  label,
  accentClass,
  bgClass,
}: {
  data: OrderbookSnapshot | null;
  label: string;
  accentClass: string;
  bgClass: string;
}) {
  if (!data) {
    return (
      <div className="flex items-center justify-center py-6">
        <div className="text-center">
          <div className="w-4 h-4 border-2 border-white/20 border-t-white/60 rounded-full animate-spin mx-auto mb-1" />
          <div className="text-[10px] text-muted animate-pulse">Loading orderbook...</div>
        </div>
      </div>
    );
  }

  const asks = data.asks.slice(0, 8);
  const bids = data.bids.slice(0, 8);

  let askRunning = 0;
  const asksWithTotal = [...asks].reverse().map((a) => {
    askRunning += parseFloat(a.price) * parseFloat(a.size);
    return { ...a, total: askRunning };
  }).reverse();

  let bidRunning = 0;
  const bidsWithTotal = bids.map((b) => {
    bidRunning += parseFloat(b.price) * parseFloat(b.size);
    return { ...b, total: bidRunning };
  });

  const lastTrade = data.last_trade_price ? parseFloat(data.last_trade_price) : null;

  return (
    <div className="flex flex-col max-h-[380px]">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-white/5">
        <span className={cn('text-[10px] font-bold', accentClass)}>{label}</span>
        {data.spread && <span className="text-[9px] text-muted">Spread: {data.spread}</span>}
      </div>

      {/* Column headers */}
      <div className="grid grid-cols-3 px-3 py-1 text-[8px] font-bold text-muted uppercase tracking-wider border-b border-white/5">
        <span>Price</span>
        <span className="text-right">Shares</span>
        <span className="text-right">Total</span>
      </div>

      {/* Book data */}
      <div className="overflow-y-auto flex-1">
        {/* Asks */}
        <div className="divide-y divide-white/[0.02]">
          {asksWithTotal.map((a, i) => (
            <div key={`a-${i}`} className="grid grid-cols-3 px-3 py-0.5 text-[10px] font-mono bg-red-500/[0.03] hover:bg-red-500/[0.08] transition-colors">
              <span className="text-red-400">{(parseFloat(a.price) * 100).toFixed(0)}c</span>
              <span className="text-right text-white">{fmtSize(a.size)}</span>
              <span className="text-right text-muted">{fmtTotal(a.total)}</span>
            </div>
          ))}
        </div>

        {/* Spread / Last trade */}
        <div className="px-3 py-1.5 bg-white/[0.03] border-y border-white/10 flex items-center justify-between">
          <span className={cn('text-[10px] font-bold', accentClass)}>
            {lastTrade != null ? `${(lastTrade * 100).toFixed(0)}c` : '—'}
          </span>
          <span className="text-[8px] text-muted">
            Last: {lastTrade != null ? `${(lastTrade * 100).toFixed(1)}c` : '—'}
            {data.spread ? ` · ${data.spread} spread` : ''}
          </span>
        </div>

        {/* Bids */}
        <div className="divide-y divide-white/[0.02]">
          {bidsWithTotal.map((b, i) => (
            <div key={`b-${i}`} className={cn(
              'grid grid-cols-3 px-3 py-0.5 text-[10px] font-mono hover:opacity-80 transition-colors',
              `${bgClass}/[0.03]`
            )}>
              <span className={accentClass}>{(parseFloat(b.price) * 100).toFixed(0)}c</span>
              <span className="text-right text-white">{fmtSize(b.size)}</span>
              <span className="text-right text-muted">{fmtTotal(b.total)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
