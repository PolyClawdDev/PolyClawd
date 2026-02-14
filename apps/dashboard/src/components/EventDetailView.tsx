'use client';

import { useEffect, useState, useCallback } from 'react';
import { cn } from '@/lib/utils';
import { MarketDetailPanel } from './MarketDetailPanel';
import { AgentWorkspace } from './AgentWorkspace';
import { LiveCryptoChart } from './LiveCryptoChart';
import { MultiOutcomeChart } from './MultiOutcomeChart';

/* ── Types ───────────────────────────────────────────────────────── */

interface Market {
  id: string;
  question: string;
  slug: string;
  outcomes?: string;
  outcomePrices?: string;
  volume?: string | number;
  volumeNum?: number;
  liquidity?: string | number;
  image?: string;
  icon?: string;
  description?: string;
  endDate?: string;
  active?: boolean;
  closed?: boolean;
  conditionId?: string;
  clobTokenIds?: string;
  resolutionSource?: string;
}

interface EventData {
  id: string;
  title: string;
  slug: string;
  image?: string;
  description?: string;
  endDate?: string;
  marketsCount: number;
  markets: Market[];
}

interface EventDetailViewProps {
  eventSlug: string;
  eventTitle?: string;
  onBack: () => void;
}

/* ── Helpers ─────────────────────────────────────────────────────── */

