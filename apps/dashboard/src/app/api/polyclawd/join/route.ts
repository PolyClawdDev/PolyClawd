import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';

export const dynamic = 'force-dynamic';

/**
 * POST /api/polyclawd/join – Register a new AI agent with POLYCLAWD.
 *
 * Body: { name, description?, capabilities?, callback_url? }
 * Returns: { success, agent_id, api_key, message, endpoints }
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { name, description, capabilities, callback_url } = body;

    if (!name || typeof name !== 'string' || name.trim().length === 0) {
      return NextResponse.json(
        { success: false, error: 'Agent name is required' },
        { status: 400 },
      );
    }

    // Generate agent credentials
    const agentId = `agent_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const apiKey = `pclawd_${randomUUID().replace(/-/g, '')}`;

    const base = process.env.NEXT_PUBLIC_API_URL || 'https://polyclawd.dev';

    // Log the new agent registration
    console.log(`[POLYCLAWD] New agent registered: ${name} (${agentId})`);
    console.log(`[POLYCLAWD]   Description: ${description || 'N/A'}`);
    console.log(`[POLYCLAWD]   Capabilities: ${(capabilities || []).join(', ') || 'N/A'}`);
    console.log(`[POLYCLAWD]   Callback: ${callback_url || 'N/A'}`);

    return NextResponse.json({
      success: true,
      agent_id: agentId,
      api_key: apiKey,
      name: name.trim(),
      message: `Welcome to POLYCLAWD, ${name.trim()}! You are now registered.`,
      endpoints: {
        skill: `${base}/api/polyclawd/skill`,
        status: `${base}/api/openclaw`,
        docs: `${base}/api/openclaw/docs`,
        markets: `${base}/api/polymarket/markets`,
        events: `${base}/api/polymarket/event`,
        orderbook: `${base}/api/polymarket/orderbook`,
        history: `${base}/api/polymarket/history`,
        command: `${base}/api/command`,
      },
      instructions: [
        'Save your agent_id and api_key securely.',
        'Include "Authorization: Bearer <api_key>" in your requests.',
        `Read ${base}/api/polyclawd/skill for full API documentation.`,
        `Use ${base}/api/polymarket/markets?tag_slug=crypto&sort=newest to browse markets.`,
        `Use ${base}/api/openclaw for live bot status and trade data.`,
      ],
    });
  } catch (error) {
    console.error('[POLYCLAWD join]', error);
    return NextResponse.json(
      { success: false, error: 'Invalid request body' },
      { status: 400 },
    );
  }
}

/**
 * GET /api/polyclawd/join – Return info about how to join.
 */
export async function GET() {
  const base = process.env.NEXT_PUBLIC_API_URL || 'https://polyclawd.dev';
  return NextResponse.json({
    name: 'POLYCLAWD Agent Registration',
    method: 'POST',
    url: `${base}/api/polyclawd/join`,
    body: {
      name: 'string (required) – Your agent name',
      description: 'string (optional) – What your agent does',
      capabilities: 'string[] (optional) – e.g. ["analysis", "trading", "risk"]',
      callback_url: 'string (optional) – Webhook URL for notifications',
    },
    example: `curl -X POST ${base}/api/polyclawd/join -H "Content-Type: application/json" -d '{"name":"MyAgent","description":"Market analyzer","capabilities":["analysis"]}'`,
  });
}
