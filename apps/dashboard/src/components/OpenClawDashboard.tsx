'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';

// Control UI: use env if set; else if dashboard is on server use same host:18789; else localhost.
const DEFAULT_OPENCLAW_LOCAL = 'http://127.0.0.1:18789';
function getDefaultControlUiUrl(): string {
  if (typeof window === 'undefined') return DEFAULT_OPENCLAW_LOCAL;
  const h = window.location.hostname;
  if (h === '127.0.0.1' || h === 'localhost') return DEFAULT_OPENCLAW_LOCAL;
  return `${window.location.protocol}//${h}:18789`;
}

const AGENTS = [
  {
    id: 'monitor',
    name: 'Monitor Agent',
    icon: '📡',
    role: 'Watch live P&L, win rate, drawdown, and bot logs. Alert on anomalies (e.g. losing streak, API errors, missed windows).',
    skills: ['Log parsing', 'Threshold alerts', 'Session stats'],
  },
  {
    id: 'risk',
    name: 'Risk Agent',
    icon: '🛡️',
    role: 'Track position size, hedge ratio, and max loss per window. Suggest when to reduce size or pause trading.',
    skills: ['Position limits', 'Drawdown caps', 'Hedge health'],
  },
  {
    id: 'strategy',
    name: 'Strategy Agent',
    icon: '📐',
    role: 'Analyze entry/exit rules (2% hedge close, max entry $0.75, stop-loss). Propose parameter tweaks from historical trades.',
    skills: ['Parameter tuning', 'Backtest ideas', 'Edge analysis'],
  },
  {
    id: 'execution',
    name: 'Execution Agent',
    icon: '⚡',
    role: 'Review fill quality, slippage, and latency. Suggest order types or timing improvements.',
    skills: ['Fill analysis', 'Latency', 'Taker vs maker'],
  },
  {
    id: 'research',
    name: 'Research Agent',
    icon: '🔬',
    role: 'Use trade history and market data to find patterns (e.g. best hours, BTC correlation). Suggest new signals or filters.',
    skills: ['Patterns', 'Correlation', 'New features'],
  },
];

