'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { cn } from '@/lib/utils';

/* ── Types ───────────────────────────────────────────────────────── */

interface OrderLevel {
  price: string;
  size: string;
}

interface OrderbookData {
  bids: OrderLevel[];
  asks: OrderLevel[];
  last_trade_price: string | null;
  timestamp: string | null;
}

interface HistoryPoint {
  t: number;
  p: number;
}

interface MarketDetailPanelProps {
  market: {
    id: string;
    question: string;
    slug: string;
    description?: string;
    endDate?: string;
    active?: boolean;
    closed?: boolean;
    clobTokenIds?: string; // JSON string '["yes_token","no_token"]'
    resolutionSource?: string;
    outcomes?: string;
    outcomePrices?: string;
    volume?: string | number;
  };
  eventSlug: string;
}

type Tab = 'orderbook' | 'chart' | 'resolution';
type Interval = '1h' | '6h' | '1d' | '1w' | '1m' | 'max';

/* ── Helpers ─────────────────────────────────────────────────────── */

function parseJsonArray<T>(raw: string | undefined): T[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

function formatDate(dateStr?: string): string {
  if (!dateStr) return 'N/A';
  try { return new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
  catch { return 'N/A'; }
}

function formatVol(v: number | string | undefined): string {
  const n = typeof v === 'string' ? parseFloat(v) : (v ?? 0);
  if (!n || isNaN(n)) return '$0';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

/* ── Component ───────────────────────────────────────────────────── */

export function MarketDetailPanel({ market, eventSlug }: MarketDetailPanelProps) {
  const [tab, setTab] = useState<Tab>('orderbook');
  const tokenIds = parseJsonArray<string>(market.clobTokenIds);
  const yesToken = tokenIds[0] || null;
  const noToken = tokenIds[1] || null;

  const prices = parseJsonArray<string>(market.outcomePrices);
  const yesPrice = prices[0] ? parseFloat(prices[0]) : 0;
  const noPrice = prices[1] ? parseFloat(prices[1]) : 0;

  const name = market.question
    .replace(/^Will\s+/i, '')
    .replace(/\s+win\s+the\s+.*$/i, '')
    .replace(/\?$/, '')
    .trim();

  return (
    <div className="rounded-xl border border-border bg-card flex flex-col max-h-[600px]">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border">
        <p className="text-xs font-bold text-white truncate mb-2">{name}</p>
        <div className="flex items-center gap-2 text-[10px]">
          <span className="text-accent font-mono font-bold">Yes {(yesPrice * 100).toFixed(1)}c</span>
          <span className="text-danger font-mono font-bold">No {(noPrice * 100).toFixed(1)}c</span>
          <span className="text-muted ml-auto">{formatVol(market.volume)} Vol</span>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-border">
        {(['orderbook', 'chart', 'resolution'] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              'flex-1 py-2 text-[11px] font-bold uppercase tracking-wider transition-colors',
              tab === t
                ? 'text-accent border-b-2 border-accent bg-accent/5'
                : 'text-muted hover:text-white'
            )}
          >
            {t === 'orderbook' ? 'Order Book' : t === 'chart' ? 'Chart' : 'Resolution'}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-hidden min-h-0">
        {tab === 'orderbook' && (yesToken || noToken) && (
          <DualOrderBookTab yesToken={yesToken} noToken={noToken} />
        )}
        {tab === 'chart' && yesToken && (
          <ChartTab tokenId={yesToken} />
        )}
        {tab === 'resolution' && (
          <ResolutionTab market={market} eventSlug={eventSlug} />
        )}
        {tab === 'orderbook' && !yesToken && !noToken && (
          <div className="flex items-center justify-center h-full text-xs text-muted">
            No CLOB token data available for this market.
          </div>
        )}
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════
   DUAL ORDER BOOK TAB — Yes & No side by side
   ══════════════════════════════════════════════════════════════════ */

function DualOrderBookTab({ yesToken, noToken }: { yesToken: string | null; noToken: string | null }) {
  const [yesData, setYesData] = useState<OrderbookData | null>(null);
  const [noData, setNoData] = useState<OrderbookData | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchBooks = useCallback(async () => {
    const promises: Promise<void>[] = [];
    if (yesToken) {
      promises.push(
        fetch(`/api/polymarket/orderbook?token_id=${encodeURIComponent(yesToken)}`)
          .then(r => r.json()).then(d => setYesData(d)).catch(() => {})
      );
    }
    if (noToken) {
      promises.push(
        fetch(`/api/polymarket/orderbook?token_id=${encodeURIComponent(noToken)}`)
          .then(r => r.json()).then(d => setNoData(d)).catch(() => {})
      );
    }
    await Promise.all(promises);
    setLoading(false);
  }, [yesToken, noToken]);

  useEffect(() => {
    setLoading(true);
    fetchBooks();
    const iv = setInterval(fetchBooks, 3000);
    return () => clearInterval(iv);
  }, [fetchBooks]);

  if (loading && !yesData && !noData) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-xs text-muted animate-pulse">Loading order books...</div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 divide-x divide-white/10 h-full overflow-hidden">
      {/* Yes order book */}
      <SingleBookColumn data={yesData} label="Yes" accentClass="text-accent" bgClass="bg-accent" />
      {/* No order book */}
      <SingleBookColumn data={noData} label="No" accentClass="text-danger" bgClass="bg-danger" />
    </div>
  );
}

function SingleBookColumn({
  data,
  label,
  accentClass,
  bgClass,
}: {
  data: OrderbookData | null;
  label: string;
  accentClass: string;
  bgClass: string;
}) {
  const bids = (data?.bids || []).sort((a, b) => parseFloat(b.price) - parseFloat(a.price));
  const asks = (data?.asks || []).sort((a, b) => parseFloat(a.price) - parseFloat(b.price));
  const lastTrade = data?.last_trade_price ? parseFloat(data.last_trade_price) : null;
  const topBid = bids[0] ? parseFloat(bids[0].price) : null;
  const topAsk = asks[0] ? parseFloat(asks[0].price) : null;
  const spread = topBid != null && topAsk != null ? ((topAsk - topBid) * 100).toFixed(1) : null;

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

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header */}
      <div className="flex items-center justify-between px-2 py-1.5 border-b border-white/5">
        <span className={cn('text-[10px] font-bold', accentClass)}>
          Trade {label}
        </span>
        <div className="text-[9px] text-muted truncate ml-1">
          {lastTrade != null && <span>Last: {(lastTrade * 100).toFixed(1)}c</span>}
        </div>
      </div>

      {/* Column headers */}
      <div className="grid grid-cols-3 px-2 py-1 text-[8px] font-bold text-muted uppercase tracking-wider border-b border-white/5">
        <span>Price</span>
        <span className="text-right">Size</span>
        <span className="text-right">Total</span>
      </div>

      {/* Scrollable book */}
      <div className="flex-1 overflow-y-auto min-h-0">
        {/* Asks */}
        <div className="divide-y divide-white/[0.02]">
          {asksWithTotal.slice(0, 8).map((a, i) => (
            <div key={`a-${i}`} className="grid grid-cols-3 px-2 py-0.5 text-[10px] font-mono bg-danger/[0.04] hover:bg-danger/[0.08]">
              <span className="text-danger">{(parseFloat(a.price) * 100).toFixed(1)}c</span>
              <span className="text-right text-white">{fmtSize(a.size)}</span>
              <span className="text-right text-muted">${fmtTotal(a.total)}</span>
            </div>
          ))}
        </div>

        {/* Spread */}
        <div className="px-2 py-1.5 bg-white/[0.03] border-y border-white/10 flex items-center justify-between">
          <span className={cn('text-[9px] font-bold', accentClass)}>
            {lastTrade != null ? `${(lastTrade * 100).toFixed(1)}c` : '—'}
          </span>
          <span className="text-[8px] text-muted">
            {spread ? `${spread}c spread` : ''}
          </span>
        </div>

        {/* Bids */}
        <div className="divide-y divide-white/[0.02]">
          {bidsWithTotal.slice(0, 8).map((b, i) => (
            <div key={`b-${i}`} className={cn('grid grid-cols-3 px-2 py-0.5 text-[10px] font-mono hover:opacity-80', `${bgClass}/[0.04]`)}>
              <span className={accentClass}>{(parseFloat(b.price) * 100).toFixed(1)}c</span>
              <span className="text-right text-white">{fmtSize(b.size)}</span>
              <span className="text-right text-muted">${fmtTotal(b.total)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function fmtSize(s: string): string {
  const n = parseFloat(s);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return n.toFixed(2);
}

function fmtTotal(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toFixed(2);
}

/* ══════════════════════════════════════════════════════════════════
   CHART TAB
   ══════════════════════════════════════════════════════════════════ */

function ChartTab({ tokenId }: { tokenId: string }) {
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [interval, setInterval_] = useState<Interval>('1w');
  const [hover, setHover] = useState<{ x: number; y: number; point: HistoryPoint } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    setLoading(true);
    fetch(`/api/polymarket/history?token_id=${encodeURIComponent(tokenId)}&interval=${interval}`)
      .then(r => r.json())
      .then(d => setHistory(d.history || []))
      .catch(() => setHistory([]))
      .finally(() => setLoading(false));
  }, [tokenId, interval]);

  const INTERVALS: Interval[] = ['1h', '6h', '1d', '1w', '1m', 'max'];

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-xs text-muted animate-pulse">Loading chart...</div>
      </div>
    );
  }

  if (history.length < 2) {
    return (
      <div className="flex flex-col h-full">
        <IntervalSelector intervals={INTERVALS} active={interval} onChange={setInterval_} />
        <div className="flex-1 flex items-center justify-center text-xs text-muted">
          Not enough data for this interval.
        </div>
      </div>
    );
  }

  // Chart dimensions
  const W = 400;
  const H = 200;
  const PAD = { top: 10, right: 10, bottom: 25, left: 40 };
  const cw = W - PAD.left - PAD.right;
  const ch = H - PAD.top - PAD.bottom;

  const minT = history[0].t;
  const maxT = history[history.length - 1].t;
  const minP = Math.min(...history.map(h => h.p));
  const maxP = Math.max(...history.map(h => h.p));
  const pRange = maxP - minP || 0.01;

  const toX = (t: number) => PAD.left + ((t - minT) / (maxT - minT || 1)) * cw;
  const toY = (p: number) => PAD.top + ch - ((p - minP) / pRange) * ch;

  const pathD = history.map((h, i) => `${i === 0 ? 'M' : 'L'}${toX(h.t).toFixed(1)},${toY(h.p).toFixed(1)}`).join(' ');

  // Gradient fill path
  const fillD = pathD + ` L${toX(maxT).toFixed(1)},${(PAD.top + ch).toFixed(1)} L${toX(minT).toFixed(1)},${(PAD.top + ch).toFixed(1)} Z`;

  // Y-axis labels (5 ticks)
  const yTicks = Array.from({ length: 5 }, (_, i) => minP + (pRange * i) / 4);

  // X-axis labels (3 ticks)
  const tRange = maxT - minT || 1;
  const xTicks = [minT, minT + tRange / 2, maxT];

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * W;
    // Find closest point
    let closest = history[0];
    let closestDist = Infinity;
    for (const h of history) {
      const d = Math.abs(toX(h.t) - mx);
      if (d < closestDist) { closestDist = d; closest = h; }
    }
    setHover({ x: toX(closest.t), y: toY(closest.p), point: closest });
  };

  return (
    <div className="flex flex-col h-full">
      <IntervalSelector intervals={INTERVALS} active={interval} onChange={setInterval_} />

      <div className="flex-1 px-2 py-1 min-h-0">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-full"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHover(null)}
        >
          <defs>
            <linearGradient id="chartGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0093fd" stopOpacity="0.3" />
              <stop offset="100%" stopColor="#0093fd" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Grid lines */}
          {yTicks.map((p, i) => (
            <line key={`yg-${i}`} x1={PAD.left} y1={toY(p)} x2={W - PAD.right} y2={toY(p)} stroke="rgba(255,255,255,0.06)" strokeWidth="0.5" />
          ))}

          {/* Y-axis labels */}
          {yTicks.map((p, i) => (
            <text key={`yl-${i}`} x={PAD.left - 4} y={toY(p) + 3} textAnchor="end" fill="rgba(255,255,255,0.4)" fontSize="8">
              {(p * 100).toFixed(0)}c
            </text>
          ))}

          {/* X-axis labels */}
          {xTicks.map((t, i) => (
            <text key={`xl-${i}`} x={toX(t)} y={H - 4} textAnchor="middle" fill="rgba(255,255,255,0.4)" fontSize="8">
              {new Date(t * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
            </text>
          ))}

          {/* Fill area */}
          <path d={fillD} fill="url(#chartGrad)" />

          {/* Line */}
          <path d={pathD} fill="none" stroke="#0093fd" strokeWidth="1.5" />

          {/* Hover indicator */}
          {hover && (
            <>
              <line x1={hover.x} y1={PAD.top} x2={hover.x} y2={PAD.top + ch} stroke="rgba(255,255,255,0.2)" strokeWidth="0.5" strokeDasharray="3,3" />
              <circle cx={hover.x} cy={hover.y} r="3" fill="#0093fd" stroke="#fff" strokeWidth="1" />
            </>
          )}
        </svg>
      </div>

      {/* Hover tooltip */}
      {hover && (
        <div className="px-3 py-1.5 border-t border-white/5 flex items-center justify-between text-[10px]">
          <span className="text-muted">
            {new Date(hover.point.t * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </span>
          <span className="font-mono font-bold text-accent">
            {(hover.point.p * 100).toFixed(1)}c
          </span>
        </div>
      )}
    </div>
  );
}

function IntervalSelector({ intervals, active, onChange }: { intervals: Interval[]; active: Interval; onChange: (i: Interval) => void }) {
  return (
    <div className="flex items-center gap-1 px-3 py-2 border-b border-white/5">
      {intervals.map((iv) => (
        <button
          key={iv}
          onClick={() => onChange(iv)}
          className={cn(
            'px-2 py-0.5 rounded text-[10px] font-bold uppercase transition-colors',
            active === iv
              ? 'bg-accent/20 text-accent'
              : 'text-muted hover:text-white'
          )}
        >
          {iv === 'max' ? 'ALL' : iv.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════
   RESOLUTION TAB
   ══════════════════════════════════════════════════════════════════ */

function ResolutionTab({ market, eventSlug }: { market: MarketDetailPanelProps['market']; eventSlug: string }) {
  return (
    <div className="p-4 overflow-y-auto h-full space-y-4">
      {/* Status */}
      <div className="flex items-center gap-2">
        <span className={cn(
          'px-2 py-0.5 rounded text-[10px] font-bold border',
          market.closed
            ? 'bg-danger/20 text-danger border-danger/30'
            : market.active
            ? 'bg-accent/20 text-accent border-accent/30'
            : 'bg-white/10 text-muted border-white/10'
        )}>
          {market.closed ? 'CLOSED' : market.active ? 'ACTIVE' : 'INACTIVE'}
        </span>
        {market.endDate && (
          <span className="text-[10px] text-muted">Ends {formatDate(market.endDate)}</span>
        )}
      </div>

      {/* Description */}
      {market.description && (
        <div>
          <h3 className="text-[10px] font-bold text-muted uppercase tracking-wider mb-1">Description</h3>
          <p className="text-xs text-white/80 leading-relaxed whitespace-pre-wrap">{market.description}</p>
        </div>
      )}

      {/* Resolution source */}
      {market.resolutionSource && (
        <div>
          <h3 className="text-[10px] font-bold text-muted uppercase tracking-wider mb-1">Resolution Source</h3>
          <p className="text-xs text-white/80 leading-relaxed">{market.resolutionSource}</p>
        </div>
      )}

      {/* Market details */}
      <div>
        <h3 className="text-[10px] font-bold text-muted uppercase tracking-wider mb-2">Market Details</h3>
        <div className="space-y-1.5 text-xs">
          <div className="flex justify-between">
            <span className="text-muted">Volume</span>
            <span className="text-white font-mono">{formatVol(market.volume)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">End Date</span>
            <span className="text-white font-mono">{formatDate(market.endDate)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Market ID</span>
            <span className="text-white/50 font-mono text-[10px] truncate max-w-[150px]">{market.id}</span>
          </div>
        </div>
      </div>

      {/* Link to Polymarket */}
      <a
        href={`https://polymarket.com/event/${eventSlug}`}
        target="_blank"
        rel="noopener noreferrer"
        className="block w-full text-center py-2 rounded-lg text-xs font-bold bg-accent/20 text-accent border border-accent/30 hover:bg-accent/30 transition-colors"
      >
        View on Polymarket
      </a>
    </div>
  );
}
