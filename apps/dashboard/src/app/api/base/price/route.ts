import { NextRequest, NextResponse } from 'next/server';
import { isCdpConfigured, getCdpSetupError, getSwapPrice } from '@/lib/coinbase-cdp';

export const dynamic = 'force-dynamic';

/**
 * GET /api/base/price?from=eth&to=usdc&amount=1 – Get swap price quote on Base.
 */
export async function GET(req: NextRequest) {
  if (!isCdpConfigured()) {
    return NextResponse.json(getCdpSetupError(), { status: 503 });
  }

  const from = req.nextUrl.searchParams.get('from');
  const to = req.nextUrl.searchParams.get('to');
  const amount = req.nextUrl.searchParams.get('amount');

  if (!from || !to || !amount) {
    return NextResponse.json({
      success: false,
      error: 'Missing required params: from, to, amount. Example: ?from=eth&to=usdc&amount=1',
    }, { status: 400 });
  }

  const result = await getSwapPrice(from, to, amount);
  return NextResponse.json({ success: true, from, to, amount, ...result });
}