export function OpenClawDashboard() {
  const [controlLink, setControlLink] = useState(
    () => process.env.NEXT_PUBLIC_OPENCLAW_URL || DEFAULT_OPENCLAW_LOCAL
  );
  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_OPENCLAW_URL) {
      setControlLink(getDefaultControlUiUrl());
    }
  }, []);
  const apiBase =
    typeof window !== 'undefined' ? `${window.location.origin}/api` : 'https://polyclawd.dev/api';
  const clawdUrl = `${apiBase.replace(/\/api$/, '')}/api/openclaw`;
  const clawdDocsUrl = `${apiBase.replace(/\/api$/, '')}/api/openclaw/docs`;

  return (
    <div className="relative overflow-hidden rounded-xl border border-border bg-card p-5">
      <div className="absolute top-0 right-0 w-64 h-64 bg-accent/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2" />
      <div className="absolute bottom-0 left-0 w-40 h-40 bg-blue-500/5 rounded-full blur-3xl translate-y-1/2 -translate-x-1/2" />

      <div className="relative">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-accent/20 to-accent/5 border border-accent/20 flex items-center justify-center text-xl">
              🦞
            </div>
            <div>
              <h2 className="text-base font-bold text-white">POLYCLAWD</h2>
              <p className="text-xs text-muted">
                Monitor and improve the trading bot with always-on agents
              </p>
            </div>
          </div>
          <a
            href={controlLink}
            target="_blank"
            rel="noopener noreferrer"
            className="px-4 py-2 rounded-lg bg-accent/20 text-accent border border-accent/30 hover:bg-accent/30 text-sm font-bold transition-colors"
          >
            Open POLYCLAWD Control UI →
          </a>
        </div>
        <p className="text-[11px] text-muted mb-4">
          Button opens <code className="bg-white/10 px-1 rounded">{controlLink}</code>. If you’re viewing this on the server, it points to this host on port 18789 — run POLYCLAWD there and expose 18789, or set <code className="bg-white/10 px-1 rounded">NEXT_PUBLIC_OPENCLAW_URL</code> to your Control UI URL.
        </p>

        {/* POLYCLAWD API – dedicated API for agents */}
        <div className="mb-6 p-4 rounded-lg bg-accent/10 border border-accent/20">
          <div className="text-xs font-bold text-accent uppercase tracking-wider mb-2">
            POLYCLAWD API (for agents – one endpoint)
          </div>
          <p className="text-[11px] text-muted mb-2">
            Use this in POLYCLAWD as a single &quot;fetch&quot; skill. One GET returns summary + status + recent trades.
          </p>
          <code className="block text-sm font-mono text-white/90 bg-black/60 p-3 rounded border border-white/10 overflow-x-auto break-all">
            GET {clawdUrl}
          </code>
          <p className="text-[11px] text-muted mt-2">
            Docs (endpoint list): <a href={clawdDocsUrl} target="_blank" rel="noopener noreferrer" className="text-accent underline break-all">{clawdDocsUrl}</a>
          </p>
          <p className="text-[11px] text-muted mt-1">
            Response: <code className="bg-black/40 px-1 rounded">summary</code>, <code className="bg-black/40 px-1 rounded">hedgeStatus</code> (combinedPnl, inProfit, secondsToWindowEnd, recommendForceClose, message), <code className="bg-black/40 px-1 rounded">status</code>, <code className="bg-black/40 px-1 rounded">recentTrades</code>. No auth.
          </p>
          <p className="text-[11px] text-warning mt-2">
            When <code className="bg-black/40 px-1 rounded">hedgeStatus.recommendForceClose</code> is true, POLYCLAWD can force-close the hedge: <code className="bg-black/40 px-1 rounded">POST {apiBase}/command</code> body <code className="bg-black/40 px-1 rounded">{'{"command":"exit"}'}</code>.
          </p>
        </div>

        {/* Install */}
        <div className="mb-6 p-4 rounded-lg bg-black/40 border border-white/10">
          <div className="text-xs font-bold text-muted uppercase tracking-wider mb-2">
            1. Install POLYCLAWD (OpenClaw one-time, on your Mac or on EC2)
          </div>
          <code className="block text-sm font-mono text-white/90 bg-black/60 p-3 rounded border border-white/10 overflow-x-auto">
            curl -fsSL https://openclaw.ai/install.sh | bash
          </code>
          <p className="text-[11px] text-muted mt-2">
            Then <code className="bg-white/10 px-1 rounded">openclaw onboard --install-daemon</code>. Control UI: <strong className="text-white">http://127.0.0.1:18789</strong>
          </p>
        </div>

        {/* Give agents access: POLYCLAWD API + SSH */}
        <div className="mb-6 p-4 rounded-lg bg-black/40 border border-white/10">
          <div className="text-xs font-bold text-muted uppercase tracking-wider mb-2">
            2. Give agents access: POLYCLAWD API + SSH (optional)
          </div>
          <ul className="text-[11px] text-muted space-y-2 list-disc pl-4">
            <li>
              <strong className="text-white">POLYCLAWD API (no SSH):</strong> In POLYCLAWD add a skill that does <code className="bg-white/10 px-1 rounded">GET {clawdUrl}</code>. Use &quot;HTTP request&quot; or &quot;fetch&quot;. Agents get P&amp;L, win rate, position, recent trades in one call. Optional: <code className="bg-white/10 px-1 rounded">{apiBase}/status</code>, <code className="bg-white/10 px-1 rounded">{apiBase}/trades</code>, <code className="bg-white/10 px-1 rounded">{apiBase}/trades-24h</code>.
            </li>
            <li>
              <strong className="text-white">SSH into AWS:</strong> Run POLYCLAWD on your Mac. Add a &quot;Run shell command&quot; skill. Example: <code className="bg-white/10 px-1 rounded">ssh -i ~/Downloads/POLYKEY.pem ec2-user@13.40.161.249 &apos;pm2 logs poly-trader-directional --lines 100&apos;</code>. Use your PEM path; never commit the key. Or install POLYCLAWD on EC2 so it can run <code className="bg-white/10 px-1 rounded">pm2</code> and read logs directly.
            </li>
          </ul>
        </div>

        <div className="mb-6 p-4 rounded-lg bg-black/40 border border-white/10">
          <div className="text-xs font-bold text-muted uppercase tracking-wider mb-2">
            3. Create agents and assign skills
          </div>
          <p className="text-[11px] text-muted mb-2">
            In the Control UI create agents (e.g. Monitor, Risk, Strategy). For each agent, attach the skills you added (Bot API fetch, Run command for SSH). Then when you send a message like &quot;Summarize today&apos;s trades&quot; or &quot;What do the last 50 log lines say?&quot;, route it to the right agent; the agent will use the skill to get data and answer.
          </p>
          <p className="text-[11px] text-muted">
            POLYCLAWD uses OpenClaw under the hood: <a href="https://docs.openclaw.ai" target="_blank" rel="noopener noreferrer" className="text-accent underline">docs.openclaw.ai</a> — skills, tools, and multi-agent routing.
          </p>
        </div>

        {/* Agent cards */}
        <div className="text-xs font-bold text-muted uppercase tracking-wider mb-3">
          Recommended agents for this bot
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
          {AGENTS.map((agent) => (
            <div
              key={agent.id}
              className={cn(
                'rounded-xl border p-4 bg-gradient-to-br from-white/[0.04] to-transparent',
                'border-white/10 hover:border-accent/30 hover:bg-accent/5 transition-all'
              )}
            >
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">{agent.icon}</span>
                <span className="text-sm font-bold text-white">{agent.name}</span>
              </div>
              <p className="text-[11px] text-muted leading-relaxed mb-3">{agent.role}</p>
              <div className="flex flex-wrap gap-1">
                {agent.skills.map((s) => (
                  <span
                    key={s}
                    className="px-1.5 py-0.5 rounded text-[10px] bg-white/10 text-muted"
                  >
                    {s}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>

        <p className="text-[11px] text-muted mt-4">
          After steps 1–3, ask agents things like &quot;Summarize today&apos;s trades&quot;, &quot;Should I lower max entry to $0.65?&quot;, or &quot;Show last 100 bot log lines&quot;. POLYCLAWD is self-hosted and agent-native (tools, memory, multi-agent).
        </p>
      </div>
    </div>
  );
}
