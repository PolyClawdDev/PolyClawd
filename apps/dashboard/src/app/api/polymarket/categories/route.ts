import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export interface PolymarketTag {
  id: string;
  label: string;
  slug: string;
}

/** Fallback when Gamma API is empty or fails – Polymarket-style main nav categories */
const FALLBACK_CATEGORIES: PolymarketTag[] = [
  { id: 'trending', label: 'Trending', slug: 'trending' },
  { id: 'breaking', label: 'Breaking', slug: 'breaking' },
  { id: 'new', label: 'New', slug: 'new' },
  { id: 'politics', label: 'Politics', slug: 'politics' },
  { id: 'sports', label: 'Sports', slug: 'sports' },
  { id: 'crypto', label: 'Crypto', slug: 'crypto' },
  { id: 'finance', label: 'Finance', slug: 'finance' },
  { id: 'geopolitics', label: 'Geopolitics', slug: 'geopolitics' },
  { id: 'earnings', label: 'Earnings', slug: 'earnings' },
  { id: 'tech', label: 'Tech', slug: 'tech' },
  { id: 'culture', label: 'Culture', slug: 'culture' },
  { id: 'world', label: 'World', slug: 'world' },
  { id: 'economy', label: 'Economy', slug: 'economy' },
  { id: 'climate-science', label: 'Climate & Science', slug: 'climate-science' },
  { id: 'mentions', label: 'Mentions', slug: 'mentions' },
  { id: 'science', label: 'Science', slug: 'science' },
  { id: 'pop-culture', label: 'Pop Culture', slug: 'pop-culture' },
  { id: 'business', label: 'Business', slug: 'business' },
  { id: 'entertainment', label: 'Entertainment', slug: 'entertainment' },
];

const GAMMA_TIMEOUT_MS = 4000;

export async function GET() {
  try {
    const response = await fetch('https://gamma-api.polymarket.com/tags?limit=300', {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(GAMMA_TIMEOUT_MS),
    });

    if (!response.ok) {
      return NextResponse.json(
        { categories: FALLBACK_CATEGORIES, error: `Gamma API error: ${response.status}` },
        { status: 200 }
      );
    }

    const raw = await response.json();
    const arr = Array.isArray(raw) ? raw : [];
    const categories: PolymarketTag[] = arr
      .filter((t: { forceHide?: boolean; slug?: string; label?: string }) => !t.forceHide && t.slug && t.label)
      .map((t: { id: string; label: string; slug: string }) => ({ id: t.id, label: t.label, slug: t.slug }));

    const result = categories.length > 0 ? categories : FALLBACK_CATEGORIES;
    return NextResponse.json({ categories: result });
  } catch (error) {
    console.error('[Polymarket categories]', error);
    return NextResponse.json(
      { categories: FALLBACK_CATEGORIES, error: 'Failed to fetch Polymarket categories' },
      { status: 200 }
    );
  }
}
