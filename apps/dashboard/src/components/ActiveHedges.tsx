'use client';

import { formatCurrency } from '@/lib/utils';

// New multi-order position structure
interface Position {
  side: 'UP' | 'DOWN';
  totalShares: number;
  avgPrice: number;
  totalCost: number;
  orderCount: number;
  bestPrice: number;
  lastPrice: number;
}

interface MarketPosition {
  marketSlug: string;
  upPosition: Position;
  downPosition: Position;
  totalCost: number;
  profitIfUp: number;
  profitIfDown: number;
  totalOrders: number;
  isActive: boolean;
}

interface ActiveHedgesProps {
  positions?: MarketPosition;
  marketSlug?: string;
  upShares?: number;
  upAvgPrice?: number;
  downShares?: number;
  downAvgPrice?: number;
  profitIfUp?: number;
  profitIfDown?: number;
  totalOrders?: number;
  className?: string;
  timeLeft?: number;
  // Live WebSocket prices for unrealized P&L
  upCurrentBid?: number;
  downCurrentBid?: number;
  // Legacy props for compatibility
  hedges?: any[];
  emergencyHedge?: boolean;
  emergencySell?: boolean;
}

export function ActiveHedges({
  positions,
  marketSlug = '',
  upShares = 0,
  upAvgPrice = 0,
  downShares = 0,
  downAvgPrice = 0,
  profitIfUp = 0,
  profitIfDown = 0,
  totalOrders = 0,
  className = '',
  timeLeft = 0,
  upCurrentBid = 0,
  downCurrentBid = 0,
  hedges = [],
}: ActiveHedgesProps) {
  // Calculate derived values
  const upCost = upShares * upAvgPrice;
  const downCost = downShares * downAvgPrice;
  const totalCost = upCost + downCost;
  const hasPosition = upShares > 0 || downShares > 0;
  
  // Calculate LIVE unrealized P&L based on current bid prices
  // If we sold now, we'd get bid price * shares
  const upCurrentValue = upShares * (upCurrentBid || upAvgPrice);
  const downCurrentValue = downShares * (downCurrentBid || downAvgPrice);
  const totalCurrentValue = upCurrentValue + downCurrentValue;
  const unrealizedPnL = totalCurrentValue - totalCost;
  const unrealizedPnLPercent = totalCost > 0 ? (unrealizedPnL / totalCost) * 100 : 0;
  
  // Individual leg unrealized P&L
  const upUnrealizedPnL = upCurrentValue - upCost;
  const downUnrealizedPnL = downCurrentValue - downCost;
  
  // Determine which outcome is favorable
  const upPayoff = upShares * 1.0;
  const downPayoff = downShares * 1.0;
  const actualProfitIfUp = upPayoff - totalCost;
  const actualProfitIfDown = downPayoff - totalCost;
  
  // Use passed values or calculated
  const displayProfitIfUp = profitIfUp !== 0 ? profitIfUp : actualProfitIfUp;
  const displayProfitIfDown = profitIfDown !== 0 ? profitIfDown : actualProfitIfDown;
  
  const isBullish = upShares > downShares;
  const ratio = upShares > 0 && downShares > 0 
    ? (Math.max(upShares, downShares) / Math.min(upShares, downShares)).toFixed(1)
    : '—';

  // Get slug from legacy hedges if not provided
  const slug = marketSlug || (hedges && hedges.length > 0 ? hedges[0]?.marketSlug : '');

  return (
    <div className={`rounded-xl border border-border bg-card p-4 ${className}`}>
      {/* Header */}
      <div className="flex items-center gap-2 mb-4">
        <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-500/20 to-purple-500/20 border border-blue-500/30 flex items-center justify-center">
          <svg className="w-4 h-4 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
          </svg>
        </div>
        <div className="flex-1">
          <h3 className="text-sm font-semibold text-white">Active Position</h3>
          <p className="text-[10px] text-muted">
            {hasPosition 
              ? `${totalOrders} orders • Building position`
              : 'Waiting for opportunities...'
            }
          </p>
        </div>
        {slug && (
          <a
            href={`https://polymarket.com/event/${slug}`}
            target="_blank"
            rel="noopener noreferrer"
            className="group shrink-0 px-3 py-1.5 rounded-lg bg-gradient-to-br from-blue-500/20 to-purple-500/10 border border-blue-500/30 hover:from-blue-500/30 hover:to-purple-500/20 hover:border-blue-500/50 transition-all duration-200"
          >
            <div className="text-[9px] text-muted uppercase mb-0.5">View Market</div>
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[10px] text-blue-400 group-hover:text-blue-300 transition-colors">
                {slug.length > 20 ? slug.slice(0, 18) + '...' : slug}
              </span>
              <svg className="w-3 h-3 text-blue-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
              </svg>
            </div>
          </a>
        )}
      </div>

      {/* Position Cards */}
      <div className="grid grid-cols-2 gap-3 mb-4">
        {/* UP Position */}
        <div className={`rounded-lg p-3 border transition-all duration-300 ${
          upShares > 0 
            ? 'bg-gradient-to-br from-emerald-500/10 to-emerald-500/5 border-emerald-500/30' 
            : 'bg-white/[0.02] border-white/10'
        }`}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5">
              <span className="text-emerald-400 text-lg">▲</span>
              <span className="text-xs font-bold text-white">UP</span>
            </div>
            {upShares > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[9px] font-bold">
                ACTIVE
              </span>
            )}
          </div>
          
          <div className="space-y-1">
            <div className="flex justify-between items-baseline">
              <span className="text-[10px] text-muted">Shares</span>
              <span className={`text-sm font-bold font-mono ${upShares > 0 ? 'text-white' : 'text-muted'}`}>
                {upShares > 0 ? upShares.toLocaleString() : '—'}
              </span>
            </div>
            <div className="flex justify-between items-baseline">
              <span className="text-[10px] text-muted">Avg Price</span>
              <span className={`text-xs font-mono ${upShares > 0 ? 'text-emerald-400' : 'text-muted'}`}>
                {upShares > 0 ? `$${upAvgPrice.toFixed(2)}` : '—'}
              </span>
            </div>
            {upShares > 0 && upCurrentBid > 0 && (
              <div className="flex justify-between items-baseline">
                <span className="text-[10px] text-muted">Live Bid</span>
                <span className={`text-xs font-mono ${upCurrentBid >= upAvgPrice ? 'text-emerald-400' : 'text-rose-400'}`}>
                  ${upCurrentBid.toFixed(2)} <span className="text-[9px]">({upUnrealizedPnL >= 0 ? '+' : ''}{formatCurrency(upUnrealizedPnL)})</span>
                </span>
              </div>
            )}
            <div className="flex justify-between items-baseline">
              <span className="text-[10px] text-muted">Cost</span>
              <span className={`text-xs font-mono ${upShares > 0 ? 'text-white/70' : 'text-muted'}`}>
                {upShares > 0 ? formatCurrency(upCost) : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* DOWN Position */}
        <div className={`rounded-lg p-3 border transition-all duration-300 ${
          downShares > 0 
            ? 'bg-gradient-to-br from-rose-500/10 to-rose-500/5 border-rose-500/30' 
            : 'bg-white/[0.02] border-white/10'
        }`}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5">
              <span className="text-rose-400 text-lg">▼</span>
              <span className="text-xs font-bold text-white">DOWN</span>
            </div>
            {downShares > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-400 text-[9px] font-bold">
                ACTIVE
              </span>
            )}
          </div>
          
          <div className="space-y-1">
            <div className="flex justify-between items-baseline">
              <span className="text-[10px] text-muted">Shares</span>
              <span className={`text-sm font-bold font-mono ${downShares > 0 ? 'text-white' : 'text-muted'}`}>
                {downShares > 0 ? downShares.toLocaleString() : '—'}
              </span>
            </div>
            <div className="flex justify-between items-baseline">
              <span className="text-[10px] text-muted">Avg Price</span>
              <span className={`text-xs font-mono ${downShares > 0 ? 'text-rose-400' : 'text-muted'}`}>
                {downShares > 0 ? `$${downAvgPrice.toFixed(2)}` : '—'}
              </span>
            </div>
            {downShares > 0 && downCurrentBid > 0 && (
              <div className="flex justify-between items-baseline">
                <span className="text-[10px] text-muted">Live Bid</span>
                <span className={`text-xs font-mono ${downCurrentBid >= downAvgPrice ? 'text-emerald-400' : 'text-rose-400'}`}>
                  ${downCurrentBid.toFixed(2)} <span className="text-[9px]">({downUnrealizedPnL >= 0 ? '+' : ''}{formatCurrency(downUnrealizedPnL)})</span>
                </span>
              </div>
            )}
            <div className="flex justify-between items-baseline">
              <span className="text-[10px] text-muted">Cost</span>
              <span className={`text-xs font-mono ${downShares > 0 ? 'text-white/70' : 'text-muted'}`}>
                {downShares > 0 ? formatCurrency(downCost) : '—'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Summary Section */}
      <div className="rounded-lg bg-white/[0.02] border border-white/10 p-3 space-y-3">
        {/* Total Investment */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-5 h-5 rounded bg-blue-500/20 flex items-center justify-center">
              <span className="text-blue-400 text-[10px]">💰</span>
            </div>
            <span className="text-[11px] text-muted">Total Invested</span>
          </div>
          <span className={`text-sm font-bold font-mono ${hasPosition ? 'text-white' : 'text-muted'}`}>
            {hasPosition ? formatCurrency(totalCost) : '—'}
          </span>
        </div>

        {/* LIVE Unrealized P&L */}
        {hasPosition && (upCurrentBid > 0 || downCurrentBid > 0) && (
          <div className={`flex items-center justify-between p-2 rounded-lg ${
            unrealizedPnL >= 0 
              ? 'bg-emerald-500/10 border border-emerald-500/20' 
              : 'bg-rose-500/10 border border-rose-500/20'
          }`}>
            <div className="flex items-center gap-2">
              <div className={`w-5 h-5 rounded flex items-center justify-center ${
                unrealizedPnL >= 0 ? 'bg-emerald-500/20' : 'bg-rose-500/20'
              }`}>
                <span className="text-[10px]">📈</span>
              </div>
              <div>
                <span className="text-[11px] text-white font-medium">Live P&L</span>
                <span className="text-[9px] text-muted ml-1">(if sold now)</span>
              </div>
            </div>
            <div className="text-right">
              <span className={`text-base font-bold font-mono ${
                unrealizedPnL >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}>
                {unrealizedPnL >= 0 ? '+' : ''}{formatCurrency(unrealizedPnL)}
              </span>
              <span className={`text-[10px] font-mono ml-1 ${
                unrealizedPnLPercent >= 0 ? 'text-emerald-400/70' : 'text-rose-400/70'
              }`}>
                ({unrealizedPnLPercent >= 0 ? '+' : ''}{unrealizedPnLPercent.toFixed(1)}%)
              </span>
            </div>
          </div>
        )}

        {/* Position Ratio */}
        {hasPosition && upShares > 0 && downShares > 0 && (
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-5 h-5 rounded bg-purple-500/20 flex items-center justify-center">
                <span className="text-purple-400 text-[10px]">⚖️</span>
              </div>
              <span className="text-[11px] text-muted">Position Ratio</span>
            </div>
            <span className={`text-sm font-bold font-mono ${isBullish ? 'text-emerald-400' : 'text-rose-400'}`}>
              {isBullish ? `${ratio}:1 UP` : `${ratio}:1 DOWN`}
            </span>
          </div>
        )}

        {/* Divider */}
        <div className="border-t border-white/10"></div>

        {/* Outcome Scenarios */}
        <div className="grid grid-cols-2 gap-3">
          {/* If BTC UP */}
          <div className={`rounded-lg p-2.5 text-center ${
            displayProfitIfUp >= 0 
              ? 'bg-emerald-500/10 border border-emerald-500/20' 
              : 'bg-rose-500/10 border border-rose-500/20'
          }`}>
            <div className="text-[9px] text-muted uppercase tracking-wide mb-1">If BTC ▲</div>
            <div className={`text-base font-bold font-mono ${
              !hasPosition ? 'text-muted' : displayProfitIfUp >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}>
              {hasPosition 
                ? (displayProfitIfUp >= 0 ? '+' : '') + formatCurrency(displayProfitIfUp)
                : '—'
              }
            </div>
            {hasPosition && (
              <div className="text-[9px] text-muted mt-0.5">
                Payout: {formatCurrency(upShares)}
              </div>
            )}
          </div>

          {/* If BTC DOWN */}
          <div className={`rounded-lg p-2.5 text-center ${
            displayProfitIfDown >= 0 
              ? 'bg-emerald-500/10 border border-emerald-500/20' 
              : 'bg-rose-500/10 border border-rose-500/20'
          }`}>
            <div className="text-[9px] text-muted uppercase tracking-wide mb-1">If BTC ▼</div>
            <div className={`text-base font-bold font-mono ${
              !hasPosition ? 'text-muted' : displayProfitIfDown >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}>
              {hasPosition 
                ? (displayProfitIfDown >= 0 ? '+' : '') + formatCurrency(displayProfitIfDown)
                : '—'
              }
            </div>
            {hasPosition && (
              <div className="text-[9px] text-muted mt-0.5">
                Payout: {formatCurrency(downShares)}
              </div>
            )}
          </div>
        </div>

        {/* Best/Worst Case Summary */}
        {hasPosition && (
          <div className="flex items-center justify-center gap-2 pt-1">
            <span className={`px-2 py-1 rounded-full text-[10px] font-bold ${
              displayProfitIfUp >= 0 && displayProfitIfDown >= 0
                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                : displayProfitIfUp >= 0 || displayProfitIfDown >= 0
                  ? 'bg-yellow-500/20 text-yellow-400 border border-yellow-500/30'
                  : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
            }`}>
              {displayProfitIfUp >= 0 && displayProfitIfDown >= 0
                ? '✓ HEDGED - PROFIT GUARANTEED'
                : displayProfitIfUp >= 0 || displayProfitIfDown >= 0
                  ? `✓ FAVORING ${displayProfitIfUp > displayProfitIfDown ? 'UP' : 'DOWN'}`
                  : '⚠️ BUILDING POSITION'
              }
            </span>
          </div>
        )}
      </div>

      {/* Loading State */}
      {!hasPosition && (
        <div className="mt-3 flex items-center justify-center gap-2 py-3 rounded-lg bg-yellow-500/5 border border-yellow-500/20">
          <div className="w-4 h-4 border-2 border-yellow-400/30 border-t-yellow-400 rounded-full animate-spin"></div>
          <span className="text-[11px] text-yellow-400 font-medium">
            Scanning for entry opportunities...
          </span>
        </div>
      )}

      {/* Time Left */}
      {timeLeft > 0 && (
        <div className="mt-3 flex items-center justify-center">
          <span className="text-[10px] text-muted">
            ⏱️ {Math.floor(timeLeft / 60)}:{(timeLeft % 60).toString().padStart(2, '0')} until resolution
          </span>
        </div>
      )}
    </div>
  );
}
