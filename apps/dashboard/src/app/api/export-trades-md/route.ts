import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const BOT_API = process.env.BOT_API_URL || 'http://localhost:3001';

function escapeMd(s: unknown): string {
  if (s == null) return '';
  return String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function epochToIso(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

function epochTo5m(epochSec: number): string {
  const start = Math.floor(epochSec / 300) * 300;
  const s = new Date(start * 1000);
  const e = new Date((start + 300) * 1000);
  const fmt = (d: Date) => d.toISOString().slice(11, 16);
  return `${s.toISOString().slice(0, 10)} ${fmt(s)} – ${fmt(e)} UTC`;
}

export async function GET() {
  let trades: any[] = [];
  try {
    const res = await fetch(`${BOT_API}/status`, {
      headers: { 'Content-Type': 'application/json' },
    });
    if (res.ok) {
      const data = await res.json();
      trades = data?.data?.directional?.recentTrades || data?.directional?.recentTrades || [];
    }
  } catch (e) {
    return NextResponse.json({ error: 'Could not reach bot.' }, { status: 502 });
  }

  const now = new Date();
  const exportDate = now.toISOString().slice(0, 19).replace('T', ' ');
  const wins = trades.filter((t: any) => t.isWin);
  const totalPnl = trades.reduce((sum: number, t: any) => sum + (t.pnl || 0), 0);
  const winRate = trades.length ? ((wins.length / trades.length) * 100).toFixed(1) : '0';

  let md = `# Directional Bot – Trade Export

**Exported:** ${exportDate} UTC  
**Total trades:** ${trades.length}  
**Win rate:** ${winRate}%  
**Total P&L:** $${totalPnl.toFixed(2)}

| # | Date & Time (UTC) | Time Frame (5m window) | Side | Shares | Entry | Exit | P&L | % | Reason | Result |
|---|-------------------|------------------------|------|--------|-------|------|-----|---|--------|--------|
`;

  trades.forEach((t: any, i: number) => {
    const idx = trades.length - i;
    const epoch = t.exitTimeEpoch != null ? t.exitTimeEpoch : null;
    const dateTime = epoch ? epochToIso(epoch) : (t.timestamp ? `Session ${t.timestamp}` : '');
    const timeFrame = epoch ? epochTo5m(epoch) : (t.timestamp ? `Session ${t.timestamp}` : '');
    const pct = t.entryPrice > 0 && t.shares > 0 && t.pnl != null
      ? ((t.pnl / (t.entryPrice * t.shares)) * 100).toFixed(1) + '%'
      : '';
    md += `| ${idx} | ${dateTime} | ${timeFrame} | ${escapeMd(t.side)} | ${t.shares ?? ''} | $${t.entryPrice != null ? Number(t.entryPrice).toFixed(2) : ''} | $${t.exitPrice != null ? Number(t.exitPrice).toFixed(2) : ''} | $${t.pnl != null ? Number(t.pnl).toFixed(2) : ''} | ${pct} | ${escapeMd(t.reason || '')} | ${t.isWin ? 'WIN' : 'LOSS'} |\n`;
  });

  md += `\n---\n*Time Frame = 5-minute market window (UTC).*\n`;

  const filename = `trades-export-${now.toISOString().slice(0, 10)}.md`;
  return new NextResponse(md, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}
