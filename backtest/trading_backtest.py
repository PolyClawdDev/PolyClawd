#!/usr/bin/env python3
"""
TRADING STRATEGY BACKTESTER
===========================
Simulates actual trading decisions using the probability model.
Calculates P&L assuming Polymarket-style binary outcomes.
"""

import numpy as np
from scipy.stats import norm
from datetime import datetime, timedelta
import requests
import pandas as pd
from dataclasses import dataclass, field
from typing import List, Optional
import json
import time
from probability_backtest import (
    ProbabilityModel, fetch_historical_data, 
    WINDOW_DURATION_SEC
)


# ═══════════════════════════════════════════════════════════════════════════════
# TRADING PARAMETERS (matching C++ directional_engine_v2.cpp)
# ═══════════════════════════════════════════════════════════════════════════════

# Entry conditions
MIN_PROB_TO_TRADE = 0.52      # Only trade when model >52% confident
MIN_TRADEABLE_PRICE = 0.25    # Don't buy below $0.25
MAX_TRADEABLE_PRICE = 0.75    # Don't buy above $0.75

# Position sizing
BASE_ORDER_SIZE = 25.0        # $25 per trade
KELLY_FRACTION = 0.15         # 15% Kelly

# Costs
ENTRY_FEE_BPS = 0             # Maker = 0 fee
EXIT_FEE_BPS = 200            # 2% taker fee on exit

# Stop loss
STOP_LOSS_PCT = 0.20          # 20% stop loss

# Timing
TRADING_WINDOW_SEC = 300      # Only trade in first 5 minutes


@dataclass
class Trade:
    """Record of a single trade"""
    window_start: datetime
    side: str  # "UP" or "DOWN"
    entry_price: float
    entry_time_sec: int  # Seconds into window
    shares: int
    cost: float
    
    exit_price: float = 0.0
    exit_reason: str = ""  # "WIN", "STOP_LOSS", "EXPIRED"
    pnl: float = 0.0
    won: bool = False


@dataclass
class BacktestState:
    """Tracks state during backtest"""
    balance: float = 1000.0
    trades: List[Trade] = field(default_factory=list)
    current_trade: Optional[Trade] = None
    
    total_wins: int = 0
    total_losses: int = 0
    total_pnl: float = 0.0
    max_drawdown: float = 0.0
    peak_balance: float = 1000.0


def simulate_market_price(p_up: float, actual_outcome: str, time_left_sec: int) -> float:
    """
    Simulate what the market price might be given model probability.
    In reality, market makers price based on similar models.
    """
    # Add some noise/inefficiency for realistic simulation
    noise = np.random.normal(0, 0.03)  # ±3% noise
    
    # Early in window: price ~= model probability
    # Late in window: price converges to outcome
    time_pct = 1.0 - (time_left_sec / WINDOW_DURATION_SEC)
    
    if time_pct < 0.5:
        # Early: price ≈ probability with noise
        price_up = np.clip(p_up + noise, 0.05, 0.95)
    else:
        # Late: price converges to outcome
        actual = 1.0 if actual_outcome == "UP" else 0.0
        weight = (time_pct - 0.5) * 2  # 0 to 1
        price_up = p_up * (1 - weight) + actual * weight + noise * (1 - weight)
        price_up = np.clip(price_up, 0.01, 0.99)
        
    return price_up


def should_enter_trade(state: BacktestState, p_up: float, p_down: float, 
                       market_price_up: float, time_left_sec: int) -> Optional[str]:
    """
    Decide if we should enter a trade.
    Returns "UP", "DOWN", or None.
    """
    # Already in a position
    if state.current_trade:
        return None
        
    # Past trading window
    time_elapsed = WINDOW_DURATION_SEC - time_left_sec
    if time_elapsed > TRADING_WINDOW_SEC:
        return None
        
    # Check for directional signal
    if p_up >= MIN_PROB_TO_TRADE:
        # Want to buy UP
        if market_price_up >= MIN_TRADEABLE_PRICE and market_price_up <= MAX_TRADEABLE_PRICE:
            # Check edge
            fair_value = p_up
            edge = (fair_value - market_price_up) / market_price_up
            if edge > 0.05:  # 5% edge minimum
                return "UP"
                
    if p_down >= MIN_PROB_TO_TRADE:
        # Want to buy DOWN
        market_price_down = 1.0 - market_price_up
        if market_price_down >= MIN_TRADEABLE_PRICE and market_price_down <= MAX_TRADEABLE_PRICE:
            fair_value = p_down
            edge = (fair_value - market_price_down) / market_price_down
            if edge > 0.05:
                return "DOWN"
                
    return None


