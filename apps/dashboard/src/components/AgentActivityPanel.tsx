'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { cn } from '@/lib/utils';

/* ── Types ───────────────────────────────────────────────────────── */

interface Market {
  id: string;
  question: string;
  slug: string;
  outcomes?: string;
  outcomePrices?: string;
  volume?: string | number;
  volumeNum?: number;
}

interface EventData {
  id: string;
  title: string;
  slug: string;
  marketsCount: number;
  markets: Market[];
}

interface Agent {
  id: string;
  name: string;
  initials: string;
  color: string;      // ring/accent color
  bgColor: string;    // avatar bg
  role: string;        // e.g. "Analyst", "Trader", "Risk"
  strategy: string;    // e.g. "Momentum", "Value", "Arbitrage"
  status: 'active' | 'watching' | 'idle';
  pnl: number;        // simulated P&L
  trades: number;      // trade count
  lastAction: string;
  lastActionTime: number; // ms timestamp
}

interface ActivityEntry {
  id: string;
  agentId: string;
  agentName: string;
  agentColor: string;
  action: string;
  detail: string;
  timestamp: number;
}

interface AgentActivityPanelProps {
  event: EventData;
  selectedMarket: Market | null;
}

/* ── Agent definitions ───────────────────────────────────────────── */

const AGENT_POOL: Omit<Agent, 'status' | 'pnl' | 'trades' | 'lastAction' | 'lastActionTime'>[] = [
  { id: 'alpha',   name: 'Alpha',     initials: 'A',  color: '#0093fd', bgColor: '#0093fd20', role: 'Analyst',   strategy: 'Momentum' },
  { id: 'sigma',   name: 'Sigma',     initials: 'S',  color: '#8b5cf6', bgColor: '#8b5cf620', role: 'Trader',    strategy: 'Value' },
  { id: 'viper',   name: 'Viper',     initials: 'V',  color: '#10b981', bgColor: '#10b98120', role: 'Scalper',   strategy: 'Arbitrage' },
  { id: 'nova',    name: 'Nova',      initials: 'N',  color: '#f59e0b', bgColor: '#f59e0b20', role: 'Risk',      strategy: 'Hedging' },
  { id: 'ghost',   name: 'Ghost',     initials: 'G',  color: '#ec4899', bgColor: '#ec489920', role: 'Sentinel',  strategy: 'Contrarian' },
  { id: 'cipher',  name: 'Cipher',    initials: 'C',  color: '#06b6d4', bgColor: '#06b6d420', role: 'Quant',     strategy: 'Statistical' },
  { id: 'nexus',   name: 'Nexus',     initials: 'NX', color: '#ef4444', bgColor: '#ef444420', role: 'Aggregator', strategy: 'Consensus' },
];

const ACTIONS = [
  'Scanning order book',
  'Analyzing price momentum',
  'Checking market depth',
  'Evaluating risk exposure',
  'Monitoring price feed',
  'Running correlation analysis',
  'Calculating edge',
  'Assessing liquidity',
  'Tracking whale movements',
  'Comparing historical odds',
  'Reviewing resolution criteria',
  'Backtesting strategy',
  'Adjusting position size',
  'Watching for mispricing',
  'Computing expected value',
];

