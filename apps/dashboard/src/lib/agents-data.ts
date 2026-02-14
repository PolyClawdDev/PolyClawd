/**
 * Shared agent data layer.
 * Provides the Agent types, file read/write, and sanitization
 * used across all /api/agents/* routes.
 */

import * as fs from 'fs';
import * as path from 'path';

/* ── Types ───────────────────────────────────────────────────────── */

export interface TradeRecord {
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
  orderID?: string;
}

export interface Agent {
  id: string;
  name: string;
  symbol: string;
  color: string;
  strategy: 'momentum' | 'value' | 'contrarian' | 'scalper';
  wallet: {
    address: string;
    privateKey: string;
    apiKey?: string;
    apiSecret?: string;
    apiPassphrase?: string;
  };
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
  /** Installed skills (skill identifiers, e.g. "vercel-labs/skills") */
  skills?: string[];
  /** Optional Coinbase Base chain wallet via CDP SDK */
  baseWallet?: {
    address: string;
    smartAddress?: string;
    name: string;
    network: string;
  };
}

/* ── File persistence ────────────────────────────────────────────── */

const DATA_PATH = path.join(process.cwd(), 'data', 'agents.json');

export function readAgents(): Agent[] {
  try {
    if (!fs.existsSync(DATA_PATH)) {
      fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
      fs.writeFileSync(DATA_PATH, '[]', 'utf-8');
      return [];
    }
    const raw = fs.readFileSync(DATA_PATH, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export function writeAgents(agents: Agent[]): void {
  fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
  fs.writeFileSync(DATA_PATH, JSON.stringify(agents, null, 2), 'utf-8');
}

/* ── Sanitize agent for client (strip secrets) ───────────────────── */

export function sanitizeAgent(agent: Agent) {
  return {
    ...agent,
    wallet: {
      address: agent.wallet.address,
      // Never expose private key or API credentials to the client
    },
  };
}

/* ── Look up agent by ID ──────────────────────────────────────────── */

export function findAgent(agentId: string): { agent: Agent; index: number } | null {
  const agents = readAgents();
  const index = agents.findIndex((a) => a.id === agentId);
  if (index === -1) return null;
  return { agent: agents[index], index };
}

/* ── Get agent's CLOB API credentials ─────────────────────────────── */

export function getAgentCreds(agent: Agent) {
  if (!agent.wallet.apiKey || !agent.wallet.apiSecret || !agent.wallet.apiPassphrase) {
    return null;
  }
  return {
    key: agent.wallet.apiKey,
    secret: agent.wallet.apiSecret,
    passphrase: agent.wallet.apiPassphrase,
  };
}