def run_trading_backtest(df: pd.DataFrame) -> BacktestState:
    """
    Run a full trading simulation.
    """
    state = BacktestState()
    model = ProbabilityModel()
    
    # Group by 15-minute windows
    df['window_start'] = df['timestamp'].dt.floor('15min')
    windows = df.groupby('window_start')
    
    print(f"\nRunning trading backtest on {len(windows)} windows...")
    print(f"Starting balance: ${state.balance:.2f}")
    
    for i, (window_start, window_df) in enumerate(windows):
        if len(window_df) < 10:
            continue
            
        prices = window_df['close'].tolist()
        btc_open = prices[0]
        btc_close = prices[-1]
        actual_outcome = "UP" if btc_close > btc_open else "DOWN"
        
        # Start new window
        model.new_window(btc_open)
        state.current_trade = None
        
        # Simulate minute by minute
        for minute, price in enumerate(prices):
            model.on_price(price)
            
            time_left_sec = max(0, WINDOW_DURATION_SEC - (minute * 60))
            
            # Get probability
            prob = model.calculate_probability(time_left_sec)
            
            # Simulate market prices
            market_price_up = simulate_market_price(prob.p_up, actual_outcome, time_left_sec)
            market_price_down = 1.0 - market_price_up
            
            # Check for entry
            if not state.current_trade:
                entry_side = should_enter_trade(
                    state, prob.p_up, prob.p_down, 
                    market_price_up, time_left_sec
                )
                
                if entry_side:
                    entry_price = market_price_up if entry_side == "UP" else market_price_down
                    shares = int(BASE_ORDER_SIZE / entry_price)
                    cost = shares * entry_price
                    
                    state.current_trade = Trade(
                        window_start=window_start,
                        side=entry_side,
                        entry_price=entry_price,
                        entry_time_sec=minute * 60,
                        shares=shares,
                        cost=cost
                    )
                    
            # Check for stop loss if in position
            elif state.current_trade:
                current_price = market_price_up if state.current_trade.side == "UP" else market_price_down
                pct_change = (current_price - state.current_trade.entry_price) / state.current_trade.entry_price
                
                if pct_change <= -STOP_LOSS_PCT:
                    # Stop loss triggered
                    exit_price = current_price
                    proceeds = state.current_trade.shares * exit_price
                    fee = proceeds * (EXIT_FEE_BPS / 10000)
                    pnl = proceeds - state.current_trade.cost - fee
                    
                    state.current_trade.exit_price = exit_price
                    state.current_trade.exit_reason = "STOP_LOSS"
                    state.current_trade.pnl = pnl
                    state.current_trade.won = False
                    
                    state.trades.append(state.current_trade)
                    state.total_pnl += pnl
                    state.total_losses += 1
                    state.balance += pnl
                    
                    state.current_trade = None
                    
        # End of window - resolve any open position
        if state.current_trade:
            won = (state.current_trade.side == actual_outcome)
            
            if won:
                exit_price = 1.0  # Winner pays $1
                proceeds = state.current_trade.shares * exit_price
                fee = proceeds * (EXIT_FEE_BPS / 10000)
                pnl = proceeds - state.current_trade.cost - fee
                state.total_wins += 1
            else:
                exit_price = 0.0  # Loser pays $0
                proceeds = 0
                fee = 0
                pnl = -state.current_trade.cost
                state.total_losses += 1
                
            state.current_trade.exit_price = exit_price
            state.current_trade.exit_reason = "WIN" if won else "LOSS"
            state.current_trade.pnl = pnl
            state.current_trade.won = won
            
            state.trades.append(state.current_trade)
            state.total_pnl += pnl
            state.balance += pnl
            
            state.current_trade = None
            
        # Track drawdown
        if state.balance > state.peak_balance:
            state.peak_balance = state.balance
        drawdown = state.peak_balance - state.balance
        if drawdown > state.max_drawdown:
            state.max_drawdown = drawdown
            
        if (i + 1) % 100 == 0:
            print(f"  Window {i+1}: Balance=${state.balance:.2f}, PnL=${state.total_pnl:.2f}")
            
    return state


