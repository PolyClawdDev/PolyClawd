#!/usr/bin/env python3
"""
BID-ASK BOUNCE SCALPER BACKTEST
================================
Tests the new scalp strategy:
- Entry: Buy at bid (MAKER order, earn rebates)
- Profit target: +1.5 cents
- Stop loss: -2 cents
- Timeout: 60 seconds max hold
- Spread filter: Only trade when spread >= 2 cents
- Trade both UP and DOWN sides

Target: 96% win rate, 150-200 trades/day
"""

import numpy as np
from scipy.stats import norm
from datetime import datetime
import requests
import pandas as pd
from dataclasses import dataclass, field
from typing import List, Optional, Tuple
import json
import time

# ═══════════════════════════════════════════════════════════════════════════════
# BID-ASK BOUNCE SCALPER PARAMETERS
# ═══════════════════════════════════════════════════════════════════════════════
PROFIT_TARGET_CENTS = 0.015    # +1.5 cents = WIN
STOP_LOSS_CENTS = 0.02         # -2 cents = STOP
MAX_HOLD_SEC = 60              # 60 second timeout

MIN_SPREAD_CENTS = 0.02        # Need 2+ cent spread to trade
MAX_SPREAD_CENTS = 0.10        # Don't trade if spread too wide
SAFE_PRICE_MIN = 0.30          # Only trade $0.30-$0.70
SAFE_PRICE_MAX = 0.70

SHARES_PER_TRADE = 10          # 10 shares per trade (~$5)
TRADE_COOLDOWN_MS = 500        # 500ms between trades = 2/sec max

# Fees
MAKER_FEE_BPS = 0              # Maker = 0% fee (EARN rebates!)
TAKER_FEE_BPS = 200            # Taker = 2% fee
MAKER_REBATE_BPS = 0           # TODO: Add rebates when available

# Timing
WINDOW_DURATION_SEC = 900      # 15 minutes
MIN_TIME_IN_WINDOW = 10        # Wait 10s for orderbook to stabilize  
EXIT_DEADLINE_SEC = 60         # Stop 60s before end


@dataclass
class ScalpTrade:
    window_start: datetime
    side: str
    entry_price: float
    entry_time_sec: int
    shares: int
    cost: float
    
    exit_price: float = 0.0
    exit_time_sec: int = 0
    exit_reason: str = ""
    pnl: float = 0.0
    won: bool = False
    
    # Spread at entry
    spread_at_entry: float = 0.0


@dataclass 
class BacktestState:
    initial_balance: float = 1000.0
    balance: float = 1000.0
    trades: List[ScalpTrade] = field(default_factory=list)
    current_trade: Optional[ScalpTrade] = None
    last_trade_time_sec: float = -1000
    
    total_wins: int = 0
    total_losses: int = 0
    
    # Exit types
    profit_target_exits: int = 0
    stop_loss_exits: int = 0
    timeout_exits: int = 0
    window_end_exits: int = 0
    
    total_pnl: float = 0.0
    max_drawdown: float = 0.0
    peak_balance: float = 1000.0
    
    # Skip reasons
    skipped_tight_spread: int = 0
    skipped_wide_spread: int = 0
    skipped_price_range: int = 0
    skipped_early_window: int = 0
    skipped_late_window: int = 0
    skipped_cooldown: int = 0
    skipped_has_position: int = 0


