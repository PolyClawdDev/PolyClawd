'use client';

import { useEffect, useState, useCallback } from 'react';
import { cn } from '@/lib/utils';
import { EventDetailView } from './EventDetailView';
import { usePolymarketCategory } from '@/contexts/PolymarketCategoryContext';

/* ── Types ───────────────────────────────────────────────────────── */

interface GammaMarket {
  id: string;
  question: string;
  slug: string;
  outcomes?: string;
  outcomePrices?: string;
  volumeNum?: number;
  volume?: string | number;
  liquidity?: number | string;
  image?: string;
  startDate?: string;
  endDate?: string;
  active?: boolean;
  closed?: boolean;
  groupItemTitle?: string;
}

interface GammaEvent {
  id: string;
  title: string;
  slug: string;
  image?: string;
  description?: string;
  startDate?: string;
  endDate?: string;
  marketsCount: number;
  markets: GammaMarket[];
}

interface PolymarketMarketsGridProps {
  tagId: string | null;
  tagSlug: string | null;
  tagLabel: string | null;
  searchQuery?: string;
}

type SortMode = 'volume' | 'newest';

/* Categories that default to "newest" sort (short-duration markets) */
const NEWEST_DEFAULT_SLUGS = new Set([
  'crypto', 'bitcoin', 'ethereum', 'solana', 'up-or-down',
  'btc-upordown', 'eth-upordown', 'sol-upordown', 'xrp-upordown',
]);
const NEWEST_DEFAULT_IDS = new Set([
  '21',   // crypto
  '235',  // bitcoin
  '39',   // ethereum
  '818',  // solana
]);

/* ── Sidebar configuration ──────────────────────────────────────── */

interface SidebarItem {
  label: string;
  slug: string;
  id: string;
  color: string;
  sep?: boolean;
}

const CRYPTO_SIDEBAR: SidebarItem[] = [
  { label: 'All',           slug: 'crypto',        id: '21',     color: 'bg-accent/20 text-accent' },
  { label: 'Up/Down',       slug: 'up-or-down',    id: '102127', color: 'bg-emerald-500/20 text-emerald-400', sep: true },
  { label: 'BTC Up/Down',   slug: 'btc-upordown',  id: '102127', color: 'bg-orange-500/20 text-orange-400' },
  { label: 'ETH Up/Down',   slug: 'eth-upordown',  id: '102127', color: 'bg-indigo-500/20 text-indigo-400' },
  { label: 'SOL Up/Down',   slug: 'sol-upordown',  id: '102127', color: 'bg-purple-500/20 text-purple-400' },
  { label: 'XRP Up/Down',   slug: 'xrp-upordown',  id: '102127', color: 'bg-slate-400/20 text-slate-300' },
  { label: 'Bitcoin',       slug: 'bitcoin',        id: '235',    color: 'bg-orange-500/20 text-orange-400', sep: true },
  { label: 'Ethereum',      slug: 'ethereum',       id: '39',     color: 'bg-indigo-500/20 text-indigo-400' },
  { label: 'Solana',        slug: 'solana',         id: '818',    color: 'bg-purple-500/20 text-purple-400' },
  { label: 'Pre Market',    slug: 'pre-market',     id: '102368', color: 'bg-yellow-500/20 text-yellow-400', sep: true },
  { label: 'Hit Price',     slug: 'hit-price',      id: '102134', color: 'bg-pink-500/20 text-pink-400' },
  { label: 'Crypto Prices', slug: 'crypto-prices',  id: '1312',   color: 'bg-cyan-500/20 text-cyan-400' },
  { label: 'Airdrops',      slug: 'airdrops',       id: '136',    color: 'bg-sky-500/20 text-sky-400' },
  { label: 'MegaETH',       slug: 'megaeth',        id: '102332', color: 'bg-red-500/20 text-red-400' },
  { label: 'Microstrategy', slug: 'microstrategy',  id: '101473', color: 'bg-orange-600/20 text-orange-500' },
];