def print_trading_report(state: BacktestState):
    """Print trading backtest results"""
    
    n_trades = len(state.trades)
    
    print("\n" + "=" * 80)
    print("  TRADING STRATEGY BACKTEST REPORT")
    print("=" * 80)
    
    print(f"\n💰 P&L SUMMARY")
    print(f"   Starting Balance:   ${1000:.2f}")
    print(f"   Ending Balance:     ${state.balance:.2f}")
    print(f"   Total P&L:          ${state.total_pnl:+.2f}")
    print(f"   Return:             {(state.total_pnl / 1000) * 100:+.1f}%")
    print(f"   Max Drawdown:       ${state.max_drawdown:.2f}")
    
    if n_trades > 0:
        win_rate = state.total_wins / n_trades
        
        wins_pnl = sum(t.pnl for t in state.trades if t.won)
        losses_pnl = sum(t.pnl for t in state.trades if not t.won)
        avg_win = wins_pnl / state.total_wins if state.total_wins > 0 else 0
        avg_loss = losses_pnl / state.total_losses if state.total_losses > 0 else 0
        
        print(f"\n📊 TRADE STATISTICS")
        print(f"   Total Trades:       {n_trades}")
        print(f"   Win Rate:           {win_rate * 100:.1f}%")
        print(f"   Wins:               {state.total_wins}")
        print(f"   Losses:             {state.total_losses}")
        print(f"   Avg Win:            ${avg_win:+.2f}")
        print(f"   Avg Loss:           ${avg_loss:+.2f}")
        
        if avg_loss != 0:
            profit_factor = abs(wins_pnl / losses_pnl) if losses_pnl != 0 else float('inf')
            print(f"   Profit Factor:      {profit_factor:.2f}")
            
        # Exit reasons
        stop_losses = sum(1 for t in state.trades if t.exit_reason == "STOP_LOSS")
        wins = sum(1 for t in state.trades if t.exit_reason == "WIN")
        losses = sum(1 for t in state.trades if t.exit_reason == "LOSS")
        
        print(f"\n📋 EXIT REASONS")
        print(f"   WIN (outcome correct):  {wins}")
        print(f"   LOSS (outcome wrong):   {losses}")
        print(f"   STOP_LOSS (hit 20%):    {stop_losses}")
        
    # Show recent trades
    print(f"\n📜 LAST 10 TRADES")
    print(f"   {'Side':<6} {'Entry':>8} {'Exit':>8} {'P&L':>10} {'Reason':<12}")
    print(f"   {'-'*6} {'-'*8} {'-'*8} {'-'*10} {'-'*12}")
    
    for trade in state.trades[-10:]:
        print(f"   {trade.side:<6} ${trade.entry_price:>6.2f} ${trade.exit_price:>6.2f} ${trade.pnl:>+8.2f} {trade.exit_reason:<12}")
        
    print("\n" + "=" * 80)
    
    # Verdict
    print("\n🏆 STRATEGY VERDICT:")
    
    if n_trades > 0:
        if state.total_pnl > 0 and win_rate > 0.50:
            print("   ✅ PROFITABLE - Strategy shows positive returns with good win rate")
        elif state.total_pnl > 0:
            print("   ⚠️  MARGINAL - Positive returns but needs improvement")
        else:
            print("   ❌ UNPROFITABLE - Strategy loses money")
            
        if state.max_drawdown > 200:
            print("   ⚠️  HIGH RISK - Large drawdown suggests poor risk management")
    else:
        print("   ❌ NO TRADES - Strategy too conservative or conditions never met")
        
    print("\n" + "=" * 80)


def main():
    print("╔══════════════════════════════════════════════════════════════════════╗")
    print("║  TRADING STRATEGY BACKTESTER                                         ║")
    print("║  Simulates actual trading decisions with entry/exit logic            ║")
    print("╚══════════════════════════════════════════════════════════════════════╝")
    
    # Fetch data
    try:
        df = fetch_historical_data(days=14)
    except Exception as e:
        print(f"❌ Failed to fetch data: {e}")
        return
        
    # Run backtest
    state = run_trading_backtest(df)
    
    # Print report
    print_trading_report(state)
    
    # Save results
    output = {
        'total_trades': len(state.trades),
        'total_wins': state.total_wins,
        'total_losses': state.total_losses,
        'win_rate': state.total_wins / len(state.trades) if state.trades else 0,
        'total_pnl': state.total_pnl,
        'final_balance': state.balance,
        'max_drawdown': state.max_drawdown,
        'return_pct': (state.total_pnl / 1000) * 100,
        'timestamp': datetime.now().isoformat()
    }
    
    with open('trading_backtest_results.json', 'w') as f:
        json.dump(output, f, indent=2)
    print(f"\n📁 Results saved to trading_backtest_results.json")


if __name__ == "__main__":
    main()

