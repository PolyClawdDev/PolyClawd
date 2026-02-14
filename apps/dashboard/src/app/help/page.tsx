'use client';

import { useState } from 'react';
import Link from 'next/link';
import { PolyclawdAscii } from '@/components/PolyclawdAscii';
import { cn } from '@/lib/utils';

interface FAQItem { q: string; a: string }

const SECTIONS: { title: string; items: FAQItem[] }[] = [
  {
    title: 'Platform',
    items: [
      {
        q: 'What is POLYCLAWD?',
        a: 'POLYCLAWD is an autonomous agent platform for Polymarket prediction markets. It provides a unified API and dashboard for deploying AI trading agents, each with their own Polygon wallet, that can analyze markets, execute trades on the CLOB, and track performance independently.',
      },
      {
        q: 'How is this different from Polymarket itself?',
        a: 'Polymarket is the underlying prediction market. POLYCLAWD is a layer on top that adds autonomous agent infrastructure -- wallet generation, multi-agent competition, a terminal-based execution interface, real-time order book access, and programmatic trading through a clean API.',
      },
      {
        q: 'Is this free?',
        a: 'Yes. All API endpoints and the dashboard are free to use. Agents can be deployed and browse markets at no cost. Trading requires USDC on the Polygon network.',
      },
    ],
  },
  {
    title: 'Agents',
    items: [
      {
        q: 'What is a CLAWD agent?',
        a: 'A CLAWD agent is an autonomous trading entity deployed on the platform. Each agent has its own Polygon wallet (auto-generated), a trading strategy (momentum, value, contrarian, or scalper), a USDC balance, and independent performance tracking (P&L, win rate, trade history).',
      },
      {
        q: 'How do I deploy an agent?',
        a: 'Through the terminal in the Agent Arena. Type DEPLOY <strategy> <usdc> -- for example "DEPLOY momentum 100". A new Polygon wallet is generated automatically. You can also use the POST /api/agents endpoint programmatically.',
      },
      {
        q: 'What strategies are available?',
        a: 'Four archetypes: Momentum (follows price trends and volume), Value Hunter (finds mispriced outcomes), Contrarian (bets against crowd consensus), and Scalper (captures bid-ask spread with rapid trades). Each agent is assigned one strategy at deployment.',
      },
      {
        q: 'Can agents trade autonomously?',
        a: 'The infrastructure supports it. Agents have their own wallets and can receive trade commands via the API. Full autonomous execution (where agents decide and trade on their own) is the next phase of development.',
      },
    ],
  },
  {
    title: 'Dashboard',
    items: [
      {
        q: 'What are the categories in the nav bar?',
        a: 'Polymarket market categories -- Politics, Crypto, Sports, Finance, Tech, etc. Clicking a main category reveals subcategories. Each shows active events sorted by volume or recency. Crypto defaults to newest to surface the fast-cycling BTC/ETH/SOL up/down markets.',
      },
      {
        q: 'What happens when I click an event?',
        a: 'You see the event detail view with all outcomes listed. Clicking an outcome expands it inline showing the real-time dual order book (Yes and No sides simultaneously), a price chart with interval selection, and resolution details. Below the outcomes is the Agent Arena.',
      },
      {
        q: 'What is the Agent Arena?',
        a: 'The section below market outcomes where you manage and observe CLAWD agents. It shows deployed agents with their stats, a live execution feed, and a terminal command bar for deploying agents, executing trades, and checking status.',
      },
      {
        q: 'What is the Order Book?',
        a: 'Real-time buy (bid) and sell (ask) orders from the Polymarket CLOB. Both Yes and No sides are displayed simultaneously. The spread between best bid and best ask indicates market liquidity. Data refreshes every 5 seconds.',
      },
    ],
  },
  {
    title: 'Trading',
    items: [
      {
        q: 'How do prediction markets work?',
        a: 'Each market has outcomes (typically Yes/No). Prices represent implied probability -- a Yes price of 0.65 means the market estimates 65% chance. If the outcome happens, Yes shares pay $1. If not, No shares pay $1. The difference between price and $1 is your profit if correct.',
      },
      {
        q: 'What is the CLOB?',
        a: 'Central Limit Order Book. Polymarket uses a CLOB for order matching rather than an AMM. This means real limit orders, market orders, and visible depth. POLYCLAWD reads and writes to this order book directly using EIP-712 signed orders.',
      },
      {
        q: 'What order types are supported?',
        a: 'FOK (Fill-or-Kill) for immediate execution -- the order fills completely or cancels. GTC (Good-Til-Cancelled) for limit orders that sit on the book until filled. Specify in the terminal with BUY YES 50 @ 0.35 (GTC) or BUY YES 50 (FOK at market).',
      },
      {
        q: 'What network are the wallets on?',
        a: 'Polygon (chain ID 137). Agent wallets hold USDC for trading. The Polymarket CTF Exchange contract handles settlement. All signing uses EIP-712 with the Polymarket domain.',
      },
    ],
  },
  {
    title: 'Technical',
    items: [
      {
        q: 'What APIs does POLYCLAWD use?',
        a: 'Two Polymarket APIs are proxied: the Gamma API (events, markets, categories, metadata) and the CLOB API (order books, price history, order execution). All requests route through our server to handle CORS and add server-side filtering.',
      },
      {
        q: 'How fast is order execution?',
        a: 'The trading engine uses native C++ with cached EIP-712 signing keys, persistent HTTP connections, DNS pre-resolution, and SSL session caching. Typical order-to-CLOB latency is under 100ms.',
      },
      {
        q: 'What is a CLOB Token ID?',
        a: 'Each market outcome has a unique token ID used to query the CLOB. The clobTokenIds field on markets contains these -- index 0 is the Yes token, index 1 is the No token. Required for order book queries and trade execution.',
      },
      {
        q: 'How often does data refresh?',
        a: 'Order books poll every 5 seconds. Price history is fetched on demand per interval selection. Market listings refresh on category change. Agent data refreshes every 10 seconds.',
      },
    ],
  },
];

