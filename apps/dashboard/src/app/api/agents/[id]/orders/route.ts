import { NextRequest, NextResponse } from 'next/server';
import { findAgent, getAgentCreds } from '@/lib/agents-data';
import { getOpenOrders } from '@/lib/polymarket-clob';

export const dynamic = 'force-dynamic';

/* ── GET: List open orders for an agent ───────────────────────────── */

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
    const creds = getAgentCreds(agent);

    if (!creds) {
      return NextResponse.json(
        {
          success: false,
          error: 'Agent does not have Polymarket API credentials',
        },
        { status: 400 }
      );
    }

    const orders = await getOpenOrders(agent.wallet.privateKey, creds);

    return NextResponse.json({
      success: true,
      agentId: agent.id,
      orders,
    });
  } catch (error) {
    console.error('[Agents Orders] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch open orders' },
      { status: 500 }
    );
  }
}
