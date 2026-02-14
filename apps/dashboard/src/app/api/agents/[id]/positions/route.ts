import { NextRequest, NextResponse } from 'next/server';
import { findAgent, getAgentCreds } from '@/lib/agents-data';
import { createAgentClient, getUsdcBalance } from '@/lib/polymarket-clob';

export const dynamic = 'force-dynamic';

/**
 * GET /api/agents/:id/positions
 *
 * Returns current positions and allowances for an agent on Polymarket CLOB.
 * Also includes computed position data from trade history.
 */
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

    // Compute positions from trade history
    const positionMap = new Map<string, {
      tokenId: string;
      market: string;
      side: string;
      shares: number;
      avgPrice: number;
      totalCost: number;
    }>();

    for (const trade of agent.trades) {
      if (trade.status !== 'filled') continue;
      const key = `${trade.tokenId}-${trade.side}`;
      const existing = positionMap.get(key);
      if (existing) {
        const newShares = trade.action === 'buy'
          ? existing.shares + trade.shares
          : existing.shares - trade.shares;
        const newCost = trade.action === 'buy'
          ? existing.totalCost + trade.amount
          : existing.totalCost - trade.amount;
        existing.shares = Math.max(0, newShares);
        existing.totalCost = Math.max(0, newCost);
        existing.avgPrice = existing.shares > 0 ? existing.totalCost / existing.shares : 0;
      } else if (trade.action === 'buy') {
        positionMap.set(key, {
          tokenId: trade.tokenId,
          market: trade.market,
          side: trade.side,
          shares: trade.shares,
          avgPrice: trade.price,
          totalCost: trade.amount,
        });
      }
    }

    // Filter out zero positions
    const positions = Array.from(positionMap.values()).filter(p => p.shares > 0);

    // Get USDC balance
    const usdcBalance = await getUsdcBalance(agent.wallet.address);

    // Get CLOB allowance if credentials exist
    let clobAllowance: any = null;
    if (creds) {
      try {
        const client = createAgentClient(agent.wallet.privateKey, creds);
        const allowanceData = await client.getBalanceAllowance({
          asset_type: 'COLLATERAL' as any,
        });
        clobAllowance = {
          balance: allowanceData.balance,
          allowance: allowanceData.allowance,
        };
      } catch (err) {
        console.error('[Agents Positions] CLOB allowance error:', err);
      }
    }

    return NextResponse.json({
      success: true,
      agentId: agent.id,
      address: agent.wallet.address,
      usdc: Math.round(usdcBalance * 100) / 100,
      clobAllowance,
      positions,
      positionCount: positions.length,
    });
  } catch (error) {
    console.error('[Agents Positions] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch positions' },
      { status: 500 }
    );
  }
}
