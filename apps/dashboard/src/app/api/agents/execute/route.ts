import { NextRequest, NextResponse } from 'next/server';
import {
  TradeRecord,
  readAgents,
  writeAgents,
  getAgentCreds,
} from '@/lib/agents-data';
import { placeOrder, PlaceOrderResult } from '@/lib/polymarket-clob';

export const dynamic = 'force-dynamic';

/* ── POST: Execute order on behalf of an agent via Polymarket CLOB ── */

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      agentId,
      tokenId,
      side,      // "yes" or "no"
      amount,    // USDC for buys, shares for sells
      price,     // limit price (optional for market orders)
      orderType, // "GTC" | "FOK" | "GTD" | "FAK" (default: "FOK")
      action,    // "buy" or "sell" (default: "buy")
      market,
      marketSlug,
    } = body;

    // Validate required fields
    if (!agentId || !tokenId || !side || !amount) {
      return NextResponse.json(
        { success: false, error: 'Missing required fields: agentId, tokenId, side, amount' },
        { status: 400 }
      );
    }

    if (!['yes', 'no'].includes(side)) {
      return NextResponse.json(
        { success: false, error: 'side must be "yes" or "no"' },
        { status: 400 }
      );
    }

    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      return NextResponse.json(
        { success: false, error: 'amount must be a positive number' },
        { status: 400 }
      );
    }

    const parsedPrice = price ? parseFloat(price) : undefined;
    if (parsedPrice !== undefined && (isNaN(parsedPrice) || parsedPrice <= 0 || parsedPrice >= 1)) {
      return NextResponse.json(
        { success: false, error: 'price must be between 0 and 1 (exclusive)' },
        { status: 400 }
      );
    }

    // Look up agent
    const agents = readAgents();
    const agentIndex = agents.findIndex((a) => a.id === agentId);
    if (agentIndex === -1) {
      return NextResponse.json(
        { success: false, error: 'Agent not found' },
        { status: 404 }
      );
    }

    const agent = agents[agentIndex];

    // Check for CLOB API credentials
    const creds = getAgentCreds(agent);
    if (!creds) {
      return NextResponse.json(
        {
          success: false,
          error: 'Agent does not have Polymarket API credentials. Re-create the agent or wait for credential derivation.',
        },
        { status: 400 }
      );
    }

    // Update agent status to trading
    agent.status = 'trading';
    writeAgents(agents);

    // Determine buy/sell action
    const tradeAction: 'buy' | 'sell' = action === 'sell' ? 'sell' : 'buy';

    // Place real order on Polymarket CLOB
    let orderResult: PlaceOrderResult;
    try {
      orderResult = await placeOrder(agent.wallet.privateKey, creds, {
        tokenId,
        side: tradeAction,
        amount: parsedAmount,
        price: parsedPrice,
        orderType: (orderType as 'GTC' | 'FOK' | 'GTD' | 'FAK') || 'FOK',
      });
    } catch (execError: any) {
      console.error('[Agents Execute] CLOB execution error:', execError);
      orderResult = {
        success: false,
        errorMsg: execError?.message || 'CLOB execution failed',
      };
    }

    // Record the trade
    const shares = parsedPrice
      ? parsedAmount / parsedPrice
      : parsedAmount;

    const tradeStatus: TradeRecord['status'] = orderResult.success
      ? 'filled'
      : orderResult.errorMsg?.includes('partial')
        ? 'partial'
        : 'failed';

    const trade: TradeRecord = {
      id: `trade-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      market: market || 'Unknown Market',
      marketSlug: marketSlug || '',
      tokenId,
      side: side as 'yes' | 'no',
      action: tradeAction,
      amount: parsedAmount,
      price: parsedPrice || 0,
      shares: Math.round(shares * 100) / 100,
      status: tradeStatus,
      orderID: orderResult.orderID,
    };

    // Update agent stats
    agent.trades.unshift(trade);
    if (agent.trades.length > 100) agent.trades = agent.trades.slice(0, 100);
    agent.stats.trades += 1;

    if (orderResult.success) {
      if (tradeAction === 'buy') {
        agent.stats.balance -= parsedAmount;
      } else {
        agent.stats.balance += parsedAmount;
      }
    }

    agent.status = 'idle';
    writeAgents(agents);

    return NextResponse.json({
      success: orderResult.success,
      trade,
      orderResult: {
        success: orderResult.success,
        orderID: orderResult.orderID,
        status: orderResult.status,
        transactionsHashes: orderResult.transactionsHashes,
        takingAmount: orderResult.takingAmount,
        makingAmount: orderResult.makingAmount,
        errorMsg: orderResult.errorMsg,
      },
      agent: {
        id: agent.id,
        stats: agent.stats,
        status: agent.status,
      },
    });
  } catch (error) {
    console.error('[Agents Execute] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to execute order' },
      { status: 500 }
    );
  }
}
