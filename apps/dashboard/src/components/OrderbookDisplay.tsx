'use client';

import { cn } from '@/lib/utils';
import { MarketDepth } from './MarketDepth';

interface OrderLevel {
  price: number;
  size: number;
}

interface OrderbookData {
  bids?: OrderLevel[];
  asks?: OrderLevel[];
}

interface OrderbookDisplayProps {
  upAsk?: number;
  downAsk?: number;
  upBid?: number;
  downBid?: number;
  upOrderbook?: OrderbookData | null;
  downOrderbook?: OrderbookData | null;
  slug?: string;
  className?: string;
}

export function OrderbookDisplay({
  upAsk,
  downAsk,
  upBid,
  downBid,
  upOrderbook,
  downOrderbook,
  slug,
  className,
}: OrderbookDisplayProps) {
  // Use incoming data directly - show live updates!
  const stickyUpBids = upOrderbook?.bids?.slice(0, 12) || [];
  const stickyDownBids = downOrderbook?.bids?.slice(0, 12) || [];

  const formatPrice = (price?: number) => {
    if (price === undefined || price === null || price === 0) return '—';
    return price.toFixed(4);
  };

  const formatSize = (size?: number) => {
    if (size === undefined || size === null || size === 0) return '—';
    if (size >= 1000) return `${(size / 1000).toFixed(1)}K`;
    return size.toFixed(0);
  };

  const sum = upAsk && downAsk ? upAsk + downAsk : null;

  // Fixed 12 rows - always render
  const rows = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

  return (
    <div className={cn('relative overflow-hidden rounded-xl border border-border bg-card p-3 h-[616px] flex flex-col', className)}>
      {/* Background decorations */}
      <div className="absolute top-0 right-0 w-24 h-24 bg-accent/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2" />
      <div className="absolute bottom-0 left-0 w-20 h-20 bg-danger/5 rounded-full blur-3xl translate-y-1/2 -translate-x-1/2" />

      {/* Header */}
      <div className="relative flex items-center justify-between mb-3 shrink-0">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-gradient-to-br from-white/10 to-white/5 border border-white/10 flex items-center justify-center">
            <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">Live Orderbook</h3>
            <p className="text-[10px] text-muted">Level 2 Depth</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
          <span className="text-[9px] text-muted">LIVE</span>
        </div>
      </div>

      {/* Best Prices Grid */}
      <div className="relative grid grid-cols-2 gap-2 shrink-0">
        {/* UP Token */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <span className="text-accent text-sm">▲</span>
            <span className="text-xs font-bold text-accent">UP</span>
          </div>
          <div className="bg-gradient-to-br from-accent/15 to-accent/5 border border-accent/20 rounded-lg p-2">
            <div className="text-[9px] text-muted uppercase">Ask</div>
            <div className="text-lg font-mono font-bold text-accent">
              {formatPrice(upAsk)}
            </div>
          </div>
          <div className="bg-white/[0.02] border border-white/5 rounded-lg p-2">
            <div className="text-[9px] text-muted uppercase">Bid</div>
            <div className="text-sm font-mono text-muted">
              {formatPrice(upBid)}
            </div>
          </div>
        </div>

        {/* DOWN Token */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <span className="text-danger text-sm">▼</span>
            <span className="text-xs font-bold text-danger">DOWN</span>
          </div>
          <div className="bg-gradient-to-br from-danger/15 to-danger/5 border border-danger/20 rounded-lg p-2">
            <div className="text-[9px] text-muted uppercase">Ask</div>
            <div className="text-lg font-mono font-bold text-danger">
              {formatPrice(downAsk)}
            </div>
          </div>
          <div className="bg-white/[0.02] border border-white/5 rounded-lg p-2">
            <div className="text-[9px] text-muted uppercase">Bid</div>
            <div className="text-sm font-mono text-muted">
              {formatPrice(downBid)}
            </div>
          </div>
        </div>
      </div>

      {/* Sum indicator */}
      <div className="relative mt-3 pt-3 border-t border-white/5 shrink-0">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[10px] text-muted uppercase">Ask Sum</span>
          <span
            className={cn(
              'font-mono font-bold text-sm',
              sum === null ? 'text-muted' :
                sum <= 0.95 ? 'text-accent' : sum <= 1.0 ? 'text-warning' : 'text-danger'
            )}
          >
            {sum !== null ? sum.toFixed(4) : '—'}
          </span>
        </div>
        <div className="h-1.5 bg-white/5 rounded-full overflow-hidden">
          <div
            className={cn(
              'h-full rounded-full',
              sum === null ? 'bg-muted/20' :
                sum <= 0.95 ? 'bg-gradient-to-r from-accent to-accent/80' :
                  sum <= 1.0 ? 'bg-gradient-to-r from-warning to-yellow-400' :
                    'bg-gradient-to-r from-danger to-red-400'
            )}
            style={{ width: sum !== null ? `${Math.min(100, sum * 100)}%` : '0%' }}
          />
        </div>
      </div>

      {/* Market Depth - Live WebSocket updates */}
      <div className="relative mt-3 pt-3 border-t border-white/5 flex-1 flex flex-col min-h-0">
        <MarketDepth slug={slug} />
      </div>
    </div>
  );
}