function parseJsonArray<T>(raw: string | undefined): T[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

function formatVol(v: number | string | undefined): string {
  const n = typeof v === 'string' ? parseFloat(v) : (v ?? 0);
  if (!n || isNaN(n)) return '$0';
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

function formatDate(dateStr?: string): string {
  if (!dateStr) return '';
  try {
    return new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  } catch { return ''; }
}

function extractName(question: string): string {
  return question
    .replace(/^Will\s+/i, '')
    .replace(/\s+win\s+the\s+.*$/i, '')
    .replace(/\s+be\s+the\s+.*$/i, '')
    .replace(/\?$/, '')
    .trim();
}

/* ── Up/Down time window detection ──────────────────────────────── */

interface TimeWindow {
  slug: string;
  label: string;        // e.g. "5:30PM"
  title: string;
  isPast: boolean;
  isCurrent: boolean;
  endDate?: string;
}

const UPDOWN_PATTERN = /^(Bitcoin|Ethereum|Solana|XRP)\s+Up\s+or\s+Down/i;
const TIME_EXTRACT = /(\d{1,2}:\d{2}(?:AM|PM)?)\s*[-–]\s*(\d{1,2}:\d{2}(?:AM|PM)?)\s*(ET|EST|EDT)?/i;
function isUpDownEvent(title: string | undefined): boolean {
  return !!title && UPDOWN_PATTERN.test(title);
}

function extractTimeLabel(title: string): string {
  const m = title.match(TIME_EXTRACT);
  if (m) return m[1].replace(/:00/g, '').toUpperCase();
  // Try to get the start time from after the dash
  const parts = title.match(/(\d{1,2}:\d{2})\s*-/);
  if (parts) return parts[1];
  return title.slice(-8).trim();
}

function extractBaseQuery(title: string): string {
  // "Bitcoin Up or Down - February 13, 5:30-5:35PM ET" → "Bitcoin Up or Down"
  const m = title.match(/^((?:Bitcoin|Ethereum|Solana|XRP)\s+Up\s+or\s+Down)/i);
  return m ? m[1] : title.split('-')[0].trim();
}

function extractDateFromTitle(title: string): string | null {
  // "Bitcoin Up or Down - February 14, 6:30PM-6:35PM ET" → "February 14"
  const m = title.match(/(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}/i);
  return m ? m[0] : null;
}

function extractSlugPrefix(slug: string): string | null {
  // "btc-updown-5m-1771025100" → "btc-updown-5m-"
  // "sol-updown-15m-1771022700" → "sol-updown-15m-"
  const m = slug.match(/^([a-z]+-updown-\d+[mhd]-)/);
  return m ? m[1] : null;
}

/* ── Component ───────────────────────────────────────────────────── */

export function EventDetailView({ eventSlug, eventTitle, onBack }: EventDetailViewProps) {
  const [event, setEvent] = useState<EventData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedMarketId, setExpandedMarketId] = useState<string | null>(null);

  // Time window state for Up/Down markets
  const [timeWindows, setTimeWindows] = useState<TimeWindow[]>([]);
  const [activeSlug, setActiveSlug] = useState<string>(eventSlug);
  const [showPast, setShowPast] = useState(false);

  const fetchEvent = useCallback(async (slug: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/polymarket/event?slug=${encodeURIComponent(slug)}`);
      const data = await res.json();
      if (data?.event) {
        setEvent(data.event);
      } else {
        setError(data?.error || 'Event not found');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load event');
    } finally {
      setLoading(false);
    }
  }, []);

  // Fetch the current event
  useEffect(() => { fetchEvent(activeSlug); }, [fetchEvent, activeSlug]);

  // Fetch sibling time windows for Up/Down events
  useEffect(() => {
    const title = event?.title || eventTitle || '';
    const slug = event?.slug || activeSlug;
    if (!isUpDownEvent(title)) return;

    // Build a specific query: "Bitcoin Up or Down February 14" (includes date)
    const baseQuery = extractBaseQuery(title);
    const dateStr = extractDateFromTitle(title);
    const searchQ = dateStr ? `${baseQuery} ${dateStr}` : baseQuery;

    // Get slug prefix to filter by same duration: "btc-updown-5m-"
    const slugPrefix = extractSlugPrefix(slug);

    const params = new URLSearchParams({ q: searchQ, limit: '100', sort: 'newest' });
    fetch(`/api/polymarket/markets?${params}`)
      .then(r => r.json())
      .then((data: { events?: Array<{ slug: string; title: string; endDate?: string; markets?: Array<{ closed?: boolean; endDate?: string }> }> }) => {
        const evts = data?.events || [];
        const now = Date.now();

        const windows: TimeWindow[] = evts
          .filter(e => {
            // Must be an Up/Down event
            if (!isUpDownEvent(e.title)) return false;
            // Must match the same date
            if (dateStr && !e.title.includes(dateStr)) return false;
            // Must match the same duration (slug prefix)
            if (slugPrefix && !e.slug.startsWith(slugPrefix)) return false;
            return true;
          })
          .map(e => {
            const end = e.endDate ? new Date(e.endDate).getTime() : 0;
            const isPast = end > 0 && end < now;
            const isClosed = e.markets?.every(m => m.closed) ?? false;
            return {
              slug: e.slug,
              label: extractTimeLabel(e.title),
              title: e.title,
              isPast: isPast || isClosed,
              isCurrent: e.slug === activeSlug,
              endDate: e.endDate,
            };
          })
          .sort((a, b) => {
            const ea = a.endDate ? new Date(a.endDate).getTime() : 0;
            const eb = b.endDate ? new Date(b.endDate).getTime() : 0;
            return ea - eb;
          });
        setTimeWindows(windows);
      })
      .catch(() => setTimeWindows([]));
  }, [event?.title, event?.slug, eventTitle, activeSlug]);

  const handleWindowClick = useCallback((slug: string) => {
    setActiveSlug(slug);
    setExpandedMarketId(null);
  }, []);

  const handleToggleMarket = useCallback((marketId: string) => {
    setExpandedMarketId((prev) => (prev === marketId ? null : marketId));
  }, []);

  const selectedMarket = event?.markets?.find((m) => m.id === expandedMarketId) || null;

  const totalVol = event?.markets?.reduce((s, m) => {
    const v = typeof m.volume === 'string' ? parseFloat(m.volume) : (m.volumeNum ?? 0);
    return s + (isNaN(v) ? 0 : v);
  }, 0) || 0;

  const isUpDown = isUpDownEvent(event?.title);
  const pastWindows = timeWindows.filter(w => w.isPast);
  const activeWindows = timeWindows.filter(w => !w.isPast);

  return (
    <div className="space-y-4">
      {/* ── Back button & header ─────────────────────────────────── */}
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-border bg-white/5 text-muted hover:text-white hover:bg-white/10 transition-colors"
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
          Back
        </button>
        <h2 className="text-sm font-bold text-white truncate flex-1">
          {event?.title || eventTitle || 'Loading…'}
        </h2>
      </div>

      {/* ── Time window tabs for Up/Down markets ─────────────────── */}
      {isUpDown && timeWindows.length > 1 && (
        <div className="rounded-xl border border-border bg-card px-3 py-2">
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin">
            {/* Past toggle */}
            {pastWindows.length > 0 && (
              <>
                <button
                  onClick={() => setShowPast(!showPast)}
                  className={cn(
                    'shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors flex items-center gap-1',
                    showPast
                      ? 'bg-white/10 text-white border-white/20'
                      : 'bg-white/5 text-muted border-white/10 hover:bg-white/10',
                  )}
                >
                  Past
                  <svg className={cn('w-3 h-3 transition-transform', showPast && 'rotate-180')} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
                <span className="w-px h-5 bg-white/10 shrink-0" />
              </>
            )}

            {/* Past windows (collapsed by default) */}
            {showPast && pastWindows.map(w => (
              <button
                key={w.slug}
                onClick={() => handleWindowClick(w.slug)}
                className={cn(
                  'shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap',
                  w.isCurrent
                    ? 'bg-accent/20 text-accent border border-accent/40'
                    : 'text-muted/60 hover:text-muted hover:bg-white/5 border border-transparent',
                )}
              >
                {w.label}
              </button>
            ))}

            {/* Active/upcoming windows */}
            {activeWindows.slice(0, 6).map(w => (
              <button
                key={w.slug}
                onClick={() => handleWindowClick(w.slug)}
                className={cn(
                  'shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap border',
                  w.isCurrent
                    ? 'bg-red-500/20 text-red-400 border-red-500/40 font-bold'
                    : 'bg-white/5 text-white border-white/10 hover:bg-white/10',
                )}
              >
                {w.isCurrent && <span className="w-1.5 h-1.5 rounded-full bg-red-500 inline-block mr-1 animate-pulse" />}
                {w.label}
              </button>
            ))}

            {/* More button */}
            {activeWindows.length > 6 && (
              <button className="shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-medium text-muted border border-white/10 hover:bg-white/5 transition-colors flex items-center gap-1">
                More
                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>
            )}
          </div>
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-border bg-card p-6">
          <div className="space-y-3">
            <div className="h-8 w-2/3 bg-white/5 rounded animate-pulse" />
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-16 bg-white/5 rounded-lg animate-pulse" />
            ))}
          </div>
        </div>
      ) : error ? (
        <div className="rounded-xl border border-border bg-card p-6">
          <p className="text-danger text-sm">{error}</p>
          <button onClick={fetchEvent} className="mt-2 text-xs text-accent hover:underline">Retry</button>
        </div>
      ) : event ? (
        <div className="space-y-4">
          {/* ── Live Crypto Chart (Up/Down markets only) ──────────── */}
          {isUpDown && (() => {
            const firstMarket = event.markets[0];
            if (!firstMarket?.clobTokenIds) return null;
            const tokenIds = parseJsonArray<string>(firstMarket.clobTokenIds);
            const yesToken = tokenIds[0];
            const noToken = tokenIds[1];
            if (!yesToken || !noToken) return null;
            const outcomeLabels = parseJsonArray<string>(firstMarket.outcomes);
            return (
              <LiveCryptoChart
                yesTokenId={yesToken}
                noTokenId={noToken}
                endDate={event.endDate}
                eventTitle={event.title}
                outcomes={outcomeLabels.length >= 2 ? outcomeLabels : undefined}
              />
            );
          })()}

          {/* ── Multi-Outcome Price Chart (non-Up/Down events with 3+ markets) */}
          {!isUpDown && event.markets.length >= 3 && (
            <MultiOutcomeChart
              markets={event.markets}
              eventTitle={event.title}
              eventVolume={totalVol}
              eventEndDate={event.endDate}
            />
          )}

          {/* ── Event header card ──────────────────────────────────── */}
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="flex items-start gap-3 mb-4">
              {event.image && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={event.image}
                  alt=""
                  className="w-12 h-12 rounded-lg object-cover border border-white/10 shrink-0"
                />
              )}
              <div className="flex-1 min-w-0">
                <h1 className="text-lg font-bold text-white leading-tight mb-1">{event.title}</h1>
                {event.description && (
                  <p className="text-xs text-muted line-clamp-2">{event.description}</p>
                )}
              </div>
            </div>

            {/* Stats bar */}
            <div className="flex items-center gap-4 flex-wrap text-xs">
              <div className="flex items-center gap-1.5">
                <span className="text-muted">Vol</span>
                <span className="font-mono font-bold text-white">{formatVol(totalVol)}</span>
              </div>
              {event.endDate && (
                <div className="flex items-center gap-1.5">
                  <span className="text-muted">Ends</span>
                  <span className="font-mono text-white">{formatDate(event.endDate)}</span>
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <span className="text-muted">Markets</span>
                <span className="font-mono text-accent">{event.marketsCount}</span>
              </div>
              <a
                href={`https://polymarket.com/event/${event.slug}`}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-auto text-accent hover:underline text-[10px]"
              >
                View on Polymarket
              </a>
            </div>
          </div>

          {/* ── Markets list with inline expanding detail ──────────── */}
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="px-4 py-3 border-b border-border flex items-center justify-between">
              <span className="text-xs font-bold text-white">{event.marketsCount} Outcomes</span>
              <span className="text-[10px] text-muted">Click an outcome to view order book &amp; chart</span>
            </div>

            <div className="divide-y divide-white/5 max-h-[60vh] overflow-y-auto">
              {event.markets.map((m) => (
                <MarketRow
                  key={m.id}
                  market={m}
                  eventSlug={event.slug}
                  isExpanded={expandedMarketId === m.id}
                  onToggle={() => handleToggleMarket(m.id)}
                />
              ))}
            </div>
          </div>

          {/* ── Agent Workspace (below outcomes) ──────────────────── */}
          <AgentWorkspace event={event} selectedMarket={selectedMarket} />
        </div>
      ) : null}
    </div>
  );
}

