import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const BOT_PORT = process.env.BOT_PORT || "3001";
const BOT_BASE = `http://localhost:${BOT_PORT}`;

/**
 * POLYCLAWD API – single endpoint for AI agents to read bot state.
 * GET /api/openclaw returns status, trades, and a short summary.
 * No auth required; use from POLYCLAWD skills (fetch this URL).
 */
export async function GET() {
  try {
    const [statusRes, tradesRes] = await Promise.all([
      fetch(`${BOT_BASE}/api/status`, { headers: { Accept: "application/json" }, cache: "no-store" }),
      fetch(`${BOT_BASE}/api/trades?limit=200`, { headers: { Accept: "application/json" }, cache: "no-store" }),
    ]);

    const status = statusRes.ok ? await statusRes.json() : null;
    const tradesData = tradesRes.ok ? await tradesRes.json() : { data: [] };
    const trades = Array.isArray(tradesData?.data) ? tradesData.data : [];

    const dir = status?.directional ?? status?.data?.directional ?? {};
    const totalTrades = dir.totalTrades ?? trades.length;
    const winRate = dir.winRate ?? 0;
    const totalPnl = dir.totalPnl ?? trades.reduce((s: number, t: any) => s + (t.pnl || 0), 0);
    const recentTrades = dir.recentTrades ?? trades.slice(0, 20);
    const position = dir.position ?? null;

    const isHedged = position && (position.isHedged || position.side === "HEDGED");
    const combinedPnl = position?.unrealizedPnl ?? 0;
    const totalCost = position?.totalCost ?? 0;
    const timeLeft = position?.secondsToWindowEnd ?? status?.timeLeft ?? status?.data?.timeLeft ?? null;
    const hedgeStatus = isHedged
      ? {
          combinedPnl: Math.round(combinedPnl * 100) / 100,
          totalCost: Math.round(totalCost * 100) / 100,
          valueIfClose: position?.valueIfClose ?? (totalCost + combinedPnl),
          inProfit: position?.inProfit ?? combinedPnl >= 0,
          secondsToWindowEnd: timeLeft,
          recommendForceClose:
            position?.recommendForceClose ?? (combinedPnl < 0 && timeLeft != null && timeLeft <= 90),
          message:
            combinedPnl >= 0
              ? "Hedge in profit – bot will close both legs soon."
              : timeLeft != null && timeLeft <= 90
                ? "Hedge in loss with ≤90s to window end – recommend force-close (POST /api/command {\"command\":\"exit\"})."
                : "Hedge in loss – will auto force-close at 60s to window end if still in loss.",
        }
      : null;

    const summary = {
      totalPnl: Math.round(totalPnl * 100) / 100,
      winRate: Math.round(winRate * 10) / 10,
      totalTrades,
      currentPosition: position
        ? {
            side: position.side,
            isHedged: !!isHedged,
            shares: position.shares,
            entryPrice: position.entryPrice,
          }
        : null,
      botConnected: !!status,
      lastTrade:
        recentTrades.length > 0
          ? {
              side: recentTrades[0].side,
              pnl: recentTrades[0].pnl,
              reason: recentTrades[0].reason,
            }
          : null,
    };

    return NextResponse.json({
      ok: true,
      summary,
      hedgeStatus,
      status,
      recentTrades: recentTrades.slice(0, 50),
      tradesCount: trades.length,
    });
  } catch (e) {
    return NextResponse.json(
      {
        ok: false,
        summary: null,
        error: String(e),
        message: "Bot unreachable; check BOT_PORT and that the directional bot is running.",
      },
      { status: 502 }
    );
  }
}
