'use client';

import { useMarketDepthWebSocket } from '@/hooks/useMarketDepthWebSocket';

interface MarketDepthProps {
    slug?: string;
}

export function MarketDepth({ slug }: MarketDepthProps) {
    const { depth, isConnected, isLoading, error } = useMarketDepthWebSocket(slug);

    const formatPrice = (price: string) => {
        const num = parseFloat(price);
        if (isNaN(num) || num === 0) return '—';
        return num.toFixed(2);
    };

    const formatSize = (size: string | number) => {
        const num = typeof size === 'string' ? parseFloat(size) : size;
        if (isNaN(num) || num === 0) return '—';
        if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
        return num.toFixed(0);
    };

    // Calculate cumulative sizes for depth bars
    const calculateCumulative = (levels: { price: string; size: string }[]) => {
        let cumulative = 0;
        return levels.map(l => {
            cumulative += parseFloat(l.size) || 0;
            return { ...l, cumulative };
        });
    };

    const upAsksWithCum = calculateCumulative((depth?.upAsks || []).slice(0, 6));
    const upBidsWithCum = calculateCumulative((depth?.upBids || []).slice(0, 6));
    const downAsksWithCum = calculateCumulative((depth?.downAsks || []).slice(0, 6));
    const downBidsWithCum = calculateCumulative((depth?.downBids || []).slice(0, 6));

    const allCumulatives = [
        ...upAsksWithCum.map(l => l.cumulative),
        ...upBidsWithCum.map(l => l.cumulative),
        ...downAsksWithCum.map(l => l.cumulative),
        ...downBidsWithCum.map(l => l.cumulative),
    ].filter(s => !isNaN(s));
    const maxCumulative = Math.max(...allCumulatives, 1);

    const getBarWidth = (cumulative: number) => {
        return Math.min(100, (cumulative / maxCumulative) * 100);
    };

    if (!slug) {
        return (
            <div className="text-[10px] text-muted/50 text-center py-4">
                Select a market to view depth
            </div>
        );
    }

    if (isLoading) {
        return (
            <div className="text-[10px] text-muted/50 text-center py-4 animate-pulse">
                Loading market data...
            </div>
        );
    }

    if (error) {
        return (
            <div className="text-[10px] text-danger/70 text-center py-4">
                {error}
            </div>
        );
    }

    const hasData = (depth?.upBids?.length || 0) > 0 || (depth?.upAsks?.length || 0) > 0 ||
        (depth?.downBids?.length || 0) > 0 || (depth?.downAsks?.length || 0) > 0;

    return (
        <div className="space-y-2">
            {/* Connection Status */}
            <div className="flex items-center justify-between text-[9px]">
                <span className="text-muted/60">Market Depth</span>
                <div className="flex items-center gap-1">
                    <div className={`w-1.5 h-1.5 rounded-full ${isConnected ? 'bg-accent animate-pulse' : 'bg-muted/30'}`} />
                    <span className={isConnected ? 'text-accent/70' : 'text-muted/50'}>
                        {isConnected ? 'LIVE' : 'OFFLINE'}
                    </span>
                </div>
            </div>

            {!hasData ? (
                <div className="text-[10px] text-muted/50 text-center py-6">
                    Waiting for orderbook data...
                </div>
            ) : (
                <div className="grid grid-cols-2 gap-3">
                    {/* UP Token Column */}
                    <div className="space-y-1">
                        <div className="text-[10px] font-bold text-accent text-center pb-1 border-b border-accent/20">
                            ▲ UP
                        </div>

                        {/* Header */}
                        <div className="flex justify-between text-[8px] text-muted/50 px-1">
                            <span>PRICE</span>
                            <span>SIZE</span>
                            <span>TOTAL</span>
                        </div>

                        {/* UP Asks (sells) - red */}
                        <div className="space-y-0.5">
                            {upAsksWithCum.slice().reverse().map((level) => (
                                <div key={`up-ask-${level.price}`} className="relative flex items-center h-5 text-[9px] font-mono">
                                    <div
                                        className="absolute right-0 top-0 h-full bg-danger/20 rounded-l transition-all duration-300"
                                        style={{ width: `${getBarWidth(level.cumulative)}%` }}
                                    />
                                    <span className="relative z-10 w-10 text-danger/80 pl-1">{formatPrice(level.price)}</span>
                                    <span className="relative z-10 flex-1 text-center text-white font-semibold">{formatSize(level.size)}</span>
                                    <span className="relative z-10 w-12 text-right text-muted/50 pr-1">{formatSize(level.cumulative)}</span>
                                </div>
                            ))}
                        </div>

                        {/* UP Spread */}
                        <div className="flex items-center justify-center py-1.5 bg-gradient-to-r from-accent/10 via-accent/20 to-accent/10 rounded text-[9px]">
                            <span className="text-accent font-mono font-bold">
                                {depth.bestAskUp && depth.bestBidUp && parseFloat(depth.bestAskUp) > 0 && parseFloat(depth.bestBidUp) > 0
                                    ? `${formatPrice(depth.bestBidUp)} — ${formatPrice(depth.bestAskUp)}`
                                    : '—'}
                            </span>
                        </div>

                        {/* UP Bids (buys) - green */}
                        <div className="space-y-0.5">
                            {upBidsWithCum.map((level) => (
                                <div key={`up-bid-${level.price}`} className="relative flex items-center h-5 text-[9px] font-mono">
                                    <div
                                        className="absolute left-0 top-0 h-full bg-accent/20 rounded-r transition-all duration-300"
                                        style={{ width: `${getBarWidth(level.cumulative)}%` }}
                                    />
                                    <span className="relative z-10 w-10 text-accent/80 pl-1">{formatPrice(level.price)}</span>
                                    <span className="relative z-10 flex-1 text-center text-white font-semibold">{formatSize(level.size)}</span>
                                    <span className="relative z-10 w-12 text-right text-muted/50 pr-1">{formatSize(level.cumulative)}</span>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* DOWN Token Column */}
                    <div className="space-y-1">
                        <div className="text-[10px] font-bold text-danger text-center pb-1 border-b border-danger/20">
                            ▼ DOWN
                        </div>

                        {/* Header */}
                        <div className="flex justify-between text-[8px] text-muted/50 px-1">
                            <span>PRICE</span>
                            <span>SIZE</span>
                            <span>TOTAL</span>
                        </div>

                        {/* DOWN Asks (sells) - red */}
                        <div className="space-y-0.5">
                            {downAsksWithCum.slice().reverse().map((level) => (
                                <div key={`down-ask-${level.price}`} className="relative flex items-center h-5 text-[9px] font-mono">
                                    <div
                                        className="absolute right-0 top-0 h-full bg-danger/20 rounded-l transition-all duration-300"
                                        style={{ width: `${getBarWidth(level.cumulative)}%` }}
                                    />
                                    <span className="relative z-10 w-10 text-danger/80 pl-1">{formatPrice(level.price)}</span>
                                    <span className="relative z-10 flex-1 text-center text-white font-semibold">{formatSize(level.size)}</span>
                                    <span className="relative z-10 w-12 text-right text-muted/50 pr-1">{formatSize(level.cumulative)}</span>
                                </div>
                            ))}
                        </div>

                        {/* DOWN Spread */}
                        <div className="flex items-center justify-center py-1.5 bg-gradient-to-r from-danger/10 via-danger/20 to-danger/10 rounded text-[9px]">
                            <span className="text-danger font-mono font-bold">
                                {depth.bestAskDown && depth.bestBidDown && parseFloat(depth.bestAskDown) > 0 && parseFloat(depth.bestBidDown) > 0
                                    ? `${formatPrice(depth.bestBidDown)} — ${formatPrice(depth.bestAskDown)}`
                                    : '—'}
                            </span>
                        </div>

                        {/* DOWN Bids (buys) - green */}
                        <div className="space-y-0.5">
                            {downBidsWithCum.map((level) => (
                                <div key={`down-bid-${level.price}`} className="relative flex items-center h-5 text-[9px] font-mono">
                                    <div
                                        className="absolute left-0 top-0 h-full bg-accent/20 rounded-r transition-all duration-300"
                                        style={{ width: `${getBarWidth(level.cumulative)}%` }}
                                    />
                                    <span className="relative z-10 w-10 text-accent/80 pl-1">{formatPrice(level.price)}</span>
                                    <span className="relative z-10 flex-1 text-center text-white font-semibold">{formatSize(level.size)}</span>
                                    <span className="relative z-10 w-12 text-right text-muted/50 pr-1">{formatSize(level.cumulative)}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
