'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils';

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

// Stable positions (%), spread across the viewport so bubbles don't overlap
const BUBBLE_POSITIONS: { x: number; y: number; scale: number }[] = [
  { x: 12, y: 18, scale: 1 },
  { x: 78, y: 22, scale: 1.1 },
  { x: 22, y: 62, scale: 0.9 },
  { x: 72, y: 68, scale: 1 },
  { x: 48, y: 42, scale: 1.2 },
];

export default function AgentsPage() {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const agentsWithPosition = useMemo(
    () =>
      AGENTS.map((agent, i) => ({
        ...agent,
        position: BUBBLE_POSITIONS[i % BUBBLE_POSITIONS.length],
        delay: i * 0.2,
      })),
    []
  );

  return (
    <div className="min-h-screen flex flex-col bg-background">
      {/* Minimal header */}
      <header className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-50 shrink-0">
        <div className="max-w-7xl mx-auto px-4 flex items-center justify-between h-14">
          <Link href="/" className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/polyclawd.png" alt="POLYCLAWD" width={32} height={32} className="rounded-lg object-contain" />
            <span className="text-sm font-bold text-white">POLYCLAWD</span>
          </Link>
          <nav className="flex items-center gap-2">
            <Link
              href="/dashboard"
              className="px-3 py-2 rounded-lg text-sm text-muted hover:text-white hover:bg-white/5"
            >
              Overview
            </Link>
            <Link
              href="/agents"
              className="px-3 py-2 rounded-lg text-sm font-medium bg-accent/20 text-accent border border-accent/30"
            >
              Agents
            </Link>
          </nav>
        </div>
      </header>

      {/* Full-screen bubble area */}
      <main className="flex-1 relative w-full overflow-hidden" style={{ minHeight: 'calc(100vh - 3.5rem)' }}>
        {/* Subtle grid background */}
        <div
          className="absolute inset-0 opacity-[0.03]"
          style={{
            backgroundImage: `
              linear-gradient(rgba(255,255,255,0.1) 1px, transparent 1px),
              linear-gradient(90deg, rgba(255,255,255,0.1) 1px, transparent 1px)
            `,
            backgroundSize: '48px 48px',
          }}
        />

        {agentsWithPosition.map((agent) => {
          const { position, delay } = agent;
          const isHovered = hoveredId === agent.id;
          return (
            <div
              key={agent.id}
              className="absolute z-10 cursor-pointer select-none"
                style={{
                  left: `${position.x}%`,
                  top: `${position.y}%`,
                  transform: 'translate(-50%, -50%)',
                  animation: `agents-float 6s ease-in-out ${delay}s infinite`,
                }}
              onMouseEnter={() => setHoveredId(agent.id)}
              onMouseLeave={() => setHoveredId(null)}
            >
              {/* Bubble */}
              <div
                className={cn(
                  'rounded-full border-2 flex items-center justify-center transition-all duration-300',
                  'bg-card border-accent/40 shadow-lg',
                  'hover:border-accent hover:scale-110 hover:shadow-accent/20',
                  isHovered && 'scale-110 border-accent shadow-accent/20'
                )}
                style={{
                  width: `${56 * position.scale}px`,
                  height: `${56 * position.scale}px`,
                  boxShadow: isHovered ? '0 0 40px rgba(34, 197, 94, 0.25)' : undefined,
                }}
              >
                <span className="text-2xl" style={{ fontSize: `${24 * position.scale}px` }}>
                  {agent.icon}
                </span>
              </div>

              {/* Hover tooltip */}
              {isHovered && (
                <div
                  className="absolute left-1/2 top-full mt-4 -translate-x-1/2 w-72 z-50 pointer-events-none"
                  style={{ animation: 'agents-fadeIn 0.15s ease-out' }}
                >
                  <div className="rounded-xl border border-border bg-card p-4 shadow-xl shadow-black/50">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-xl">{agent.icon}</span>
                      <h3 className="text-sm font-bold text-white">{agent.name}</h3>
                    </div>
                    <p className="text-xs text-muted leading-relaxed mb-3">{agent.role}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {agent.skills.map((skill) => (
                        <span
                          key={skill}
                          className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-accent/10 text-accent border border-accent/20"
                        >
                          {skill}
                        </span>
                      ))}
                    </div>
                  </div>
                  {/* Arrow nub */}
                  <div
                    className="absolute left-1/2 -top-2 -translate-x-1/2 w-4 h-4 rotate-45 border-l border-t border-border bg-card"
                    style={{ clipPath: 'inset(0 0 50% 0)' }}
                  />
                </div>
              )}
            </div>
          );
        })}
      </main>

    </div>
  );
}
