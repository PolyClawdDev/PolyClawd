#!/usr/bin/env python3
"""
Parse trade results from the bot's log file for the last 24 hours.
Outputs JSON array of trades.
"""

import re
import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

# Log file path
LOG_FILE = Path(__file__).parent.parent / "cpp-bot" / "logs" / "out.log"

# On EC2, the log file is at ~/poly-trader/cpp-bot/logs/out.log
EC2_LOG_FILE = Path.home() / "poly-trader" / "cpp-bot" / "logs" / "out.log"

def parse_log_file():
    """Parse the log file and extract trade results from the last 24 hours."""
    
    # Try EC2 path first, then local
    log_path = EC2_LOG_FILE if EC2_LOG_FILE.exists() else LOG_FILE
    
    if not log_path.exists():
        return {"success": False, "error": f"Log file not found: {log_path}", "trades": []}
    
    trades = []
    cutoff = datetime.now() - timedelta(hours=24)
    
    # Pattern to match date/time at start of PM2 log lines
    # Format: 0|poly-tra | 2026-01-09 10:01:33: [10:01:33] 🔥 [RESULT] ...
    date_pattern = re.compile(r'(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})')
    
    # Pattern to match trade results
    # [RESULT] 🏆 ══ WIN ══ UP │ $0.58 → $0.62 │ PnL: +$18.69 (+9.5%) │ FULL_PROFIT_TAKE (+6%)
    result_pattern = re.compile(
        r'\[RESULT\]\s*(?:🏆.*WIN.*|📉.*LOSS.*)\s*(UP|DOWN)\s*│\s*\$([0-9.-]+)\s*→\s*\$([0-9.-]+)\s*│\s*PnL:\s*\+?\$?([0-9.-]+)\s*\(([0-9.+-]+)%\)\s*│\s*(.+)'
    )
    
    # Also try to get shares from nearby ENTRY lines
    entry_pattern = re.compile(r'\[ENTRY\].*NEW TRADE\s*(UP|DOWN)\s*│\s*(\d+)\s*@')
    
    current_entry_shares = {}  # side -> shares
    
    try:
        with open(log_path, 'r', encoding='utf-8', errors='ignore') as f:
            for line in f:
                # Extract timestamp
                date_match = date_pattern.search(line)
                if date_match:
                    try:
                        line_time = datetime.strptime(date_match.group(1), '%Y-%m-%d %H:%M:%S')
                        if line_time < cutoff:
                            continue  # Skip old entries
                    except:
                        pass
                
                # Check for entry (to get shares)
                entry_match = entry_pattern.search(line)
                if entry_match:
                    side = entry_match.group(1)
                    shares = int(entry_match.group(2))
                    current_entry_shares[side] = shares
                
                # Check for result
                result_match = result_pattern.search(line)
                if result_match:
                    side = result_match.group(1)
                    entry_price = float(result_match.group(2))
                    exit_price = float(result_match.group(3))
                    pnl = float(result_match.group(4))
                    pct_change = float(result_match.group(5))
                    reason = result_match.group(6).strip()
                    
                    # Skip garbage trades (negative entry prices, etc.)
                    if entry_price <= 0 or exit_price < 0:
                        continue
                    
                    is_win = "WIN" in line or pnl > 0
                    shares = current_entry_shares.get(side, 0)
                    
                    # Estimate shares from PnL if not found
                    if shares == 0 and entry_price > 0 and exit_price > 0:
                        price_diff = abs(exit_price - entry_price)
                        if price_diff > 0:
                            shares = int(abs(pnl) / price_diff)
                    
                    trade = {
                        "isWin": is_win,
                        "side": side,
                        "entryPrice": entry_price,
                        "exitPrice": exit_price,
                        "pnl": pnl,
                        "pctChange": pct_change,
                        "reason": reason,
                        "shares": shares,
                    }
                    
                    # Add timestamp if available
                    if date_match:
                        trade["timestamp"] = date_match.group(1)
                    
                    trades.append(trade)
        
        # Reverse to show newest first
        trades.reverse()
        
        # Calculate summary stats
        wins = [t for t in trades if t["isWin"]]
        losses = [t for t in trades if not t["isWin"]]
        total_pnl = sum(t["pnl"] for t in trades)
        win_rate = (len(wins) / len(trades) * 100) if trades else 0
        
        return {
            "success": True,
            "trades": trades,
            "count": len(trades),
            "wins": len(wins),
            "losses": len(losses),
            "totalPnl": round(total_pnl, 2),
            "winRate": round(win_rate, 1),
        }
        
    except Exception as e:
        return {"success": False, "error": str(e), "trades": []}


if __name__ == "__main__":
    result = parse_log_file()
    print(json.dumps(result, indent=2))
