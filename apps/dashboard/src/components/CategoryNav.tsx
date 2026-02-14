'use client';

import { useState, useRef, useEffect, useMemo } from 'react';
import { usePolymarketCategory } from '@/contexts/PolymarketCategoryContext';
import { cn } from '@/lib/utils';
import { SIDEBAR_PARENT_SLUGS } from './PolymarketMarketsGrid';

interface Tag {
  id: string;
  label: string;
  slug: string;
  /** If set, this subcategory triggers a text search instead of tag filtering */
  searchQuery?: string;
}

interface CategoryGroup {
  id: string;
  label: string;
  slug: string;
  children?: Tag[];
}

/* ── Two-level category hierarchy (Gamma IDs verified 2026-02-13) ── */

/* Special "Trending" pseudo-category: no tag_id, fetches top volume across all markets */
const TRENDING: CategoryGroup = { id: '__trending__', label: 'Trending', slug: '__trending__' };

const MAIN_CATEGORIES: CategoryGroup[] = [
  TRENDING,
  {
    id: '2', label: 'Politics', slug: 'politics',
    children: [
      { id: '144',    label: 'Elections',        slug: 'elections' },
      { id: '126',    label: 'Trump',            slug: 'trump' },
      { id: '101191', label: 'Trump Presidency', slug: 'trump-presidency' },
      { id: '78',     label: 'Iran',             slug: 'iran' },
      { id: '95',     label: 'Russia',           slug: 'russia' },
      { id: '96',     label: 'Ukraine',          slug: 'ukraine' },
      { id: '159',    label: 'Fed',              slug: 'fed' },
      { id: '180',    label: 'Israel',           slug: 'israel' },
      { id: '154',    label: 'Middle East',      slug: 'middle-east' },
      { id: '246',    label: 'Venezuela',        slug: 'venezuela' },
      { id: '270',    label: 'Putin',            slug: 'putin' },
      { id: '514',    label: 'Congress',         slug: 'congress' },
      { id: '734',    label: 'UK',               slug: 'uk' },
      { id: '1397',   label: 'Immigration',      slug: 'immigration' },
      { id: '264',    label: 'Primaries',        slug: 'primaries' },
      { id: '1597',   label: 'Global Elections', slug: 'global-elections' },
      { id: '100196', label: 'Fed Rates',        slug: 'fed-rates' },
      { id: '101550', label: 'Jerome Powell',    slug: 'jerome-powell' },
      { id: '101542', label: 'Gov Shutdown',     slug: 'gov-shutdown' },
      { id: '101800', label: 'Economic Policy',  slug: 'economic-policy' },
    ],
  },
  {
    id: '1', label: 'Sports', slug: 'sports',
    children: [
      { id: '450',    label: 'NFL',      slug: 'nfl' },
      { id: '745',    label: 'NBA',      slug: 'nba' },
      { id: '100350', label: 'Soccer',   slug: 'soccer' },
      { id: '281',    label: 'MMA',      slug: 'mma' },
      { id: '683',    label: 'Boxing',   slug: 'boxing' },
      { id: '864',    label: 'Tennis',   slug: 'tennis' },
      { id: '100088', label: 'Hockey',   slug: 'hockey' },
      { id: '678',    label: 'Baseball', slug: 'baseball' },
      { id: '100219', label: 'Golf',     slug: 'golf' },
      { id: '517',    label: 'Cricket',  slug: 'cricket' },
      { id: '64',     label: 'Esports',  slug: 'esports' },
    ],
  },
  {
    id: '21', label: 'Crypto', slug: 'crypto',
    children: [
      { id: '102127', label: 'Up/Down',        slug: 'up-or-down' },
      { id: '102127', label: 'BTC Up/Down',    slug: 'btc-upordown' },
      { id: '102127', label: 'ETH Up/Down',    slug: 'eth-upordown' },
      { id: '102127', label: 'SOL Up/Down',    slug: 'sol-upordown' },
      { id: '102127', label: 'XRP Up/Down',    slug: 'xrp-upordown' },
      { id: '235',    label: 'Bitcoin',         slug: 'bitcoin' },
      { id: '39',     label: 'Ethereum',        slug: 'ethereum' },
      { id: '818',    label: 'Solana',          slug: 'solana' },
      { id: '1312',   label: 'Crypto Prices',   slug: 'crypto-prices' },
      { id: '136',    label: 'Airdrops',        slug: 'airdrops' },
      { id: '102134', label: 'Hit Price',       slug: 'hit-price' },
      { id: '102368', label: 'Pre Market',      slug: 'pre-market' },
      { id: '100732', label: 'Opinion',         slug: 'opinion' },
      { id: '102332', label: 'MegaETH',         slug: 'megaeth' },
      { id: '102873', label: 'Aztec',           slug: 'aztec' },
      { id: '103656', label: 'Superform',       slug: 'superform' },
      { id: '103717', label: 'Espresso',        slug: 'espresso' },
    ],
  },
  {
    id: '120', label: 'Finance', slug: 'finance',
    children: [
      { id: '604',    label: 'Stocks',        slug: 'stocks' },
      { id: '159',    label: 'Fed',            slug: 'fed' },
      { id: '100196', label: 'Fed Rates',      slug: 'fed-rates' },
      { id: '600',    label: 'IPOs',           slug: 'ipos' },
      { id: '101031', label: 'Commodities',    slug: 'commodities' },
      { id: '101589', label: 'Gold',           slug: 'gold' },
      { id: '100733', label: 'Silver',         slug: 'silver' },
      { id: '100266', label: 'NVDA',           slug: 'nvda' },
      { id: '102127', label: 'Up Or Down',     slug: 'up-or-down' },
      { id: '102451', label: 'Earnings Calls', slug: 'earnings-calls' },
      { id: '100343', label: 'Mentions',       slug: 'mention-markets' },
      { id: '101999', label: 'Big Tech',       slug: 'big-tech' },
      { id: '101647', label: 'Meta',           slug: 'meta' },
      { id: '102679', label: 'MSFT',           slug: 'msft' },
      { id: '102680', label: 'AAPL',           slug: 'aapl' },
      { id: '102683', label: 'SPX',            slug: 'spx' },
      { id: '702',    label: 'Inflation',      slug: 'inflation' },
      { id: '101758', label: 'Tariffs',        slug: 'tariffs' },
    ],
  },
  {
    id: '100265', label: 'Geopolitics', slug: 'geopolitics',
    children: [
      { id: '78',  label: 'Iran',        slug: 'iran' },
      { id: '96',  label: 'Ukraine',     slug: 'ukraine' },
      { id: '246', label: 'Venezuela',   slug: 'venezuela' },
      { id: '180', label: 'Israel',      slug: 'israel' },
      { id: '154', label: 'Middle East', slug: 'middle-east' },
      { id: '95',  label: 'Russia',      slug: 'russia' },
      { id: '270', label: 'Putin',       slug: 'putin' },
    ],
  },
  {
    id: '1401', label: 'Tech', slug: 'tech',
    children: [
      { id: '439',    label: 'AI',                 slug: 'ai' },
      { id: '282',    label: 'Elon Musk',          slug: 'elon-musk' },
      { id: '63',     label: 'SpaceX',             slug: 'spacex' },
      { id: '537',    label: 'OpenAI',             slug: 'openai' },
      { id: '540',    label: 'Grok',               slug: 'grok' },
      { id: '728',    label: 'Tesla',              slug: 'tesla' },
      { id: '1097',   label: 'Apple',              slug: 'apple' },
      { id: '970',    label: 'App Store',          slug: 'app-store' },
      { id: '600',    label: 'IPOs',               slug: 'ipos' },
      { id: '101999', label: 'Big Tech',           slug: 'big-tech' },
      { id: '530',    label: 'TikTok',             slug: 'tiktok' },
      { id: '93',     label: 'Prediction Markets', slug: 'prediction-markets' },
      { id: '101473', label: 'MicroStrategy',      slug: 'microstrategy' },
      { id: '1410',   label: 'Gemini',             slug: 'gemini' },
      { id: '101890', label: 'Hack',               slug: 'hack' },
      { id: '74',     label: 'Science',            slug: 'science' },
    ],
  },
  { id: '107',    label: 'Business', slug: 'business' },
  { id: '100328', label: 'Economy',  slug: 'economy' },
  { id: '101970', label: 'World',    slug: 'world' },
  { id: '74',     label: 'Science',  slug: 'science' },
  { id: '87',     label: 'Climate',  slug: 'climate' },
  { id: '414',    label: 'Health',   slug: 'health' },
  {
    id: '596', label: 'Culture', slug: 'pop-culture',
    children: [
      { id: '100',    label: 'Music',       slug: 'music' },
      { id: '53',     label: 'Movies',      slug: 'movies' },
      { id: '100338', label: 'TV',          slug: 'tv' },
      { id: '286',    label: 'Celebrities', slug: 'celebrities' },
    ],
  },
];