const FINANCE_SIDEBAR: SidebarItem[] = [
  { label: 'All',            slug: 'finance',        id: '120',    color: 'bg-accent/20 text-accent' },
  { label: 'Stocks',         slug: 'stocks',         id: '604',    color: 'bg-emerald-500/20 text-emerald-400', sep: true },
  { label: 'Big Tech',       slug: 'big-tech',       id: '101999', color: 'bg-blue-500/20 text-blue-400' },
  { label: 'NVDA',           slug: 'nvda',           id: '100266', color: 'bg-green-500/20 text-green-400' },
  { label: 'AAPL',           slug: 'aapl',           id: '102680', color: 'bg-gray-400/20 text-gray-300' },
  { label: 'MSFT',           slug: 'msft',           id: '102679', color: 'bg-blue-400/20 text-blue-300' },
  { label: 'Meta',           slug: 'meta',           id: '101647', color: 'bg-sky-500/20 text-sky-400' },
  { label: 'SPX',            slug: 'spx',            id: '102683', color: 'bg-red-500/20 text-red-400' },
  { label: 'Commodities',    slug: 'commodities',    id: '101031', color: 'bg-amber-500/20 text-amber-400', sep: true },
  { label: 'Gold',           slug: 'gold',           id: '101589', color: 'bg-yellow-500/20 text-yellow-400' },
  { label: 'Silver',         slug: 'silver',         id: '100733', color: 'bg-gray-300/20 text-gray-200' },
  { label: 'Fed Rates',      slug: 'fed-rates',      id: '100196', color: 'bg-violet-500/20 text-violet-400', sep: true },
  { label: 'Earnings Calls', slug: 'earnings-calls', id: '102451', color: 'bg-teal-500/20 text-teal-400' },
  { label: 'IPOs',           slug: 'ipos',           id: '600',    color: 'bg-rose-500/20 text-rose-400' },
  { label: 'Inflation',      slug: 'inflation',      id: '702',    color: 'bg-orange-500/20 text-orange-400' },
  { label: 'Tariffs',        slug: 'tariffs',        id: '101758', color: 'bg-red-400/20 text-red-300' },
];

/* Parent detection */
const CRYPTO_SLUG_SET = new Set(CRYPTO_SIDEBAR.map(i => i.slug));
const FINANCE_SLUG_SET = new Set(FINANCE_SIDEBAR.map(i => i.slug));

function detectParent(tagSlug: string | null): 'crypto' | 'finance' | null {
  if (!tagSlug) return null;
  if (CRYPTO_SLUG_SET.has(tagSlug)) return 'crypto';
  if (FINANCE_SLUG_SET.has(tagSlug)) return 'finance';
  return null;
}

/** Sidebar parents — exported so CategoryNav can hide its horizontal sub-bar */
export const SIDEBAR_PARENT_SLUGS = new Set(['crypto', 'finance']);

/* ── Helpers ─────────────────────────────────────────────────────── */

function parseJsonArray<T>(raw: string | undefined): T[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

function formatVolume(v: number | string | undefined): string {
  const n = typeof v === 'string' ? parseFloat(v) : (v ?? 0);
  if (!n || isNaN(n)) return '$0';
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return m >= 10 ? `$${Math.round(m)}m` : `$${m.toFixed(1).replace(/\.0$/, '')}m`;
  }
  if (n >= 1_000) return `$${Math.round(n / 1_000)}k`;
  return `$${Math.round(n)}`;
}

/** Shorten a market question for compact display in multi-market cards */
function shortenLabel(market: GammaMarket, eventTitle: string): string {
  if (market.groupItemTitle) return market.groupItemTitle;
  if (!market.question) return '—';
  const q = market.question.replace(/\?$/, '').trim();
  const titleWords = new Set(eventTitle.toLowerCase().split(/\s+/).filter(w => w.length > 3));
  const qWords = q.split(/\s+/);
  const unique = qWords.filter(w => !titleWords.has(w.toLowerCase()) && !['will', 'what', 'the', 'be', 'is', 'are', 'in', 'on', 'at', 'of', 'for', 'to', 'a', 'an'].includes(w.toLowerCase()));
  if (unique.length > 0 && unique.length < qWords.length * 0.8) {
    const result = unique.join(' ').trim();
    if (result.length > 3) return result.length > 30 ? result.slice(0, 27) + '…' : result;
  }
  return q.length > 30 ? q.slice(0, 27) + '…' : q;
}

