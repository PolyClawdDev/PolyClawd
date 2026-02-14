import { NextRequest, NextResponse } from 'next/server';
import { findAgent } from '@/lib/agents-data';
import { isCdpConfigured, getCdpSetupError, sendUsdc } from '@/lib/coinbase-cdp';

export const dynamic = 'force-dynamic';

/**
 * POST /api/agents/:id/base-wallet/send – Send USDC from agent's Base wallet.
 * Body: { "to": "0x...", "amount": 1.5 }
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

  const { to, amount } = body;
  if (!to || typeof to !== 'string') {
    return NextResponse.json({ success: false, error: 'Missing "to" address' }, { status: 400 });
  }
  if (!amount || typeof amount !== 'number' || amount <= 0) {
    return NextResponse.json({ success: false, error: 'Missing or invalid "amount" (positive number)' }, { status: 400 });
  }

  const result = await sendUsdc(agent.baseWallet.name, to, amount);
  return NextResponse.json({
    agentId: agent.id,
    ...result,
  });
}
