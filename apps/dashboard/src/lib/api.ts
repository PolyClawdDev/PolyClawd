// Market-specific URLs
export type MarketType = 'BTC' | 'SOL';

interface MarketEndpoints {
  api: string;
  ws: string;
  wsOrderbook: string;
}

const BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'https://polyclawd.dev';
const WS_BASE = process.env.NEXT_PUBLIC_WS_URL || 'wss://polyclawd.dev';

const MARKET_ENDPOINTS: Record<MarketType, MarketEndpoints> = {
  BTC: {
    api: `${BASE_URL}/api`,
    ws: `${WS_BASE}/ws`,
    wsOrderbook: `${WS_BASE}/ws-orderbook`,
  },
  SOL: {
    api: `${BASE_URL}/api/sol`,  // Proxied through Next.js API route
    ws: `${WS_BASE}/ws-sol`,
    wsOrderbook: `${WS_BASE}/ws-orderbook-sol`,
  },
};

// Get current market from localStorage
function getCurrentMarket(): MarketType {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('selected_market');
    if (saved === 'BTC' || saved === 'SOL') return saved;
  }
  return 'BTC';
}

// Get API URL for current or specified market
export function getApiUrl(market?: MarketType): string {
  const m = market || getCurrentMarket();
  return MARKET_ENDPOINTS[m].api;
}

// Get WebSocket URL for current or specified market
export function getWsUrl(market?: MarketType): string {
  const m = market || getCurrentMarket();
  return MARKET_ENDPOINTS[m].ws;
}

// Get Orderbook WebSocket URL for current or specified market
export function getOrderbookWsUrl(market?: MarketType): string {
  const m = market || getCurrentMarket();
  return MARKET_ENDPOINTS[m].wsOrderbook;
}

// Base64 encode that works in both browser and Node
function base64Encode(str: string): string {
  if (typeof window !== 'undefined' && typeof btoa === 'function') {
    return btoa(str);
  }
  return Buffer.from(str).toString('base64');
}

// Get auth header from localStorage - NO DEFAULT CREDENTIALS
function getAuthHeader(): string {
  if (typeof window !== 'undefined') {
    const stored = localStorage.getItem('poly_auth');
    if (stored) return stored;
  }
  // No default - user must login with credentials from .env (DASH_USER:DASH_PASS)
  return '';
}

export function setAuth(username: string, password: string) {
  const auth = `Basic ${base64Encode(`${username}:${password}`)}`;
  if (typeof window !== 'undefined') {
    localStorage.setItem('poly_auth', auth);
  }
}

async function fetchApi<T>(endpoint: string, options?: RequestInit, market?: MarketType): Promise<T> {
  const apiUrl = getApiUrl(market);
  const response = await fetch(`${apiUrl}${endpoint}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: getAuthHeader(),
      ...options?.headers,
    },
  });

  if (!response.ok) {
    if (response.status === 401) {
      throw new Error('Unauthorized');
    }
    throw new Error(`API error: ${response.status}`);
  }

  return response.json();
}

export async function getStatus(market?: MarketType) {
  return fetchApi<{ success: boolean; data: any }>('/status', undefined, market);
}

export async function sendCommand(command: string) {
  return fetchApi<{ success: boolean; message: string; data?: any }>('/command', {
    method: 'POST',
    body: JSON.stringify({ command }),
  });
}

export async function getCycles(limit = 20) {
  return fetchApi<{ success: boolean; data: any[] }>(`/cycles?limit=${limit}`);
}

export async function getTrades(marketOrLimit?: MarketType | number, limitParam?: number) {
  // Support both getTrades(market) and getTrades(limit) for backwards compatibility
  let market: MarketType | undefined;
  let limit = 100;
  
  if (typeof marketOrLimit === 'string') {
    market = marketOrLimit;
    limit = limitParam ?? 100;
  } else if (typeof marketOrLimit === 'number') {
    limit = marketOrLimit;
  }
  
  return fetchApi<{ success: boolean; data: any[] }>(`/trades?limit=${limit}`, undefined, market);
}

export async function getPriceSnapshots(marketSlug: string, since?: number, limit = 1000) {
  let url = `/price-snapshots?market=${marketSlug}&limit=${limit}`;
  if (since) {
    url += `&since=${since}`;
  }
  return fetchApi<{ success: boolean; data: any[] }>(url);
}

export async function getEquity(limit = 1000, market?: MarketType) {
  return fetchApi<{ success: boolean; data: any[] }>(`/equity?limit=${limit}`, undefined, market);
}

export async function getLogs(limit = 100) {
  return fetchApi<{ success: boolean; data: any[] }>(`/logs?limit=${limit}`);
}

export async function getConfig() {
  return fetchApi<{ success: boolean; data: any }>('/config');
}

// Wallet API
export async function getWallet() {
  return fetchApi<{
    success: boolean; data: {
      hasWallet: boolean;
      address: string | null;
      balance: { usdc: number; matic: number; pol?: number };
      canGenerateNew: boolean;
    }
  }>('/wallet');
}

// SECURITY: Private key endpoint removed - never expose private keys via API
// export async function getPrivateKey() { ... }

export async function generateWallet(confirm: boolean, force: boolean = false) {
  return fetchApi<{
    success: boolean;
    data?: { address: string; message: string };
    error?: string;
    requiresConfirmation?: boolean;
    hasBalance?: boolean;
    balance?: { usdc: number; matic: number };
  }>('/wallet/generate', {
    method: 'POST',
    body: JSON.stringify({ confirm, force }),
  });
}

export async function withdrawFunds(toAddress: string, amount: number) {
  return fetchApi<{
    success: boolean;
    data?: { txHash: string; amount: number; toAddress: string; message: string };
    error?: string;
  }>('/wallet/withdraw', {
    method: 'POST',
    body: JSON.stringify({ toAddress, amount }),
  });
}

export async function setTradingMode(mode: 'PAPER' | 'LIVE') {
  // Use command endpoint which is market-aware
  const command = mode === 'LIVE' ? 'mode live' : 'mode paper';
  return fetchApi<{
    success: boolean;
    data?: string;
    error?: string;
  }>('/command', {
    method: 'POST',
    body: JSON.stringify({ command }),
  });
}

// Claimable positions API
export async function getClaimable() {
  return fetchApi<{
    success: boolean;
    data: {
      count: number;
      total: number;
      positions: Array<{
        condition_id: string;
        size: number;
        is_neg_risk: boolean;
      }>;
    };
  }>('/claimable');
}

export async function checkClaimable() {
  return fetchApi<{
    success: boolean;
    message: string;
  }>('/claimable/check', {
    method: 'POST',
  });
}

export async function redeemClaimable() {
  return fetchApi<{
    success: boolean;
    message: string;
  }>('/claimable/redeem', {
    method: 'POST',
  });
}

// WebSocket connection
export function createWebSocket(onMessage: (data: any) => void, onError?: (error: Event) => void, market?: MarketType) {
  const wsUrl = getWsUrl(market);
  const ws = new WebSocket(wsUrl);

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      onMessage(data);
    } catch (err) {
      console.error('WebSocket parse error:', err);
    }
  };

  ws.onerror = (error) => {
    console.error('WebSocket error:', error);
    onError?.(error);
  };

  ws.onclose = () => {
    console.log('WebSocket closed, reconnecting in 3s...');
    setTimeout(() => {
      createWebSocket(onMessage, onError);
    }, 3000);
  };

  return ws;
}
