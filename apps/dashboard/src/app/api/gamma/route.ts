import { NextRequest, NextResponse } from 'next/server';

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
    const slug = request.nextUrl.searchParams.get('slug');

    if (!slug) {
        return NextResponse.json({ error: 'Missing slug parameter' }, { status: 400 });
    }

    try {
        const response = await fetch(`https://gamma-api.polymarket.com/markets?slug=${slug}`, {
            headers: {
                'Accept': 'application/json',
            },
            cache: 'no-store', // Don't cache - markets change every 15 mins
        });

        if (!response.ok) {
            return NextResponse.json(
                { error: `Gamma API error: ${response.status}` },
                { status: response.status }
            );
        }

        const data = await response.json();
        return NextResponse.json(data);
    } catch (error) {
        console.error('[Gamma API Proxy] Error:', error);
        return NextResponse.json(
            { error: 'Failed to fetch from Gamma API' },
            { status: 500 }
        );
    }
}
