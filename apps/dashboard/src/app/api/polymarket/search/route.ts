import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/polymarket/search
 *
 * Search Polymarket events by keyword. Returns matching events with markets.
 *
 * Params:
 *   - q: Search query (required)
 *   - limit: Max results (default 20, max 100)
 *   - active: Only return active events (default true)
 */
export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get('q');
  const limitParam = request.nextUrl.searchParams.get('limit');
  const activeParam = request.nextUrl.searchParams.get('active');
  const limit = Math.min(parseInt(limitParam || '20', 10) || 20, 100);
  const active = activeParam !== 'false';

  if (!query || query.trim().length === 0) {
    return NextResponse.json(
      { error: 'q (search query) is required' },
      { status: 400 }
    );
  }

  try {
    // Search via Gamma API
    const params = new URLSearchParams({
      _limit: String(limit),
      title_contains: query.trim(),
      order: 'volume24hr',
      ascending: 'false',
    });
    if (active) {
      params.set('active', 'true');
      params.set('closed', 'false');
    }

    const url = `https://gamma-api.polymarket.com/events?${params.toString()}`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      return NextResponse.json({ events: [], error: `Gamma API ${res.status}` });
    }

    const raw = await res.json();
    const events = (Array.isArray(raw) ? raw : []).map((e: any) => ({
      id: e.id,
      title: e.title,
      slug: e.slug,
      description: e.description,
      volume: e.volume ? parseFloat(e.volume) : 0,
      volume24hr: e.volume24hr ? parseFloat(e.volume24hr) : 0,
      liquidity: e.liquidity ? parseFloat(e.liquidity) : 0,
      startDate: e.startDate,
      endDate: e.endDate,
      image: e.image,
      active: e.active,
      closed: e.closed,
      markets: (e.markets || []).map((m: any) => ({
        id: m.id,
        question: m.question,
        slug: m.slug,
        outcomes: m.outcomes,
        outcomePrices: m.outcomePrices,
        volume: m.volume,
        clobTokenIds: m.clobTokenIds,
        groupItemTitle: m.groupItemTitle,
        conditionId: m.conditionId,
        active: m.active,
      })),
    }));

    return NextResponse.json({
      query: query.trim(),
      count: events.length,
      events,
    });
  } catch (error) {
    console.error('[Polymarket search]', error);
    return NextResponse.json({ events: [], error: 'Search failed' }, { status: 500 });
  }
}
