'use client';

import { cn } from '@/lib/utils';

interface CurrentCycleProps {
  cycle?: {
    active: boolean;
    status: string;
    leg1Side?: string;
    leg1Price?: number;
    leg1Shares?: number;
    leg2Side?: string;
    leg2Price?: number;
    leg2Shares?: number;
    totalCost?: number;
    pnl?: number;
  };
  className?: string;
}

export function CurrentCycle({ cycle, className }: CurrentCycleProps) {
  const formatPrice = (price?: number) => {
    if (price === undefined || price === null) return '—';
    return `$${price.toFixed(4)}`;
  };

  const hasLeg1 = cycle?.leg1Side && cycle?.leg1Price;
  const hasLeg2 = cycle?.leg2Side && cycle?.leg2Price;
  const sum = hasLeg1 && hasLeg2 ? (cycle.leg1Price || 0) + (cycle.leg2Price || 0) : null;

  return (
    <div className={cn('relative overflow-hidden rounded-xl border border-border bg-card p-3', className)}>
      {/* Background decorations */}
      <div className="absolute top-0 right-0 w-24 h-24 bg-blue-500/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2" />
      
      <div className="relative flex items-center justify-between gap-4">
        {/* Left: Icon + Title */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-6 h-6 rounded-lg bg-gradient-to-br from-blue-500/20 to-blue-500/5 border border-blue-500/20 flex items-center justify-center">
            <svg className="w-3 h-3 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">Current Cycle</h3>
            <p className="text-[10px] text-muted">Live arbitrage status</p>
          </div>
        </div>
        
        {/* Middle/Right: Status based on active position */}
        {!hasLeg1 ? (
          // No active position
          <div className="flex items-center gap-3">
            <div className="text-right">
              <div className="text-sm text-muted">No active position</div>
              <div className="text-[10px] text-muted/70">Waiting for entry signal...</div>
            </div>
            <div className="w-2 h-2 rounded-full bg-muted/30 animate-pulse" />
          </div>
        ) : (
          // Has active position - show LEG(s) in bar format
          <div className="flex items-center gap-4 flex-1 justify-end">
            {/* LEG 1 */}
            <div className={cn(
              "flex items-center gap-3 px-3 py-1.5 rounded-lg border",
              cycle.leg1Side === 'UP' 
                ? "bg-accent/10 border-accent/30" 
                : "bg-danger/10 border-danger/30"
            )}>
              <div className="flex items-center gap-1.5">
                <span className={cn(
                  "text-sm font-bold",
                  cycle.leg1Side === 'UP' ? "text-accent" : "text-danger"
                )}>
                  {cycle.leg1Side === 'UP' ? '⬆️' : '⬇️'} LEG 1
                </span>
                {!hasLeg2 && (
                  <span className="text-[9px] text-warning bg-warning/20 px-1.5 py-0.5 rounded">
                    Waiting for hedge
                  </span>
                )}
              </div>
              <div className="flex flex-col items-end">
                <span className={cn(
                  "font-mono font-bold text-sm",
                  cycle.leg1Side === 'UP' ? "text-accent" : "text-danger"
                )}>
                  {formatPrice(cycle.leg1Price)}
                </span>
                <span className="text-[10px] text-muted">
                  {cycle.leg1Shares || 0} shares • ${((cycle.leg1Price || 0) * (cycle.leg1Shares || 0)).toFixed(2)}
                </span>
              </div>
            </div>

            {/* LEG 2 */}
            {hasLeg2 && (
              <div className={cn(
                "flex items-center gap-3 px-3 py-1.5 rounded-lg border",
                cycle.leg2Side === 'UP' 
                  ? "bg-accent/10 border-accent/30" 
                  : "bg-danger/10 border-danger/30"
              )}>
                <span className={cn(
                  "text-sm font-bold",
                  cycle.leg2Side === 'UP' ? "text-accent" : "text-danger"
                )}>
                  {cycle.leg2Side === 'UP' ? '⬆️' : '⬇️'} LEG 2
                </span>
                <div className="flex flex-col items-end">
                  <span className={cn(
                    "font-mono font-bold text-sm",
                    cycle.leg2Side === 'UP' ? "text-accent" : "text-danger"
                  )}>
                    {formatPrice(cycle.leg2Price)}
                  </span>
                  <span className="text-[10px] text-muted">
                    {cycle.leg2Shares || 0} shares • ${((cycle.leg2Price || 0) * (cycle.leg2Shares || 0)).toFixed(2)}
                  </span>
                </div>
              </div>
            )}

            {/* Sum Result */}
            {sum !== null && (
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/5 border border-white/10">
                <span className="text-[10px] text-muted uppercase">Sum</span>
                <span className={cn(
                  "font-mono font-bold text-sm",
                  sum <= 0.99 ? 'text-accent' : sum <= 1.0 ? 'text-warning' : 'text-muted'
                )}>
                  {sum.toFixed(4)}
                </span>
              </div>
            )}

            {/* P&L if complete */}
            {cycle.pnl !== undefined && cycle.status === 'complete' && (
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/5 border border-white/10">
                <span className="text-[10px] text-muted uppercase">P&L</span>
                <span className={cn(
                  "font-mono font-bold text-sm",
                  (cycle.pnl || 0) > 0 ? 'text-accent' : (cycle.pnl || 0) < 0 ? 'text-danger' : 'text-muted'
                )}>
                  {(cycle.pnl || 0) >= 0 ? '+' : ''}${(cycle.pnl || 0).toFixed(2)}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
