'use client';

import { formatCurrency } from '@/lib/utils';

interface Position {
  side: 'UP' | 'DOWN';
  shares: number;
  entryPrice: number;
  unrealizedPnl: number;
  stopLoss: number;
  entryTime?: string;
  holdSeconds?: number;
  maxHoldSeconds?: number;
}

interface TradeRecord {
  timestamp: string;
  side: 'UP' | 'DOWN';
  entryPrice: number;
  exitPrice: number;
  shares: number;
  pnl: number;
  reason: string;
  isWin: boolean;
}

interface DirectionalStatusProps {
  market?: string;
  timeLeft?: number;
  btcPrice?: number;
  btcOpen?: number;
  btcDelta?: number;
  sigma1s?: number;
  pUp?: number;
  pDown?: number;
  zScore?: number;
  confidence?: number;
  upFee?: number;
  downFee?: number;
  totalTrades?: number;
  winRate?: number;
  totalPnl?: number;
  profitFactor?: number;
  currentDrawdown?: number;
  makerEntries?: number;
  takerEntries?: number;
  upBid?: number;
  upAsk?: number;
  downBid?: number;
  downAsk?: number;
  position?: Position | null;
  recentTrades?: TradeRecord[];
  isConnected?: boolean;
  className?: string;
}

const MAX_BET_USDC = 50;
const P_UP_BULL = 0.55;
const P_UP_BEAR = 0.45;

function computeStreak(trades: TradeRecord[]): number {
  if (!trades.length) return 0;
  let streak = 0;
  for (let i = trades.length - 1; i >= 0; i--) {
    if (trades[i].isWin) streak++;
    else break;
  }
  if (streak > 0) return streak;
  for (let i = trades.length - 1; i >= 0; i--) {
    if (!trades[i].isWin) streak--;
    else break;
  }
  return streak;
}

