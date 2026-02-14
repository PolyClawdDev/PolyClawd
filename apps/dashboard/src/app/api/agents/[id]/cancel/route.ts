import { NextRequest, NextResponse } from 'next/server';
import { findAgent, getAgentCreds } from '@/lib/agents-data';
import { cancelOrder, cancelAllOrders } from '@/lib/polymarket-clob';

export const dynamic = 'force-dynamic';

/* ── POST: Cancel an order (or all orders) for an agent ───────────── */

export async function POST(
  request: NextRequest,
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

    const body = await request.json().catch(() => ({}));
    const { orderId } = body as { orderId?: string };

    let cancelResult;
    if (orderId) {
      // Cancel specific order
      cancelResult = await cancelOrder(agent.wallet.privateKey, creds, orderId);
    } else {
      // Cancel all orders
      cancelResult = await cancelAllOrders(agent.wallet.privateKey, creds);
    }

    return NextResponse.json({
      ...cancelResult,
      agentId: agent.id,
    });
  } catch (error) {
    console.error('[Agents Cancel] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to cancel order(s)' },
      { status: 500 }
    );
  }
}
