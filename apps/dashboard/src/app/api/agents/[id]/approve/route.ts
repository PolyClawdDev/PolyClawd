import { NextRequest, NextResponse } from 'next/server';
import { findAgent, getAgentCreds } from '@/lib/agents-data';
import { createAgentClient } from '@/lib/polymarket-clob';

export const dynamic = 'force-dynamic';

/**
 * POST /api/agents/:id/approve
 *
 * Set up CLOB allowance for an agent so it can trade.
 * This updates the on-chain approval for the Polymarket exchange contracts.
 * Required once before the first trade.
 */
export async function POST(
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
        { success: false, error: 'Agent does not have Polymarket API credentials' },
        { status: 400 }
      );
    }

    const client = createAgentClient(agent.wallet.privateKey, creds);

    // Update balance allowance for COLLATERAL (USDC)
    try {
      await client.updateBalanceAllowance({
        asset_type: 'COLLATERAL' as any,
      });
    } catch (err: any) {
      console.error('[Agents Approve] updateBalanceAllowance error:', err);
      return NextResponse.json({
        success: false,
        error: `Approval failed: ${err?.message || String(err)}`,
        hint: 'Agent needs POL (gas) in wallet for approval transaction',
      });
    }

    // Check the new allowance
    let allowance: any = null;
    try {
      allowance = await client.getBalanceAllowance({
        asset_type: 'COLLATERAL' as any,
      });
    } catch { /* ignore */ }

    return NextResponse.json({
      success: true,
      agentId: agent.id,
      message: 'CLOB trading allowance set successfully',
      allowance: allowance ? {
        balance: allowance.balance,
        allowance: allowance.allowance,
      } : null,
    });
  } catch (error) {
    console.error('[Agents Approve] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to set approval' },
      { status: 500 }
    );
  }
}