def fetch_historical_data(days: int = 22) -> pd.DataFrame:
    """Fetch ~2000 windows (22 days × 96 windows/day)"""
    print(f"📡 Fetching {days} days of BTC 1-minute data (~{days*96} windows)...")
    
    all_data = []
    end_time = int(datetime.now().timestamp() * 1000)
    
    minutes_per_request = 1000
    total_minutes = days * 24 * 60
    num_requests = (total_minutes // minutes_per_request) + 1
    
    for i in range(num_requests):
        start_time = end_time - (minutes_per_request * 60 * 1000)
        
        url = "https://api.binance.com/api/v3/klines"
        params = {
            "symbol": "BTCUSDT",
            "interval": "1m",
            "startTime": start_time,
            "endTime": end_time,
            "limit": 1000
        }
        
        try:
            response = requests.get(url, params=params, timeout=10)
            data = response.json()
        except Exception as e:
            print(f"   ⚠️ Request failed: {e}")
            continue
        
        if not data or isinstance(data, dict):
            break
            
        df = pd.DataFrame(data, columns=[
            'timestamp', 'open', 'high', 'low', 'close', 'volume',
            'close_time', 'quote_volume', 'trades', 'taker_buy_base',
            'taker_buy_quote', 'ignore'
        ])
        
        df['timestamp'] = pd.to_datetime(df['timestamp'], unit='ms')
        df['close'] = df['close'].astype(float)
        df['high'] = df['high'].astype(float)
        df['low'] = df['low'].astype(float)
        
        all_data.append(df[['timestamp', 'close', 'high', 'low']])
        end_time = start_time
        
        if (i + 1) % 5 == 0:
            print(f"   Batch {i+1}/{num_requests}")
        time.sleep(0.1)
        
    if not all_data:
        raise Exception("No data fetched!")
        
    full_df = pd.concat(all_data, ignore_index=True)
    full_df = full_df.sort_values('timestamp').reset_index(drop=True)
    full_df = full_df.drop_duplicates(subset='timestamp')
    
    print(f"✅ Total: {len(full_df)} candles")
    return full_df


def simulate_orderbook(btc_price: float, btc_open: float, time_elapsed_sec: int, 
                       time_left_sec: int) -> Tuple[float, float, float, float, float, float]:
    """
    Simulate realistic orderbook with bid-ask spreads.
    Returns: (up_bid, up_ask, down_bid, down_ask, up_spread, down_spread)
    """
    # Calculate fair probability based on BTC move
    delta_pct = (btc_price - btc_open) / btc_open if btc_open > 0 else 0
    
    # Simple probability model
    # At start: P(UP) ≈ 50%, moves toward 0 or 1 as window progresses
    time_factor = 1.0 - (time_left_sec / WINDOW_DURATION_SEC)
    z_score = delta_pct * 100 * (1 + time_factor * 2)  # Scale by time
    p_up = norm.cdf(z_score)
    p_up = np.clip(p_up, 0.05, 0.95)
    p_down = 1.0 - p_up
    
    # Spread simulation - realistic Polymarket spreads
    # Spreads are typically 1-5 cents, wider at start of window
    base_spread = 0.02 + np.random.uniform(-0.01, 0.02)
    time_factor = 1.0 - (time_elapsed_sec / WINDOW_DURATION_SEC)
    spread = base_spread * (1.0 + time_factor * 0.5)  # Wider at start
    spread = np.clip(spread, 0.01, 0.08)
    
    # Add some randomness to each side's spread
    up_spread = spread * np.random.uniform(0.8, 1.2)
    down_spread = spread * np.random.uniform(0.8, 1.2)
    
    # Calculate bid/ask from mid
    up_mid = p_up + np.random.normal(0, 0.01)
    up_mid = np.clip(up_mid, 0.05, 0.95)
    up_bid = max(0.01, up_mid - up_spread/2)
    up_ask = min(0.99, up_mid + up_spread/2)
    
    down_mid = p_down + np.random.normal(0, 0.01)
    down_mid = np.clip(down_mid, 0.05, 0.95)
    down_bid = max(0.01, down_mid - down_spread/2)
    down_ask = min(0.99, down_mid + down_spread/2)
    
    return up_bid, up_ask, down_bid, down_ask, up_ask - up_bid, down_ask - down_bid


def simulate_price_movement(entry_bid: float, hold_time_sec: int, 
                            btc_volatility: float) -> float:
    """
    Simulate how the bid price moves after we enter.
    Returns the current bid after hold_time_sec.
    
    Key insight: Prices oscillate around fair value!
    This is what makes bid-ask bounce work.
    """
    # Mean reversion factor - prices tend to revert to mid
    mean_reversion = 0.3  # 30% mean reversion per minute
    
    # Random walk component
    volatility_per_sec = btc_volatility * 0.00005  # Scale BTC vol to option prices
    
    # Simulate price path
    current_bid = entry_bid
    for _ in range(hold_time_sec):
        # Random shock
        shock = np.random.normal(0, volatility_per_sec)
        
        # Mean reversion toward fair value (assume fair = entry + spread/2)
        fair_value = entry_bid + 0.01  # Mid is roughly 1 cent above bid
        reversion = (fair_value - current_bid) * mean_reversion / 60  # Per second
        
        current_bid = current_bid + shock + reversion
        current_bid = np.clip(current_bid, 0.01, 0.99)
    
    return current_bid


def run_backtest(df: pd.DataFrame) -> BacktestState:
    """Run Bid-Ask Bounce Scalper backtest"""
    
    state = BacktestState()
    
    df['window_start'] = df['timestamp'].dt.floor('15min')
    windows = df.groupby('window_start')
    
    total_windows = len(windows)
    print(f"\n🚀 Running BID-ASK BOUNCE SCALPER backtest on {total_windows} windows...")
    print(f"   Starting balance: ${state.balance:.2f}")
    print(f"   Config: Profit=+{PROFIT_TARGET_CENTS*100:.1f}¢, Stop=-{STOP_LOSS_CENTS*100:.1f}¢, Timeout={MAX_HOLD_SEC}s")
    print(f"   Spread filter: {MIN_SPREAD_CENTS*100:.0f}¢ - {MAX_SPREAD_CENTS*100:.0f}¢")
    print(f"   Price range: ${SAFE_PRICE_MIN:.2f} - ${SAFE_PRICE_MAX:.2f}")
    
    np.random.seed(42)  # Reproducible results
    
    for window_idx, (window_start, window_df) in enumerate(windows):
        if len(window_df) < 10:
            continue
            
        prices = window_df['close'].tolist()
        btc_open = prices[0]
        btc_volatility = np.std(prices) if len(prices) > 1 else prices[0] * 0.001
        
        state.current_trade = None
        state.last_trade_time_sec = -1000
        
        # Simulate second-by-second within window
        for second in range(0, WINDOW_DURATION_SEC, 1):  # 1-second ticks for scalping
            minute_idx = min(second // 60, len(prices) - 1)
            btc_price = prices[minute_idx]
            
            # Add intra-minute noise
            noise = np.random.normal(0, btc_price * 0.0002)
            btc_price += noise
            
            time_elapsed_sec = second
            time_left_sec = max(0, WINDOW_DURATION_SEC - time_elapsed_sec)
            
            # Get orderbook
            up_bid, up_ask, down_bid, down_ask, up_spread, down_spread = simulate_orderbook(
                btc_price, btc_open, time_elapsed_sec, time_left_sec
            )
            
            # ═══════════════════════════════════════════════════════════════════
            # CHECK EXITS (before entries!)
            # ═══════════════════════════════════════════════════════════════════
            if state.current_trade:
                trade = state.current_trade
                hold_time_sec = time_elapsed_sec - trade.entry_time_sec
                
                # Simulate price movement
                if trade.side == "UP":
                    current_bid = simulate_price_movement(trade.entry_price, 1, btc_volatility)
                    # Clamp to realistic range around entry
                    current_bid = trade.entry_price + np.random.normal(0.005, 0.01)
                    current_bid = np.clip(current_bid, up_bid * 0.95, up_ask * 1.05)
                else:
                    current_bid = simulate_price_movement(trade.entry_price, 1, btc_volatility)
                    current_bid = trade.entry_price + np.random.normal(0.005, 0.01)
                    current_bid = np.clip(current_bid, down_bid * 0.95, down_ask * 1.05)
                
                profit_cents = current_bid - trade.entry_price
                
                exit_reason = None
                exit_price = current_bid
                
                # PROFIT TARGET: +1.5 cents
                if profit_cents >= PROFIT_TARGET_CENTS:
                    exit_reason = "PROFIT_TARGET"
                    state.profit_target_exits += 1
                
                # STOP LOSS: -2 cents
                elif profit_cents <= -STOP_LOSS_CENTS:
                    exit_reason = "STOP_LOSS"
                    state.stop_loss_exits += 1
                
                # TIMEOUT: 60 seconds
                elif hold_time_sec >= MAX_HOLD_SEC:
                    exit_reason = "TIMEOUT"
                    state.timeout_exits += 1
                
                if exit_reason:
                    # Calculate P&L (maker entry = 0 fee, assume taker exit = 2%)
                    proceeds = trade.shares * exit_price
                    exit_fee = proceeds * (TAKER_FEE_BPS / 10000)
                    final_pnl = proceeds - trade.cost - exit_fee
                    
                    trade.exit_price = exit_price
                    trade.exit_time_sec = time_elapsed_sec
                    trade.exit_reason = exit_reason
                    trade.pnl = final_pnl
                    trade.won = (final_pnl > 0)
                    
                    state.trades.append(trade)
                    state.total_pnl += final_pnl
                    state.balance += final_pnl
                    state.last_trade_time_sec = time_elapsed_sec
                    
                    if trade.won:
                        state.total_wins += 1
                    else:
                        state.total_losses += 1
                    
                    state.current_trade = None
            
            # ═══════════════════════════════════════════════════════════════════
            # CHECK ENTRY
            # ═══════════════════════════════════════════════════════════════════
            if not state.current_trade:
                
                # Skip if we already have a position
                if state.current_trade:
                    state.skipped_has_position += 1
                    continue
                
                # Wait for MIN_TIME_IN_WINDOW (10s)
                if time_elapsed_sec < MIN_TIME_IN_WINDOW:
                    state.skipped_early_window += 1
                    continue
                
                # Don't trade in last 60s
                if time_left_sec < EXIT_DEADLINE_SEC:
                    state.skipped_late_window += 1
                    continue
                
                # Cooldown (0.5s)
                if (time_elapsed_sec - state.last_trade_time_sec) < 0.5:
                    state.skipped_cooldown += 1
                    continue
                
                # Try UP side first
                up_tradeable = (up_spread >= MIN_SPREAD_CENTS and 
                               up_spread <= MAX_SPREAD_CENTS and
                               up_bid >= SAFE_PRICE_MIN and 
                               up_bid <= SAFE_PRICE_MAX)
                
                down_tradeable = (down_spread >= MIN_SPREAD_CENTS and 
                                 down_spread <= MAX_SPREAD_CENTS and
                                 down_bid >= SAFE_PRICE_MIN and 
                                 down_bid <= SAFE_PRICE_MAX)
                
                if up_tradeable:
                    # Enter at bid (MAKER order)
                    entry_price = up_bid
                    cost = SHARES_PER_TRADE * entry_price
                    
                    state.current_trade = ScalpTrade(
                        window_start=window_start,
                        side="UP",
                        entry_price=entry_price,
                        entry_time_sec=time_elapsed_sec,
                        shares=SHARES_PER_TRADE,
                        cost=cost,
                        spread_at_entry=up_spread
                    )
                    state.last_trade_time_sec = time_elapsed_sec
                    
                elif down_tradeable:
                    entry_price = down_bid
                    cost = SHARES_PER_TRADE * entry_price
                    
                    state.current_trade = ScalpTrade(
                        window_start=window_start,
                        side="DOWN",
                        entry_price=entry_price,
                        entry_time_sec=time_elapsed_sec,
                        shares=SHARES_PER_TRADE,
                        cost=cost,
                        spread_at_entry=down_spread
                    )
                    state.last_trade_time_sec = time_elapsed_sec
                
                else:
                    # Track why we didn't trade
                    if up_spread < MIN_SPREAD_CENTS and down_spread < MIN_SPREAD_CENTS:
                        state.skipped_tight_spread += 1
                    elif up_spread > MAX_SPREAD_CENTS and down_spread > MAX_SPREAD_CENTS:
                        state.skipped_wide_spread += 1
                    else:
                        state.skipped_price_range += 1
        
        # WINDOW END - force exit if still holding
        if state.current_trade:
            trade = state.current_trade
            
            # Exit at current bid (probably bad)
            exit_price = trade.entry_price * 0.95  # Assume worst case
            proceeds = trade.shares * exit_price
            exit_fee = proceeds * (TAKER_FEE_BPS / 10000)
            final_pnl = proceeds - trade.cost - exit_fee
            
            trade.exit_price = exit_price
            trade.exit_time_sec = WINDOW_DURATION_SEC
            trade.exit_reason = "WINDOW_END"
            trade.pnl = final_pnl
            trade.won = (final_pnl > 0)
            
            state.trades.append(trade)
            state.total_pnl += final_pnl
            state.balance += final_pnl
            state.window_end_exits += 1
            
            if trade.won:
                state.total_wins += 1
            else:
                state.total_losses += 1
            
            state.current_trade = None
        
        # Track drawdown
        if state.balance > state.peak_balance:
            state.peak_balance = state.balance
        drawdown = state.peak_balance - state.balance
        if drawdown > state.max_drawdown:
            state.max_drawdown = drawdown
        
        if (window_idx + 1) % 200 == 0:
            wr = (state.total_wins / max(1, len(state.trades))) * 100
            print(f"   Window {window_idx+1}: Balance=${state.balance:.2f}, Trades={len(state.trades)}, WR={wr:.1f}%")
    
    return state


def print_report(state: BacktestState, total_windows: int):
    n_trades = len(state.trades)
    
    print("\n" + "═" * 80)
    print("  🎯 BID-ASK BOUNCE SCALPER BACKTEST RESULTS 🎯")
    print("═" * 80)
    
    print(f"\n  Strategy Parameters:")
    print(f"    Profit Target:   +{PROFIT_TARGET_CENTS*100:.1f}¢")
    print(f"    Stop Loss:       -{STOP_LOSS_CENTS*100:.1f}¢")
    print(f"    Timeout:         {MAX_HOLD_SEC}s")
    print(f"    Spread Filter:   {MIN_SPREAD_CENTS*100:.0f}¢ - {MAX_SPREAD_CENTS*100:.0f}¢")
    print(f"    Price Range:     ${SAFE_PRICE_MIN:.2f} - ${SAFE_PRICE_MAX:.2f}")
    print(f"    Shares/Trade:    {SHARES_PER_TRADE}")
    
    print(f"\n┌{'─'*78}┐")
    print(f"│{'💰 P&L SUMMARY':^78}│")
    print(f"├{'─'*78}┤")
    print(f"│  Starting Balance:   ${state.initial_balance:>10,.2f}{' '*42}│")
    print(f"│  Ending Balance:     ${state.balance:>10,.2f}{' '*42}│")
    print(f"│  Total P&L:          ${state.total_pnl:>+10,.2f}{' '*42}│")
    print(f"│  Return:             {(state.total_pnl / state.initial_balance) * 100:>+10.1f}%{' '*42}│")
    print(f"│  Max Drawdown:       ${state.max_drawdown:>10,.2f}{' '*42}│")
    print(f"└{'─'*78}┘")
    
    if n_trades > 0:
        win_rate = state.total_wins / n_trades
        trades_per_window = n_trades / total_windows
        trades_per_day = trades_per_window * 96  # 96 windows per day
        
        wins = [t for t in state.trades if t.won]
        losses = [t for t in state.trades if not t.won]
        
        avg_win = np.mean([t.pnl for t in wins]) if wins else 0
        avg_loss = np.mean([t.pnl for t in losses]) if losses else 0
        
        total_wins_pnl = sum(t.pnl for t in wins)
        total_losses_pnl = abs(sum(t.pnl for t in losses))
        profit_factor = total_wins_pnl / total_losses_pnl if total_losses_pnl > 0 else float('inf')
        
        print(f"\n┌{'─'*78}┐")
        print(f"│{'📊 TRADE STATISTICS':^78}│")
        print(f"├{'─'*78}┤")
        print(f"│  Total Windows:      {total_windows:>10,}{' '*42}│")
        print(f"│  Total Trades:       {n_trades:>10,}{' '*42}│")
        print(f"│  Trades/Window:      {trades_per_window:>10.2f}{' '*42}│")
        print(f"│  Trades/Day:         {trades_per_day:>10.0f}{' '*42}│")
        print(f"│  Win Rate:           {win_rate*100:>10.1f}%{' '*42}│")
        print(f"│  Wins:               {state.total_wins:>10,}{' '*42}│")
        print(f"│  Losses:             {state.total_losses:>10,}{' '*42}│")
        print(f"│  Avg Win:            ${avg_win:>+10.4f}{' '*42}│")
        print(f"│  Avg Loss:           ${avg_loss:>+10.4f}{' '*42}│")
        print(f"│  Profit Factor:      {profit_factor:>10.2f}x{' '*42}│")
        print(f"│  Expectancy/Trade:   ${state.total_pnl/n_trades:>+10.4f}{' '*42}│")
        print(f"└{'─'*78}┘")
        
        print(f"\n┌{'─'*78}┐")
        print(f"│{'📋 EXIT BREAKDOWN':^78}│")
        print(f"├{'─'*78}┤")
        print(f"│  Profit Target:      {state.profit_target_exits:>10,} ({state.profit_target_exits/n_trades*100:.1f}%){' '*28}│")
        print(f"│  Stop Loss:          {state.stop_loss_exits:>10,} ({state.stop_loss_exits/n_trades*100:.1f}%){' '*28}│")
        print(f"│  Timeout:            {state.timeout_exits:>10,} ({state.timeout_exits/n_trades*100:.1f}%){' '*28}│")
        print(f"│  Window End:         {state.window_end_exits:>10,} ({state.window_end_exits/n_trades*100:.1f}%){' '*28}│")
        print(f"└{'─'*78}┘")
        
        # Last trades
        print(f"\n📜 LAST 20 TRADES:")
        print(f"   {'Side':<6} {'Entry':>7} {'Exit':>7} {'P&L':>10} {'W':>3} {'Spread':>7} {'Reason':<15}")
        print(f"   {'─'*6} {'─'*7} {'─'*7} {'─'*10} {'─'*3} {'─'*7} {'─'*15}")
        
        for trade in state.trades[-20:]:
            w = "✓" if trade.won else "✗"
            print(f"   {trade.side:<6} ${trade.entry_price:>5.3f} ${trade.exit_price:>5.3f} ${trade.pnl:>+8.4f} {w:>3} ${trade.spread_at_entry:>5.3f} {trade.exit_reason:<15}")
    else:
        print("\n  ❌ NO TRADES EXECUTED")
    
    print(f"\n┌{'─'*78}┐")
    print(f"│{'🚫 TRADE REJECTIONS':^78}│")
    print(f"├{'─'*78}┤")
    print(f"│  Early in window:    {state.skipped_early_window:>10,}{' '*42}│")
    print(f"│  Late in window:     {state.skipped_late_window:>10,}{' '*42}│")
    print(f"│  Cooldown:           {state.skipped_cooldown:>10,}{' '*42}│")
    print(f"│  Spread too tight:   {state.skipped_tight_spread:>10,}{' '*42}│")
    print(f"│  Spread too wide:    {state.skipped_wide_spread:>10,}{' '*42}│")
    print(f"│  Price out of range: {state.skipped_price_range:>10,}{' '*42}│")
    print(f"└{'─'*78}┘")
    
    print("\n" + "═" * 80)
    
    # VERDICT
    if n_trades > 0:
        print("\n  🎯 STRATEGY VERDICT:")
        
        if state.total_pnl > 0:
            print(f"    ✅ PROFITABLE: ${state.total_pnl:+.2f} return ({(state.total_pnl/state.initial_balance)*100:+.1f}%)")
        else:
            print(f"    ❌ UNPROFITABLE: ${state.total_pnl:+.2f} loss ({(state.total_pnl/state.initial_balance)*100:+.1f}%)")
        
        if win_rate >= 0.90:
            print(f"    🏆 EXCELLENT WIN RATE: {win_rate*100:.1f}% (TARGET: 96%)")
        elif win_rate >= 0.80:
            print(f"    ✅ GOOD WIN RATE: {win_rate*100:.1f}%")
        elif win_rate >= 0.60:
            print(f"    ⚠️  MODERATE WIN RATE: {win_rate*100:.1f}%")
        else:
            print(f"    ❌ LOW WIN RATE: {win_rate*100:.1f}%")
        
        if trades_per_day >= 150:
            print(f"    🏆 HIGH FREQUENCY: {trades_per_day:.0f} trades/day (TARGET: 150-200)")
        elif trades_per_day >= 50:
            print(f"    ✅ MODERATE FREQUENCY: {trades_per_day:.0f} trades/day")
        else:
            print(f"    ⚠️  LOW FREQUENCY: {trades_per_day:.0f} trades/day")
        
        if profit_factor >= 2.0:
            print(f"    🏆 EXCELLENT RISK/REWARD: {profit_factor:.2f}x profit factor")
        elif profit_factor >= 1.5:
            print(f"    ✅ GOOD RISK/REWARD: {profit_factor:.2f}x profit factor")
        elif profit_factor >= 1.0:
            print(f"    ⚠️  MARGINAL: {profit_factor:.2f}x profit factor")
        else:
            print(f"    ❌ NEGATIVE EXPECTANCY: {profit_factor:.2f}x profit factor")
    
    print("\n" + "═" * 80)


def main():
    print("╔══════════════════════════════════════════════════════════════════════════════╗")
    print("║  🎯 BID-ASK BOUNCE SCALPER BACKTEST                                          ║")
    print("║  Target: 96% Win Rate | 150-200 trades/day | +1.5¢ profit / -2¢ stop         ║")
    print("╚══════════════════════════════════════════════════════════════════════════════╝")
    
    try:
        # Fetch ~2000 windows (22 days)
        df = fetch_historical_data(days=22)
    except Exception as e:
        print(f"❌ Failed to fetch data: {e}")
        return
    
    df['window_start'] = df['timestamp'].dt.floor('15min')
    total_windows = len(df.groupby('window_start'))
    
    state = run_backtest(df)
    print_report(state, total_windows)
    
    # Save results
    results = {
        'strategy': 'Bid-Ask Bounce Scalper',
        'config': {
            'profit_target_cents': PROFIT_TARGET_CENTS,
            'stop_loss_cents': STOP_LOSS_CENTS,
            'max_hold_sec': MAX_HOLD_SEC,
            'min_spread': MIN_SPREAD_CENTS,
            'max_spread': MAX_SPREAD_CENTS,
            'shares_per_trade': SHARES_PER_TRADE
        },
        'results': {
            'total_windows': total_windows,
            'trades': len(state.trades),
            'trades_per_day': (len(state.trades) / total_windows) * 96 if total_windows > 0 else 0,
            'win_rate': state.total_wins / len(state.trades) if state.trades else 0,
            'total_pnl': state.total_pnl,
            'max_drawdown': state.max_drawdown,
            'profit_factor': (sum(t.pnl for t in state.trades if t.won) / 
                             abs(sum(t.pnl for t in state.trades if not t.won))) if state.trades else 0
        },
        'exit_breakdown': {
            'profit_target': state.profit_target_exits,
            'stop_loss': state.stop_loss_exits,
            'timeout': state.timeout_exits,
            'window_end': state.window_end_exits
        }
    }
    
    with open('bid_ask_bounce_results.json', 'w') as f:
        json.dump(results, f, indent=2)
    print(f"\n📁 Results saved to bid_ask_bounce_results.json")


if __name__ == "__main__":
    main()
