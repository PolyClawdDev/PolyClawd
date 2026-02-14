import { NextRequest, NextResponse } from 'next/server';
import { findAgent, readAgents, writeAgents } from '@/lib/agents-data';
import { isCdpConfigured, getCdpSetupError, createBaseWallet, getBaseBalance } from '@/lib/coinbase-cdp';

export const dynamic = 'force-dynamic';

/**
 * POST /api/agents/:id/base-wallet – Create a Base wallet for an agent.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  if (!isCdpConfigured()) {
    return NextResponse.json(getCdpSetupError(), { status: 503 });
  }

  const found = findAgent(params.id);
  if (!found) {
    return NextResponse.json({ success: false, error: 'Agent not found' }, { status: 404 });
  }

  const { agent } = found;

  // If already has a base wallet, return it
  if (agent.baseWallet) {
    return NextResponse.json({
      success: true,
      agentId: agent.id,
      baseWallet: agent.baseWallet,
      message: 'Base wallet already exists',
    });
  }

  const result = await createBaseWallet(agent.id);
  if (!result.success) {
    return NextResponse.json({ success: false, error: result.error }, { status: 500 });
  }

  // Save to agent data
  const agents = readAgents();
  const idx = agents.findIndex(a => a.id === params.id);
  if (idx >= 0) {
    agents[idx].baseWallet = {
      address: result.address!,
      smartAddress: result.smartAddress,
      name: result.name!,
      network: result.network!,
    };
    writeAgents(agents);
  }

  return NextResponse.json({
    success: true,
    agentId: agent.id,
    baseWallet: {
      address: result.address,
      smartAddress: result.smartAddress,
      name: result.name,
      network: result.network,
    },
  });
}

/**
 * GET /api/agents/:id/base-wallet – Get Base wallet info + balances.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  if (!isCdpConfigured()) {
    return NextResponse.json(getCdpSetupError(), { status: 503 });
  }

  const found = findAgent(params.id);
  if (!found) {
    return NextResponse.json({ success: false, error: 'Agent not found' }, { status: 404 });
  }

  const { agent } = found;
  if (!agent.baseWallet) {
    return NextResponse.json({
      success: false,
      error: 'Agent has no Base wallet. Create one with POST /api/agents/:id/base-wallet',
    }, { status: 404 });
  }

  const balanceResult = await getBaseBalance(agent.baseWallet.name);

  return NextResponse.json({
    success: true,
    agentId: agent.id,
    baseWallet: agent.baseWallet,
    balances: balanceResult.balances || [],
    error: balanceResult.error,
  });
}
