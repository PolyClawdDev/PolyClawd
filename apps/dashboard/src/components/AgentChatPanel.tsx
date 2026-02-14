'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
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
  description?: string;
}

interface EventData {
  id: string;
  title: string;
  slug: string;
  description?: string;
  marketsCount: number;
  markets: Market[];
}

interface ChatMessage {
  id: string;
  role: 'user' | 'agent' | 'system';
  content: string;
  timestamp: Date;
  agentName?: string;
}

interface AgentChatPanelProps {
  event: EventData;
  selectedMarket: Market | null;
}

/* ── Helpers ─────────────────────────────────────────────────────── */

function parseJsonArray<T>(raw: string | undefined): T[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

function buildMarketSummary(event: EventData, market: Market | null): string {
  const lines: string[] = [];
  lines.push(`Event: ${event.title}`);
  lines.push(`Markets: ${event.marketsCount}`);

  if (market) {
    const outcomes = parseJsonArray<string>(market.outcomes);
    const prices = parseJsonArray<string>(market.outcomePrices);
    lines.push(`\nSelected Market: ${market.question}`);
    outcomes.forEach((o, i) => {
      const pct = prices[i] ? (parseFloat(prices[i]) * 100).toFixed(1) : '?';
      lines.push(`  ${o}: ${pct}%`);
    });
    const vol = typeof market.volume === 'string' ? parseFloat(market.volume) : (market.volumeNum ?? 0);
    if (vol) lines.push(`  Volume: $${vol.toLocaleString()}`);
  } else {
    // Top 5 markets summary
    const top5 = event.markets.slice(0, 5);
    lines.push('\nTop outcomes:');
    for (const m of top5) {
      const prices = parseJsonArray<string>(m.outcomePrices);
      const pct = prices[0] ? (parseFloat(prices[0]) * 100).toFixed(1) : '?';
      const name = m.question.replace(/^Will\s+/i, '').replace(/\s+win\s+the\s+.*$/i, '').replace(/\?$/, '').trim();
      lines.push(`  ${name}: ${pct}%`);
    }
  }

  return lines.join('\n');
}

/* ── Quick actions ───────────────────────────────────────────────── */

const QUICK_ACTIONS = [
  { label: 'Analyze', icon: '📊', prompt: 'Analyze this market and give me your assessment of the current odds. Are any outcomes mispriced?' },
  { label: 'Best bet?', icon: '🎯', prompt: 'What is the best value bet in this market right now? Consider the odds and potential edge.' },
  { label: 'Risk check', icon: '🛡️', prompt: 'What are the key risks in this market? What events could cause a major price swing?' },
  { label: 'Strategy', icon: '📐', prompt: 'Suggest a trading strategy for this market. Consider entry price, position sizing, and exit criteria.' },
  { label: 'Summarize', icon: '📝', prompt: 'Give me a brief summary of this market - what is it about, current state, and key dates.' },
  { label: 'Correlations', icon: '🔗', prompt: 'What other markets or events are correlated with this one? How could they affect the outcome?' },
];

/* ── Component ───────────────────────────────────────────────────── */

export function AgentChatPanel({ event, selectedMarket }: AgentChatPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isThinking, setIsThinking] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Welcome message when event changes
  useEffect(() => {
    const marketSummary = buildMarketSummary(event, null);
    setMessages([{
      id: 'welcome',
      role: 'system',
      content: `Connected to "${event.title}" with ${event.marketsCount} markets. Click an outcome row to focus on it, or ask me anything about this event.`,
      timestamp: new Date(),
    }]);
    // Store context for potential future API calls
    void marketSummary;
  }, [event.id, event.title, event.marketsCount, event]);

  // Notify when selected market changes
  useEffect(() => {
    if (!selectedMarket) return;
    const outcomes = parseJsonArray<string>(selectedMarket.outcomes);
    const prices = parseJsonArray<string>(selectedMarket.outcomePrices);
    const name = selectedMarket.question.replace(/^Will\s+/i, '').replace(/\s+win\s+the\s+.*$/i, '').replace(/\?$/, '').trim();
    const pct = prices[0] ? (parseFloat(prices[0]) * 100).toFixed(1) : '?';
    
    setMessages(prev => [...prev, {
      id: `select-${selectedMarket.id}-${Date.now()}`,
      role: 'system',
      content: `Focused on: ${name} (${pct}% Yes). ${outcomes.length > 2 ? `${outcomes.length} outcomes available.` : `Yes: ${pct}%, No: ${prices[1] ? (parseFloat(prices[1]) * 100).toFixed(1) : '?'}%`}`,
      timestamp: new Date(),
    }]);
  }, [selectedMarket]);

  const sendMessage = useCallback(async (text: string) => {
    if (!text.trim()) return;

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: text.trim(),
      timestamp: new Date(),
    };
    setMessages(prev => [...prev, userMsg]);
    setInput('');
    setIsThinking(true);

    // Build context for the AI
    const context = buildMarketSummary(event, selectedMarket);

    try {
      // Try to reach the OpenClaw API for AI response
      const res = await fetch('/api/openclaw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text.trim(),
          context: `You are a Polymarket trading analyst agent on the POLYCLAWD platform. Analyze markets and give actionable insights.\n\n${context}`,
          event: { title: event.title, slug: event.slug },
          market: selectedMarket ? { question: selectedMarket.question, outcomes: selectedMarket.outcomes, prices: selectedMarket.outcomePrices } : null,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const agentMsg: ChatMessage = {
          id: `agent-${Date.now()}`,
          role: 'agent',
          content: data.response || data.message || 'No response from agent.',
          timestamp: new Date(),
          agentName: data.agent || 'POLYCLAWD',
        };
        setMessages(prev => [...prev, agentMsg]);
      } else {
        // Fallback: generate a local analysis
        const fallbackMsg = generateLocalAnalysis(text, event, selectedMarket);
        setMessages(prev => [...prev, {
          id: `agent-${Date.now()}`,
          role: 'agent',
          content: fallbackMsg,
          timestamp: new Date(),
          agentName: 'POLYCLAWD',
        }]);
      }
    } catch {
      // Offline fallback
      const fallbackMsg = generateLocalAnalysis(text, event, selectedMarket);
      setMessages(prev => [...prev, {
        id: `agent-${Date.now()}`,
        role: 'agent',
        content: fallbackMsg,
        timestamp: new Date(),
        agentName: 'POLYCLAWD',
      }]);
    } finally {
      setIsThinking(false);
    }
  }, [event, selectedMarket]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    sendMessage(input);
  };

  return (
    <div className="rounded-xl border border-border bg-card flex flex-col h-[calc(65vh+140px)] xl:h-[calc(65vh+180px)]">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border">
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
          <span className="text-xs font-bold text-white">POLYCLAWD Agent</span>
          <span className="text-[10px] text-muted ml-auto">AI-powered analysis</span>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3 min-h-0">
        {messages.map((msg) => (
          <div key={msg.id} className={cn('flex', msg.role === 'user' ? 'justify-end' : 'justify-start')}>
            <div className={cn(
              'max-w-[85%] rounded-lg px-3 py-2 text-xs leading-relaxed',
              msg.role === 'user'
                ? 'bg-accent/20 text-white border border-accent/20'
                : msg.role === 'system'
                ? 'bg-white/5 text-muted border border-white/5 italic'
                : 'bg-white/[0.06] text-white border border-white/10'
            )}>
              {msg.role === 'agent' && msg.agentName && (
                <div className="text-[10px] font-bold text-accent mb-1">{msg.agentName}</div>
              )}
              <div className="whitespace-pre-wrap">{msg.content}</div>
              <div className="text-[9px] text-muted/50 mt-1">
                {msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </div>
            </div>
          </div>
        ))}

        {isThinking && (
          <div className="flex justify-start">
            <div className="bg-white/[0.06] border border-white/10 rounded-lg px-3 py-2">
              <div className="flex items-center gap-1.5">
                <div className="w-1.5 h-1.5 rounded-full bg-accent animate-bounce" />
                <div className="w-1.5 h-1.5 rounded-full bg-accent animate-bounce" style={{ animationDelay: '0.15s' }} />
                <div className="w-1.5 h-1.5 rounded-full bg-accent animate-bounce" style={{ animationDelay: '0.3s' }} />
                <span className="text-[10px] text-muted ml-1">Analyzing…</span>
              </div>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Quick actions */}
      <div className="px-3 py-2 border-t border-white/5">
        <div className="flex gap-1.5 overflow-x-auto scrollbar-thin pb-1">
          {QUICK_ACTIONS.map((action) => (
            <button
              key={action.label}
              onClick={() => sendMessage(action.prompt)}
              disabled={isThinking}
              className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-medium bg-white/5 text-muted border border-white/10 hover:bg-white/10 hover:text-white transition-colors disabled:opacity-50"
            >
              <span>{action.icon}</span>
              <span>{action.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Input */}
      <form onSubmit={handleSubmit} className="px-3 py-2 border-t border-border">
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about this market…"
            disabled={isThinking}
            className="flex-1 bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-muted/50 focus:outline-none focus:border-accent/40 disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={isThinking || !input.trim()}
            className="shrink-0 px-3 py-2 rounded-lg text-xs font-bold bg-accent/20 text-accent border border-accent/30 hover:bg-accent/30 transition-colors disabled:opacity-30"
          >
            Send
          </button>
        </div>
      </form>
    </div>
  );
}

/* ── Local fallback analysis ─────────────────────────────────────── */

function generateLocalAnalysis(query: string, event: EventData, market: Market | null): string {
  const q = query.toLowerCase();
  const topMarkets = event.markets.slice(0, 5);

  if (q.includes('analyze') || q.includes('assessment')) {
    const lines = [`📊 Analysis of "${event.title}"\n`];
    lines.push(`This event has ${event.marketsCount} possible outcomes. Here are the leaders:\n`);
    for (const m of topMarkets) {
      const prices = parseJsonArray<string>(m.outcomePrices);
      const pct = prices[0] ? (parseFloat(prices[0]) * 100).toFixed(1) : '?';
      const name = m.question.replace(/^Will\s+/i, '').replace(/\s+win\s+the\s+.*$/i, '').replace(/\?$/, '').trim();
      const vol = typeof m.volume === 'string' ? parseFloat(m.volume) : (m.volumeNum ?? 0);
      lines.push(`• ${name}: ${pct}% (${vol > 1000000 ? `$${(vol/1000000).toFixed(1)}M` : `$${(vol/1000).toFixed(0)}K`} vol)`);
    }
    lines.push(`\nThe top outcome leads at ${parseJsonArray<string>(topMarkets[0]?.outcomePrices)[0] ? (parseFloat(parseJsonArray<string>(topMarkets[0]?.outcomePrices)[0]) * 100).toFixed(0) : '?'}%. Markets with high volume tend to be more efficient.`);
    lines.push('\n💡 Connect POLYCLAWD agents for deeper AI-powered analysis with real-time data feeds.');
    return lines.join('\n');
  }

  if (q.includes('best bet') || q.includes('value')) {
    const lines = [`🎯 Value Assessment\n`];
    if (market) {
      const prices = parseJsonArray<string>(market.outcomePrices);
      const pct = prices[0] ? (parseFloat(prices[0]) * 100).toFixed(1) : '?';
      const name = market.question.replace(/^Will\s+/i, '').replace(/\s+win\s+the\s+.*$/i, '').replace(/\?$/, '').trim();
      lines.push(`Selected: ${name} at ${pct}%\n`);
      lines.push(`Yes price: ${(parseFloat(prices[0] || '0') * 100).toFixed(1)}¢`);
      lines.push(`No price: ${(parseFloat(prices[1] || '0') * 100).toFixed(1)}¢\n`);
      lines.push('Value bets exist when the market price diverges from true probability. Consider:');
      lines.push('• What is your estimate of the true probability?');
      lines.push('• Is there an information edge the market hasn\'t priced in?');
      lines.push('• How liquid is this outcome?');
    } else {
      lines.push('Select a specific outcome to get a detailed value assessment.');
    }
    lines.push('\n💡 Connect POLYCLAWD agents for AI-driven edge detection.');
    return lines.join('\n');
  }

  if (q.includes('risk')) {
    return `🛡️ Risk Assessment for "${event.title}"\n\n• Market has ${event.marketsCount} outcomes — more outcomes = more complexity\n• High-volume markets are generally more efficient (harder to find edge)\n• Key risks: unexpected events, information asymmetry, resolution disputes\n• Position sizing: never risk more than you can afford to lose\n• Consider hedging by taking opposing positions in correlated markets\n\n💡 Connect POLYCLAWD Risk Agent for automated risk monitoring.`;
  }

  if (q.includes('strategy')) {
    return `📐 Strategy Suggestions\n\n1. **Momentum**: Buy outcomes trending up, sell those trending down\n2. **Value**: Identify mispriced outcomes where market odds ≠ true odds\n3. **Hedge**: Take both sides of correlated outcomes to reduce risk\n4. **Event-driven**: Trade around key dates and announcements\n5. **Liquidity**: Focus on high-volume outcomes for better fills\n\nPosition sizing: Start small (1-5% of bankroll per trade)\nExit criteria: Set profit targets and stop-losses before entering\n\n💡 Connect POLYCLAWD Strategy Agent for AI-optimized trading strategies.`;
  }

  if (q.includes('summar')) {
    const topPrices = topMarkets.map(m => {
      const prices = parseJsonArray<string>(m.outcomePrices);
      const name = m.question.replace(/^Will\s+/i, '').replace(/\s+win\s+the\s+.*$/i, '').replace(/\?$/, '').trim();
      return `${name} (${prices[0] ? (parseFloat(prices[0]) * 100).toFixed(0) : '?'}%)`;
    });
    return `📝 Summary: "${event.title}"\n\n${event.marketsCount} possible outcomes\nTop contenders: ${topPrices.join(', ')}\n\n${event.description?.slice(0, 200) || 'No description available.'}\n\n💡 Connect POLYCLAWD agents for real-time monitoring and alerts.`;
  }

  if (q.includes('correlat')) {
    return `🔗 Correlation Analysis\n\nCorrelated factors for "${event.title}":\n• Political polls and endorsements\n• News events and media coverage\n• Related prediction markets\n• Social media sentiment\n• Betting market odds on other platforms\n\n💡 Connect POLYCLAWD Research Agent for automated correlation analysis across markets.`;
  }

  // Default response
  return `I received your question: "${query.slice(0, 100)}"\n\nI can help with:\n• 📊 Market analysis and odds assessment\n• 🎯 Value bet identification\n• 🛡️ Risk assessment\n• 📐 Trading strategies\n• 📝 Market summaries\n• 🔗 Correlation analysis\n\nTry the quick action buttons above, or connect POLYCLAWD agents for full AI-powered analysis.\n\n💡 Set up agents at: POLYCLAWD Control UI → Agents → Add Skills`;
}
