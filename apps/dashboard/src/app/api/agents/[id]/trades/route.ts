import { NextRequest, NextResponse } from 'next/server';
import { findAgent } from '@/lib/agents-data';

export const dynamic = 'force-dynamic';

/**
 * GET /api/agents/:id/trades
 *
 * Returns the trade history for a specific agent.
 *
 * Params:
 *   - limit: Max trades to return (default 50, max 100)
 *   - status: Filter by trade status (filled, partial, pending, failed)
 */
export async function GET(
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
    const limitParam = request.nextUrl.searchParams.get('limit');
    const statusFilter = request.nextUrl.searchParams.get('status');
    const limit = Math.min(parseInt(limitParam || '50', 10) || 50, 100);

    let trades = agent.trades || [];

    // Filter by status if specified
    if (statusFilter && ['filled', 'partial', 'pending', 'failed'].includes(statusFilter)) {
      trades = trades.filter(t => t.status === statusFilter);
    }

    const paginated = trades.slice(0, limit);

    return NextResponse.json({
      success: true,
      agentId: agent.id,
      total: trades.length,
      count: paginated.length,
      trades: paginated,
      stats: {
        totalTrades: agent.stats.trades,
        wins: agent.stats.wins,
        losses: agent.stats.losses,
        pnl: agent.stats.pnl,
      },
    });
  } catch (error) {
    console.error('[Agents Trades] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch trade history' },
      { status: 500 }
    );
  }
}
