import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const GAMMA_TIMEOUT_MS = 60_000;  // Gamma can be slow under load

/* ── hardcoded Gamma tag-id map (verified 2026-02-12) ─────────────── */
const TAG_MAP: Record<string, string> = {
  // Main
  politics: '2',
  elections: '144',
  sports: '1',
  crypto: '21',
  finance: '120',
  stocks: '604',
  geopolitics: '100265',
  tech: '1401',
  ai: '439',
  business: '107',
  economy: '100328',
  world: '101970',
  science: '74',
  climate: '87',
  health: '414',
  entertainment: '315',
  // Crypto
  bitcoin: '235',
  ethereum: '39',
  solana: '818',
  // Sports
  nfl: '450',
  nba: '745',
  soccer: '100350',
  mma: '281',
  boxing: '683',
  tennis: '864',
  hockey: '100088',
  baseball: '678',
  golf: '100219',
  cricket: '517',
  esports: '64',
  // Finance & economy
  inflation: '702',
  commodities: '101031',
  tariffs: '101758',
  // Culture
  music: '100',
  movies: '53',
  tv: '100338',
  celebrities: '286',
  // Topics
  ukraine: '96',
  spacex: '63',
  // Politics
  trump: '126',
  trumppresidency: '101191',
  iran: '78',
  russia: '95',
  fed: '159',
  israel: '180',
  middleeast: '154',
  venezuela: '246',
  putin: '270',
  congress: '514',
  uk: '734',
  immigration: '1397',
  primaries: '264',
  globalelections: '1597',
  fedrates: '100196',
  jeromepowell: '101550',
  govshutdown: '101542',
  economicpolicy: '101800',
  // Crypto extras
  cryptoprices: '1312',
  airdrops: '136',
  hitprice: '102134',
  premarket: '102368',
  opinion: '100732',
  megaeth: '102332',
  aztec: '102873',
  superform: '103656',
  espresso: '103717',
  upordown: '102127',
  btcupordown: '102127',
  ethupordown: '102127',
  solupordown: '102127',
  xrpupordown: '102127',
  // Finance extras
  ipos: '600',
  gold: '101589',
  silver: '100733',
  nvda: '100266',
  earningscalls: '102451',
  mentionmarkets: '100343',
  bigtech: '101999',
  meta: '101647',
  msft: '102679',
  aapl: '102680',
  spx: '102683',
  // Tech extras
  elonmusk: '282',
  openai: '537',
  grok: '540',
  tesla: '728',
  apple: '1097',
  appstore: '970',
  tiktok: '530',
  predictionmarkets: '93',
  microstrategy: '101473',
  gemini: '1410',
  hack: '101890',
  // Geopolitics (reuse existing ids)
  // Culture
  popculture: '596',
};

/**  Resolve a category slug to a numeric Gamma tag id. */
function resolveTagId(slug: string | null): string | null {
  if (!slug) return null;
  const key = slug.toLowerCase().replace(/-/g, '').trim();
  // direct map check
  for (const [k, v] of Object.entries(TAG_MAP)) {
    if (k === key || k.startsWith(key) || key.startsWith(k)) return v;
  }
  // already numeric?
  if (/^\d+$/.test(slug)) return slug;
  return null;
}

/** Fallback: ask Gamma for the tag id */
async function resolveTagIdRemote(tagSlug: string): Promise<string | null> {
  try {
    const direct = await fetch(
      `https://gamma-api.polymarket.com/tags/slug/${encodeURIComponent(tagSlug)}`,
      { headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(3000) },
    );
    if (direct.ok) {
      const d = await direct.json();
      if (d?.id != null) return String(d.id);
    }
  } catch { /* ignore */ }
  return null;
}