function getDefaultSort(tagSlug: string | null, tagId: string | null): SortMode {
  if (tagSlug && NEWEST_DEFAULT_SLUGS.has(tagSlug.toLowerCase())) return 'newest';
  if (tagId && NEWEST_DEFAULT_IDS.has(tagId)) return 'newest';
  return 'volume';
}

/* ── Component ───────────────────────────────────────────────────── */

export function PolymarketMarketsGrid({ tagId, tagSlug, tagLabel, searchQuery }: PolymarketMarketsGridProps) {
  const [events, setEvents] = useState<GammaEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedEventSlug, setSelectedEventSlug] = useState<string | null>(null);
  const [selectedEventTitle, setSelectedEventTitle] = useState<string | null>(null);
  const [sort, setSort] = useState<SortMode>(() => getDefaultSort(tagSlug, tagId));

  const { setCategory } = usePolymarketCategory();

  const isSearch = !!searchQuery;

  /* Sidebar detection */
  const parentSlug = isSearch ? null : detectParent(tagSlug);
  const sidebarItems = parentSlug === 'crypto' ? CRYPTO_SIDEBAR : parentSlug === 'finance' ? FINANCE_SIDEBAR : null;

  // Reset sort default when category changes
  useEffect(() => {
    setSort(getDefaultSort(tagSlug, tagId));
  }, [tagSlug, tagId]);

  const isTrending = tagSlug === '__trending__' || tagId === '__trending__';

  /* Detect asset-specific Up/Down slugs → pass tag + filter */
  const ASSET_FILTER_MAP: Record<string, string> = {
    'btc-upordown': 'Bitcoin',
    'eth-upordown': 'Ethereum',
    'sol-upordown': 'Solana',
    'xrp-upordown': 'XRP',
  };
  const assetFilter = tagSlug ? ASSET_FILTER_MAP[tagSlug] : undefined;

  const fetchEvents = useCallback(() => {
    if (!tagId && !tagSlug && !searchQuery) { setEvents([]); return; }

    setLoading(true);
    setSelectedEventSlug(null);

    const params = new URLSearchParams();
    if (searchQuery) {
      params.set('q', searchQuery);
    } else if (isTrending) {
      params.set('trending', '1');
    } else {
      if (tagId && /^\d+$/.test(tagId)) params.set('tag_id', tagId);
      if (tagSlug) params.set('tag_slug', tagSlug);
    }
    // For Up/Down markets: asset text filter + bigger limit + include recently closed
    if (assetFilter) {
      params.set('filter', assetFilter);
      params.set('limit', '200');
      params.set('include_closed', '1');
    } else {
      params.set('limit', '100');
    }
    params.set('sort', sort);

    fetch(`/api/polymarket/markets?${params.toString()}`)
      .then(r => r.json())
      .then((data: { events?: GammaEvent[] } | GammaEvent[]) => {
        const list = Array.isArray(data) ? data : (data?.events ?? []);
        setEvents(list);
      })
      .catch(() => setEvents([]))
      .finally(() => setLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tagId, tagSlug, sort, searchQuery, isTrending, assetFilter]);

  useEffect(() => {
    fetchEvents();
    // Auto-refresh every 30s for Up/Down markets (new windows created every 5 min)
    // and every 60s for other categories
    const refreshMs = assetFilter ? 30_000 : 60_000;
    const iv = setInterval(fetchEvents, refreshMs);
    return () => clearInterval(iv);
  }, [fetchEvents, assetFilter]);

  if (!tagId && !tagSlug && !searchQuery) return null;

  // ── Detail view when an event is selected ──
  if (selectedEventSlug) {
    return (
      <EventDetailView
        eventSlug={selectedEventSlug}
        eventTitle={selectedEventTitle || undefined}
        onBack={() => setSelectedEventSlug(null)}
      />
    );
  }

  // ── Grid view ──
  const label = isSearch ? `Results for "${searchQuery}"` : (isTrending ? 'Trending' : (tagLabel || tagSlug || 'Markets'));
  const totalMarkets = events.reduce((s, e) => s + (e.marketsCount || e.markets?.length || 0), 0);

  const gridContent = (
    <div className="flex-1 min-w-0">
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
          <h2 className="text-sm font-bold text-white uppercase tracking-wider">{label}</h2>
          <div className="flex items-center gap-3">
            {/* Sort toggle */}
            <div className="flex items-center rounded-lg border border-border overflow-hidden">
              <button
                onClick={() => setSort('volume')}
                className={cn(
                  'px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition-colors',
                  sort === 'volume'
                    ? 'bg-accent/15 text-accent'
                    : 'bg-transparent text-muted hover:text-white'
                )}
              >
                Top Volume
              </button>
              <button
                onClick={() => setSort('newest')}
                className={cn(
                  'px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition-colors border-l border-border',
                  sort === 'newest'
                    ? 'bg-accent/15 text-accent'
                    : 'bg-transparent text-muted hover:text-white'
                )}
              >
                Newest
              </button>
            </div>
            <span className="text-[10px] text-muted">
              {loading ? 'Loading…' : `${events.length} events · ${totalMarkets} markets`}
            </span>
          </div>
        </div>

        {loading ? (
          <div className={cn(
            'grid gap-3',
            sidebarItems ? 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
          )}>
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="rounded-xl bg-[#1e2428] border border-white/[0.08] p-4 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-full bg-white/[0.06] animate-pulse shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3 bg-white/[0.06] rounded animate-pulse w-4/5" />
                    <div className="h-3 bg-white/[0.06] rounded animate-pulse w-3/5" />
                  </div>
                </div>
                <div className="flex gap-2">
                  <div className="flex-1 h-9 rounded-lg bg-white/[0.04] animate-pulse" />
                  <div className="flex-1 h-9 rounded-lg bg-white/[0.04] animate-pulse" />
                </div>
                <div className="h-px bg-white/[0.05]" />
                <div className="h-2.5 bg-white/[0.04] rounded animate-pulse w-1/3" />
              </div>
            ))}
          </div>
        ) : events.length === 0 ? (
          <p className="text-xs text-muted py-8 text-center">No events in this category.</p>
        ) : (
          <div className={cn(
            'grid gap-3 overflow-y-auto max-h-[80vh] pr-1',
            sidebarItems ? 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
          )}>
            {events.map(evt => (
              <EventCard
                key={evt.id}
                event={evt}
                onClick={() => {
                  setSelectedEventSlug(evt.slug);
                  setSelectedEventTitle(evt.title);
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );

  /* No sidebar → just the grid */
  if (!sidebarItems) return gridContent;

  /* With sidebar */
  return (
    <div className="flex gap-4">
      {/* ── Sidebar ── */}
      <div className="w-48 shrink-0 hidden md:block">
        <div className="sticky top-4 rounded-xl border border-border bg-card p-2 space-y-0.5 max-h-[85vh] overflow-y-auto scrollbar-thin">
          {sidebarItems.map((item, idx) => {
            const isActive = tagSlug === item.slug;
            return (
              <div key={item.slug + idx}>
                {item.sep && idx > 0 && <div className="h-px bg-white/[0.06] my-1.5 mx-1" />}
                <button
                  onClick={() => setCategory({ id: item.id, slug: item.slug, label: item.label })}
                  className={cn(
                    'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12px] transition-all text-left group/sb',
                    isActive
                      ? 'bg-white/[0.08] text-white font-semibold'
                      : 'text-[#8b949e] hover:text-white hover:bg-white/[0.04]',
                  )}
                >
                  <span className={cn(
                    'w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-bold shrink-0 transition-all',
                    isActive ? item.color : 'bg-white/[0.06] text-white/40 group-hover/sb:text-white/60',
                  )}>
                    {item.label === 'All' ? (
                      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
                      </svg>
                    ) : item.label[0]}
                  </span>
                  <span className="truncate flex-1">{item.label}</span>
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Grid ── */}
      {gridContent}
    </div>
  );
}

/* ── Helpers ─────────────────────────────────────────────────────── */

function formatEndDate(dateStr?: string): string | null {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return null;
  const now = new Date();
  const diff = d.getTime() - now.getTime();
  if (diff < 0) return null;
  if (diff < 60 * 60 * 1000) return `${Math.round(diff / 60000)}m`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.round(diff / 3600000)}h`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (d.getFullYear() === now.getFullYear()) return `${months[d.getMonth()]} ${d.getDate()}`;
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/* ── Event card (Polymarket style) ──────────────────────────────── */

function EventCard({ event, onClick }: { event: GammaEvent; onClick: () => void }) {
  const topMarket = event.markets?.[0];
  const outcomes = parseJsonArray<string>(topMarket?.outcomes);
  const prices = parseJsonArray<string>(topMarket?.outcomePrices);

  const totalVol = event.markets?.reduce((s, m) => {
    const v = typeof m.volume === 'string' ? parseFloat(m.volume) : (m.volumeNum ?? m.volume ?? 0);
    return s + (isNaN(v as number) ? 0 : (v as number));
  }, 0) || 0;

  const totalLiq = event.markets?.reduce((s, m) => {
    const l = typeof m.liquidity === 'string' ? parseFloat(m.liquidity) : (typeof m.liquidity === 'number' ? m.liquidity : 0);
    return s + (isNaN(l) ? 0 : l);
  }, 0) || 0;

  /* Detect market type */
  const isBinary =
    outcomes.length === 2 &&
    outcomes[0]?.toLowerCase() === 'yes' &&
    outcomes[1]?.toLowerCase() === 'no';

  const isUpDown =
    outcomes.length === 2 &&
    outcomes.some(o => o.toLowerCase() === 'up') &&
    outcomes.some(o => o.toLowerCase() === 'down');

  const hasMultipleMarkets = (event.marketsCount || event.markets?.length || 0) > 1;
  const yesPct = prices[0] ? Math.round(parseFloat(prices[0]) * 100) : null;
  const noPct = prices[1] ? Math.round(parseFloat(prices[1]) * 100) : null;

  /* Badges */
  const isNew = event.startDate
    ? Date.now() - new Date(event.startDate).getTime() < 48 * 60 * 60 * 1000
    : false;
  const isLive = event.markets?.some(m => {
    if (!m.endDate) return false;
    const end = new Date(m.endDate).getTime();
    return end > Date.now() && end - Date.now() < 24 * 60 * 60 * 1000;
  });

  const cardImage = event.image || topMarket?.image;
  const endDateLabel = formatEndDate(event.endDate || topMarket?.endDate);

  return (
    <div
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={e => { if (e.key === 'Enter') onClick(); }}
      className={cn(
        'rounded-xl border bg-[#1e2428] w-full cursor-pointer group',
        'hover:border-white/20 hover:bg-[#232a2f] transition-all text-left',
        'flex flex-col',
        'border-white/[0.08]',
      )}
    >
      {/* ── Header: image + title + chance ── */}
      <div className="px-3 pt-3 pb-1.5">
        <div className="flex items-start gap-2.5">
          {cardImage ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={cardImage}
              alt=""
              className="w-8 h-8 rounded-full object-cover shrink-0 border border-white/10 mt-0.5"
            />
          ) : (
            <div className="w-8 h-8 rounded-full shrink-0 bg-white/[0.06] border border-white/10 flex items-center justify-center text-muted text-xs font-bold mt-0.5">
              {(event.title || '?')[0].toUpperCase()}
            </div>
          )}
          <p className="text-xs font-semibold text-white leading-snug line-clamp-2 flex-1 min-w-0">
            {hasMultipleMarkets ? event.title : (topMarket?.question || event.title)}
          </p>
          {(isBinary || isUpDown) && yesPct != null && (
            <div className="text-right shrink-0 ml-0.5">
              <div className="text-base font-bold text-white leading-none tabular-nums">{isBinary ? yesPct : (
                outcomes.findIndex(o => o.toLowerCase() === 'up') >= 0
                  ? Math.round(parseFloat(prices[outcomes.findIndex(o => o.toLowerCase() === 'up')] || '0') * 100)
                  : yesPct
              )}%</div>
              <div className={cn('text-[9px] mt-0.5 font-medium', isUpDown ? 'text-[#3fb950]' : 'text-muted/50')}>
                {isUpDown ? 'Up' : 'chance'}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Content: outcomes ── */}
      <div className="px-3 pb-2 flex-1">
        {isBinary ? (
          /* Binary: compact Yes/No inline pills with cents */
          <div className="flex gap-1.5 mt-1.5">
            <div className="flex-1 py-1 px-2 rounded-md text-[11px] font-semibold text-center bg-[#3fb950]/10 text-[#3fb950] border border-[#3fb950]/20 hover:bg-[#3fb950]/20 transition-colors">
              Yes {yesPct}¢
            </div>
            <div className="flex-1 py-1 px-2 rounded-md text-[11px] font-semibold text-center bg-[#f85149]/10 text-[#f85149] border border-[#f85149]/20 hover:bg-[#f85149]/20 transition-colors">
              No {noPct}¢
            </div>
          </div>
        ) : isUpDown ? (
          /* Up/Down: compact colored pills */
          <div className="flex gap-1.5 mt-1.5">
            {outcomes.map((outcome, i) => {
              const isUp = outcome.toLowerCase() === 'up';
              const cents = prices[i] ? Math.round(parseFloat(prices[i]) * 100) : 0;
              return (
                <div
                  key={i}
                  className={cn(
                    'flex-1 py-1 px-2 rounded-md text-[11px] font-semibold text-center border transition-colors',
                    isUp
                      ? 'bg-[#3fb950]/10 text-[#3fb950] border-[#3fb950]/20'
                      : 'bg-[#f85149]/10 text-[#f85149] border-[#f85149]/20',
                  )}
                >
                  {outcome} {cents}¢
                </div>
              );
            })}
          </div>
        ) : hasMultipleMarkets ? (
          /* Multi-market: compact outcome rows */
          <div className="space-y-1 mt-1.5">
            {event.markets.slice(0, 3).map((market, i) => {
              const mPrices = parseJsonArray<string>(market.outcomePrices);
              const pct = mPrices[0] ? Math.round(parseFloat(mPrices[0]) * 100) : 0;
              const mlabel = shortenLabel(market, event.title);
              return (
                <div key={i} className="flex items-center gap-1.5 text-[11px]">
                  <span className="text-white/70 truncate flex-1 min-w-0">{mlabel}</span>
                  <span className="font-bold text-white tabular-nums shrink-0">{pct}%</span>
                  <span className="px-1 py-px rounded text-[9px] bg-[#3fb950]/10 text-[#3fb950]/80 font-semibold shrink-0">Yes</span>
                  <span className="px-1 py-px rounded text-[9px] bg-[#f85149]/10 text-[#f85149]/80 font-semibold shrink-0">No</span>
                </div>
              );
            })}
            {event.marketsCount > 3 && (
              <span className="text-[9px] text-muted/40 pl-0.5">+{event.marketsCount - 3} more</span>
            )}
          </div>
        ) : (
          /* Single market, named outcomes */
          <div className="space-y-1 mt-1.5">
            {outcomes.slice(0, 4).map((outcome, i) => {
              const pct = prices[i] ? Math.round(parseFloat(prices[i]) * 100) : 0;
              return (
                <div key={i} className="flex items-center gap-1.5 text-[11px]">
                  <span className="text-white/70 truncate flex-1 min-w-0">{outcome}</span>
                  <span className="font-bold text-white tabular-nums shrink-0">{pct}%</span>
                  <span className="px-1 py-px rounded text-[9px] bg-[#3fb950]/10 text-[#3fb950]/80 font-semibold shrink-0">Yes</span>
                  <span className="px-1 py-px rounded text-[9px] bg-[#f85149]/10 text-[#f85149]/80 font-semibold shrink-0">No</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Footer: vol + liquidity + date + icons ── */}
      <div className="px-3 py-2 border-t border-white/[0.05] flex items-center justify-between mt-auto">
        <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
          {isNew && (
            <span className="text-[9px] font-semibold text-[#3fb950] shrink-0">+ NEW</span>
          )}
          {isLive && (
            <span className="flex items-center gap-0.5 text-[9px] font-medium text-red-400 shrink-0">
              <span className="w-1 h-1 rounded-full bg-red-500 animate-pulse inline-block" />
              LIVE
            </span>
          )}
          <span className="text-[10px] text-muted shrink-0">{formatVolume(totalVol)} Vol.</span>
          {totalLiq > 0 && (
            <span className="text-[10px] text-muted/50 shrink-0">{formatVolume(totalLiq)} Liq.</span>
          )}
          {endDateLabel && (
            <span className="text-[9px] text-muted/40 shrink-0 hidden sm:inline">{endDateLabel}</span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
          <svg className="w-3 h-3 text-muted/50" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
          </svg>
          <svg className="w-3 h-3 text-muted/50" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" />
          </svg>
        </div>
      </div>
    </div>
  );
}