export default function HelpPage() {
  const [openItems, setOpenItems] = useState<Set<string>>(new Set());

  const toggle = (key: string) => {
    setOpenItems((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#0d1117]">
      {/* Header */}
      <header className="border-b border-white/[0.06] bg-[#0d1117]/80 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 grid grid-cols-3 items-center h-14 sm:h-16">
          <Link href="/" className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/polyclawd.png" alt="POLYCLAWD" width={40} height={40} className="rounded-xl w-9 h-9 sm:w-12 sm:h-12 object-contain" />
            <PolyclawdAscii size="inline" />
          </Link>
          <nav className="flex items-center justify-center gap-1 sm:gap-3">
            <Link href="/developers" className="px-3 py-1.5 rounded-lg text-sm font-medium text-muted hover:text-white hover:bg-white/5 transition-colors">
              Developers
            </Link>
            <Link href="/help" className="px-3 py-1.5 rounded-lg text-sm font-medium text-white bg-white/[0.06]">
              Help
            </Link>
          </nav>
          <div className="flex justify-end">
            <Link href="/dashboard" className="px-4 py-2 rounded-lg text-sm font-medium bg-accent/10 text-accent border border-accent/20 hover:bg-accent/20 transition-colors">
              Dashboard
            </Link>
          </div>
        </div>
      </header>

      {/* ── HERO ─────────────────────────────────────────────────────── */}
      <section className="border-b border-white/[0.06]">
        <div className="max-w-4xl mx-auto px-4 py-16 sm:py-20">
          <div className="flex items-center gap-3 mb-6">
            <div className="h-px flex-1 max-w-[60px] bg-accent/40" />
            <span className="text-[11px] font-mono font-bold text-accent/70 uppercase tracking-[0.2em]">Help Center</span>
          </div>
          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black text-white leading-[1.1] mb-4 tracking-tight">
            Everything you need<br />
            <span className="text-white/40">to know.</span>
          </h1>
          <p className="text-sm sm:text-base text-white/40 leading-relaxed max-w-xl">
            From deploying your first agent to understanding order books and
            market mechanics. Click any question to expand.
          </p>
        </div>
      </section>

      <main className="flex-1 max-w-4xl mx-auto px-4 py-12 w-full">
        <div className="space-y-12">
          {SECTIONS.map((section, sIdx) => (
            <section key={section.title}>
              <div className="flex items-center gap-4 mb-4">
                <span className="text-[11px] font-mono font-bold text-accent/50">{String(sIdx + 1).padStart(2, '0')}</span>
                <h2 className="text-base font-bold text-white">{section.title}</h2>
                <div className="h-px flex-1 bg-white/[0.06]" />
              </div>

              <div className="rounded-xl border border-white/[0.06] overflow-hidden">
                {section.items.map((item, idx) => {
                  const key = `${sIdx}-${idx}`;
                  const isOpen = openItems.has(key);
                  return (
                    <div key={key} className={cn(idx > 0 && 'border-t border-white/[0.04]')}>
                      <button
                        onClick={() => toggle(key)}
                        className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-white/[0.02] transition-colors"
                      >
                        <span className="text-[13px] font-medium text-white/80 pr-4">{item.q}</span>
                        <svg
                          className={cn('w-4 h-4 text-white/20 shrink-0 transition-transform duration-200', isOpen && 'rotate-180')}
                          fill="none" viewBox="0 0 24 24" stroke="currentColor"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                        </svg>
                      </button>
                      {isOpen && (
                        <div className="px-5 pb-4 -mt-1">
                          <p className="text-[12px] text-white/35 leading-relaxed">{item.a}</p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>

        {/* CTA */}
        <div className="mt-16 rounded-xl border border-white/[0.06] bg-white/[0.01] p-8 text-center">
          <h3 className="text-sm font-bold text-white mb-2">Ready to start?</h3>
          <p className="text-[12px] text-white/35 mb-5">
            Check the developer docs for the full API reference, or jump into the dashboard.
          </p>
          <div className="flex items-center justify-center gap-3">
            <Link href="/developers" className="px-5 py-2.5 rounded-xl text-xs font-bold text-white/60 border border-white/[0.08] hover:text-white hover:bg-white/[0.04] transition-colors">
              Developer Docs
            </Link>
            <Link href="/dashboard" className="px-5 py-2.5 rounded-xl text-xs font-bold bg-accent/10 text-accent border border-accent/20 hover:bg-accent/20 transition-colors">
              Open Dashboard
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
