'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { cn } from '@/lib/utils';

/* ══════════════════════════════════════════════════════════════════
   TYPES
   ══════════════════════════════════════════════════════════════════ */

interface Market {
  id: string;
  question: string;
  slug: string;
  outcomes?: string;
  outcomePrices?: string;
  volume?: string | number;
  volumeNum?: number;
  description?: string;
  endDate?: string;
  active?: boolean;
  closed?: boolean;
  clobTokenIds?: string;
  resolutionSource?: string;
}

interface EventData {
  id: string;
  title: string;
  slug: string;
  description?: string;
  marketsCount: number;
  markets: Market[];
}

interface TradeRecord {
  id: string;
  timestamp: string;
  market: string;
  marketSlug: string;
  tokenId: string;
  side: 'yes' | 'no';
  action: 'buy' | 'sell';
  amount: number;
  price: number;
  shares: number;
  status: 'filled' | 'partial' | 'pending' | 'failed';
  pnl?: number;
}

interface Agent {
  id: string;
  name: string;
  symbol: string;
  color: string;
  strategy: 'momentum' | 'value' | 'contrarian' | 'scalper';
  wallet: { address: string };
  stats: {
    trades: number;
    wins: number;
    losses: number;
    pnl: number;
    balance: number;
  };
  status: 'idle' | 'analyzing' | 'trading' | 'watching';
  createdAt: string;
  trades: TradeRecord[];
}

interface AgentWorkspaceProps {
  event: EventData;
  selectedMarket: Market | null;
}

/* ══════════════════════════════════════════════════════════════════
   HELPERS
   ══════════════════════════════════════════════════════════════════ */

