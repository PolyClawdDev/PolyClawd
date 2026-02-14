import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const CLOB_TIMEOUT_MS = 90_000;  // CLOB can be very slow (30-70s under load)

export async function GET(request: NextRequest) {
  const tokenId = request.nextUrl.searchParams.get('token_id');
  if (!tokenId) {
    return NextResponse.json({ error: 'token_id is required' }, { status: 400 });
  }

  try {
    const url = `https://clob.polymarket.com/book?token_id=${encodeURIComponent(tokenId)}`;
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(CLOB_TIMEOUT_MS),
    });

    if (!response.ok) {
      return NextResponse.json({ error: `CLOB ${response.status}`, bids: [], asks: [] }, { status: 200 });
    }

    const data = await response.json();
    return NextResponse.json({
      bids: data.bids || [],
      asks: data.asks || [],
      last_trade_price: data.last_trade_price || null,
      timestamp: data.timestamp || null,
      market: data.market || null,
      min_order_size: data.min_order_size || null,
      tick_size: data.tick_size || null,
    });
  } catch (error) {
    console.error('[Polymarket orderbook]', error);
    return NextResponse.json({ bids: [], asks: [], error: 'Failed to fetch orderbook' }, { status: 200 });
  }
}
