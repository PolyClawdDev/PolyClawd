import { NextResponse } from 'next/server';
import { exec } from 'child_process';

export const dynamic = "force-dynamic";
import { promisify } from 'util';
import path from 'path';

const execAsync = promisify(exec);
const BOT_API = process.env.BOT_API_URL || 'http://localhost:3001';

// Map DB trade format to dashboard format (entryPrice, exitPrice, shares, pnl, reason, isWin)
function mapDbTradeToDashboard(t: any) {
  const pnl = t.pnl ?? 0;
  const shares = t.shares ?? 1;
  const entryPrice = t.price ?? 0;
  const exitPrice = shares > 0 && typeof pnl === 'number' ? entryPrice + pnl / shares : entryPrice;
  return {
    ...t,
    entryPrice,
    exitPrice,
    shares,
    pnl,
    reason: t.reason ?? '',
    isWin: pnl > 0,
  };
}

export async function GET() {
  try {
    // 1) Prefer full history from DB (all 283+ trades) via /api/trades
    try {
      const tradesRes = await fetch(`${BOT_API}/api/trades?limit=1000`, {
        headers: { 'Content-Type': 'application/json' },
      });
      if (tradesRes.ok) {
        const tradesData = await tradesRes.json();
        const dbTrades = tradesData?.data ?? [];
        if (Array.isArray(dbTrades) && dbTrades.length > 0) {
          const trades = dbTrades.map(mapDbTradeToDashboard);
          const wins = trades.filter((t: any) => t.isWin);
          const totalPnl = trades.reduce((sum: number, t: any) => sum + (t.pnl || 0), 0);
          const winRate = trades.length > 0 ? (wins.length / trades.length) * 100 : 0;
          return NextResponse.json({
            success: true,
            trades,
            count: trades.length,
            wins: wins.length,
            losses: trades.length - wins.length,
            totalPnl: Math.round(totalPnl * 100) / 100,
            winRate: Math.round(winRate * 10) / 10,
            source: 'database',
          });
        }
      }
    } catch (e) {
      console.log('Trades API not available, trying status...');
    }

    // 2) Fall back to bot memory (current session, up to 500)
    try {
      const response = await fetch(`${BOT_API}/status`, {
        headers: { 'Content-Type': 'application/json' },
      });

      if (response.ok) {
        const data = await response.json();
        const recentTrades = data?.data?.directional?.recentTrades || data?.directional?.recentTrades || [];
        
        if (recentTrades.length > 0) {
          const wins = recentTrades.filter((t: any) => t.isWin);
          const totalPnl = recentTrades.reduce((sum: number, t: any) => sum + (t.pnl || 0), 0);
          const winRate = recentTrades.length > 0 ? (wins.length / recentTrades.length) * 100 : 0;
          
          return NextResponse.json({
            success: true,
            trades: recentTrades,
            count: recentTrades.length,
            wins: wins.length,
            losses: recentTrades.length - wins.length,
            totalPnl: Math.round(totalPnl * 100) / 100,
            winRate: Math.round(winRate * 10) / 10,
            source: 'bot-memory',
          });
        }
      }
    } catch (e) {
      console.log('Bot API not available, trying log file...');
    }

    // Fall back to parsing log file with Python script
    try {
      const scriptPath = path.join(process.cwd(), '..', '..', 'scripts', 'parse_trades_24h.py');
      const { stdout } = await execAsync(`python3 ${scriptPath}`);
      const result = JSON.parse(stdout);
      result.source = 'log-file';
      return NextResponse.json(result);
    } catch (scriptError) {
      console.log('Script parsing failed:', scriptError);
    }

    // Return empty if nothing works
    return NextResponse.json({
      success: true,
      trades: [],
      count: 0,
      wins: 0,
      losses: 0,
      totalPnl: 0,
      winRate: 0,
      source: 'none',
      message: 'No trade data available',
    });
    
  } catch (error) {
    console.error('Error fetching trades:', error);
    return NextResponse.json({
      success: false,
      trades: [],
      error: String(error),
    });
  }
}
