import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/openclaw/docs – describe POLYCLAWD API for agents and humans.
 */
export async function GET() {
  const base = process.env.NEXT_PUBLIC_API_URL || "https://polyclawd.dev";
  return NextResponse.json({
    name: "POLYCLAWD API",
    baseUrl: `${base}/api`,
    endpoints: [
      {
        method: "GET",
        path: "/api/openclaw",
        description: "Single payload for agents: summary (totalPnl, winRate, totalTrades, currentPosition, lastTrade), full status, recentTrades.",
      },
      {
        method: "GET",
        path: "/api/openclaw/docs",
        description: "This doc.",
      },
      {
        method: "GET",
        path: "/api/status",
        description: "Full bot status (portfolio, directional, orderbooks, current market).",
      },
      {
        method: "GET",
        path: "/api/trades",
        description: "All trades from bot/DB (query: ?market=BTC&limit=500).",
      },
      {
        method: "GET",
        path: "/api/trades-24h",
        description: "Trades with 24h-style stats: count, wins, losses, totalPnl, winRate.",
      },
      {
        method: "POST",
        path: "/api/command",
        description: "Send a command to the bot. Body: {\"command\":\"exit\"} to force-close current position (including hedge). Use when hedgeStatus.recommendForceClose is true.",
      },
    ],
    forAgents:
      "Use GET /api/openclaw for summary + status + hedgeStatus + recent trades (POLYCLAWD API). When hedgeStatus.recommendForceClose is true, consider POST /api/command with {\"command\":\"exit\"} to force-close the hedge before window end.",
  });
}