export function DirectionalStatus({
  market = '',
  timeLeft = 0,
  btcPrice = 0,
  btcDelta = 0,
  pUp = 0.5,
  confidence = 0,
  totalTrades = 0,
  winRate = 0,
  totalPnl = 0,
  upBid = 0,
  upAsk = 0,
  downBid = 0,
  downAsk = 0,
  position = null,
  recentTrades = [],
  className = '',
}: DirectionalStatusProps) {
  const upSpread = upAsk && upBid ? upAsk - upBid : 0;
  const downSpread = downAsk && downBid ? downAsk - downBid : 0;

  const signal = pUp >= P_UP_BULL ? 'UP' : pUp <= P_UP_BEAR ? 'DOWN' : 'SKIP';
  const confidencePct = Math.round((confidence || Math.abs(pUp - 0.5) * 200) * 10) / 10;
  const streak = computeStreak(recentTrades);

  const minutes = Math.floor(timeLeft / 60);
  const seconds = timeLeft % 60;
  const timeStr = `${minutes}:${seconds.toString().padStart(2, '0')}`;

  return (
    <div className={`rounded-xl border border-border bg-card overflow-hidden ${className}`}>
      {/* Header */}
      <div className="bg-card p-4 border-b border-accent/20">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-bold text-white">Directional Bot</div>
            <div className="text-[10px] text-purple-300/70">
              Max bet ${MAX_BET_USDC} | Hold to resolution
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs text-muted uppercase tracking-wide">Window</div>
            <div className={`text-2xl font-bold font-mono ${
              timeLeft < 60 ? 'text-danger animate-pulse' : timeLeft < 90 ? 'text-warning' : 'text-accent'
            }`}>
              {timeStr}
            </div>
          </div>
        </div>
        <div className="mt-3 pt-3 border-t border-purple-500/20 grid grid-cols-2 gap-2 text-center">
          <div className="bg-black/30 rounded-lg px-2 py-1.5">
            <div className="text-[9px] text-muted uppercase">Max bet</div>
            <div className="text-xs font-bold text-white">$50</div>
          </div>
          <div className="bg-black/30 rounded-lg px-2 py-1.5">
            <div className="text-[9px] text-muted uppercase">Hold</div>
            <div className="text-xs font-bold text-white">To resolution</div>
          </div>
        </div>
      </div>

      {/* BTC */}
      <div className="px-4 py-2 bg-black/20 border-b border-white/5 flex items-center justify-between">
        <span className="text-sm font-mono font-bold text-white">
          BTC/USDT ${btcPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
        <span className={`text-xs font-mono ${btcDelta > 0 ? 'text-accent' : btcDelta < 0 ? 'text-danger' : 'text-white/60'}`}>
          {btcDelta > 0 ? '+' : ''}{btcDelta.toFixed(1)} bps
        </span>
      </div>

      {/* Signal & Confidence */}
      <div className="p-4">
        <div className="flex items-center justify-between mb-3">
          <span className="text-sm font-bold text-white">Signal</span>
          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
            signal === 'UP' ? 'bg-accent/20 text-accent border border-accent/30' :
            signal === 'DOWN' ? 'bg-danger/20 text-danger border border-danger/30' :
            'bg-white/10 text-muted border border-white/10'
          }`}>
            {signal}
          </span>
        </div>
        <div className="flex items-center justify-between mb-3">
          <span className="text-sm font-bold text-white">Confidence</span>
          <span className="text-sm font-mono text-white">{confidencePct}%</span>
        </div>

        {/* Orderbook UP / DOWN */}
        <div className="grid grid-cols-2 gap-3 mt-3">
          <div className="rounded-lg p-3 border bg-black/20 border-white/10">
            <div className="text-xs font-bold text-accent mb-2">UP</div>
            <div className="flex justify-between text-[10px]">
              <span className="text-muted">Bid</span>
              <span className="font-mono text-accent">${upBid?.toFixed(2) ?? '0.00'}</span>
            </div>
            <div className="flex justify-between text-[10px]">
              <span className="text-muted">Ask</span>
              <span className="font-mono text-white">${upAsk?.toFixed(2) ?? '0.00'}</span>
            </div>
            <div className="text-[10px] text-muted mt-1">Spread {(upSpread * 100).toFixed(1)}c</div>
          </div>
          <div className="rounded-lg p-3 border bg-black/20 border-white/10">
            <div className="text-xs font-bold text-danger mb-2">DOWN</div>
            <div className="flex justify-between text-[10px]">
              <span className="text-muted">Bid</span>
              <span className="font-mono text-danger">${downBid?.toFixed(2) ?? '0.00'}</span>
            </div>
            <div className="flex justify-between text-[10px]">
              <span className="text-muted">Ask</span>
              <span className="font-mono text-white">${downAsk?.toFixed(2) ?? '0.00'}</span>
            </div>
            <div className="text-[10px] text-muted mt-1">Spread {(downSpread * 100).toFixed(1)}c</div>
          </div>
        </div>
      </div>

      {/* Active Position */}
      {position && (
        <div className="px-4 pb-4">
          <div className={`rounded-lg p-3 border ${
            position.side === 'UP' ? 'bg-accent/10 border-accent/30' : 'bg-danger/10 border-danger/30'
          }`}>
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-bold text-white">Active Position</span>
              <span className={`text-sm font-bold font-mono ${
                (position.unrealizedPnl || 0) >= 0 ? 'text-accent' : 'text-danger'
              }`}>
                {(position.unrealizedPnl || 0) >= 0 ? '+' : ''}${(position.unrealizedPnl || 0).toFixed(2)}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center text-[10px]">
              <div>
                <div className="text-muted">Side</div>
                <div className="font-bold text-white">{position.side}</div>
              </div>
              <div>
                <div className="text-muted">Entry</div>
                <div className="font-mono text-white">${position.entryPrice.toFixed(2)}</div>
              </div>
              <div>
                <div className="text-muted">Shares</div>
                <div className="font-mono text-white">{position.shares}</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Session Performance */}
      <div className="p-4 border-t border-border bg-gradient-to-b from-transparent to-background">
        <div className="text-sm font-bold text-white mb-3">Session Performance</div>
        <div className="grid grid-cols-4 gap-3">
          <div className="text-center bg-black/20 rounded-lg py-2">
            <div className="text-lg font-bold text-white">{totalTrades}</div>
            <div className="text-[9px] text-muted uppercase">Trades</div>
          </div>
          <div className="text-center bg-black/20 rounded-lg py-2">
            <div className={`text-lg font-bold ${winRate >= 60 ? 'text-accent' : winRate >= 40 ? 'text-warning' : 'text-danger'}`}>
              {winRate.toFixed(0)}%
            </div>
            <div className="text-[9px] text-muted uppercase">Win Rate</div>
          </div>
          <div className="text-center bg-black/20 rounded-lg py-2">
            <div className={`text-lg font-bold font-mono ${totalPnl >= 0 ? 'text-accent' : 'text-danger'}`}>
              {totalPnl >= 0 ? '+' : ''}{formatCurrency(totalPnl)}
            </div>
            <div className="text-[9px] text-muted uppercase">P&L</div>
          </div>
          <div className="text-center bg-black/20 rounded-lg py-2">
            <div className={`text-lg font-bold ${streak >= 0 ? 'text-accent' : 'text-danger'}`}>
              {streak >= 0 ? '+' : ''}{streak}
            </div>
            <div className="text-[9px] text-muted uppercase">Streak</div>
          </div>
        </div>
      </div>

      {market && (
        <div className="px-4 py-2 border-t border-border bg-black/30">
          <a
            href={`https://polymarket.com/event/${market}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-between group"
          >
            <span className="text-[10px] font-mono text-muted truncate">{market}</span>
            <svg className="w-3 h-3 text-muted group-hover:text-white transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
            </svg>
          </a>
        </div>
      )}
    </div>
  );
}
