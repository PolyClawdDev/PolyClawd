'use client';

import { cn, formatDate, formatCurrency } from '@/lib/utils';
import Image from 'next/image';

interface Trade {
  id: string;
  timestamp: string;
  leg: number;
  side: string;
  shares: number;
  price: number;
  cost: number;
  cashAfter: number;
  pnl?: number;
  marketSlug?: string;
  market_slug?: string;
}

interface TradesTableProps {
  trades: Trade[];
  walletBalance?: number;  // Current wallet balance to calculate Cash After
  className?: string;
}

export function TradesTable({ trades, walletBalance = 0, className }: TradesTableProps) {
  // Calculate P&L and cashAfter for trades
  // Work backwards from current wallet balance to compute Cash After for each trade
  const tradesWithData = (() => {
    // First pass: compute P&L for leg 2 trades if not provided
    const tradesWithPnL = trades.map((trade, index) => {
      let pnl: number | undefined = trade.pnl;
      
      if (trade.leg === 2 && (pnl === undefined || pnl === null || pnl === 0)) {
        // Find the matching Leg 1 trade (previous trade with leg === 1)
        const leg1Trade = trades.slice(index + 1).find(t => t.leg === 1);
        if (leg1Trade) {
          // P&L = (1.0 - leg1_price - leg2_price) * shares
          pnl = (1.0 - leg1Trade.price - trade.price) * trade.shares;
        }
      }
      
      return { ...trade, pnl };
    });
    
    // Second pass: calculate Cash After by working backwards from current wallet balance
    // Trades are sorted newest first, so we start with current balance and work backwards
    let runningCash = walletBalance;
    
    // Work through trades from newest to oldest
    const withCash = tradesWithPnL.map((trade) => {
      const cashAfter = runningCash;  // This trade's Cash After is the current running balance
      
      // To get the balance BEFORE this trade, we undo the trade effect:
      // - Add back the cost (trade spent this money)
      // - For leg 2, subtract the settlement payout (trade received shares * $1)
      runningCash += (trade.cost || 0);
      if (trade.leg === 2) {
        runningCash -= trade.shares;  // Undo settlement payout
      }
      
      return { ...trade, cashAfter };
    });
    
    return withCash;
  })();

  return (
    <div className={cn('bg-card border border-border rounded-lg shadow-card overflow-hidden', className)}>
      <div className="px-4 py-3 border-b border-border">
        <h3 className="text-lg font-semibold">Recent Trades</h3>
      </div>
      
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border bg-black/20">
              <th className="px-4 py-3 text-left text-muted font-medium">Time</th>
              <th className="px-4 py-3 text-center text-muted font-medium">Market</th>
              <th className="px-4 py-3 text-left text-muted font-medium">Leg</th>
              <th className="px-4 py-3 text-left text-muted font-medium">Side</th>
              <th className="px-4 py-3 text-right text-muted font-medium">Shares</th>
              <th className="px-4 py-3 text-right text-muted font-medium">Price</th>
              <th className="px-4 py-3 text-right text-muted font-medium">Cost</th>
              <th className="px-4 py-3 text-right text-muted font-medium">Cash After</th>
              <th className="px-4 py-3 text-right text-muted font-medium">P&L</th>
            </tr>
          </thead>
          <tbody>
            {tradesWithData.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-muted">
                  No trades yet
                </td>
              </tr>
            ) : (
              tradesWithData.map((trade) => {
                const slug = trade.marketSlug || trade.market_slug || '';
                const isBTC = slug.toLowerCase().startsWith('btc');
                const isSOL = slug.toLowerCase().startsWith('sol');
                
                return (
                <tr
                  key={trade.id}
                  className="border-b border-border/50 hover:bg-white/5 transition-colors"
                >
                  <td className="px-4 py-3 font-mono text-xs">
                    {formatDate(trade.timestamp)}
                  </td>
                  <td className="px-4 py-3 text-center">
                    {isBTC ? (
                      <Image src="/btc-logo.png" alt="BTC" width={20} height={20} className="rounded-full inline-block" />
                    ) : isSOL ? (
                      <Image src="/SOL.png" alt="SOL" width={20} height={20} className="rounded-full inline-block" />
                    ) : (
                      <span className="text-muted text-xs">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className={cn(
                      "px-2 py-0.5 rounded font-mono",
                      trade.leg === 1 ? "bg-yellow-500/20 text-yellow-400" : "bg-accent/20 text-accent"
                    )}>
                      L{trade.leg}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        'px-2 py-0.5 rounded font-mono font-medium',
                        trade.side === 'UP'
                          ? 'bg-accent/20 text-accent'
                          : 'bg-danger/20 text-danger'
                      )}
                    >
                      {trade.side}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-right">
                    {trade.shares.toFixed(0)}
                  </td>
                  <td className="px-4 py-3 font-mono text-right">
                    ${trade.price.toFixed(4)}
                  </td>
                  <td className="px-4 py-3 font-mono text-right">
                    {formatCurrency(trade.cost)}
                  </td>
                  <td className="px-4 py-3 font-mono text-right text-muted">
                    {formatCurrency(trade.cashAfter)}
                  </td>
                  <td className="px-4 py-3 font-mono text-right">
                    {trade.pnl !== undefined ? (
                      <span className={cn(
                        "font-bold",
                        trade.pnl > 0 ? "text-accent" : trade.pnl < 0 ? "text-danger" : "text-muted"
                      )}>
                        {trade.pnl >= 0 ? '+' : ''}{formatCurrency(trade.pnl)}
                      </span>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                </tr>
              );})
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
