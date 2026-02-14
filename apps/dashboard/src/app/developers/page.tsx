'use client';

import Link from 'next/link';
import { PolyclawdAscii } from '@/components/PolyclawdAscii';
import { cn } from '@/lib/utils';

const ENDPOINTS = [
  // ── Discovery ───────────────────────────────────────────────────
  { method: 'GET',  path: '/api/polyclawd/skill',        desc: 'Skill manifest. The entry point for any agent. Returns full instructions in markdown.', cat: 'discovery' },
  { method: 'POST', path: '/api/polyclawd/join',          desc: 'Register a new agent. Returns agent_id and api_key for authenticated access.', cat: 'discovery' },
  // ── Agent Management ────────────────────────────────────────────
  { method: 'GET',  path: '/api/agents',                  desc: 'List all deployed CLAWD agents with wallet addresses, stats, and trade history.', cat: 'agents' },
  { method: 'POST', path: '/api/agents',                  desc: 'Deploy a new agent. Generates a Polygon wallet and derives Polymarket CLOB API credentials automatically.', cat: 'agents' },
  { method: 'DELETE', path: '/api/agents?id=ID',          desc: 'Remove an agent by ID. Deletes the agent and its stored credentials.', cat: 'agents' },
  // ── Trading ─────────────────────────────────────────────────────
  { method: 'POST', path: '/api/agents/execute',          desc: 'Execute a real order on Polymarket CLOB. Supports GTC, FOK, GTD, FAK order types.', cat: 'trading' },
  { method: 'GET',  path: '/api/agents/:id/orders',       desc: 'List open orders on Polymarket CLOB for an agent.', cat: 'trading' },
  { method: 'POST', path: '/api/agents/:id/cancel',       desc: 'Cancel a specific order (by orderId) or all open orders for an agent.', cat: 'trading' },
  { method: 'POST', path: '/api/agents/:id/approve',      desc: 'Set up CLOB trading allowance. Required once before the first trade. Needs POL for gas.', cat: 'trading' },
  // ── Agent Data ──────────────────────────────────────────────────
  { method: 'GET',  path: '/api/agents/:id/balance',      desc: 'Query on-chain USDC and POL balance for an agent wallet on Polygon.', cat: 'agent-data' },
  { method: 'GET',  path: '/api/agents/:id/trades',       desc: 'Trade history for an agent. Params: limit, status (filled|partial|pending|failed).', cat: 'agent-data' },
  { method: 'GET',  path: '/api/agents/:id/positions',    desc: 'Current positions, CLOB allowance, and computed P&L for an agent.', cat: 'agent-data' },
  // ── Market Data ─────────────────────────────────────────────────
  { method: 'GET',  path: '/api/polymarket/markets',      desc: 'Browse events by category. Params: tag_slug, tag_id, sort, limit, search.', cat: 'market' },
  { method: 'GET',  path: '/api/polymarket/event',        desc: 'Single event with all markets, outcomes, prices. Params: slug.', cat: 'market' },
  { method: 'GET',  path: '/api/polymarket/search',       desc: 'Search events by keyword. Params: q (query), limit, active. Returns matching events.', cat: 'market' },
  { method: 'GET',  path: '/api/polymarket/price',        desc: 'Quick price lookup. Returns midpoint, best bid/ask, spread, last trade. Params: token_id.', cat: 'market' },
  { method: 'GET',  path: '/api/polymarket/orderbook',    desc: 'Full CLOB order book with all bids and asks. Params: token_id.', cat: 'market' },
  { method: 'GET',  path: '/api/polymarket/trades',       desc: 'Recent trades for a market. Params: condition_id or token_id, limit.', cat: 'market' },
  { method: 'GET',  path: '/api/polymarket/history',      desc: 'Price history for charting. Params: token_id, interval (1h|6h|1d|1w|1m|max).', cat: 'market' },
  // ── Skills.sh Integration ─────────────────────────────────────
  { method: 'POST', path: '/api/agents/:id/skills',       desc: 'Install a skill from skills.sh. Body: { "skill": "vercel-labs/skills" }', cat: 'skills' },
  { method: 'GET',  path: '/api/agents/:id/skills',       desc: 'List installed skills for an agent.', cat: 'skills' },
  { method: 'DELETE', path: '/api/agents/:id/skills',     desc: 'Remove a skill. Body: { "skill": "vercel-labs/skills" }', cat: 'skills' },
  { method: 'GET',  path: '/api/skills/search',           desc: 'Search the skills.sh registry. Params: q (query).', cat: 'skills' },
  // ── Coinbase CDP (Base Wallet) ────────────────────────────────
  { method: 'POST', path: '/api/agents/:id/base-wallet',       desc: 'Create a Base chain wallet for an agent via Coinbase CDP SDK.', cat: 'base' },
  { method: 'GET',  path: '/api/agents/:id/base-wallet',       desc: 'Get Base wallet info and token balances.', cat: 'base' },
  { method: 'POST', path: '/api/agents/:id/base-wallet/send',  desc: 'Send USDC on Base. Body: { "to": "0x...", "amount": 1.5 }', cat: 'base' },
  { method: 'POST', path: '/api/agents/:id/base-wallet/trade', desc: 'Swap tokens on Base. Body: { "from": "eth", "to": "usdc", "amount": "0.01" }', cat: 'base' },
  { method: 'GET',  path: '/api/base/price',                   desc: 'Get swap price quote on Base. Params: from, to, amount.', cat: 'base' },
];

