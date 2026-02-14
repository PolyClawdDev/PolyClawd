import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const CLOB_TIMEOUT_MS = 45_000;  // prices-history can be very slow (30-40s)

const FIDELITY_MAP: Record<string, number> = {
  '1h': 1,
  '6h': 5,
  '1d': 15,
  '1w': 60,
  '1m': 360,
  max: 1440,
};

export async function GET(request: NextRequest) {
  const tokenId = request.nextUrl.searchParams.get('token_id');
  const interval = request.nextUrl.searchParams.get('interval') || '1w';

  if (!tokenId) {
    return NextResponse.json({ error: 'token_id is required' }, { status: 400 });
  }

  try {
    const fidelity = FIDELITY_MAP[interval] ?? 60;
    const params = new URLSearchParams({
      market: tokenId,
      interval,
      fidelity: String(fidelity),
    });

    const url = `https://clob.polymarket.com/prices-history?${params.toString()}`;
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(CLOB_TIMEOUT_MS),
    });

    if (!response.ok) {
      return NextResponse.json({ history: [], error: `CLOB ${response.status}` }, { status: 200 });
    }

    const data = await response.json();
    return NextResponse.json({
      history: data.history || [],
    });
  } catch (error) {
    console.error('[Polymarket history]', error);
    return NextResponse.json({ history: [], error: 'Failed to fetch history' }, { status: 200 });
  }
}
