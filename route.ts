import { NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

interface TraderTrade {
  side: string;
  size: number;
  price: number;
  cost: number;
}

// ═══════════════════════════════════════════════════════════════════════════════
// POST: Run AI Analysis
// ═══════════════════════════════════════════════════════════════════════════════

export async function POST() {
  try {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'ANTHROPIC_API_KEY not configured' }, { status: 500 });
    }
    
    const anthropic = new Anthropic({ apiKey });
    
    // Fetch Polymarket data
    const polyRes = await fetch('https://gamma-api.polymarket.com/markets?closed=false&limit=10');
    const markets = await polyRes.json();
    
    const btcMarket = markets.find((m: { question: string }) => 
      m.question?.includes('Bitcoin') && m.question?.includes('Up or Down')
    );
    
    if (!btcMarket) {
      return NextResponse.json({ error: 'No BTC market found' }, { status: 500 });
    }
    
    const prices = JSON.parse(btcMarket.outcomePrices || '[]');
    const outcomes = JSON.parse(btcMarket.outcomes || '[]');
    const upIdx = outcomes.findIndex((o: string) => o === 'Up');
    const downIdx = outcomes.findIndex((o: string) => o === 'Down');
    const upPrice = parseFloat(prices[upIdx] || '0.5');
    const downPrice = parseFloat(prices[downIdx] || '0.5');
    
    const endTime = new Date(btcMarket.endDateIso).getTime();
    const timeLeft = Math.max(0, Math.floor((endTime - Date.now()) / 1000));
    
    // Fetch BTC price
    const btcRes = await fetch('https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT');
    const btcData = await btcRes.json();
    const btcPrice = parseFloat(btcData.lastPrice || '0');
    const btcChange24h = parseFloat(btcData.priceChangePercent || '0');
    
    // Fetch Fear & Greed
    const fgRes = await fetch('https://api.alternative.me/fng/?limit=1');
    const fgData = await fgRes.json();
    const fearGreed = parseInt(fgData.data?.[0]?.value || '50');
    
    // Fetch Funding Rate
    const fundRes = await fetch('https://fapi.binance.com/fapi/v1/fundingRate?symbol=BTCUSDT&limit=1');
    const fundData = await fundRes.json();
    const fundingRate = parseFloat(fundData[0]?.fundingRate || '0') * 100;
    
    // Fetch profitable trader activity
    const traderRes = await fetch(
      'https://data-api.polymarket.com/activity?user=0x63ce342161250d705dc0b16df89036c8e5f9ba9a&limit=20'
    );
    const traderData = await traderRes.json();
    const traderActivity: TraderTrade[] = traderData
      .filter((t: Record<string, unknown>) => (t.title as string)?.includes('Bitcoin'))
      .slice(0, 10)
      .map((t: Record<string, unknown>) => ({
        side: t.outcome as string || '',
        size: parseFloat(t.size as string || '0'),
        price: parseFloat(t.price as string || '0'),
        cost: parseFloat(t.usdcSize as string || '0'),
      }));
    
    // Build the prompt
    const prompt = `You are an expert crypto market analyst specializing in Polymarket's BTC Up/Down binary options.

CURRENT MARKET STATE:
- BTC Price: $${btcPrice.toLocaleString()} (${btcChange24h >= 0 ? '+' : ''}${btcChange24h.toFixed(2)}% 24h)
- Polymarket UP: $${upPrice.toFixed(2)}
- Polymarket DOWN: $${downPrice.toFixed(2)}
- Sum: $${(upPrice + downPrice).toFixed(4)}
- Time Left: ${Math.floor(timeLeft / 60)}:${(timeLeft % 60).toString().padStart(2, '0')}
- Market: ${btcMarket.slug || btcMarket.conditionId}

SENTIMENT INDICATORS:
- Fear & Greed Index: ${fearGreed}/100
- Funding Rate: ${fundingRate >= 0 ? '+' : ''}${fundingRate.toFixed(4)}%

PROFITABLE TRADER (0x63ce...9a) RECENT BTC ACTIVITY:
${traderActivity.length > 0 
  ? traderActivity.map(t => `- ${t.side}: ${t.size.toFixed(0)} shares @ $${t.price.toFixed(2)} = $${t.cost.toFixed(2)}`).join('\n')
  : '- No recent BTC activity'
}

YOUR TASK:
Analyze this data and provide:
1. EDGE DETECTION: Are there any arbitrage opportunities or mispricings right now?
2. PATTERN ANALYSIS: Based on available data, what patterns do you see?
3. TRADER INSIGHT: What is the profitable trader doing and why?
4. RECOMMENDATION: What action should we take right now?

Respond in JSON format:
{
  "edges": [
    {"type": "string", "description": "string", "confidence": number, "action": "string"}
  ],
  "patterns": [
    {"name": "string", "description": "string", "significance": "high|medium|low"}
  ],
  "traderInsight": "string",
  "recommendation": {
    "action": "BUY_UP|BUY_DOWN|BUY_BOTH|WAIT|NO_TRADE",
    "reason": "string",
    "confidence": number
  },
  "summary": "string (1-2 sentences max)"
}`;

    // Call Claude
    const response = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }],
    });
    
    // Parse response
    const content = response.content[0];
    if (content.type !== 'text') {
      return NextResponse.json({ error: 'Unexpected response format' }, { status: 500 });
    }
    
    let analysis;
    try {
      let jsonText = content.text;
      const jsonMatch = jsonText.match(/```(?:json)?\s*([\s\S]*?)```/);
      if (jsonMatch) {
        jsonText = jsonMatch[1];
      }
      analysis = JSON.parse(jsonText.trim());
    } catch {
      analysis = {
        edges: [],
        patterns: [],
        traderInsight: content.text,
        recommendation: { action: 'WAIT', reason: 'Analysis in progress', confidence: 50 },
        summary: content.text.slice(0, 200),
      };
    }
    
    return NextResponse.json({
      success: true,
      analysis,
      context: {
        btcPrice,
        upPrice,
        downPrice,
        sum: upPrice + downPrice,
        timeLeft,
      },
      timestamp: new Date().toISOString(),
    });
    
  } catch (error) {
    console.error('AI Analysis error:', error);
    return NextResponse.json({ 
      error: error instanceof Error ? error.message : 'Analysis failed' 
    }, { status: 500 });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// GET: Status check
// ═══════════════════════════════════════════════════════════════════════════════

export async function GET() {
  const hasKey = !!process.env.ANTHROPIC_API_KEY;
  return NextResponse.json({
    status: hasKey ? 'ready' : 'no_api_key',
    message: hasKey ? 'AI Analysis ready' : 'ANTHROPIC_API_KEY not configured',
  });
}