/* Build a quick lookup: child slug/id → parent slug */
function buildChildToParentMap(): Map<string, string> {
  const map = new Map<string, string>();
  for (const cat of MAIN_CATEGORIES) {
    if (cat.children) {
      for (const child of cat.children) {
        map.set(child.slug, cat.slug);
        map.set(child.id, cat.slug);
      }
    }
  }
  return map;
}

export function CategoryNav() {
  const { categorySlug, categoryTagId, searchQuery, setCategory, setSearchQuery } = usePolymarketCategory();
  const [localQuery, setLocalQuery] = useState(searchQuery);
  const [activeParent, setActiveParent] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const childToParent = useMemo(() => buildChildToParentMap(), []);

  /* Derive which parent group is active based on current category or search */
  useEffect(() => {
    // If a search-based subcategory is active, find its parent
    if (searchQuery) {
      for (const cat of MAIN_CATEGORIES) {
        if (cat.children?.some(c => c.searchQuery === searchQuery)) {
          setActiveParent(cat.slug);
          return;
        }
      }
      // Generic search (not a subcategory shortcut) — don't force a parent
      return;
    }
    if (!categorySlug && !categoryTagId) {
      setActiveParent(null);
      return;
    }
    // Overview mode — no category highlighted
    if (categorySlug === '__overview__') {
      setActiveParent(null);
      return;
    }
    // Is it a main category?
    const main = MAIN_CATEGORIES.find(c => c.slug === categorySlug || c.id === categoryTagId);
    if (main) { setActiveParent(main.slug); return; }
    // Is it a child?
    const parent = childToParent.get(categorySlug ?? '') || childToParent.get(categoryTagId ?? '');
    if (parent) { setActiveParent(parent); return; }
    setActiveParent(null);
  }, [categorySlug, categoryTagId, searchQuery, childToParent]);

  // Sync local query when context search clears
  useEffect(() => {
    if (!searchQuery) setLocalQuery('');
  }, [searchQuery]);

  const handleSearchChange = (value: string) => {
    setLocalQuery(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setSearchQuery(value.trim());
    }, 400);
  };

  const handleClear = () => {
    setLocalQuery('');
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setSearchQuery('');
  };

  const activeParentData = MAIN_CATEGORIES.find(c => c.slug === activeParent);
  const subcategories = activeParentData?.children;

  /* Is the current selection the "All" for the parent, or a specific child? */
  const isParentAll = !searchQuery && categorySlug === activeParentData?.slug;

  return (
    <div className="border-b border-border bg-card">
      <div className="max-w-7xl mx-auto px-3 sm:px-4">
        {/* ── Main categories bar ── */}
        <div className="flex items-center gap-1.5 py-2 overflow-x-auto scrollbar-thin">
          {/* Main category buttons */}
          {MAIN_CATEGORIES.map((cat) => {
            const isTrending = cat.slug === '__trending__';
            const isActive = activeParent === cat.slug;
            return (
              <button
                key={cat.id}
                onClick={() => {
                  if (activeParent === cat.slug && isParentAll && cat.slug !== '__trending__') {
                    // Toggling off a category → go to Trending (never null)
                    setCategory({ id: '__trending__', slug: '__trending__', label: 'Trending' });
                    setActiveParent('__trending__');
                  } else {
                    setCategory({ id: cat.id, slug: cat.slug, label: cat.label });
                  }
                }}
                className={cn(
                  'shrink-0 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap',
                  isTrending && isActive
                    ? 'bg-[#ff6b35]/20 text-[#ff6b35] border-[#ff6b35]/40 font-bold'
                    : isTrending
                      ? 'bg-[#ff6b35]/5 text-[#ff6b35]/80 border-[#ff6b35]/20 hover:bg-[#ff6b35]/15 hover:text-[#ff6b35]'
                      : isActive
                        ? 'bg-accent/20 text-accent border-accent/40 font-bold'
                        : 'bg-white/5 text-muted border-white/10 hover:bg-white/10 hover:text-white',
                )}
              >
                {isTrending && (
                  <svg className="w-3 h-3 inline-block mr-1 -mt-px" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M17.66 11.2C17.43 10.9 17.15 10.64 16.89 10.38C16.22 9.78 15.46 9.35 14.82 8.72C13.33 7.26 13 4.85 13.95 3C13 3.23 12.17 3.75 11.46 4.32C8.87 6.4 7.88 10.07 9.07 13.22C9.11 13.32 9.15 13.42 9.15 13.55C9.15 13.77 9 13.97 8.8 14.05C8.57 14.15 8.33 14.09 8.14 13.93C8.08 13.88 8.04 13.83 8 13.76C6.87 12.33 6.69 10.28 7.45 8.64C5.78 10 4.87 12.3 5 14.47C5.06 14.97 5.12 15.47 5.29 15.97C5.43 16.57 5.7 17.17 6 17.7C7.08 19.43 8.95 20.67 10.96 20.92C13.1 21.19 15.39 20.8 16.96 19.32C18.73 17.64 19.38 15.09 18.43 12.83L18.21 12.36C18.06 12.06 17.86 11.6 17.66 11.2ZM14.5 17.5C14.22 17.74 13.76 18 13.4 18.1C12.28 18.5 11.16 17.94 10.5 17.28C11.69 17 12.4 16.12 12.61 15.23C12.78 14.43 12.46 13.77 12.33 13C12.21 12.26 12.23 11.63 12.5 10.94C12.69 11.32 12.89 11.7 13.13 12C13.9 13 15.11 13.44 15.37 14.8C15.41 14.94 15.43 15.08 15.43 15.23C15.46 16.05 15.1 16.95 14.5 17.5Z"/>
                  </svg>
                )}
                {cat.label}
              </button>
            );
          })}
        </div>

        {/* ── Subcategories bar (only when parent has children AND no sidebar) ── */}
        {subcategories && subcategories.length > 0 && !SIDEBAR_PARENT_SLUGS.has(activeParent ?? '') && (
          <div className="flex items-center gap-1 pb-2 overflow-x-auto scrollbar-thin -mt-0.5">
            <span className="text-[10px] text-muted/50 font-medium shrink-0 mr-1 uppercase tracking-wider">
              {activeParentData!.label}
            </span>

            {/* "All" button */}
            <button
              onClick={() => setCategory({ id: activeParentData!.id, slug: activeParentData!.slug, label: activeParentData!.label })}
              className={cn(
                'shrink-0 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap',
                isParentAll
                  ? 'bg-accent/20 text-accent'
                  : 'text-muted hover:text-white hover:bg-white/5',
              )}
            >
              All
            </button>

            <span className="w-px h-4 bg-border/50 shrink-0 mx-0.5" />

            {/* Subcategory buttons */}
            {subcategories.map((sub) => {
              const isSearchSub = !!sub.searchQuery;
              const isActive = isSearchSub
                ? searchQuery === sub.searchQuery
                : categorySlug === sub.slug;

              return (
                <button
                  key={sub.id}
                  onClick={() => {
                    if (isSearchSub) {
                      // Search-based subcategory (e.g. "BTC Up/Down")
                      setLocalQuery(sub.searchQuery!);
                      if (debounceRef.current) clearTimeout(debounceRef.current);
                      setSearchQuery(sub.searchQuery!);
                      // Keep parent highlighted
                      setActiveParent(activeParent);
                    } else {
                      setCategory(sub);
                    }
                  }}
                  className={cn(
                    'shrink-0 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap',
                    isActive
                      ? 'bg-accent/20 text-accent'
                      : 'text-muted hover:text-white hover:bg-white/5',
                  )}
                >
                  {sub.label}
                </button>
              );
            })}
          </div>
        )}

      </div>

    </div>
  );
}

