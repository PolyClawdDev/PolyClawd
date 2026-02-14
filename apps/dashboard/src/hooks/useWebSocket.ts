'use client';

import { getLogs, getStatus, getWsUrl, MarketType } from '@/lib/api';
import { useCallback, useEffect, useRef, useState } from 'react';

// Get market from localStorage
function getStoredMarket(): MarketType {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('selected_market');
    if (saved === 'BTC' || saved === 'SOL') return saved;
  }
  return 'BTC';
}

export function useWebSocket() {
  const [isConnected, setIsConnected] = useState(false);
  const [status, setStatus] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [updateKey, setUpdateKey] = useState(0); // Force re-render
  const [orderbookTick, setOrderbookTick] = useState(0); // Bump when orderbooks update so Live Orderbook re-renders
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimeout = useRef<NodeJS.Timeout | null>(null);
  const currentMarketRef = useRef<MarketType | null>(null);

  // Connect/reconnect function
  const connect = useCallback(() => {
    const market = getStoredMarket();
    currentMarketRef.current = market;

    // Close existing
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (reconnectTimeout.current) {
      clearTimeout(reconnectTimeout.current);
      reconnectTimeout.current = null;
    }

    try {
      const wsUrl = getWsUrl(market);
      console.log('[WS] Connecting:', wsUrl);
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        console.log('[WS] Connected!');
        setIsConnected(true);
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          
          // Verify message is for current market
          if (data.market) {
            const expectedMarket = getStoredMarket();
            const msgMarket = data.market.toLowerCase();
            if (expectedMarket === 'SOL' && !msgMarket.startsWith('sol')) return;
            if (expectedMarket === 'BTC' && !msgMarket.startsWith('btc')) return;
          }

          if (data.type === 'fullStatus') {
            // MERGE with existing status. Use bot's portfolio when sent (directional bot sends live cash/equity/realizedPnl)
            // Preserve orderbooks when server doesn't send (e.g. old bot); use new orderbooks when sent so UI updates live
            setStatus((prev: any) => ({
              ...prev,
              portfolio: data.portfolio != null ? data.portfolio : prev?.portfolio,
              orderbooks: data.orderbooks !== undefined && data.orderbooks !== null ? data.orderbooks : prev?.orderbooks,
              currentMarket: {
                ...(prev?.currentMarket || {}),
                slug: data.market,
                timeLeft: data.timeLeft,
                inTradingWindow: data.inTrading,
                status: data.inTrading ? 'TRADING' : 'WATCHING'
              },
              bot: {
                ...(prev?.bot || {}),
                config: data.config
              },
              // Directional bot data
              directional: {
                btcPrice: data.btcPrice,
                btcOpen: data.btcOpen,
                btcDelta: data.btcDelta,
                sigma1s: data.sigma1s,
                pUp: data.pUp,
                pDown: data.pDown,
                zScore: data.zScore,
                confidence: data.confidence,
                upFee: data.upFee,
                downFee: data.downFee,
                totalTrades: data.totalTrades,
                winRate: data.winRate,
                totalPnl: data.totalPnl,
                profitFactor: data.profitFactor,
                currentDrawdown: data.currentDrawdown,
                makerEntries: data.makerEntries,
                takerEntries: data.takerEntries,
                strategy: data.strategy,
                version: data.version,
                timeLeft: data.timeLeft, // Include timeLeft from bot
                position: data.position, // Current position data
                recentTrades: data.recentTrades ?? [], // Recent trade history
              }
            }));
            // Bump tick when we have orderbook data so Live Orderbook section re-renders with new prices
            if (data.orderbooks && (data.orderbooks.UP || data.orderbooks.DOWN)) {
              setOrderbookTick((t) => t + 1);
            }
            
            // Update logs with recent trade events from bot
            if (data.recentLogs && Array.isArray(data.recentLogs)) {
              const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
              
              setLogs((prevLogs) => {
                // Filter for important events (ENTRY, EXIT, FILL, RESULT, WINDOW, STATS)
                const tradeLogs = data.recentLogs
                  .filter((log: any) => ['ENTRY', 'EXIT', 'FILL', 'RESULT', 'WINDOW', 'STATS'].includes(log.category))
                  .map((log: any) => {
                    // Convert C++ timestamp (like "13:47:19") to full ISO timestamp
                    const today = new Date().toISOString().split('T')[0];
                    const fullTimestamp = log.timestamp.includes('T') 
                      ? log.timestamp 
                      : `${today}T${log.timestamp}`;
                    return {
                      timestamp: fullTimestamp,
                      level: log.category === 'RESULT' 
                        ? (log.message.includes('WIN') ? 'success' : 'error') 
                        : (log.category === 'STATS' ? 'info' : 'trade'),
                      message: log.message,
                      category: log.category,
                    };
                  })
                  // Only keep recent logs (last 10 minutes)
                  .filter((log: any) => {
                    const logTime = new Date(log.timestamp).getTime();
                    return !isNaN(logTime) && logTime > tenMinutesAgo;
                  });
                
                // Merge with existing logs, avoiding duplicates by message content
                const existingMessages = new Set(prevLogs.map(l => l.message));
                const newLogs = tradeLogs.filter((l: any) => !existingMessages.has(l.message));
                
                if (newLogs.length > 0) {
                  // Append new logs at the END (chronological order: oldest first, newest last)
                  return [...prevLogs, ...newLogs].slice(-100);
                }
                return prevLogs;
              });
            }
            
            setUpdateKey(k => k + 1);
          }
        } catch { }
      };

      ws.onerror = () => setIsConnected(false);

      ws.onclose = () => {
        setIsConnected(false);
        // Check if market changed
        const newMarket = getStoredMarket();
        if (newMarket !== currentMarketRef.current) {
          setStatus(null);
        }
        reconnectTimeout.current = setTimeout(connect, 2000);
      };
    } catch {
      reconnectTimeout.current = setTimeout(connect, 2000);
    }
  }, []);

  // Fetch full status (includes portfolio AND currentMarket)
  const fetchFullStatus = useCallback(async () => {
    try {
      const market = getStoredMarket();
      const res = await getStatus(market);
      if (res.success && res.data) {
        setStatus((prev: any) => ({
          ...prev,
          portfolio: res.data.portfolio,
          activeHedges: res.data.activeHedges,
          currentCycle: res.data.currentCycle,
          claimable: res.data.claimable,
          currentMarket: res.data.currentMarket,  // THIS WAS MISSING!
          orderbooks: res.data.orderbooks,        // Also include orderbooks
          bot: {
            ...(prev?.bot || {}),
            ...res.data.bot
          }
        }));
      }
    } catch { }
  }, []);

  // Initial connection
  useEffect(() => {
    // Fetch initial full status
    fetchFullStatus();

    // Connect WebSocket
    connect();

    // Refresh portfolio every 5 seconds (for trade updates)
    const portfolioRefresh = setInterval(fetchFullStatus, 5000);

    // Check for market changes every 500ms
    const marketCheck = setInterval(() => {
      const market = getStoredMarket();
      if (market !== currentMarketRef.current) {
        console.log('[WS] Market changed to:', market);
        connect(); // Reconnect with new market
      }
    }, 500);

    return () => {
      clearInterval(marketCheck);
      clearInterval(portfolioRefresh);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      if (reconnectTimeout.current) {
        clearTimeout(reconnectTimeout.current);
      }
    };
  }, [connect, fetchFullStatus]);

  // Logs polling - for BTC price updates and other info logs
  const pollLogs = useCallback(async () => {
    try {
      const res = await getLogs(50);
      if (res.success && res.data) {
        // Only keep logs from last 10 minutes to avoid old trade events jumping in
        const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
        const recentData = res.data.filter((l: any) => {
          const logTime = new Date(l.timestamp).getTime();
          return !isNaN(logTime) && logTime > tenMinutesAgo;
        });
        
        setLogs((prevLogs) => {
          // Merge new logs with existing, avoiding duplicates
          const existingMessages = new Set(prevLogs.map(l => l.message));
          const newLogs = recentData.filter((l: any) => !existingMessages.has(l.message));
          if (newLogs.length > 0) {
            // Append new logs at end (arrival order), keep last 100
            return [...prevLogs, ...newLogs].slice(-100);
          }
          return prevLogs;
        });
      }
    } catch { }
  }, []);

  useEffect(() => {
    pollLogs();
    const logsInterval = setInterval(pollLogs, 1000);
    return () => clearInterval(logsInterval);
  }, [pollLogs]);

  return { isConnected, status, logs, updateKey, orderbookTick, lastTrade: null, lastCycle: null, sendCommand: () => { }, clearLogs: () => setLogs([]), usePolling: false };
}
