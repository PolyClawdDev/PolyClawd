import { NextRequest, NextResponse } from 'next/server';
import { ethers } from 'ethers';
import { deriveApiCredentials } from '@/lib/polymarket-clob';
import {
  Agent,
  readAgents,
  writeAgents,
  sanitizeAgent,
} from '@/lib/agents-data';

export const dynamic = 'force-dynamic';

/* ── Agent colors & identities ───────────────────────────────────── */

const AGENT_PRESETS = [
  { symbol: '\u0391', name: 'Alpha', color: '#00d4ff' },
  { symbol: '\u0392', name: 'Beta', color: '#ff6b35' },
  { symbol: '\u0393', name: 'Gamma', color: '#a855f7' },
  { symbol: '\u0394', name: 'Delta', color: '#10b981' },
  { symbol: '\u0395', name: 'Epsilon', color: '#f59e0b' },
  { symbol: '\u0396', name: 'Zeta', color: '#ec4899' },
  { symbol: '\u0397', name: 'Eta', color: '#6366f1' },
  { symbol: '\u0398', name: 'Theta', color: '#14b8a6' },
];

/* ── GET: List all agents ────────────────────────────────────────── */

export async function GET() {
  try {
    const agents = readAgents();
    return NextResponse.json({
      success: true,
      agents: agents.map(sanitizeAgent),
    });
  } catch (error) {
    console.error('[Agents API] GET error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to read agents' },
      { status: 500 }
    );
  }
}

/* ── POST: Create new agent ──────────────────────────────────────── */

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { name, strategy, initialBalance } = body;

    const agents = readAgents();

    // Find next available preset
    const usedSymbols = new Set(agents.map((a) => a.symbol));
    const preset = AGENT_PRESETS.find((p) => !usedSymbols.has(p.symbol));
    if (!preset) {
      return NextResponse.json(
        { success: false, error: 'Maximum 8 agents reached' },
        { status: 400 }
      );
    }

    // Generate a real Polygon wallet
    const wallet = ethers.Wallet.createRandom();

    // Derive Polymarket CLOB API credentials for this agent
    let apiCreds: { key: string; secret: string; passphrase: string } | undefined;
    try {
      apiCreds = await deriveApiCredentials(wallet.privateKey);
      console.log(`[Agents API] Derived CLOB API key for wallet ${wallet.address}`);
    } catch (credErr) {
      console.error('[Agents API] Failed to derive CLOB API creds (agent created without):', credErr);
      // Agent is still usable for market data; trading won't work until creds are derived
    }

    const agentName = name || `CLAWD-${preset.name}`;
    const agentId = `clawd-${preset.name.toLowerCase()}-${Date.now()}`;

    const newAgent: Agent = {
      id: agentId,
      name: agentName,
      symbol: preset.symbol,
      color: preset.color,
      strategy: strategy || 'momentum',
      wallet: {
        address: wallet.address,
        privateKey: wallet.privateKey,
        apiKey: apiCreds?.key,
        apiSecret: apiCreds?.secret,
        apiPassphrase: apiCreds?.passphrase,
      },
      stats: {
        trades: 0,
        wins: 0,
        losses: 0,
        pnl: 0,
        balance: initialBalance || 0,
      },
      status: 'idle',
      createdAt: new Date().toISOString(),
      trades: [],
    };

    agents.push(newAgent);
    writeAgents(agents);

    return NextResponse.json({
      success: true,
      agent: sanitizeAgent(newAgent),
    });
  } catch (error) {
    console.error('[Agents API] POST error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to create agent' },
      { status: 500 }
    );
  }
}

/* ── DELETE: Remove agent by ID ──────────────────────────────────── */

export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const agentId = searchParams.get('id');

    if (!agentId) {
      return NextResponse.json(
        { success: false, error: 'Agent ID is required' },
        { status: 400 }
      );
    }

    const agents = readAgents();
    const filtered = agents.filter((a) => a.id !== agentId);

    if (filtered.length === agents.length) {
      return NextResponse.json(
        { success: false, error: 'Agent not found' },
        { status: 404 }
      );
    }

    writeAgents(filtered);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Agents API] DELETE error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to delete agent' },
      { status: 500 }
    );
  }
}
