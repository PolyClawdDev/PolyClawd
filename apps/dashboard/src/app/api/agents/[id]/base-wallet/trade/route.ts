import { NextRequest, NextResponse } from 'next/server';
import { findAgent } from '@/lib/agents-data';
import { isCdpConfigured, getCdpSetupError, tradeTokens } from '@/lib/coinbase-cdp';

export const dynamic = 'force-dynamic';

/**
 * POST /api/agents/:id/base-wallet/trade – Swap tokens on Base.
 * Body: { "from": "eth", "to": "usdc", "amount": "0.01" }
 */
export async function POST(
  req: NextRequest,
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
      error: 'Agent has no Base wallet. Create one first with POST /api/agents/:id/base-wallet',
    }, { status: 400 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const { from, to, amount } = body;
  if (!from || typeof from !== 'string') {
    return NextResponse.json({ success: false, error: 'Missing "from" token (e.g. "eth", "usdc")' }, { status: 400 });
  }
  if (!to || typeof to !== 'string') {
    return NextResponse.json({ success: false, error: 'Missing "to" token (e.g. "usdc", "eth")' }, { status: 400 });
  }
  if (!amount) {
    return NextResponse.json({ success: false, error: 'Missing "amount"' }, { status: 400 });
  }

  const result = await tradeTokens(agent.baseWallet.name, from, to, String(amount));
  return NextResponse.json({
    agentId: agent.id,
    ...result,
  });
}
