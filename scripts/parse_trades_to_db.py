#!/usr/bin/env python3
"""
Parse trade logs from the C++ bot and insert into PostgreSQL.
Run with: python scripts/parse_trades_to_db.py
"""

import re
import subprocess
from datetime import datetime
import psycopg2
import os
from dotenv import load_dotenv

# Load environment variables
load_dotenv()

# Get database URL from environment
DATABASE_URL = os.getenv('DATABASE_URL', 'postgresql://poly:poly@localhost:5432/poly_trader')

def parse_database_url(url):
    """Parse PostgreSQL connection string."""
    # postgresql://user:pass@host:port/dbname
    pattern = r'postgresql://(\w+):(\w+)@([\w.-]+):(\d+)/(\w+)'
    match = re.match(pattern, url)
    if match:
        return {
            'user': match.group(1),
            'password': match.group(2),
            'host': match.group(3),
            'port': int(match.group(4)),
            'dbname': match.group(5)
        }
    return None

def get_logs_from_ec2():
    """Fetch logs from EC2."""
    cmd = [
        'ssh', '-i', os.path.expanduser('~/Downloads/twolegbandit.pem'),
        'ec2-user@13.42.52.148',
        'cat ~/poly-trader/cpp-bot/logs/out.log | grep -E "(RESULT|NEW TRADE)" | tail -500'
    ]
    result = subprocess.run(cmd, capture_output=True, text=True)
    return result.stdout

def parse_trade_entry(line):
    """Parse a NEW TRADE line."""
    # Example: [01:00:45] 🔥 [ENTRY] 🎯 NEW TRADE DOWN │ 952 @ $0.41
    pattern = r'\[(\d{2}:\d{2}:\d{2})\].*NEW TRADE (\w+) │ (\d+) @ \$([0-9.-]+)'
    match = re.search(pattern, line)
    if match:
        return {
            'time': match.group(1),
            'side': match.group(2),
            'shares': int(match.group(3)),
            'price': float(match.group(4))
        }
    return None

def parse_trade_result(line):
    """Parse a RESULT line."""
    # Example: [01:01:26] 🔥 [RESULT] 🏆 ══ WIN ══ DOWN │ $0.41 → $0.48 │ PnL: +$57.50 (+29.5%) │ FULL_PROFIT_TAKE (+17%)
    pattern = r'\[(\d{2}:\d{2}:\d{2})\].*\[RESULT\].*?(WIN|LOSS).*?(\w+) │ \$([0-9.-]+) → \$([0-9.-]+) │ PnL: ([+-]?\$[0-9.]+)'
    match = re.search(pattern, line)
    if match:
        pnl_str = match.group(6).replace('$', '').replace('+', '')
        return {
            'time': match.group(1),
            'result': match.group(2),
            'side': match.group(3),
            'entry_price': float(match.group(4)),
            'exit_price': float(match.group(5)),
            'pnl': float(pnl_str)
        }
    return None

def insert_trade(conn, trade):
    """Insert a trade into the database."""
    cur = conn.cursor()
    
    # Create table if not exists
    cur.execute('''
        CREATE TABLE IF NOT EXISTS directional_trades (
            id SERIAL PRIMARY KEY,
            timestamp TIMESTAMPTZ DEFAULT NOW(),
            side VARCHAR(10) NOT NULL,
            shares INT NOT NULL,
            entry_price DECIMAL(10, 6) NOT NULL,
            exit_price DECIMAL(10, 6),
            pnl DECIMAL(10, 2),
            result VARCHAR(10),
            reason VARCHAR(100)
        )
    ''')
    
    # Insert the trade
    cur.execute('''
        INSERT INTO directional_trades (side, shares, entry_price, exit_price, pnl, result)
        VALUES (%s, %s, %s, %s, %s, %s)
    ''', (
        trade.get('side'),
        trade.get('shares', 0),
        trade.get('entry_price'),
        trade.get('exit_price'),
        trade.get('pnl'),
        trade.get('result')
    ))
    
    conn.commit()
    cur.close()

def main():
    print("📊 Fetching trade logs from EC2...")
    logs = get_logs_from_ec2()
    
    if not logs:
        print("❌ No logs found")
        return
    
    lines = logs.strip().split('\n')
    print(f"📝 Found {len(lines)} log lines")
    
    # Parse trades
    trades = []
    current_entry = None
    
    for line in lines:
        if 'NEW TRADE' in line:
            entry = parse_trade_entry(line)
            if entry:
                current_entry = entry
        elif 'RESULT' in line:
            result = parse_trade_result(line)
            if result and current_entry:
                trade = {**current_entry, **result}
                trades.append(trade)
                current_entry = None
    
    print(f"✅ Parsed {len(trades)} complete trades")
    
    # Filter out invalid trades (negative prices)
    valid_trades = [t for t in trades if t.get('entry_price', 0) > 0 and t.get('entry_price', 1) < 1]
    print(f"✅ {len(valid_trades)} valid trades (after filtering garbage)")
    
    # Print summary
    wins = sum(1 for t in valid_trades if t.get('result') == 'WIN')
    losses = sum(1 for t in valid_trades if t.get('result') == 'LOSS')
    total_pnl = sum(t.get('pnl', 0) for t in valid_trades)
    
    print(f"\n📈 TRADE SUMMARY:")
    print(f"   Wins: {wins}")
    print(f"   Losses: {losses}")
    print(f"   Win Rate: {wins/(wins+losses)*100:.1f}%" if (wins+losses) > 0 else "   Win Rate: N/A")
    print(f"   Total PnL: ${total_pnl:.2f}")
    
    # Connect to database
    try:
        db_params = parse_database_url(DATABASE_URL)
        if db_params:
            conn = psycopg2.connect(**db_params)
            print(f"\n💾 Connected to PostgreSQL: {db_params['host']}")
            
            for trade in valid_trades:
                insert_trade(conn, trade)
            
            print(f"✅ Inserted {len(valid_trades)} trades into database")
            conn.close()
        else:
            print("❌ Could not parse DATABASE_URL")
    except Exception as e:
        print(f"⚠️ Database error: {e}")
        print("   Printing trades to console instead:")
        for t in valid_trades:
            print(f"   {t['side']} | Entry: ${t['entry_price']:.2f} | Exit: ${t.get('exit_price', 'N/A')} | PnL: ${t.get('pnl', 0):.2f} | {t.get('result', 'UNKNOWN')}")

if __name__ == '__main__':
    main()