export async function GET(request: NextRequest) {
  let tagId = request.nextUrl.searchParams.get('tag_id');
  const tagSlug = request.nextUrl.searchParams.get('tag_slug');
  const eventsLimit = request.nextUrl.searchParams.get('limit') || '100';
  const sortParam = request.nextUrl.searchParams.get('sort') || 'volume'; // 'volume' | 'newest'
  const textQuery = request.nextUrl.searchParams.get('q')?.trim() || '';
  const filterText = request.nextUrl.searchParams.get('filter')?.trim() || '';
  const includeClosed = request.nextUrl.searchParams.get('include_closed') === '1';
  const isTrending = request.nextUrl.searchParams.get('trending') === '1';

  try {
    // resolve tag_id ---------------------------------------------------
    if (!isTrending && !tagId && tagSlug) {
      tagId = resolveTagId(tagSlug);
      if (!tagId) tagId = await resolveTagIdRemote(tagSlug);
    }

    // Determine sort order
    const order = sortParam === 'newest' ? 'startDate' : 'volume';

    // fetch events from Gamma (events endpoint = events + nested markets)
    // NOTE: do NOT set active=true — fast-cycling markets (BTC 5-min, SOL 15-min)
    // flip between active/inactive so quickly that this filter hides them.
    // NOTE: Gamma API does NOT support text search (title, _q, search params
    // are all silently ignored). For text queries we fetch a large batch and
    // filter server-side by matching keywords against event title + market
    // questions.  For tag-based browsing the API works fine.
    // For "Trending" mode: fetch top events across ALL categories by volume.

    const params = new URLSearchParams({
      limit: (textQuery || filterText) ? '500' : eventsLimit,   // grab more when filtering
      order: isTrending ? 'volume' : order,     // always sort by volume for trending
      ascending: 'false',
    });
    // For Up/Down markets (include_closed): don't filter by closed so we get past+current+future windows
    if (!includeClosed) {
      params.set('closed', 'false');
    }
    if (!isTrending && tagId) params.set('tag_id', tagId);

    const url = `https://gamma-api.polymarket.com/events?${params.toString()}`;
    console.log('[Polymarket] fetching', url);

    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(GAMMA_TIMEOUT_MS),
    });

    if (!response.ok) {
      console.error('[Polymarket] Gamma returned', response.status);
      return NextResponse.json({ events: [] }, { status: 200 });
    }

    const raw = await response.json();
    let events = Array.isArray(raw) ? raw : [];

    // Server-side text filtering (Gamma won't do it for us)
    if (textQuery) {
      const keywords = textQuery.toLowerCase().split(/\s+/).filter(Boolean);
      events = events.filter((e: any) => {
        const haystack = [
          e.title || '',
          ...(e.markets || []).map((m: any) => m.question || ''),
        ].join(' ').toLowerCase();
        return keywords.every((kw: string) => haystack.includes(kw));
      });
      // Cap to requested limit
      events = events.slice(0, Number(eventsLimit));
    }

    // Asset-specific filter (used alongside tag_id for Up/Down markets)
    if (filterText) {
      const keywords = filterText.toLowerCase().split(/\s+/).filter(Boolean);
      events = events.filter((e: any) => {
        const haystack = (e.title || '').toLowerCase();
        return keywords.every((kw: string) => haystack.includes(kw));
      });
      events = events.slice(0, Number(eventsLimit));
    }

    // Shape each event for the frontend
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const shaped = events.map((e: any) => {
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
        startDate: m.startDate,
        endDate: m.endDate,
        active: m.active,
        closed: m.closed,
        image: m.image,
        groupItemTitle: m.groupItemTitle,
        clobTokenIds: m.clobTokenIds,
      }));

      return {
        id: e.id,
        title: e.title,
        slug: e.slug,
        image: e.image,
        description: (e.description || '').slice(0, 200),
        startDate: e.startDate,
        endDate: e.endDate,
        marketsCount: markets.length,
        markets,
      };
    });

    return NextResponse.json({ events: shaped });
  } catch (error) {
    console.error('[Polymarket markets]', error);
    return NextResponse.json({ events: [] }, { status: 200 });
  }
}
