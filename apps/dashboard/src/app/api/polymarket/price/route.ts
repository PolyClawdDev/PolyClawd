import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/polymarket/price
 *
 * Quick price lookup for a CLOB token.
 * Returns midpoint, best bid, best ask, spread, and last trade price.
 *
 * Params: token_id (required)
 */
export async function GET(request: NextRequest) {
  const tokenId = request.nextUrl.searchParams.get('token_id');
  if (!tokenId) {
    return NextResponse.json({ error: 'token_id is required' }, { status: 400 });
  }

  try {
    // Fetch orderbook, midpoint, spread, and last trade in parallel
    const [bookRes, midRes, spreadRes, lastRes] = await Promise.all([
      fetch(`https://clob.polymarket.com/book?token_id=${encodeURIComponent(tokenId)}`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null),
      fetch(`https://clob.polymarket.com/midpoint?token_id=${encodeURIComponent(tokenId)}`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null),
      fetch(`https://clob.polymarket.com/spread?token_id=${encodeURIComponent(tokenId)}`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null),
      fetch(`https://clob.polymarket.com/last-trade-price?token_id=${encodeURIComponent(tokenId)}`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null),
    ]);

    const book = bookRes?.ok ? await bookRes.json() : null;
    const mid = midRes?.ok ? await midRes.json() : null;
    const spread = spreadRes?.ok ? await spreadRes.json() : null;
    const last = lastRes?.ok ? await lastRes.json() : null;

    // Extract best bid/ask from orderbook
    const bestBid = book?.bids?.[0] ? parseFloat(book.bids[0].price) : null;
    const bestAsk = book?.asks?.[0] ? parseFloat(book.asks[0].price) : null;

    return NextResponse.json({
      token_id: tokenId,
      midpoint: mid?.mid != null ? parseFloat(mid.mid) : null,
      best_bid: bestBid,
      best_ask: bestAsk,
      spread: spread?.spread != null ? parseFloat(spread.spread) : null,
      last_trade_price: last?.price != null ? parseFloat(last.price) : (book?.last_trade_price ? parseFloat(book.last_trade_price) : null),
      tick_size: book?.tick_size || null,
      min_order_size: book?.min_order_size || null,
      neg_risk: book?.neg_risk ?? null,
      bid_depth: book?.bids?.length || 0,
      ask_depth: book?.asks?.length || 0,
    });
  } catch (error) {
    console.error('[Polymarket price]', error);
    return NextResponse.json({ error: 'Failed to fetch price data' }, { status: 500 });
  }
}
