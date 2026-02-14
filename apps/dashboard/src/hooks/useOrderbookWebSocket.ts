'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { getOrderbookWsUrl, MarketType } from '@/lib/api';

export interface OrderbookData {
  upAsk?: number;
  upBid?: number;
  downAsk?: number;
  downBid?: number;
  upAskSize?: number;
  upBidSize?: number;
  downAskSize?: number;
  downBidSize?: number;
  timestamp?: number;
}

// Get market from localStorage
function getStoredMarket(): MarketType {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('selected_market');
    if (saved === 'BTC' || saved === 'SOL') return saved;
  }
  return 'BTC';
}

export function useOrderbookWebSocket() {
  const [isConnected, setIsConnected] = useState(false);
  const [orderbook, setOrderbook] = useState<OrderbookData>({});
  const [updateKey, setUpdateKey] = useState(0);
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
      const wsUrl = getOrderbookWsUrl(market);
      console.log('[OB-WS] Connecting:', wsUrl);
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        console.log('[OB-WS] Connected!');
        setIsConnected(true);
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.type === 'orderbook') {
            // Update immediately - no throttle, force new object
            setOrderbook({
              upAsk: data.upAsk,
              upBid: data.upBid,
              downAsk: data.downAsk,
              downBid: data.downBid,
              upAskSize: data.upAskSize,
              upBidSize: data.upBidSize,
              downAskSize: data.downAskSize,
              downBidSize: data.downBidSize,
              timestamp: Date.now() // Unique timestamp to force change detection
            });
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
          setOrderbook({});
        }
        reconnectTimeout.current = setTimeout(connect, 2000);
      };
    } catch {
      reconnectTimeout.current = setTimeout(connect, 2000);
    }
  }, []);

  // Initial connection
  useEffect(() => {
    connect();

    // Check for market changes every 500ms
    const marketCheck = setInterval(() => {
      const market = getStoredMarket();
      if (market !== currentMarketRef.current) {
        console.log('[OB-WS] Market changed to:', market);
        connect(); // Reconnect with new market
      }
    }, 500);

    return () => {
      clearInterval(marketCheck);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      if (reconnectTimeout.current) {
        clearTimeout(reconnectTimeout.current);
      }
    };
  }, [connect]);

  return { isConnected, orderbook, updateKey };
}
