import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const GAMMA_TIMEOUT_MS = 60_000;  // Gamma can be slow under load

export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('slug');
  if (!slug) {
    return NextResponse.json({ error: 'slug is required' }, { status: 400 });
  }

  try {
    const url = `https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(slug)}&limit=1`;
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(GAMMA_TIMEOUT_MS),
    });

    if (!response.ok) {
      return NextResponse.json({ error: `Gamma ${response.status}`, event: null }, { status: 200 });
    }

    const data = await response.json();
    const events = Array.isArray(data) ? data : [];
    if (events.length === 0) {
      return NextResponse.json({ event: null }, { status: 200 });
    }

    const e = events[0];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const markets = (e.markets || []).map((m: any) => ({
      id: m.id,
      question: m.question,
      slug: m.slug,
      outcomes: m.outcomes,
      outcomePrices: m.outcomePrices,
      volume: m.volume,
      volumeNum: m.volumeNum,
      liquidity: m.liquidity,
      endDate: m.endDate,
      startDate: m.startDate,
      active: m.active,
      closed: m.closed,
      image: m.image,
      icon: m.icon,
      description: m.description,
      conditionId: m.conditionId,
      clobTokenIds: m.clobTokenIds,
      resolutionSource: m.resolutionSource,
    }));

    // Sort markets by Yes price descending (highest probability first)
    markets.sort((a: { outcomePrices?: string }, b: { outcomePrices?: string }) => {
      const priceA = (() => { try { return parseFloat(JSON.parse(a.outcomePrices || '[]')[0] || '0'); } catch { return 0; } })();
      const priceB = (() => { try { return parseFloat(JSON.parse(b.outcomePrices || '[]')[0] || '0'); } catch { return 0; } })();
      return priceB - priceA;
    });

    return NextResponse.json({
      event: {
        id: e.id,
        title: e.title,
        slug: e.slug,
        ticker: e.ticker,
        image: e.image,
        description: e.description,
        resolutionSource: e.resolutionSource,
        startDate: e.startDate,
        endDate: e.endDate,
        marketsCount: markets.length,
        markets,
      },
    });
  } catch (error) {
    console.error('[Polymarket event]', error);
    return NextResponse.json({ event: null, error: 'Failed to fetch event' }, { status: 200 });
  }
}
