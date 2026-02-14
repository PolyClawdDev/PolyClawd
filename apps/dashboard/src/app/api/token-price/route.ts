import { NextResponse } from 'next/server';

export const dynamic = "force-dynamic";

// Token configuration
const TOKEN_MINT = 'AFuRRKQ1gWEa5DGsVx5ezi6BKEhFjcfgg7UDB5tgpump';

// Cache token data for 30 seconds
let cachedData: { price: number; marketCap: number; change24h: number; symbol: string; timestamp: number } | null = null;
const CACHE_TTL = 30000; // 30 seconds

async function fetchTokenData() {
  // Check cache
  if (cachedData && Date.now() - cachedData.timestamp < CACHE_TTL) {
    return cachedData;
  }
  
  try {
    // Try DexScreener first (has most tokens)
    console.log('[TOKEN] Fetching from DexScreener...');
    const dexResponse = await fetch(
      `https://api.dexscreener.com/latest/dex/tokens/${TOKEN_MINT}`,
      { cache: 'no-store' }
    );
    
    if (dexResponse.ok) {
      const dexData = await dexResponse.json();
      const pair = dexData.pairs?.[0];
      
      if (pair) {
        console.log('[TOKEN] DexScreener data found:', pair.baseToken?.symbol, pair.priceUsd);
        cachedData = {
          price: parseFloat(pair.priceUsd) || 0,
          marketCap: pair.marketCap || pair.fdv || 0,
          change24h: pair.priceChange?.h24 || 0,
          symbol: pair.baseToken?.symbol || 'TOKEN',
          timestamp: Date.now(),
        };
        
        return cachedData;
      }
    }
    
    // Fallback to Jupiter Price API
    console.log('[TOKEN] Trying Jupiter fallback...');
    const jupiterResponse = await fetch(
      `https://price.jup.ag/v6/price?ids=${TOKEN_MINT}`,
      { cache: 'no-store' }
    );
    
    if (jupiterResponse.ok) {
      const jupiterData = await jupiterResponse.json();
      const tokenData = jupiterData.data?.[TOKEN_MINT];
      
      if (tokenData && tokenData.price) {
        console.log('[TOKEN] Jupiter data found:', tokenData.mintSymbol, tokenData.price);
        cachedData = {
          price: tokenData.price || 0,
          marketCap: 0,
          change24h: 0,
          symbol: tokenData.mintSymbol || 'TOKEN',
          timestamp: Date.now(),
        };
        
        return cachedData;
      }
    }
    
    console.log('[TOKEN] No data found from any source');
    // Return zeros if nothing works
    return { price: 0, marketCap: 0, change24h: 0, symbol: 'TOKEN', timestamp: Date.now() };
    
  } catch (error) {
    console.error('[TOKEN] Price fetch error:', error);
    return cachedData || { price: 0, marketCap: 0, change24h: 0, symbol: 'TOKEN', timestamp: Date.now() };
  }
}

export async function GET() {
  try {
    const data = await fetchTokenData();
    
    return NextResponse.json({
      mint: TOKEN_MINT,
      price: data.price,
      marketCap: data.marketCap,
      change24h: data.change24h,
      symbol: data.symbol,
    });
  } catch (error) {
    console.error('[TOKEN API] Error:', error);
    return NextResponse.json({ error: 'Failed to fetch token data' }, { status: 500 });
  }
}
