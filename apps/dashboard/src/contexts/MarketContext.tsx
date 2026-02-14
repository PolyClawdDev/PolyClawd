'use client';

import { createContext, useContext, useState, useCallback, useEffect, ReactNode } from 'react';

export type MarketType = 'BTC' | 'SOL';

interface MarketConfig {
  id: MarketType;
  name: string;
  apiPath: string;   // API path prefix (for Cloudflare routing)
  wsPath: string;    // WebSocket path prefix
  color: string;
}

const MARKET_CONFIGS: Record<MarketType, MarketConfig> = {
  BTC: {
    id: 'BTC',
    name: 'Bitcoin Up/Down',
    apiPath: '/api',        // Routes to port 3001
    wsPath: '/ws',          // Routes to port 3002
    color: '#F7931A',       // Bitcoin orange
  },
  SOL: {
    id: 'SOL',
    name: 'Solana Up/Down',
    apiPath: '/api-sol',    // Routes to port 3004
    wsPath: '/ws-sol',      // Routes to port 3005
    color: '#9945FF',       // Solana purple
  },
};

interface MarketContextValue {
  market: MarketType;
  config: MarketConfig;
  setMarket: (market: MarketType) => void;
  markets: MarketConfig[];
}

const MarketContext = createContext<MarketContextValue | undefined>(undefined);

export function MarketProvider({ children }: { children: ReactNode }) {
  // Start with BTC, then sync from localStorage on mount
  const [market, setMarketState] = useState<MarketType>('BTC');
  const [isLoaded, setIsLoaded] = useState(false);

  // Load from localStorage on client mount
  useEffect(() => {
    const saved = localStorage.getItem('selected_market');
    console.log('[MARKET-CONTEXT] Loading from localStorage:', saved);
    if (saved === 'BTC' || saved === 'SOL') {
      setMarketState(saved);
    }
    setIsLoaded(true);
  }, []);

  const setMarket = useCallback((newMarket: MarketType) => {
    setMarketState(newMarket);
    // Store in localStorage for persistence
    if (typeof window !== 'undefined') {
      localStorage.setItem('selected_market', newMarket);
      // Force page reload to reconnect all WebSockets and API calls
      window.location.reload();
    }
  }, []);

  const value: MarketContextValue = {
    market,
    config: MARKET_CONFIGS[market],
    setMarket,
    markets: Object.values(MARKET_CONFIGS),
  };

  return (
    <MarketContext.Provider value={value}>
      {children}
    </MarketContext.Provider>
  );
}

export function useMarket() {
  const context = useContext(MarketContext);
  if (!context) {
    throw new Error('useMarket must be used within a MarketProvider');
  }
  return context;
}

// Helper to get API URL for a specific market
export function getMarketApiUrl(market: MarketType = 'BTC'): string {
  const baseUrl = process.env.NEXT_PUBLIC_API_URL || 'https://polyclawd.dev';
  return `${baseUrl}${MARKET_CONFIGS[market].apiPath}`;
}

// Helper to get WebSocket URL for a specific market
export function getMarketWsUrl(market: MarketType = 'BTC'): string {
  const baseUrl = process.env.NEXT_PUBLIC_WS_URL || 'wss://polyclawd.dev';
  return `${baseUrl}${MARKET_CONFIGS[market].wsPath}`;
}

