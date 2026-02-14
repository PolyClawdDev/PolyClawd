import { useEffect, useRef, useState, useCallback } from 'react';

export interface OrderLevel {
    price: string;
    size: string;
}

export interface MarketDepthData {
    upBids: OrderLevel[];
    upAsks: OrderLevel[];
    downBids: OrderLevel[];
    downAsks: OrderLevel[];
    bestBidUp: string;
    bestAskUp: string;
    bestBidDown: string;
    bestAskDown: string;
}

interface PriceChange {
    asset_id: string;
    price: string;
    size: string;
    side: 'BUY' | 'SELL';
    best_bid: string;
    best_ask: string;
}

interface BookMessage {
    event_type: 'book';
    asset_id: string;
    bids: OrderLevel[];
    asks: OrderLevel[];
}

interface PriceChangeMessage {
    event_type: 'price_change';
    price_changes: PriceChange[];
}

interface GammaMarket {
    clobTokenIds: string[] | string;
}

export function useMarketDepthWebSocket(slug?: string) {
    const [depth, setDepth] = useState<MarketDepthData>({
        upBids: [],
        upAsks: [],
        downBids: [],
        downAsks: [],
        bestBidUp: '0',
        bestAskUp: '0',
        bestBidDown: '0',
        bestAskDown: '0',
    });
    const [isConnected, setIsConnected] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const ws = useRef<WebSocket | null>(null);
    const depthRef = useRef<MarketDepthData>(depth);
    const [tokenIds, setTokenIds] = useState<string[] | null>(null);
    const retryCountRef = useRef(0);
    const maxRetries = 5;

    useEffect(() => {
        depthRef.current = depth;
    }, [depth]);

    // Reset state when slug changes
    useEffect(() => {
        setTokenIds(null);
        setError(null);
        setIsLoading(true);
        setIsConnected(false);
        retryCountRef.current = 0;
        setDepth({
            upBids: [],
            upAsks: [],
            downBids: [],
            downAsks: [],
            bestBidUp: '0',
            bestAskUp: '0',
            bestBidDown: '0',
            bestAskDown: '0',
        });
        // Close any existing WebSocket
        if (ws.current) {
            ws.current.close();
            ws.current = null;
        }
    }, [slug]);

    // Fetch token IDs from Gamma API with retry logic
    const fetchTokenIds = useCallback(async () => {
        if (!slug) {
            setIsLoading(false);
            return;
        }

        try {
            const response = await fetch(`/api/gamma?slug=${slug}`);
            const markets = await response.json();
            
            if (markets && markets.length > 0) {
                const market = markets[0] as GammaMarket;
                if (market.clobTokenIds) {
                    try {
                        let ids = market.clobTokenIds;
                        if (typeof ids === 'string') {
                            ids = JSON.parse(ids);
                        }
                        if (Array.isArray(ids) && ids.length >= 2) {
                            console.log('[MarketDepth] Token IDs from Gamma API:', ids.map(id => id.slice(0, 20) + '...'));
                            setTokenIds(ids);
                            setError(null);
                            retryCountRef.current = 0;
                            return;
                        }
                    } catch (e) {
                        console.error('[MarketDepth] Failed to parse clobTokenIds:', e);
                    }
                }
            }
            
            // Market not found - retry if under limit
            if (retryCountRef.current < maxRetries) {
                retryCountRef.current++;
                console.log(`[MarketDepth] Market not found, retry ${retryCountRef.current}/${maxRetries} in 3s...`);
                setError(`Looking for market... (${retryCountRef.current}/${maxRetries})`);
                setTimeout(fetchTokenIds, 3000);
            } else {
                setError('Market not found in Gamma API');
                setIsLoading(false);
            }
        } catch (err) {
            console.error('[MarketDepth] Failed to fetch token IDs:', err);
            if (retryCountRef.current < maxRetries) {
                retryCountRef.current++;
                setTimeout(fetchTokenIds, 3000);
            } else {
                setError('Failed to fetch market data');
                setIsLoading(false);
            }
        }
    }, [slug]);

    // Trigger fetch when slug changes
    useEffect(() => {
        if (slug) {
            fetchTokenIds();
        }
    }, [slug, fetchTokenIds]);

    // Connect to WebSocket once token IDs are available
    useEffect(() => {
        if (!tokenIds || tokenIds.length < 2) return;

        const upTokenId = tokenIds[0];
        const downTokenId = tokenIds[1];

        try {
            ws.current = new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');

            ws.current.onopen = () => {
                console.log('[MarketDepth] WebSocket connected');
                setIsConnected(true);
                setIsLoading(false);
                setError(null);
                // Subscribe to both tokens
                ws.current?.send(
                    JSON.stringify({
                        type: 'market',
                        assets_ids: [upTokenId, downTokenId],
                    })
                );
            };

            ws.current.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data) as BookMessage | PriceChangeMessage;

                    if (data.event_type === 'book') {
                        const book = data as BookMessage;
                        setDepth((prev) => {
                            const updated = { ...prev };

                            if (book.asset_id === upTokenId) {
                                updated.upBids = book.bids.slice(0, 10);
                                updated.upAsks = book.asks.slice(0, 10);
                                updated.bestBidUp = book.bids[0]?.price || '0';
                                updated.bestAskUp = book.asks[0]?.price || '0';
                            } else if (book.asset_id === downTokenId) {
                                updated.downBids = book.bids.slice(0, 10);
                                updated.downAsks = book.asks.slice(0, 10);
                                updated.bestBidDown = book.bids[0]?.price || '0';
                                updated.bestAskDown = book.asks[0]?.price || '0';
                            }

                            return updated;
                        });
                    } else if (data.event_type === 'price_change') {
                        const priceChange = data as PriceChangeMessage;
                        setDepth((prev) => {
                            const updated = { ...prev };

                            for (const change of priceChange.price_changes) {
                                if (change.asset_id === upTokenId) {
                                    if (change.side === 'BUY') {
                                        const bidIndex = updated.upBids.findIndex(
                                            (b) => b.price === change.price
                                        );
                                        if (bidIndex >= 0) {
                                            updated.upBids[bidIndex] = {
                                                price: change.price,
                                                size: change.size,
                                            };
                                        } else {
                                            updated.upBids.unshift({
                                                price: change.price,
                                                size: change.size,
                                            });
                                        }
                                        updated.upBids = updated.upBids.slice(0, 10);
                                        updated.bestBidUp = change.best_bid;
                                    } else {
                                        const askIndex = updated.upAsks.findIndex(
                                            (a) => a.price === change.price
                                        );
                                        if (askIndex >= 0) {
                                            updated.upAsks[askIndex] = {
                                                price: change.price,
                                                size: change.size,
                                            };
                                        } else {
                                            updated.upAsks.unshift({
                                                price: change.price,
                                                size: change.size,
                                            });
                                        }
                                        updated.upAsks = updated.upAsks.slice(0, 10);
                                        updated.bestAskUp = change.best_ask;
                                    }
                                } else if (change.asset_id === downTokenId) {
                                    if (change.side === 'BUY') {
                                        const bidIndex = updated.downBids.findIndex(
                                            (b) => b.price === change.price
                                        );
                                        if (bidIndex >= 0) {
                                            updated.downBids[bidIndex] = {
                                                price: change.price,
                                                size: change.size,
                                            };
                                        } else {
                                            updated.downBids.unshift({
                                                price: change.price,
                                                size: change.size,
                                            });
                                        }
                                        updated.downBids = updated.downBids.slice(0, 10);
                                        updated.bestBidDown = change.best_bid;
                                    } else {
                                        const askIndex = updated.downAsks.findIndex(
                                            (a) => a.price === change.price
                                        );
                                        if (askIndex >= 0) {
                                            updated.downAsks[askIndex] = {
                                                price: change.price,
                                                size: change.size,
                                            };
                                        } else {
                                            updated.downAsks.unshift({
                                                price: change.price,
                                                size: change.size,
                                            });
                                        }
                                        updated.downAsks = updated.downAsks.slice(0, 10);
                                        updated.bestAskDown = change.best_ask;
                                    }
                                }
                            }

                            return updated;
                        });
                    }
                } catch (err) {
                    console.error('[MarketDepth] Parse error:', err);
                }
            };

            ws.current.onerror = (err) => {
                console.error('[MarketDepth] WebSocket error:', err);
                setError('WebSocket connection error');
                setIsConnected(false);
            };

            ws.current.onclose = () => {
                console.log('[MarketDepth] WebSocket closed');
                setIsConnected(false);
            };

            return () => {
                if (ws.current) {
                    ws.current.close();
                }
            };
        } catch (err) {
            console.error('[MarketDepth] Setup error:', err);
            setError('Failed to connect to WebSocket');
            setIsLoading(false);
        }
    }, [tokenIds]);

    return { depth, isConnected, isLoading, error };
}