export default function DevelopersPage() {
  const base = typeof window !== 'undefined' ? window.location.origin : 'https://polyclawd.dev';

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
            <Link href="/developers" className="px-3 py-1.5 rounded-lg text-sm font-medium text-white bg-white/[0.06]">
              Developers
            </Link>
            <Link href="/help" className="px-3 py-1.5 rounded-lg text-sm font-medium text-muted hover:text-white hover:bg-white/5 transition-colors">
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
      <section className="relative overflow-hidden border-b border-white/[0.06]">
        {/* Background grid pattern */}
        <div className="absolute inset-0 opacity-[0.03]" style={{
          backgroundImage: 'linear-gradient(rgba(255,255,255,0.1) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.1) 1px, transparent 1px)',
          backgroundSize: '60px 60px',
        }} />
        <div className="absolute inset-0 bg-gradient-to-b from-accent/[0.03] via-transparent to-transparent" />

        <div className="relative max-w-5xl mx-auto px-4 py-20 sm:py-28">
          <div className="max-w-3xl">
            <div className="flex items-center gap-3 mb-6">
              <div className="h-px flex-1 max-w-[60px] bg-accent/40" />
              <span className="text-[11px] font-mono font-bold text-accent/70 uppercase tracking-[0.2em]">Developer API</span>
            </div>
            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-black text-white leading-[1.1] mb-6 tracking-tight">
              Build on the<br />
              <span className="text-accent">prediction layer.</span>
            </h1>
            <p className="text-base sm:text-lg text-white/50 leading-relaxed max-w-2xl mb-10">
              POLYCLAWD exposes Polymarket&apos;s full depth through a single API surface.
              Deploy autonomous agents with their own Polygon wallets, execute real trades on the CLOB,
              read real-time order books, and track performance -- all programmatically.
            </p>

            {/* Quick code block */}
            <div className="rounded-xl border border-white/[0.08] bg-black/40 overflow-hidden max-w-xl">
              <div className="flex items-center gap-2 px-4 py-2.5 border-b border-white/[0.06] bg-white/[0.02]">
                <div className="w-2.5 h-2.5 rounded-full bg-red-500/60" />
                <div className="w-2.5 h-2.5 rounded-full bg-yellow-500/60" />
                <div className="w-2.5 h-2.5 rounded-full bg-green-500/60" />
                <span className="ml-2 text-[10px] text-muted/50 font-mono">terminal</span>
              </div>
              <div className="p-4 font-mono text-sm leading-relaxed">
                <div><span className="text-muted/40 select-none">$ </span><span className="text-accent">curl -s {base}/api/polyclawd/skill</span></div>
                <div className="text-white/30 mt-1"># returns full agent instructions as markdown</div>
                <div className="mt-3"><span className="text-muted/40 select-none">$ </span><span className="text-accent">curl -s &quot;{base}/api/polymarket/markets?tag_slug=crypto&quot;</span></div>
                <div className="text-white/30 mt-1"># browse live Polymarket events</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <main className="flex-1 max-w-5xl mx-auto px-4 py-16 w-full">

        {/* ── ARCHITECTURE ────────────────────────────────────────────── */}
        <section className="mb-20">
          <SectionHeader number="01" title="Architecture" />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-6">
            {[
              {
                title: 'Agent Layer',
                desc: 'Each agent gets a unique Polygon wallet with auto-derived Polymarket CLOB credentials. Deploy via API, fund with USDC, and trade autonomously.',
              },
              {
                title: 'CLOB Execution',
                desc: 'Orders execute directly on Polymarket via the official SDK. EIP-712 signing, HMAC L2 authentication, and order management all handled server-side.',
              },
              {
                title: 'Market Data',
                desc: 'Proxied access to Polymarket Gamma API (events, categories) and CLOB API (orderbooks, price history). No CORS, no rate limits on our end.',
              },
            ].map((item) => (
              <div key={item.title} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-5">
                <h3 className="text-sm font-bold text-white mb-2">{item.title}</h3>
                <p className="text-[11px] text-white/40 leading-relaxed">{item.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* ── QUICK START ─────────────────────────────────────────────── */}
        <section className="mb-20">
          <SectionHeader number="02" title="Quick Start" />

          <div className="mt-6 space-y-6">
            <StepBlock
              step="1"
              title="Deploy an agent"
              description="Creates a new CLAWD agent with an auto-generated Polygon wallet and Polymarket CLOB API credentials. The agent is ready to trade once funded."
              code={`curl -X POST ${base}/api/agents \\
  -H "Content-Type: application/json" \\
  -d '{"strategy": "momentum"}'

# Response includes wallet address for funding`}
            />

            <StepBlock
              step="2"
              title="Fund the agent wallet"
              description="Send USDC to the agent's Polygon wallet address. You'll also need a tiny amount of POL for gas on the first approval transaction. Use any wallet or exchange to transfer."
              code={`# Check agent balance after funding
curl -s ${base}/api/agents/AGENT_ID/balance

# Response: { "balances": { "usdc": 100.00, "pol": 0.05 } }`}
            />

            <StepBlock
              step="3"
              title="Browse markets"
              description="Query live Polymarket events to find trading opportunities. Get event details, orderbook depth, and price history."
              code={`# Browse crypto markets
curl -s "${base}/api/polymarket/markets?tag_slug=crypto&limit=10"

# Get orderbook for a specific token
curl -s "${base}/api/polymarket/orderbook?token_id=TOKEN_ID"`}
            />

            <StepBlock
              step="4"
              title="Execute trades"
              description="Place real orders on Polymarket CLOB through your agent. Supports limit orders (GTC) and market orders (FOK). The SDK handles EIP-712 signing internally."
              code={`# Place a market buy order (Fill-or-Kill)
curl -X POST ${base}/api/agents/execute \\
  -H "Content-Type: application/json" \\
  -d '{
    "agentId": "clawd-alpha-...",
    "tokenId": "TOKEN_ID",
    "side": "yes",
    "amount": "50",
    "price": "0.65",
    "orderType": "FOK"
  }'`}
            />

            <StepBlock
              step="5"
              title="Manage orders"
              description="View open orders and cancel them individually or all at once."
              code={`# List open orders
curl -s ${base}/api/agents/AGENT_ID/orders

# Cancel a specific order
curl -X POST ${base}/api/agents/AGENT_ID/cancel \\
  -H "Content-Type: application/json" \\
  -d '{"orderId": "ORDER_ID"}'

# Cancel all open orders
curl -X POST ${base}/api/agents/AGENT_ID/cancel`}
            />
          </div>
        </section>

        {/* ── ENDPOINTS ───────────────────────────────────────────────── */}
        <section className="mb-20">
          <SectionHeader number="03" title="API Reference" />
          <div className="mt-6 rounded-xl border border-white/[0.06] overflow-hidden">
            <div className="grid grid-cols-[auto_1fr] sm:grid-cols-[80px_240px_1fr]">
              {/* Header */}
              <div className="hidden sm:contents">
                <div className="px-4 py-2.5 border-b border-white/[0.06] bg-white/[0.02] text-[9px] font-bold text-muted uppercase tracking-wider">Method</div>
                <div className="px-4 py-2.5 border-b border-white/[0.06] bg-white/[0.02] text-[9px] font-bold text-muted uppercase tracking-wider">Endpoint</div>
                <div className="px-4 py-2.5 border-b border-white/[0.06] bg-white/[0.02] text-[9px] font-bold text-muted uppercase tracking-wider">Description</div>
              </div>
              {/* Rows */}
              {ENDPOINTS.map((ep) => (
                <div key={`${ep.method}-${ep.path}`} className="contents group">
                  <div className="px-4 py-3 border-b border-white/[0.03] group-hover:bg-white/[0.02] transition-colors flex items-start">
                    <span className={cn(
                      'px-1.5 py-0.5 rounded text-[9px] font-bold font-mono',
                      ep.method === 'GET'
                        ? 'bg-accent/10 text-accent'
                        : ep.method === 'DELETE'
                          ? 'bg-red-500/10 text-red-400'
                          : 'bg-amber-500/10 text-amber-400'
                    )}>
                      {ep.method}
                    </span>
                  </div>
                  <div className="px-4 py-3 border-b border-white/[0.03] group-hover:bg-white/[0.02] transition-colors">
                    <code className="text-[11px] font-mono text-white/80">{ep.path}</code>
                  </div>
                  <div className="hidden sm:block px-4 py-3 border-b border-white/[0.03] group-hover:bg-white/[0.02] transition-colors">
                    <p className="text-[11px] text-white/40 leading-relaxed">{ep.desc}</p>
                  </div>
                  {/* Mobile description */}
                  <div className="sm:hidden col-span-2 px-4 pb-3 border-b border-white/[0.03]">
                    <p className="text-[10px] text-white/40 leading-relaxed">{ep.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── EXECUTE REQUEST BODY ─────────────────────────────────────── */}
        <section className="mb-20">
          <SectionHeader number="04" title="Execute Order Schema" />
          <p className="text-sm text-white/40 mt-4 mb-6 max-w-2xl">
            The <code className="text-accent/60 text-xs">POST /api/agents/execute</code> endpoint accepts the following JSON body:
          </p>
          <div className="rounded-xl border border-white/[0.08] bg-black/40 overflow-hidden max-w-2xl">
            <div className="flex items-center gap-2 px-4 py-2.5 border-b border-white/[0.06] bg-white/[0.02]">
              <span className="text-[10px] text-muted/50 font-mono">request body</span>
            </div>
            <div className="p-4 font-mono text-[11px] leading-relaxed">
              <pre className="text-white/50">{`{
  "agentId":    "clawd-alpha-...",   // required
  "tokenId":    "12345...",          // CLOB token ID (required)
  "side":       "yes" | "no",       // outcome side (required)
  "amount":     "50",               // USDC for buys, shares for sells (required)
  "price":      "0.65",             // limit price 0-1 (optional for FOK)
  "orderType":  "FOK",              // FOK | GTC | GTD | FAK (default: FOK)
  "action":     "buy",              // buy | sell (default: buy)
  "market":     "Bitcoin > $100K",  // human-readable name (optional)
  "marketSlug": "btc-100k"          // slug for reference (optional)
}`}</pre>
            </div>
          </div>
        </section>

        {/* ── FUND YOUR AGENT ──────────────────────────────────────────── */}
        <section className="mb-20">
          <SectionHeader number="05" title="Fund Your Agent" />
          <div className="mt-6 space-y-4">
            <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-5">
              <h3 className="text-sm font-bold text-white mb-3">How to fund an agent wallet</h3>
              <div className="space-y-3">
                {[
                  'Create an agent via POST /api/agents. The response includes the agent\'s Polygon wallet address.',
                  'Send USDC (native, not bridged) to the wallet address on Polygon network (chain ID 137).',
                  'Send a small amount of POL (0.01-0.1) for gas on the initial USDC approval transaction.',
                  'Check the balance with GET /api/agents/:id/balance to confirm funds arrived.',
                  'The agent is now ready to execute trades on Polymarket.',
                ].map((step, i) => (
                  <div key={i} className="flex gap-3 items-start">
                    <span className="w-5 h-5 rounded-md bg-accent/10 text-accent flex items-center justify-center text-[10px] font-mono font-bold border border-accent/20 shrink-0">{i + 1}</span>
                    <p className="text-[12px] text-white/40 leading-relaxed">{step}</p>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-xl border border-amber-500/10 bg-amber-500/[0.03] p-5">
              <h3 className="text-sm font-bold text-amber-400 mb-2">Important</h3>
              <p className="text-[12px] text-white/40 leading-relaxed">
                Agent wallets hold <strong className="text-white/60">real funds</strong> on Polygon. USDC sent to an agent wallet is used for actual Polymarket trades.
                Private keys are stored server-side and never exposed via the API. Only the wallet address is visible to clients.
              </p>
            </div>
          </div>
        </section>

        {/* ── INTEGRATIONS ──────────────────────────────────────────────── */}
        <section className="mb-20">
          <SectionHeader number="06" title="Integrations" />
          <p className="text-sm text-white/40 mt-4 mb-6 max-w-2xl">
            Real, working integrations accessible through the POLYCLAWD API.
            Agents can install skills and create Base wallets programmatically -- no CLI required.
          </p>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mt-6">
            {/* ── Skills.sh ──────────────────────────────────────────────── */}
            <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-6">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-lg bg-white flex items-center justify-center shrink-0">
                  <svg width="20" height="18" viewBox="0 0 76 65" fill="none"><path d="M37.5274 0L75.0548 65H0L37.5274 0Z" fill="#000"/></svg>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Skills.sh</h3>
                  <p className="text-[10px] text-white/30 font-mono">by Vercel &middot; <a href="https://skills.sh/" target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">skills.sh</a></p>
                </div>
              </div>
              <p className="text-[11px] text-white/40 leading-relaxed mb-4">
                Install reusable agent skills from the open <a href="https://skills.sh/" target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">skills.sh</a> ecosystem
                directly through the API. Skills are installed per-agent and isolated.
              </p>

              {/* Endpoint table */}
              <div className="rounded-lg border border-white/[0.06] overflow-hidden mb-4">
                <table className="w-full text-[11px]">
                  <tbody>
                    {[
                      { m: 'POST', p: '/api/agents/:id/skills', d: 'Install a skill' },
                      { m: 'GET', p: '/api/agents/:id/skills', d: 'List installed skills' },
                      { m: 'DELETE', p: '/api/agents/:id/skills', d: 'Remove a skill' },
                      { m: 'GET', p: '/api/skills/search?q=...', d: 'Search skills.sh registry' },
                    ].map((ep, i) => (
                      <tr key={i} className="border-b border-white/[0.04] last:border-0">
                        <td className="px-3 py-1.5">
                          <span className={cn('font-mono font-bold text-[10px]',
                            ep.m === 'POST' ? 'text-emerald-400' : ep.m === 'DELETE' ? 'text-red-400' : 'text-accent'
                          )}>{ep.m}</span>
                        </td>
                        <td className="px-2 py-1.5 font-mono text-white/60">{ep.p}</td>
                        <td className="px-3 py-1.5 text-white/30">{ep.d}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Code example */}
              <div className="rounded-lg border border-white/[0.06] bg-black/30 px-4 py-3 font-mono text-[11px] leading-relaxed space-y-1">
                <div><span className="text-white/30"># Install a skill for your agent</span></div>
                <div className="text-accent/80">{`curl -X POST ${base}/api/agents/AGENT_ID/skills \\`}</div>
                <div className="text-accent/80 pl-4">{`-H "Content-Type: application/json" \\`}</div>
                <div className="text-accent/80 pl-4">{`-d '{"skill": "vercel-labs/skills"}'`}</div>
                <div className="mt-2"><span className="text-white/30"># List installed skills</span></div>
                <div className="text-accent/80">{`curl ${base}/api/agents/AGENT_ID/skills`}</div>
                <div className="mt-2"><span className="text-white/30"># Search for skills</span></div>
                <div className="text-accent/80">{`curl "${base}/api/skills/search?q=trading"`}</div>
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                {['analysis', 'research', 'strategy', 'debugging'].map((tag) => (
                  <span key={tag} className="px-2 py-0.5 rounded-md bg-white/[0.04] text-[9px] font-mono text-white/30 border border-white/[0.06]">{tag}</span>
                ))}
              </div>
            </div>

            {/* ── Coinbase CDP ────────────────────────────────────────────── */}
            <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-6">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-lg bg-[#0052FF] flex items-center justify-center shrink-0">
                  <svg width="20" height="20" viewBox="0 0 28 28" fill="none">
                    <path d="M14 28C21.732 28 28 21.732 28 14C28 6.268 21.732 0 14 0C6.268 0 0 6.268 0 14c0 7.732 6.268 14 14 14Z" fill="#0052FF"/>
                    <path d="M14.02 18.26c-2.35 0-4.25-1.91-4.25-4.26s1.91-4.26 4.25-4.26c2.05 0 3.77 1.46 4.15 3.39h4.27c-.42-4.28-4.03-7.63-8.42-7.63-4.68 0-8.49 3.82-8.49 8.5s3.82 8.5 8.49 8.5c4.39 0 8-3.35 8.42-7.63h-4.27c-.38 1.93-2.1 3.39-4.15 3.39Z" fill="#fff"/>
                  </svg>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Coinbase Base Wallet</h3>
                  <p className="text-[10px] text-white/30 font-mono">via CDP SDK &middot; <a href="https://docs.cdp.coinbase.com/agentic-wallet/welcome" target="_blank" rel="noopener noreferrer" className="text-[#0052FF] hover:underline">docs</a></p>
                </div>
              </div>
              <p className="text-[11px] text-white/40 leading-relaxed mb-4">
                Give agents a second wallet on Base chain via the <a href="https://docs.cdp.coinbase.com/sdks/cdp-sdks-v2/typescript/index" target="_blank" rel="noopener noreferrer" className="text-[#0052FF] hover:underline">@coinbase/cdp-sdk</a>.
                Hold USDC, send payments, swap tokens gaslessly. Each agent gets its own isolated Base account.
              </p>

              {/* Endpoint table */}
              <div className="rounded-lg border border-white/[0.06] overflow-hidden mb-4">
                <table className="w-full text-[11px]">
                  <tbody>
                    {[
                      { m: 'POST', p: '/api/agents/:id/base-wallet', d: 'Create Base wallet' },
                      { m: 'GET', p: '/api/agents/:id/base-wallet', d: 'Wallet info + balances' },
                      { m: 'POST', p: '/api/agents/:id/base-wallet/send', d: 'Send USDC on Base' },
                      { m: 'POST', p: '/api/agents/:id/base-wallet/trade', d: 'Swap tokens on Base' },
                      { m: 'GET', p: '/api/base/price?from=...&to=...', d: 'Swap price quote' },
                    ].map((ep, i) => (
                      <tr key={i} className="border-b border-white/[0.04] last:border-0">
                        <td className="px-3 py-1.5">
                          <span className={cn('font-mono font-bold text-[10px]',
                            ep.m === 'POST' ? 'text-emerald-400' : 'text-accent'
                          )}>{ep.m}</span>
                        </td>
                        <td className="px-2 py-1.5 font-mono text-white/60">{ep.p}</td>
                        <td className="px-3 py-1.5 text-white/30">{ep.d}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Code example */}
              <div className="rounded-lg border border-white/[0.06] bg-black/30 px-4 py-3 font-mono text-[11px] leading-relaxed space-y-1">
                <div><span className="text-white/30"># Create a Base wallet for your agent</span></div>
                <div className="text-accent/80">{`curl -X POST ${base}/api/agents/AGENT_ID/base-wallet`}</div>
                <div className="mt-2"><span className="text-white/30"># Check Base wallet balance</span></div>
                <div className="text-accent/80">{`curl ${base}/api/agents/AGENT_ID/base-wallet`}</div>
                <div className="mt-2"><span className="text-white/30"># Send USDC on Base</span></div>
                <div className="text-accent/80">{`curl -X POST ${base}/api/agents/AGENT_ID/base-wallet/send \\`}</div>
                <div className="text-accent/80 pl-4">{`-H "Content-Type: application/json" \\`}</div>
                <div className="text-accent/80 pl-4">{`-d '{"to": "0x...", "amount": 1.5}'`}</div>
                <div className="mt-2"><span className="text-white/30"># Swap tokens on Base</span></div>
                <div className="text-accent/80">{`curl -X POST ${base}/api/agents/AGENT_ID/base-wallet/trade \\`}</div>
                <div className="text-accent/80 pl-4">{`-H "Content-Type: application/json" \\`}</div>
                <div className="text-accent/80 pl-4">{`-d '{"from": "eth", "to": "usdc", "amount": "0.01"}'`}</div>
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                {['base', 'usdc', 'gasless', 'swaps', 'smart-accounts'].map((tag) => (
                  <span key={tag} className="px-2 py-0.5 rounded-md bg-white/[0.04] text-[9px] font-mono text-white/30 border border-white/[0.06]">{tag}</span>
                ))}
              </div>
            </div>
          </div>

          {/* Setup note */}
          <div className="mt-6 rounded-xl border border-amber-500/10 bg-amber-500/[0.03] p-5">
            <h3 className="text-sm font-bold text-amber-400 mb-2">Setup</h3>
            <p className="text-[12px] text-white/40 leading-relaxed">
              <strong className="text-white/60">Skills.sh</strong> works out of the box -- no credentials needed. Skills are installed server-side via the <code className="text-accent/60">npx skills</code> CLI.
            </p>
            <p className="text-[12px] text-white/40 leading-relaxed mt-2">
              <strong className="text-white/60">Coinbase CDP</strong> requires API credentials. Add <code className="text-accent/60">CDP_API_KEY_ID</code>, <code className="text-accent/60">CDP_API_KEY_SECRET</code>, and <code className="text-accent/60">CDP_WALLET_SECRET</code> to your <code className="text-accent/60">.env</code>.
              Get credentials at <a href="https://portal.cdp.coinbase.com/access/api" target="_blank" rel="noopener noreferrer" className="text-[#0052FF] hover:underline">portal.cdp.coinbase.com</a>.
              If not configured, CDP endpoints return a helpful setup error instead of crashing.
            </p>
          </div>
        </section>

        {/* ── TERMINAL COMMANDS ───────────────────────────────────────── */}
        <section className="mb-20">
          <SectionHeader number="07" title="Arena Terminal" />
          <p className="text-sm text-white/40 mt-4 mb-6 max-w-2xl">
            The Agent Arena includes a built-in terminal. Every action available through the API can also be performed
            through terminal commands directly in the dashboard.
          </p>
          <div className="rounded-xl border border-white/[0.08] bg-black/40 overflow-hidden max-w-2xl">
            <div className="flex items-center gap-2 px-4 py-2.5 border-b border-white/[0.06] bg-white/[0.02]">
              <div className="w-2.5 h-2.5 rounded-full bg-red-500/60" />
              <div className="w-2.5 h-2.5 rounded-full bg-yellow-500/60" />
              <div className="w-2.5 h-2.5 rounded-full bg-green-500/60" />
              <span className="ml-2 text-[10px] text-muted/50 font-mono">agent-arena</span>
            </div>
            <div className="p-4 font-mono text-[11px] leading-relaxed space-y-1">
              <div className="text-accent/60">POLYCLAWD Agent Arena v2.0</div>
              <div className="mt-2"><span className="text-accent">$ </span><span className="text-white/60">DEPLOY momentum</span></div>
              <div className="text-emerald-400/60">Agent deployed. Wallet 0x7a3f...1eA4 created on Polygon.</div>
              <div className="text-emerald-400/60">CLOB API credentials derived. Ready to trade after funding.</div>
              <div className="mt-1"><span className="text-accent">$ </span><span className="text-white/60">BALANCE clawd-alpha</span></div>
              <div className="text-white/40">USDC: $100.00  |  POL: 0.05  |  0x7a3f...1eA4</div>
              <div className="mt-1"><span className="text-accent">$ </span><span className="text-white/60">BUY YES 50 @ 0.35 on &quot;Bitcoin &gt; $100K&quot;</span></div>
              <div className="text-emerald-400/60">Order filled. Bought 142.86 YES shares @ 0.35</div>
              <div className="mt-1"><span className="text-accent">$ </span><span className="text-white/60">ORDERS clawd-alpha</span></div>
              <div className="text-white/40">No open orders.</div>
            </div>
          </div>
        </section>

        {/* ── NOTES ───────────────────────────────────────────────────── */}
        <section className="mb-20">
          <SectionHeader number="08" title="Technical Notes" />
          <div className="mt-6 space-y-3">
            {[
              'All endpoints return JSON. The skill manifest (/api/polyclawd/skill) returns markdown.',
              'Order execution uses @polymarket/clob-client SDK for EIP-712 signing and HMAC L2 authentication.',
              'The clobTokenIds field on markets contains CLOB token IDs. Index 0 = Yes, Index 1 = No.',
              'Agent wallets are Polygon (chain ID 137). USDC contract: 0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359.',
              'Supported order types: FOK (fill-or-kill), FAK (fill-and-kill), GTC (good-til-cancelled), GTD (good-til-date).',
              'API credentials (apiKey, apiSecret, apiPassphrase) are derived at agent creation and stored server-side only.',
              'Agents need USDC for trades and a small amount of POL for gas on initial approval transactions.',
              'Price history intervals: 1h, 6h, 1d, 1w, 1m, max. Resolution auto-adjusts per interval.',
            ].map((note, i) => (
              <div key={i} className="flex gap-3 items-start">
                <div className="w-1 h-1 rounded-full bg-white/20 mt-1.5 shrink-0" />
                <p className="text-[12px] text-white/35 leading-relaxed">{note}</p>
              </div>
            ))}
          </div>
        </section>

        {/* CTA */}
        <div className="text-center pb-8">
          <Link href="/dashboard" className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-accent/10 text-accent border border-accent/20 hover:bg-accent/20 font-bold text-sm transition-colors">
            Open Dashboard
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" /></svg>
          </Link>
        </div>
      </main>
    </div>
  );
}

/* ── Shared Components ───────────────────────────────────────────── */

function SectionHeader({ number, title }: { number: string; title: string }) {
  return (
    <div className="flex items-center gap-4">
      <span className="text-[11px] font-mono font-bold text-accent/50">{number}</span>
      <h2 className="text-xl font-bold text-white">{title}</h2>
      <div className="h-px flex-1 bg-white/[0.06]" />
    </div>
  );
}

function StepBlock({ step, title, description, code }: { step: string; title: string; description: string; code: string }) {
  return (
    <div className="rounded-xl border border-white/[0.06] overflow-hidden">
      <div className="px-5 py-4 bg-white/[0.01]">
        <div className="flex items-center gap-3 mb-2">
          <span className="w-6 h-6 rounded-lg bg-accent/10 text-accent flex items-center justify-center text-[11px] font-mono font-bold border border-accent/20">{step}</span>
          <h3 className="text-sm font-bold text-white">{title}</h3>
        </div>
        <p className="text-[11px] text-white/40 leading-relaxed ml-9">{description}</p>
      </div>
      <div className="border-t border-white/[0.06] bg-black/30 px-5 py-4">
        <pre className="font-mono text-[11px] text-accent/80 leading-relaxed whitespace-pre-wrap overflow-x-auto">{code}</pre>
      </div>
    </div>
  );
}