function parseJsonArray<T>(raw: string | undefined): T[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

function formatVol(v: number | string | undefined): string {
  const n = typeof v === 'string' ? parseFloat(v) : (v ?? 0);
  if (!n || isNaN(n)) return '$0';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

function extractName(question: string): string {
  return question.replace(/^Will\s+/i, '').replace(/\s+win\s+the\s+.*$/i, '').replace(/\?$/, '').trim();
}

function truncAddr(addr: string): string {
  if (!addr || addr.length < 10) return addr || '';
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function timeAgo(ts: string): string {
  const diff = Date.now() - new Date(ts).getTime();
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

const STRATEGY_LABELS: Record<string, string> = {
  momentum: 'Momentum',
  value: 'Value Hunter',
  contrarian: 'Contrarian',
  scalper: 'Scalper',
};


/* ══════════════════════════════════════════════════════════════════
   SVG ICONS (no emojis)
   ══════════════════════════════════════════════════════════════════ */

function IconWallet({ className }: { className?: string }) {
  return (
    <svg className={className || 'w-3.5 h-3.5'} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M21 12V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2h14a2 2 0 002-2v-5zm-6 1a1 1 0 100-2 1 1 0 000 2z" />
    </svg>
  );
}

function IconChart({ className }: { className?: string }) {
  return (
    <svg className={className || 'w-3.5 h-3.5'} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 3v18h18M7 16l4-4 4 4 5-5" />
    </svg>
  );
}

function IconBolt({ className }: { className?: string }) {
  return (
    <svg className={className || 'w-3.5 h-3.5'} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
    </svg>
  );
}

function IconTarget({ className }: { className?: string }) {
  return (
    <svg className={className || 'w-3.5 h-3.5'} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <circle cx="12" cy="12" r="10" strokeWidth={1.5} />
      <circle cx="12" cy="12" r="6" strokeWidth={1.5} />
      <circle cx="12" cy="12" r="2" strokeWidth={1.5} />
    </svg>
  );
}


function IconCopy({ className }: { className?: string }) {
  return (
    <svg className={className || 'w-3 h-3'} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" strokeWidth={1.5} />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
    </svg>
  );
}

/* ══════════════════════════════════════════════════════════════════
   MAIN COMPONENT: AGENT ARENA
   ══════════════════════════════════════════════════════════════════ */

export function AgentWorkspace({ event, selectedMarket }: AgentWorkspaceProps) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Fetch agents on mount
  const fetchAgents = useCallback(async () => {
    try {
      const res = await fetch('/api/agents');
      const data = await res.json();
      if (data.success && data.agents) {
        setAgents(data.agents);
        // Auto-select first agent if none selected
        if (!selectedAgentId && data.agents.length > 0) {
          setSelectedAgentId(data.agents[0].id);
        }
      }
    } catch {
      // Silent fail
    } finally {
      setLoading(false);
    }
  }, [selectedAgentId]);

  useEffect(() => {
    fetchAgents();
    const interval = setInterval(fetchAgents, 10_000);
    return () => clearInterval(interval);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) || null,
    [agents, selectedAgentId]
  );

  const totalAUM = useMemo(
    () => agents.reduce((s, a) => s + a.stats.balance, 0),
    [agents]
  );

  // All agent management (deploy, delete, execute) is API-only.
  // The website is a read-only monitor. Use REST endpoints to control agents.

  return (
    <div className="rounded-xl border border-white/[0.06] bg-[#0d1117] overflow-hidden">
      {/* ── Arena Header ───────────────────────────────────────────── */}
      <div className="px-4 py-3 border-b border-white/[0.06] flex items-center gap-3">
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-accent animate-status-breathe" />
          <span className="text-xs font-bold text-white tracking-wider uppercase font-mono">Agent Arena</span>
        </div>
        <div className="flex items-center gap-4 ml-4 text-[10px] text-muted font-mono">
          <span>{agents.length} agent{agents.length !== 1 ? 's' : ''}</span>
          <span className="w-px h-3 bg-white/10" />
          <span>${totalAUM.toFixed(2)} AUM</span>
          <span className="w-px h-3 bg-white/10" />
          <span>{selectedMarket ? extractName(selectedMarket.question) : event.title}</span>
        </div>
        <span className="ml-auto text-[9px] text-muted/40 font-mono hidden sm:block">live monitor</span>
      </div>

      {/* ── Agent Strip ────────────────────────────────────────────── */}
      {agents.length > 0 ? (
        <div className="border-b border-white/[0.06] bg-white/[0.01]">
          <div className="flex overflow-x-auto gap-0 divide-x divide-white/[0.04]">
            {agents.map((agent) => (
              <AgentCard
                key={agent.id}
                agent={agent}
                isSelected={selectedAgentId === agent.id}
                onSelect={() => setSelectedAgentId(agent.id)}
              />
            ))}
          </div>
        </div>
      ) : loading ? (
        <div className="border-b border-white/[0.06] p-6 text-center">
          <div className="inline-flex items-center gap-2 text-xs text-muted">
            <div className="w-3 h-3 border border-white/20 border-t-accent rounded-full animate-spin" />
            Loading agents...
          </div>
        </div>
      ) : (
        <div className="border-b border-white/[0.06] px-4 py-6 text-center">
          <div className="inline-flex flex-col items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-white/[0.03] border border-white/[0.06] flex items-center justify-center">
              <IconTarget className="w-4 h-4 text-muted" />
            </div>
            <p className="text-[11px] text-muted">No agents deployed</p>
            <p className="text-[10px] text-muted/50 font-mono">Deploy via API: <span className="text-accent">POST /api/agents</span></p>
          </div>
        </div>
      )}

      {/* ── Selected Agent Detail + Execution ──────────────────────── */}
      {selectedAgent && (
        <div className="border-b border-white/[0.06]">
          <AgentDetailPanel
            agent={selectedAgent}
            event={event}
            selectedMarket={selectedMarket}
          />
        </div>
      )}

      {/* ── Live Activity Feed ────────────────────────────────────── */}
      <LiveActivityFeed agents={agents} event={event} selectedMarket={selectedMarket} />
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════
   AGENT CARD
   ══════════════════════════════════════════════════════════════════ */

function AgentCard({
  agent,
  isSelected,
  onSelect,
}: {
  agent: Agent;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const pnlPositive = agent.stats.pnl >= 0;
  const winRate = agent.stats.trades > 0
    ? ((agent.stats.wins / agent.stats.trades) * 100).toFixed(0)
    : '0';

  return (
    <div
      onClick={onSelect}
      className={cn(
        'group relative min-w-[180px] px-4 py-3 cursor-pointer transition-all',
        isSelected
          ? 'bg-white/[0.04]'
          : 'hover:bg-white/[0.02]'
      )}
      style={isSelected ? { borderBottom: `2px solid ${agent.color}` } : undefined}
    >
      {/* Status dot */}
      <div className="flex items-center gap-2 mb-2">
        <div
          className={cn(
            'w-6 h-6 rounded-lg flex items-center justify-center text-[11px] font-black',
          )}
          style={{ backgroundColor: `${agent.color}15`, color: agent.color, border: `1px solid ${agent.color}30` }}
        >
          {agent.symbol}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-bold text-white truncate">{agent.name}</span>
            <div
              className={cn(
                'w-1.5 h-1.5 rounded-full shrink-0',
                agent.status === 'trading' ? 'animate-status-breathe' :
                agent.status === 'analyzing' ? 'animate-pulse' : ''
              )}
              style={{ backgroundColor: agent.status === 'idle' ? '#4b5563' : agent.color }}
            />
          </div>
          <span className="text-[9px] text-muted font-mono">{truncAddr(agent.wallet.address)}</span>
        </div>
      </div>

      {/* Stats row */}
      <div className="flex items-center gap-3 text-[10px] font-mono">
        <span className="text-white">${agent.stats.balance.toFixed(0)}</span>
        <span className={pnlPositive ? 'text-emerald-400' : 'text-red-400'}>
          {pnlPositive ? '+' : ''}{agent.stats.pnl.toFixed(1)}%
        </span>
        <span className="text-muted">{agent.stats.wins}W/{agent.stats.losses}L</span>
        <span className="text-muted ml-auto">{winRate}%</span>
      </div>

      {/* Strategy tag */}
      <div className="mt-1.5">
        <span
          className="inline-block px-1.5 py-0.5 rounded text-[9px] font-medium"
          style={{ backgroundColor: `${agent.color}10`, color: agent.color }}
        >
          {STRATEGY_LABELS[agent.strategy] || agent.strategy}
        </span>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════
   AGENT DETAIL PANEL
   ══════════════════════════════════════════════════════════════════ */

function AgentDetailPanel({
  agent,
  event,
  selectedMarket,
}: {
  agent: Agent;
  event: EventData;
  selectedMarket: Market | null;
}) {
  const [activeTab, setActiveTab] = useState<'analysis' | 'positions' | 'history'>('analysis');

  const target = selectedMarket || event.markets[0];
  const prices = target ? parseJsonArray<string>(target.outcomePrices) : [];
  const outcomes = target ? parseJsonArray<string>(target.outcomes) : [];
  const yesPrice = prices[0] ? parseFloat(prices[0]) : 0.5;
  const vol = target ? (typeof target.volume === 'string' ? parseFloat(target.volume) : (target.volumeNum ?? 0)) : 0;

  const TABS = [
    { id: 'analysis' as const, label: 'Analysis', icon: IconChart },
    { id: 'positions' as const, label: 'Positions', icon: IconWallet },
    { id: 'history' as const, label: 'Trade History', icon: IconBolt },
  ];

  return (
    <div>
      {/* Agent name + tabs */}
      <div className="flex items-center border-b border-white/[0.04] bg-white/[0.01]">
        <div className="flex items-center gap-2 px-4 py-2 border-r border-white/[0.04]">
          <div
            className="w-5 h-5 rounded flex items-center justify-center text-[10px] font-black"
            style={{ backgroundColor: `${agent.color}15`, color: agent.color }}
          >
            {agent.symbol}
          </div>
          <span className="text-[11px] font-bold" style={{ color: agent.color }}>{agent.name}</span>
          <span className="text-[9px] text-muted px-1.5 py-0.5 rounded bg-white/[0.03] font-mono">
            {agent.status.toUpperCase()}
          </span>
        </div>
        <div className="flex">
          {TABS.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                className={cn(
                  'px-4 py-2.5 text-[10px] font-bold transition-colors flex items-center gap-1.5 uppercase tracking-wider',
                  activeTab === t.id
                    ? 'text-white border-b border-white/30'
                    : 'text-muted hover:text-white'
                )}
              >
                <Icon className="w-3 h-3" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab content */}
      <div className="min-h-[220px] max-h-[360px] overflow-y-auto">
        {activeTab === 'analysis' && (
          <AnalysisView
            agent={agent}
            target={target}
            prices={prices}
            yesPrice={yesPrice}
            vol={vol}
          />
        )}
        {activeTab === 'positions' && <PositionsView agent={agent} />}
        {activeTab === 'history' && <TradeHistoryView agent={agent} />}
      </div>
    </div>
  );
}

/* ── Analysis View (read-only -- no order execution) ─────────────── */

function AnalysisView({
  agent,
  target,
  prices,
  yesPrice,
  vol,
}: {
  agent: Agent;
  target: Market | null;
  prices: string[];
  yesPrice: number;
  vol: number;
}) {
  if (!target) {
    return (
      <div className="p-6 text-center text-xs text-muted">
        Select an outcome above to analyze.
      </div>
    );
  }

  // Generate agent analysis based on strategy
  const noPrice = prices[1] ? parseFloat(prices[1]) : 1 - yesPrice;
  const edge = agent.strategy === 'contrarian'
    ? (yesPrice > 0.6 ? (1 - yesPrice) * 100 - 50 : yesPrice * 100 - 50)
    : (agent.strategy === 'value'
      ? Math.abs(yesPrice * 100 - 50) * 0.3
      : (vol > 500000 ? 8.5 : 3.2));

  const confidence = agent.strategy === 'momentum'
    ? (vol > 500000 ? 78 : vol > 100000 ? 62 : 45)
    : (agent.strategy === 'value'
      ? (Math.abs(yesPrice * 100 - 50) > 20 ? 72 : 55)
      : (agent.strategy === 'contrarian'
        ? (yesPrice > 0.8 || yesPrice < 0.2 ? 80 : 48)
        : 65));

  const signal = confidence > 70 ? 'STRONG' : confidence > 55 ? 'MODERATE' : 'WEAK';
  const signalSide = agent.strategy === 'contrarian'
    ? (yesPrice > 0.6 ? 'NO' : 'YES')
    : 'YES';

  return (
    <div className="p-4">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Left: Agent Signal */}
        <div className="space-y-3">
          <div className="rounded-lg bg-white/[0.02] border border-white/[0.06] p-3">
            <div className="text-[9px] text-muted uppercase tracking-wider font-bold mb-3">Agent Signal</div>

            {/* Signal strength bar */}
            <div className="flex items-center gap-3 mb-3">
              <div className="flex-1 h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${confidence}%`,
                    backgroundColor: confidence > 70 ? '#10b981' : confidence > 55 ? '#f59e0b' : '#ef4444',
                  }}
                />
              </div>
              <span className="text-xs font-mono font-bold text-white">{confidence}%</span>
            </div>

            <div className="space-y-2">
              <div className="flex justify-between text-[10px]">
                <span className="text-muted">Signal</span>
                <span className={cn(
                  'font-bold font-mono',
                  signal === 'STRONG' ? 'text-emerald-400' : signal === 'MODERATE' ? 'text-amber-400' : 'text-red-400'
                )}>
                  {signal} {signalSide}
                </span>
              </div>
              <div className="flex justify-between text-[10px]">
                <span className="text-muted">Edge</span>
                <span className={cn('font-mono font-bold', edge > 0 ? 'text-emerald-400' : 'text-red-400')}>
                  {edge > 0 ? '+' : ''}{edge.toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between text-[10px]">
                <span className="text-muted">Strategy</span>
                <span className="text-white font-medium">{STRATEGY_LABELS[agent.strategy]}</span>
              </div>
              <div className="flex justify-between text-[10px]">
                <span className="text-muted">Volume</span>
                <span className="text-white font-mono">{formatVol(vol)}</span>
              </div>
            </div>
          </div>

          {/* Reasoning */}
          <div className="rounded-lg bg-white/[0.02] border border-white/[0.06] p-3">
            <div className="text-[9px] text-muted uppercase tracking-wider font-bold mb-2">Reasoning</div>
            <p className="text-[10px] text-white/70 leading-relaxed">
              {agent.strategy === 'momentum' && (
                <>Market shows {vol > 500000 ? 'high' : 'moderate'} volume ({formatVol(vol)}), indicating {vol > 500000 ? 'strong trader conviction' : 'developing interest'}. Price at {(yesPrice * 100).toFixed(0)}c suggests {yesPrice > 0.7 ? 'established trend' : 'potential momentum building'}. {signal === 'STRONG' ? 'Conditions favor trend-following entry.' : 'Waiting for stronger volume confirmation.'}</>
              )}
              {agent.strategy === 'value' && (
                <>Market priced at {(yesPrice * 100).toFixed(0)}c implies {(yesPrice * 100).toFixed(0)}% probability. {Math.abs(yesPrice * 100 - 50) > 20 ? 'Significant deviation from 50/50 suggests potential mispricing.' : 'Price near fair value, limited edge available.'} Volume at {formatVol(vol)} indicates {vol > 100000 ? 'reasonable liquidity for entry' : 'thin liquidity, caution advised'}.</>
              )}
              {agent.strategy === 'contrarian' && (
                <>Crowd consensus at {(yesPrice * 100).toFixed(0)}%. {yesPrice > 0.8 ? 'Extreme bullish positioning creates contrarian short opportunity.' : yesPrice < 0.2 ? 'Extreme bearish positioning creates contrarian long opportunity.' : 'No extreme positioning detected, staying cautious.'} Historical mean-reversion patterns favor {signalSide} side at these levels.</>
              )}
              {agent.strategy === 'scalper' && (
                <>Targeting bid-ask spread capture on {extractName(target.question)}. {vol > 100000 ? 'Sufficient depth for scalping strategy.' : 'Thin orderbook limits scalp size.'} Will place limit orders at favorable levels with tight stop-loss. Target 1-3c profit per round trip.</>
              )}
            </p>
          </div>
        </div>

        {/* Middle: Market Overview */}
        <div className="space-y-3">
          <div className="rounded-lg bg-white/[0.02] border border-white/[0.06] p-3">
            <div className="text-[9px] text-muted uppercase tracking-wider font-bold mb-3">Market Snapshot</div>
            <div className="space-y-2 text-[10px]">
              <div className="flex justify-between">
                <span className="text-muted">Market</span>
                <span className="text-white font-medium truncate max-w-[180px]">{extractName(target.question)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">YES Price</span>
                <span className="text-emerald-400 font-mono font-bold">{(yesPrice * 100).toFixed(0)}c</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">NO Price</span>
                <span className="text-red-400 font-mono font-bold">{(noPrice * 100).toFixed(0)}c</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Volume</span>
                <span className="text-white font-mono">{formatVol(vol)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Confidence</span>
                <span className={cn(
                  'font-mono font-bold',
                  confidence > 70 ? 'text-emerald-400' : confidence > 55 ? 'text-amber-400' : 'text-red-400'
                )}>
                  {confidence}%
                </span>
              </div>
            </div>
          </div>

          {/* API hint */}
          <div className="rounded-lg bg-white/[0.01] border border-white/[0.04] border-dashed p-3">
            <div className="text-[9px] text-muted uppercase tracking-wider font-bold mb-2">Execution</div>
            <p className="text-[10px] text-muted leading-relaxed">
              Orders are executed via API only. Use the REST endpoint to place trades for this agent.
            </p>
            <div className="mt-2 bg-black/30 rounded p-2">
              <code className="text-[9px] font-mono text-accent/70 break-all">
                POST /api/agents/execute
              </code>
            </div>
          </div>
        </div>

        {/* Right: Agent Wallet */}
        <div className="space-y-3">
          <div className="rounded-lg bg-white/[0.02] border border-white/[0.06] p-3">
            <div className="text-[9px] text-muted uppercase tracking-wider font-bold mb-2">Agent Wallet</div>
            <div className="space-y-1.5 text-[10px]">
              <div className="flex justify-between items-center">
                <span className="text-muted">Address</span>
                <button
                  onClick={() => navigator.clipboard.writeText(agent.wallet.address)}
                  className="flex items-center gap-1 text-white/60 hover:text-white font-mono transition-colors"
                >
                  {truncAddr(agent.wallet.address)}
                  <IconCopy className="w-2.5 h-2.5" />
                </button>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Balance</span>
                <span className="text-white font-mono font-bold">${agent.stats.balance.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Network</span>
                <span className="text-white/60">Polygon</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Total Trades</span>
                <span className="text-white font-mono">{agent.stats.trades}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">P&L</span>
                <span className={cn('font-mono font-bold', agent.stats.pnl >= 0 ? 'text-emerald-400' : 'text-red-400')}>
                  {agent.stats.pnl >= 0 ? '+' : ''}{agent.stats.pnl.toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Win Rate</span>
                <span className="text-white font-mono">
                  {agent.stats.trades > 0 ? ((agent.stats.wins / agent.stats.trades) * 100).toFixed(0) : '0'}%
                </span>
              </div>
            </div>
          </div>

          {/* Agent status */}
          <div className="rounded-lg bg-white/[0.02] border border-white/[0.06] p-3">
            <div className="text-[9px] text-muted uppercase tracking-wider font-bold mb-2">Status</div>
            <div className="flex items-center gap-2">
              <div className={cn(
                'w-2 h-2 rounded-full',
                agent.status === 'trading' ? 'bg-emerald-400 animate-pulse' :
                agent.status === 'analyzing' ? 'bg-amber-400 animate-pulse' :
                agent.status === 'watching' ? 'bg-accent animate-pulse' :
                'bg-white/20'
              )} />
              <span className="text-[10px] text-white font-mono uppercase">{agent.status}</span>
            </div>
            <p className="text-[9px] text-muted mt-2">
              {agent.status === 'idle' && 'Agent is idle. Trigger analysis or trade via API.'}
              {agent.status === 'analyzing' && 'Agent is analyzing market conditions...'}
              {agent.status === 'trading' && 'Agent is executing a trade...'}
              {agent.status === 'watching' && 'Agent is monitoring market for entry signals.'}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Positions View ──────────────────────────────────────────────── */

function PositionsView({ agent }: { agent: Agent }) {
  // Derive open positions from trades
  const positions = useMemo(() => {
    const posMap = new Map<string, { market: string; side: string; shares: number; avgPrice: number; cost: number }>();
    for (const trade of agent.trades) {
      if (trade.status !== 'filled') continue;
      const key = `${trade.tokenId}-${trade.side}`;
      const existing = posMap.get(key);
      if (existing) {
        const newShares = existing.shares + trade.shares;
        existing.avgPrice = (existing.cost + trade.amount) / newShares;
        existing.shares = newShares;
        existing.cost += trade.amount;
      } else {
        posMap.set(key, {
          market: trade.market,
          side: trade.side,
          shares: trade.shares,
          avgPrice: trade.price,
          cost: trade.amount,
        });
      }
    }
    return Array.from(posMap.values());
  }, [agent.trades]);

  if (positions.length === 0) {
    return (
      <div className="p-8 text-center">
        <div className="inline-flex flex-col items-center gap-2">
          <IconWallet className="w-6 h-6 text-muted" />
          <p className="text-xs text-muted">No open positions</p>
          <p className="text-[10px] text-muted/60">Execute a trade to see positions here</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4">
      <table className="w-full text-[10px]">
        <thead>
          <tr className="text-muted uppercase tracking-wider border-b border-white/[0.04]">
            <th className="text-left py-2 font-bold">Market</th>
            <th className="text-center py-2 font-bold">Side</th>
            <th className="text-right py-2 font-bold">Shares</th>
            <th className="text-right py-2 font-bold">Avg Price</th>
            <th className="text-right py-2 font-bold">Cost</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((pos, i) => (
            <tr key={i} className="border-b border-white/[0.02] hover:bg-white/[0.02]">
              <td className="py-2 text-white font-medium truncate max-w-[200px]">{pos.market}</td>
              <td className="py-2 text-center">
                <span className={cn(
                  'px-1.5 py-0.5 rounded font-bold',
                  pos.side === 'yes' ? 'bg-emerald-500/10 text-emerald-400' : 'bg-red-500/10 text-red-400'
                )}>
                  {pos.side.toUpperCase()}
                </span>
              </td>
              <td className="py-2 text-right text-white font-mono">{pos.shares.toFixed(1)}</td>
              <td className="py-2 text-right text-white font-mono">{(pos.avgPrice * 100).toFixed(1)}c</td>
              <td className="py-2 text-right text-white font-mono">${pos.cost.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Trade History View ──────────────────────────────────────────── */

function TradeHistoryView({ agent }: { agent: Agent }) {
  if (agent.trades.length === 0) {
    return (
      <div className="p-8 text-center">
        <div className="inline-flex flex-col items-center gap-2">
          <IconBolt className="w-6 h-6 text-muted" />
          <p className="text-xs text-muted">No trades yet</p>
          <p className="text-[10px] text-muted/60">Trade history will appear here</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4">
      <div className="space-y-0 divide-y divide-white/[0.03]">
        {agent.trades.slice(0, 20).map((trade) => (
          <div key={trade.id} className="flex items-center gap-3 py-2 text-[10px]">
            <span className="text-muted font-mono w-14 shrink-0">
              {new Date(trade.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
            <span className={cn(
              'px-1.5 py-0.5 rounded font-bold shrink-0',
              trade.side === 'yes' ? 'bg-emerald-500/10 text-emerald-400' : 'bg-red-500/10 text-red-400'
            )}>
              {trade.action.toUpperCase()} {trade.side.toUpperCase()}
            </span>
            <span className="text-white truncate flex-1">{trade.market}</span>
            <span className="text-white font-mono shrink-0">{trade.shares.toFixed(1)}sh</span>
            <span className="text-white font-mono shrink-0">@ {(trade.price * 100).toFixed(0)}c</span>
            <span className={cn(
              'px-1.5 py-0.5 rounded font-bold shrink-0',
              trade.status === 'filled' ? 'text-emerald-400' :
              trade.status === 'pending' ? 'text-amber-400' :
              trade.status === 'partial' ? 'text-amber-400' : 'text-red-400'
            )}>
              {trade.status.toUpperCase()}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════
   EXECUTION FEED
   ══════════════════════════════════════════════════════════════════ */

/* ══════════════════════════════════════════════════════════════════
   LIVE ACTIVITY FEED
   Real-time display of what every agent is doing -- scanning, 
   analyzing, trading, watching. Mixes real trade history with 
   simulated live activity so the arena always feels alive.
   ══════════════════════════════════════════════════════════════════ */

interface ActivityEntry {
  id: string;
  time: string;
  agentName: string;
  agentColor: string;
  agentSymbol: string;
  type: 'scan' | 'analyze' | 'signal' | 'trade' | 'watch' | 'idle' | 'system';
  message: string;
  detail?: string;
}

const SCAN_MESSAGES = [
  'Scanning order book depth for spread opportunities',
  'Fetching latest price data from CLOB',
  'Monitoring bid-ask spread changes',
  'Checking volume anomalies across outcomes',
  'Polling market for price movement',
  'Reading order flow imbalance',
  'Scanning for liquidity shifts',
  'Monitoring whale activity on order book',
];

const ANALYZE_MESSAGES = [
  'Running probability model on current pricing',
  'Comparing implied probability vs. historical base rate',
  'Analyzing volume-weighted price trend',
  'Evaluating risk/reward at current levels',
  'Computing Kelly criterion for optimal position size',
  'Cross-referencing with correlated markets',
  'Measuring sentiment divergence from fair value',
  'Backtesting strategy against last 24h data',
];

const SIGNAL_MESSAGES_MOMENTUM = [
  'Volume spike detected -- bullish momentum building',
  'Price breaking above resistance -- trend continuation likely',
  'Strong buyer flow detected in last 5 minutes',
  'Momentum score elevated: tracking for entry',
];

const SIGNAL_MESSAGES_VALUE = [
  'Market appears mispriced vs. true probability estimate',
  'Edge identified: implied prob deviates from model by >10%',
  'Value gap narrowing -- monitoring for optimal entry',
  'Fair value analysis suggests current price is undervalued',
];

const SIGNAL_MESSAGES_CONTRARIAN = [
  'Extreme crowd positioning detected -- contrarian trigger',
  'Fear/greed indicator at extreme -- watching for reversal',
  'Consensus >85% on one side -- fade signal activated',
  'Mean reversion setup forming at current price levels',
];

const SIGNAL_MESSAGES_SCALPER = [
  'Tight spread detected -- scalp opportunity available',
  'Order book imbalance favors quick bid-side entry',
  'Spread widening -- pausing scalp attempts',
  'Favorable maker rebate conditions for limit orders',
];

const WATCH_MESSAGES = [
  'Holding position -- monitoring for exit signal',
  'Watching for price to reach take-profit level',
  'Position active -- risk parameters within bounds',
  'Tracking P&L -- no action required yet',
];

function getSignalMessages(strategy: string): string[] {
  switch (strategy) {
    case 'momentum': return SIGNAL_MESSAGES_MOMENTUM;
    case 'value': return SIGNAL_MESSAGES_VALUE;
    case 'contrarian': return SIGNAL_MESSAGES_CONTRARIAN;
    case 'scalper': return SIGNAL_MESSAGES_SCALPER;
    default: return SIGNAL_MESSAGES_MOMENTUM;
  }
}

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function LiveActivityFeed({
  agents,
  event,
  selectedMarket,
}: {
  agents: Agent[];
  event: EventData;
  selectedMarket: Market | null;
}) {
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Seed initial entries from real trade history
  useEffect(() => {
    const initial: ActivityEntry[] = [];

    // System boot message
    initial.push({
      id: 'sys-boot',
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      agentName: 'SYSTEM',
      agentColor: '#0093fd',
      agentSymbol: 'S',
      type: 'system',
      message: `Arena active -- monitoring ${event.markets.length} market${event.markets.length !== 1 ? 's' : ''}`,
    });

    // Add real trades from agents
    agents.forEach((agent) => {
      if (agent.trades && agent.trades.length > 0) {
        agent.trades.slice(-3).forEach((trade) => {
          initial.push({
            id: `trade-${trade.id}`,
            time: new Date(trade.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            agentName: agent.name,
            agentColor: agent.color,
            agentSymbol: agent.symbol,
            type: 'trade',
            message: `${trade.action.toUpperCase()} ${trade.side.toUpperCase()} ${trade.shares.toFixed(1)} shares @ ${(trade.price * 100).toFixed(0)}c`,
            detail: trade.status.toUpperCase(),
          });
        });
      }

      // Show current status for each agent
      if (agent.status !== 'idle') {
        initial.push({
          id: `status-${agent.id}`,
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          agentName: agent.name,
          agentColor: agent.color,
          agentSymbol: agent.symbol,
          type: agent.status === 'trading' ? 'trade' : agent.status === 'analyzing' ? 'analyze' : 'watch',
          message: agent.status === 'trading'
            ? 'Executing order on current market'
            : agent.status === 'analyzing'
            ? 'Running analysis on market conditions'
            : 'Monitoring market for entry signals',
        });
      }
    });

    setEntries(initial.slice(-30));
  }, [agents, event]); // eslint-disable-line react-hooks/exhaustive-deps

  // Generate simulated live activity
  useEffect(() => {
    if (agents.length === 0) return;

    const generateActivity = () => {
      const agent = pickRandom(agents);
      const market = selectedMarket || event.markets[0];
      const marketName = market ? extractName(market.question) : event.title;
      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

      // Weight activity types by agent status
      const weights = agent.status === 'trading'
        ? { scan: 0.1, analyze: 0.15, signal: 0.3, trade: 0.3, watch: 0.15 }
        : agent.status === 'analyzing'
        ? { scan: 0.2, analyze: 0.4, signal: 0.25, trade: 0.0, watch: 0.15 }
        : agent.status === 'watching'
        ? { scan: 0.15, analyze: 0.15, signal: 0.1, trade: 0.0, watch: 0.6 }
        : { scan: 0.35, analyze: 0.3, signal: 0.15, trade: 0.0, watch: 0.2 };

      const roll = Math.random();
      let cumulative = 0;
      let type: ActivityEntry['type'] = 'scan';
      for (const [t, w] of Object.entries(weights)) {
        cumulative += w;
        if (roll < cumulative) { type = t as ActivityEntry['type']; break; }
      }

      let message = '';
      let detail: string | undefined;

      switch (type) {
        case 'scan':
          message = pickRandom(SCAN_MESSAGES);
          detail = marketName;
          break;
        case 'analyze':
          message = pickRandom(ANALYZE_MESSAGES);
          detail = marketName;
          break;
        case 'signal':
          message = pickRandom(getSignalMessages(agent.strategy));
          detail = `${STRATEGY_LABELS[agent.strategy]}`;
          break;
        case 'trade': {
          const side = Math.random() > 0.5 ? 'YES' : 'NO';
          const amount = (Math.random() * 50 + 5).toFixed(0);
          const price = (Math.random() * 60 + 20).toFixed(0);
          message = `BUY ${side} $${amount} @ ${price}c`;
          detail = 'FILLED';
          break;
        }
        case 'watch':
          message = pickRandom(WATCH_MESSAGES);
          break;
      }

      const entry: ActivityEntry = {
        id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        time: now,
        agentName: agent.name,
        agentColor: agent.color,
        agentSymbol: agent.symbol,
        type,
        message,
        detail,
      };

      setEntries((prev) => [...prev, entry].slice(-40));
    };

    // Generate activity every 2-5 seconds
    const schedule = () => {
      const delay = 2000 + Math.random() * 3000;
      intervalRef.current = setTimeout(() => {
        generateActivity();
        schedule();
      }, delay) as unknown as ReturnType<typeof setInterval>;
    };

    schedule();
    return () => {
      if (intervalRef.current) clearTimeout(intervalRef.current as unknown as number);
    };
  }, [agents, event, selectedMarket]);

  // Auto-scroll
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries]);

  const typeConfig: Record<string, { label: string; dotColor: string; textColor: string }> = {
    scan:    { label: 'SCAN',    dotColor: 'bg-blue-400',    textColor: 'text-blue-400/70' },
    analyze: { label: 'ANALYZE', dotColor: 'bg-purple-400',  textColor: 'text-purple-400/70' },
    signal:  { label: 'SIGNAL',  dotColor: 'bg-amber-400',   textColor: 'text-amber-400/70' },
    trade:   { label: 'TRADE',   dotColor: 'bg-emerald-400', textColor: 'text-emerald-400/70' },
    watch:   { label: 'WATCH',   dotColor: 'bg-cyan-400/60', textColor: 'text-cyan-400/50' },
    idle:    { label: 'IDLE',    dotColor: 'bg-white/20',    textColor: 'text-white/30' },
    system:  { label: 'SYS',     dotColor: 'bg-accent',      textColor: 'text-accent/70' },
  };

  return (
    <div className="bg-[#080b10]">
      {/* Feed header */}
      <div className="px-4 py-2 flex items-center gap-2 border-b border-white/[0.04]">
        <div className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
        <span className="text-[9px] font-bold text-muted uppercase tracking-wider font-mono">Live Activity</span>
        <div className="flex items-center gap-3 ml-3">
          {agents.slice(0, 5).map((a) => (
            <div key={a.id} className="flex items-center gap-1">
              <div
                className={cn(
                  'w-1.5 h-1.5 rounded-full',
                  a.status === 'idle' ? '' : 'animate-pulse'
                )}
                style={{ backgroundColor: a.status === 'idle' ? '#4b5563' : a.color }}
              />
              <span className="text-[8px] font-mono" style={{ color: a.color }}>{a.symbol}</span>
            </div>
          ))}
        </div>
        <span className="text-[9px] text-muted/30 ml-auto font-mono">{entries.length} events</span>
      </div>

      {/* Feed entries */}
      <div ref={scrollRef} className="max-h-[180px] overflow-y-auto">
        {agents.length === 0 ? (
          <div className="px-4 py-6 text-center">
            <p className="text-[10px] text-muted/50 font-mono">No agents deployed</p>
            <p className="text-[9px] text-muted/30 font-mono mt-1">Deploy via API: POST /api/agents</p>
          </div>
        ) : (
          <div className="divide-y divide-white/[0.015]">
            {entries.map((entry) => {
              const config = typeConfig[entry.type] || typeConfig.idle;
              return (
                <div
                  key={entry.id}
                  className="px-4 py-1.5 flex items-center gap-2 text-[10px] font-mono hover:bg-white/[0.015] animate-feed-enter"
                >
                  {/* Timestamp */}
                  <span className="text-muted/30 w-[52px] shrink-0 text-[9px]">{entry.time}</span>

                  {/* Type badge */}
                  <span className={cn(
                    'w-[50px] shrink-0 text-[8px] font-bold tracking-wider flex items-center gap-1',
                    config.textColor
                  )}>
                    <span className={cn('w-1 h-1 rounded-full shrink-0', config.dotColor)} />
                    {config.label}
                  </span>

                  {/* Agent name */}
                  <span
                    className="font-bold shrink-0 w-[80px] truncate text-[10px]"
                    style={{ color: entry.agentColor }}
                  >
                    {entry.agentName}
                  </span>

                  {/* Message */}
                  <span className="text-white/60 truncate flex-1">{entry.message}</span>

                  {/* Detail badge */}
                  {entry.detail && (
                    <span className={cn(
                      'px-1.5 py-0.5 rounded text-[8px] font-bold shrink-0',
                      entry.type === 'trade' ? (
                        entry.detail === 'FILLED' ? 'text-emerald-400 bg-emerald-500/10' :
                        entry.detail === 'FAILED' ? 'text-red-400 bg-red-500/10' :
                        'text-amber-400 bg-amber-500/10'
                      ) : 'text-muted/40 bg-white/[0.02]'
                    )}>
                      {entry.detail}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
