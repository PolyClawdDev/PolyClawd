const fs = require('fs');
const path = require('path');
const lines = fs.readFileSync(path.join(__dirname, '..', '.trades-log.txt'), 'utf8').trim().split('\n').filter(Boolean);
const trades = [];

for (const line of lines) {
  const parts = line.split(/\s*[\u2502|]\s*/);
  if (parts.length < 4) continue;
  const left = parts[0];
  const timeMatch = left.match(/\[(\d{2}:\d{2}:\d{2})\]/);
  const time = timeMatch ? timeMatch[1] : '';
  const win = left.includes('WIN');
  const sideMatch = left.match(/\s(UP|DOWN)\s*$/);
  const side = sideMatch ? sideMatch[1] : '';

  let entry = '', exit = '', shares = '', pnl = 0, pct = '', reason = '';

  if (parts.length >= 5 && parts[1].match(/^\d+\s*sh/)) {
    shares = parts[1].match(/\d+/)[0];
    const entryExit = parts[2].match(/entry=\$([0-9.]+)\s+exit=\$([0-9.]+)/);
    if (entryExit) { entry = entryExit[1]; exit = entryExit[2]; }
    const pnlM = parts[3].match(/PnL:\s*([+-]?\$?[0-9.-]+)\s*\(([0-9.+-]+)%\)/);
    if (pnlM) { pnl = parseFloat(pnlM[1].replace(/\$/g, '')); pct = pnlM[2]; }
    reason = parts[4] || parts.slice(4).join(' | ');
  } else {
    const prices = parts[1];
    const pnlPart = parts[2];
    reason = parts[3] || '';
    const dollarMatch = prices.match(/\$([0-9.]+)\s*.+?\s*\$([0-9.]+)/);
    if (dollarMatch) { entry = dollarMatch[1]; exit = dollarMatch[2]; }
    const pnlMatch = pnlPart.match(/PnL:\s*([+-]?\$?[0-9.-]+)\s*\(([0-9.+-]+)%\)/);
    if (pnlMatch) { pnl = parseFloat(pnlMatch[1].replace(/\$/g, '')); pct = pnlMatch[2]; }
  }
  if (!entry) continue;
  trades.push({ time, win, side, entry, exit, pnl, pct, reason, shares });
}

trades.reverse();
const wins = trades.filter(t => t.win).length;
const totalPnl = trades.reduce((s, t) => s + t.pnl, 0);
const winRate = trades.length ? (wins / trades.length * 100).toFixed(1) : '0';
function esc(s) { return String(s).replace(/\|/g, '\\|').replace(/\n/g, ' '); }
let md = `# Directional Bot – Trade Export

**Exported:** ${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC  
**Total trades:** ${trades.length}  
**Win rate:** ${winRate}%  
**Total P&L:** $${totalPnl.toFixed(2)}

| # | Time | Side | Shares | Entry | Exit | P&L | % | Reason | Result |
|---|------|------|--------|-------|------|-----|---|--------|--------|
`;
trades.forEach((t, i) => {
  const idx = trades.length - i;
  const shares = t.shares !== '' ? t.shares : '—';
  md += `| ${idx} | ${t.time} | ${t.side} | ${shares} | $${t.entry} | $${t.exit} | $${t.pnl.toFixed(2)} | ${t.pct}% | ${esc(t.reason)} | ${t.win ? 'WIN' : 'LOSS'} |\n`;
});
md += '\n---\n*Extracted from server PM2 log. Time = session HH:MM:SS.*\n';
fs.writeFileSync(path.join(__dirname, '..', 'trades-export.md'), md, 'utf8');
console.log('Wrote', trades.length, 'trades to trades-export.md');
