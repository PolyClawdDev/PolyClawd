import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/polymarket/trades
 *
 * Fetch recent trades from Polymarket CLOB for a specific market or token.
 *
 * Params:
 *   - condition_id: Market condition ID (optional)
 *   - token_id: CLOB token ID (optional, alias for asset_id)
 *   - limit: Number of trades to fetch (default 50, max 500)
 */
export async function GET(request: NextRequest) {
  const conditionId = request.nextUrl.searchParams.get('condition_id');
  const tokenId = request.nextUrl.searchParams.get('token_id');
  const limitParam = request.nextUrl.searchParams.get('limit');
  const limit = Math.min(parseInt(limitParam || '50', 10) || 50, 500);

  if (!conditionId && !tokenId) {
    return NextResponse.json(
      { error: 'condition_id or token_id is required' },
      { status: 400 }
    );
  }

  try {
    // Use the Gamma API for market trade events (more reliable)
    if (conditionId) {
      const url = `https://gamma-api.polymarket.com/markets/${encodeURIComponent(conditionId)}/trades?limit=${limit}`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
      });

      if (res.ok) {
        const data = await res.json();
        return NextResponse.json({
          trades: Array.isArray(data) ? data.slice(0, limit) : [],
          condition_id: conditionId,
        });
      }
    }

    // Fallback: Use CLOB trades endpoint with asset_id
    if (tokenId) {
      const url = `https://clob.polymarket.com/trades?asset_id=${encodeURIComponent(tokenId)}&limit=${limit}`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
      });

      if (res.ok) {
        const data = await res.json();
        return NextResponse.json({
          trades: Array.isArray(data) ? data.slice(0, limit) : [],
          token_id: tokenId,
        });
      }
    }

    return NextResponse.json({ trades: [], error: 'No trades found' });
  } catch (error) {
    console.error('[Polymarket trades]', error);
    return NextResponse.json({ trades: [], error: 'Failed to fetch trades' }, { status: 500 });
  }
}
