import { NextRequest, NextResponse } from 'next/server';
import { findAgent } from '@/lib/agents-data';
import { getUsdcBalance, getPolBalance } from '@/lib/polymarket-clob';

export const dynamic = 'force-dynamic';

/* ── GET: Query on-chain USDC balance for an agent ────────────────── */

export async function GET(
  _request: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    const agentId = params.id;
    const result = findAgent(agentId);

    if (!result) {
      return NextResponse.json(
        { success: false, error: 'Agent not found' },
        { status: 404 }
      );
    }

    const { agent } = result;
    const address = agent.wallet.address;

    // Query on-chain balances in parallel
    const [usdc, pol] = await Promise.all([
      getUsdcBalance(address),
      getPolBalance(address),
    ]);

    return NextResponse.json({
      success: true,
      agentId: agent.id,
      address,
      balances: {
        usdc: Math.round(usdc * 100) / 100,   // 2 decimal places
        pol: Math.round(pol * 10000) / 10000,  // 4 decimal places for gas token
      },
    });
  } catch (error) {
    console.error('[Agents Balance] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to query balance' },
      { status: 500 }
    );
  }
}