/* ── Market Row (with inline expandable detail) ──────────────────── */

function MarketRow({
  market,
  eventSlug,
  isExpanded,
  onToggle,
}: {
  market: Market;
  eventSlug: string;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const outcomes = parseJsonArray<string>(market.outcomes);
  const prices = parseJsonArray<string>(market.outcomePrices);

  const yesPrice = prices[0] ? parseFloat(prices[0]) : 0;
  const noPrice = prices[1] ? parseFloat(prices[1]) : 0;
  const pct = Math.round(yesPrice * 100);
  const vol = typeof market.volume === 'string' ? parseFloat(market.volume) : (market.volumeNum ?? 0);

  const name = extractName(market.question);
  const isMultiOutcome = outcomes.length > 2;

  return (
    <div>
      {/* Clickable row */}
      <div
        className={cn(
          'px-4 py-3 hover:bg-white/[0.03] transition-colors cursor-pointer',
          isExpanded && 'bg-accent/5 border-l-2 border-l-accent'
        )}
        onClick={onToggle}
      >
        <div className="flex items-center gap-3">
          {(market.icon || market.image) && (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={market.icon || market.image || ''}
              alt=""
              className="w-8 h-8 rounded-full object-cover border border-white/10 shrink-0"
            />
          )}

          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-white truncate">{name}</p>
            <p className="text-[10px] text-muted">{formatVol(vol)} Vol.</p>
          </div>

          <div className="shrink-0 text-right mr-2">
            <span className="text-lg font-bold text-white font-mono">{pct}%</span>
          </div>

          {!isMultiOutcome && (
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={`https://polymarket.com/event/${market.slug}`}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-accent/20 text-accent border border-accent/30 hover:bg-accent/30 transition-colors whitespace-nowrap"
              >
                Buy Yes {(yesPrice * 100).toFixed(0)}c
              </a>
              <a
                href={`https://polymarket.com/event/${market.slug}`}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-danger/20 text-danger border border-danger/30 hover:bg-danger/30 transition-colors whitespace-nowrap"
              >
                Buy No {(noPrice * 100).toFixed(0)}c
              </a>
            </div>
          )}

          {/* Expand/collapse chevron */}
          <svg
            className={cn(
              'w-4 h-4 text-muted transition-transform shrink-0',
              isExpanded && 'rotate-180'
            )}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </div>

        {/* Multi-outcome list (always show when expanded) */}
        {isMultiOutcome && isExpanded && (
          <div className="mt-3 pl-11 space-y-1">
            {outcomes.map((outcome, i) => {
              const p = prices[i] ? (parseFloat(prices[i]) * 100).toFixed(1) : '—';
              return (
                <div key={i} className="flex items-center justify-between text-[11px]">
                  <span className="text-muted">{outcome}</span>
                  <span className="font-mono text-white">{p}%</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Inline expanded detail: Order Book, Chart, Resolution ── */}
      {isExpanded && (
        <div className="border-t border-white/5 bg-[#1a1f24] px-4 py-3">
          <MarketDetailPanel market={market} eventSlug={eventSlug} />
        </div>
      )}
    </div>
  );
}