function parseJsonArray<T>(raw: string | undefined): T[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

function extractName(question: string): string {
  return question
    .replace(/^Will\s+/i, '')
    .replace(/\s+win\s+the\s+.*$/i, '')
    .replace(/\s+be\s+the\s+.*$/i, '')
    .replace(/\?$/, '')
    .trim();
}

function timeAgo(ts: number): string {
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 5) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

/* ── Component ───────────────────────────────────────────────────── */

export function AgentActivityPanel({ event, selectedMarket }: AgentActivityPanelProps) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [hoveredAgent, setHoveredAgent] = useState<string | null>(null);
  const activityRef = useRef<HTMLDivElement>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Initialize agents based on event
  useEffect(() => {
    // Pick 3-5 agents randomly per event (seeded by event id)
    const seed = event.id.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    const count = 3 + (seed % 3); // 3 to 5
    const shuffled = [...AGENT_POOL].sort((a, b) => {
      const ha = a.id.charCodeAt(0) * seed;
      const hb = b.id.charCodeAt(0) * seed;
      return (ha % 97) - (hb % 97);
    });

    const picked = shuffled.slice(0, count).map((base) => ({
      ...base,
      status: (['active', 'active', 'watching'] as const)[Math.floor(Math.random() * 3)],
      pnl: Math.round((Math.random() - 0.3) * 500 * 100) / 100,
      trades: Math.floor(Math.random() * 25) + 1,
      lastAction: ACTIONS[Math.floor(Math.random() * ACTIONS.length)],
      lastActionTime: Date.now() - Math.floor(Math.random() * 30_000),
    }));
    setAgents(picked);

    // Initial activity
    const initialActivity: ActivityEntry[] = picked.map((a, i) => ({
      id: `init-${a.id}`,
      agentId: a.id,
      agentName: a.name,
      agentColor: a.color,
      action: 'Joined',
      detail: `monitoring "${event.title}"`,
      timestamp: Date.now() - (picked.length - i) * 3000,
    }));
    setActivity(initialActivity);
  }, [event.id, event.title]);

  // Simulate real-time agent activity
  useEffect(() => {
    if (agents.length === 0) return;

    const tick = () => {
      setAgents((prev) => {
        const idx = Math.floor(Math.random() * prev.length);
        const updated = [...prev];
        const a = { ...updated[idx] };

        // Pick a random action with market context
        const marketNames = event.markets.slice(0, 8).map((m) => extractName(m.question));
        const marketPrices = event.markets.slice(0, 8).map((m) => {
          const p = parseJsonArray<string>(m.outcomePrices);
          return p[0] ? `${(parseFloat(p[0]) * 100).toFixed(0)}%` : '?';
        });

        const contextActions = [
          ...ACTIONS,
          ...(marketNames.length > 0 ? [
            `Watching ${marketNames[Math.floor(Math.random() * marketNames.length)]}`,
            `Evaluating ${marketNames[Math.floor(Math.random() * marketNames.length)]} at ${marketPrices[Math.floor(Math.random() * marketPrices.length)]}`,
            `Spotted opportunity on ${marketNames[Math.floor(Math.random() * marketNames.length)]}`,
            `Comparing odds for ${marketNames[Math.floor(Math.random() * marketNames.length)]}`,
          ] : []),
          ...(selectedMarket ? [
            `Deep analysis on ${extractName(selectedMarket.question)}`,
            `Scanning order book for ${extractName(selectedMarket.question)}`,
            `Tracking volume on ${extractName(selectedMarket.question)}`,
          ] : []),
        ];

        a.lastAction = contextActions[Math.floor(Math.random() * contextActions.length)];
        a.lastActionTime = Date.now();

        // Occasionally change status
        if (Math.random() < 0.15) {
          a.status = (['active', 'active', 'watching'] as const)[Math.floor(Math.random() * 3)];
        }

        // Simulate trades/pnl
        if (Math.random() < 0.2) {
          a.trades += 1;
          a.pnl += Math.round((Math.random() - 0.4) * 50 * 100) / 100;
        }

        updated[idx] = a;
        return updated;
      });

      // Add activity entry
      setAgents((current) => {
        const a = current[Math.floor(Math.random() * current.length)];
        if (!a) return current;

        setActivity((prev) => {
          const entry: ActivityEntry = {
            id: `act-${Date.now()}-${Math.random()}`,
            agentId: a.id,
            agentName: a.name,
            agentColor: a.color,
            action: a.lastAction,
            detail: '',
            timestamp: Date.now(),
          };
          return [entry, ...prev].slice(0, 30); // keep last 30
        });
        return current;
      });
    };

    tickRef.current = setInterval(tick, 3000 + Math.random() * 4000);
    return () => { if (tickRef.current) clearInterval(tickRef.current); };
  }, [agents.length, event.markets, selectedMarket]);

  // Force re-render for "time ago" updates
  const [, setTick] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => setTick((t) => t + 1), 5000);
    return () => clearInterval(iv);
  }, []);

  const activeCount = agents.filter((a) => a.status === 'active').length;
  const totalPnl = agents.reduce((s, a) => s + a.pnl, 0);
  const totalTrades = agents.reduce((s, a) => s + a.trades, 0);

  return (
    <div className="rounded-xl border border-border bg-card flex flex-col h-[calc(65vh+180px)]">
      {/* ── Header ────────────────────────────────────────────────── */}
      <div className="px-4 py-3 border-b border-border">
        <div className="flex items-center gap-2 mb-2">
          <div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
          <span className="text-xs font-bold text-white">POLYCLAWD Agents</span>
          <span className="text-[10px] text-muted ml-auto">{activeCount} active</span>
        </div>
        {/* Stats row */}
        <div className="flex items-center gap-3 text-[10px]">
          <span className="text-muted">Agents <span className="font-mono text-white">{agents.length}</span></span>
          <span className="text-muted">Trades <span className="font-mono text-white">{totalTrades}</span></span>
          <span className="text-muted">
            P&L{' '}
            <span className={cn('font-mono font-bold', totalPnl >= 0 ? 'text-accent' : 'text-danger')}>
              {totalPnl >= 0 ? '+' : ''}{totalPnl.toFixed(2)}
            </span>
          </span>
        </div>
      </div>

      {/* ── Agent Avatars ─────────────────────────────────────────── */}
      <div className="px-4 py-3 border-b border-white/5">
        <div className="flex items-center gap-2 flex-wrap">
          {agents.map((agent) => (
            <div
              key={agent.id}
              className="relative"
              onMouseEnter={() => setHoveredAgent(agent.id)}
              onMouseLeave={() => setHoveredAgent(null)}
            >
              {/* Avatar */}
              <div
                className={cn(
                  'w-10 h-10 rounded-full flex items-center justify-center text-xs font-bold cursor-pointer transition-all duration-200',
                  'border-2 hover:scale-110',
                  agent.status === 'active' && 'shadow-lg',
                )}
                style={{
                  backgroundColor: agent.bgColor,
                  borderColor: agent.color,
                  color: agent.color,
                  boxShadow: agent.status === 'active' ? `0 0 12px ${agent.color}40` : undefined,
                }}
              >
                {agent.initials}
              </div>

              {/* Status dot */}
              <div
                className={cn(
                  'absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-card',
                  agent.status === 'active' ? 'bg-green-400 animate-pulse' :
                  agent.status === 'watching' ? 'bg-yellow-400' : 'bg-gray-500'
                )}
              />

              {/* Hover tooltip */}
              {hoveredAgent === agent.id && (
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-50 w-56">
                  <div className="rounded-lg border border-border bg-[#1a1f24] shadow-xl p-3">
                    {/* Agent header */}
                    <div className="flex items-center gap-2 mb-2">
                      <div
                        className="w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-bold border"
                        style={{ backgroundColor: agent.bgColor, borderColor: agent.color, color: agent.color }}
                      >
                        {agent.initials}
                      </div>
                      <div>
                        <p className="text-xs font-bold text-white">{agent.name}</p>
                        <p className="text-[9px] text-muted">{agent.role} · {agent.strategy}</p>
                      </div>
                      <div
                        className={cn(
                          'ml-auto px-1.5 py-0.5 rounded text-[8px] font-bold uppercase',
                          agent.status === 'active' ? 'bg-green-500/20 text-green-400' :
                          agent.status === 'watching' ? 'bg-yellow-500/20 text-yellow-400' : 'bg-gray-500/20 text-gray-400'
                        )}
                      >
                        {agent.status}
                      </div>
                    </div>

                    {/* Current action */}
                    <div className="rounded bg-white/5 px-2 py-1.5 mb-2">
                      <p className="text-[9px] text-muted mb-0.5">Current action</p>
                      <p className="text-[10px] text-white leading-snug">{agent.lastAction}</p>
                      <p className="text-[8px] text-muted mt-0.5">{timeAgo(agent.lastActionTime)}</p>
                    </div>

                    {/* Stats */}
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div>
                        <p className="text-[8px] text-muted">Trades</p>
                        <p className="text-[11px] font-mono font-bold text-white">{agent.trades}</p>
                      </div>
                      <div>
                        <p className="text-[8px] text-muted">P&L</p>
                        <p className={cn('text-[11px] font-mono font-bold', agent.pnl >= 0 ? 'text-accent' : 'text-danger')}>
                          {agent.pnl >= 0 ? '+' : ''}{agent.pnl.toFixed(0)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[8px] text-muted">Win%</p>
                        <p className="text-[11px] font-mono font-bold text-white">
                          {agent.trades > 0 ? Math.round(50 + (agent.pnl / (agent.trades * 10)) * 30) : 0}%
                        </p>
                      </div>
                    </div>
                  </div>
                  {/* Tooltip arrow */}
                  <div className="flex justify-center">
                    <div className="w-2 h-2 rotate-45 bg-[#1a1f24] border-r border-b border-border -mt-1" />
                  </div>
                </div>
              )}
            </div>
          ))}

          {/* Add agent button */}
          <button className="w-10 h-10 rounded-full border-2 border-dashed border-white/20 flex items-center justify-center text-white/30 hover:border-accent/50 hover:text-accent/70 transition-colors">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
          </button>
        </div>
      </div>

      {/* ── Real-time Activity Feed ───────────────────────────────── */}
      <div className="flex-1 overflow-y-auto min-h-0" ref={activityRef}>
        <div className="px-3 py-2 border-b border-white/5 sticky top-0 bg-card z-10">
          <span className="text-[10px] font-bold text-muted uppercase tracking-wider">Live Activity</span>
        </div>

        <div className="divide-y divide-white/[0.03]">
          {activity.map((entry) => (
            <div
              key={entry.id}
              className="px-3 py-2 flex items-start gap-2 hover:bg-white/[0.02] transition-colors"
            >
              {/* Agent dot */}
              <div
                className="w-5 h-5 rounded-full flex items-center justify-center text-[8px] font-bold shrink-0 mt-0.5 border"
                style={{
                  backgroundColor: `${entry.agentColor}15`,
                  borderColor: `${entry.agentColor}40`,
                  color: entry.agentColor,
                }}
              >
                {entry.agentName[0]}
              </div>

              {/* Content */}
              <div className="flex-1 min-w-0">
                <p className="text-[10px] leading-snug">
                  <span className="font-bold" style={{ color: entry.agentColor }}>{entry.agentName}</span>
                  {' '}
                  <span className="text-white/70">{entry.action}</span>
                </p>
                {entry.detail && (
                  <p className="text-[9px] text-muted truncate">{entry.detail}</p>
                )}
              </div>

              {/* Time */}
              <span className="text-[8px] text-muted/60 shrink-0 mt-0.5">{timeAgo(entry.timestamp)}</span>
            </div>
          ))}
        </div>
      </div>

      {/* ── Bottom: Connect Agent CTA ─────────────────────────────── */}
      <div className="px-3 py-2.5 border-t border-border">
        <button className="w-full py-2 rounded-lg text-[11px] font-bold bg-accent/15 text-accent border border-accent/25 hover:bg-accent/25 transition-colors flex items-center justify-center gap-2">
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          Connect New Agent
        </button>
      </div>
    </div>
  );
}
