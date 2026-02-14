#!/usr/bin/env python3
"""
REALISTIC BACKTEST WITH MARKET LAG
===================================
Simulates actual Polymarket behavior where prices lag fair value,
creating trading opportunities.

$1000 starting balance, 2000+ historical windows.
"""

import numpy as np
from scipy.stats import norm
from datetime import datetime, timedelta
import requests
import pandas as pd
from dataclasses import dataclass, field
from typing import List, Optional, Tuple
import json
import time

# ═══════════════════════════════════════════════════════════════════════════════
# STRATEGY PARAMETERS (CURRENT C++ CONFIG)
# ═══════════════════════════════════════════════════════════════════════════════
MIN_PROB_TO_TRADE = 0.54      # Lower threshold to allow more trades
MIN_TRADEABLE_PRICE = 0.20    # Can trade cheaper options
MAX_ENTRY_PRICE = 0.50        # Stay away from 50/50 zone
MIN_EDGE_BPS = 50             # Edge after costs

STOP_LOSS_PCT = 0.30          # 30% stop loss
MAX_HOLD_SEC = 180            # 3 minute max hold
MIN_HOLD_BEFORE_STOP = 30     # Wait 30s before allowing stop

# Fees
ENTRY_FEE_BPS = 0             # Maker = 0
EXIT_FEE_BPS = 200            # 2% taker

# Position sizing
MAX_LOSS_PER_TRADE = 120.0
MAX_SHARES = 2000

# Timing
WINDOW_DURATION_SEC = 900
TRADING_WINDOW_SEC = 600      # Trade in first 10 min

# Market simulation params (key to realistic results)
PRICE_LAG_SECONDS = 30        # Market lags fair value by ~30s
PRICE_NOISE_STD = 0.03        # 3% random noise
MARKET_INEFFICIENCY = 0.05    # 5% average mispricing


@dataclass
class Trade:
    window_start: datetime
    side: str
    entry_price: float
    entry_time_sec: int
    shares: int
    cost: float
    stop_loss_price: float
    breakeven_stop: float = 0.0
    high_water_mark: float = 0.0
    
    exit_price: float = 0.0
    exit_time_sec: int = 0
    exit_reason: str = ""
    pnl: float = 0.0
    won: bool = False
    prob_at_entry: float = 0.0
    btc_delta_at_entry: float = 0.0


@dataclass 
class BacktestState:
    initial_balance: float = 1000.0
    balance: float = 1000.0
    trades: List[Trade] = field(default_factory=list)
    current_trade: Optional[Trade] = None
    
    total_wins: int = 0
    total_losses: int = 0
    stop_loss_exits: int = 0
    max_hold_exits: int = 0
    window_end_exits: int = 0
    breakeven_exits: int = 0
    profit_take_exits: int = 0
    
    total_pnl: float = 0.0
    max_drawdown: float = 0.0
    peak_balance: float = 1000.0
    
    # Skips
    skipped_low_prob: int = 0
    skipped_price_range: int = 0
    skipped_low_edge: int = 0


class ProbabilityModel:
    def __init__(self):
        self.btc_open = 0.0
        self.prices = []
        self.ewma_var = 0.0
        self.ewma_initialized = False
        
    def new_window(self, open_price: float):
        self.btc_open = open_price
        self.prices = [open_price]
        self.ewma_var = 0.0
        self.ewma_initialized = False
        
    def on_price(self, price: float):
        if price <= 0:
            return
        self.prices.append(price)
        if len(self.prices) >= 2:
            self._update_ewma()
            
    def _update_ewma(self):
        p_now = self.prices[-1]
        p_prev = self.prices[-2]
        if p_prev <= 0:
            return
        ret = (p_now - p_prev) / p_prev
        ret_sq = ret * ret
        if not self.ewma_initialized:
            self.ewma_var = ret_sq
            self.ewma_initialized = True
        else:
            self.ewma_var = 0.94 * self.ewma_var + 0.06 * ret_sq
    
    def get_delta_bps(self) -> float:
        if self.btc_open <= 0 or len(self.prices) == 0:
            return 0.0
        return ((self.prices[-1] - self.btc_open) / self.btc_open) * 10000.0
            
    def calculate_probability(self, time_left_sec: int) -> Tuple[float, float]:
        if self.btc_open <= 0 or len(self.prices) == 0:
            return 0.5, 0.5
            
        btc_current = self.prices[-1]
        delta_bps = ((btc_current - self.btc_open) / self.btc_open) * 10000.0
        
        if time_left_sec <= 0:
            p_up = 1.0 if delta_bps > 0 else 0.0
            return p_up, 1.0 - p_up
            
        sigma_1s = max(0.3, np.sqrt(max(0, self.ewma_var)) * 10000.0)
        t_left = max(1.0, float(time_left_sec))
        sigma_remaining = sigma_1s * np.sqrt(t_left)
        sigma_remaining = max(10.0, sigma_remaining)
        
        # NO DRIFT (disabled)
        z = delta_bps / sigma_remaining
        
        p_up = norm.cdf(z)
        p_up = np.clip(p_up, 0.01, 0.99)
        
        return p_up, 1.0 - p_up


def fetch_historical_data(days: int = 22) -> pd.DataFrame:
    print(f"📡 Fetching {days} days of BTC 1-minute data...")
    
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
        
        response = requests.get(url, params=params)
        data = response.json()
        
        if not data:
            break
            
        df = pd.DataFrame(data, columns=[
            'timestamp', 'open', 'high', 'low', 'close', 'volume',
            'close_time', 'quote_volume', 'trades', 'taker_buy_base',
            'taker_buy_quote', 'ignore'
        ])
        
        df['timestamp'] = pd.to_datetime(df['timestamp'], unit='ms')
        df['close'] = df['close'].astype(float)
        
        all_data.append(df[['timestamp', 'close']])
        end_time = start_time
        
        if (i + 1) % 10 == 0:
            print(f"   Batch {i+1}/{num_requests}")
        time.sleep(0.1)
        
    full_df = pd.concat(all_data, ignore_index=True)
    full_df = full_df.sort_values('timestamp').reset_index(drop=True)
    full_df = full_df.drop_duplicates(subset='timestamp')
    
    print(f"✅ Total: {len(full_df)} candles (~{len(full_df)//15} windows)")
    return full_df


def simulate_lagged_market_price(fair_prob: float, time_elapsed_sec: int, 
                                  price_history: List[float], side: str) -> Tuple[float, float]:
    """
    Simulate Polymarket prices that LAG behind fair value.
    Returns (ask, bid) for the given side.
    
    Key insight: Market makers don't update instantly, creating arb opportunities.
    """
    # Get lagged fair value (what market was showing ~30s ago)
    lag_index = max(0, len(price_history) - 1 - (PRICE_LAG_SECONDS // 60))
    if lag_index < len(price_history) - 1:
        lagged_prob = price_history[lag_index] if price_history else fair_prob
    else:
        lagged_prob = fair_prob
    
    # Add random noise (market is noisy)
    noise = np.random.normal(0, PRICE_NOISE_STD)
    
    # Add systematic mispricing (sometimes market is just wrong)
    mispricing = np.random.uniform(-MARKET_INEFFICIENCY, MARKET_INEFFICIENCY)
    
    # Combine: lagged value + noise + mispricing
    base_price = lagged_prob * 0.7 + fair_prob * 0.3  # 70% lagged, 30% current
    market_mid = np.clip(base_price + noise + mispricing, 0.05, 0.95)
    
    # Spread narrows over time
    time_pct = min(1.0, time_elapsed_sec / WINDOW_DURATION_SEC)
    spread = max(0.01, 0.03 * (1.0 - time_pct * 0.7))  # 3% → 1% spread
    
    if side == "UP":
        ask = min(0.99, market_mid + spread / 2)
        bid = max(0.01, market_mid - spread / 2)
    else:
        # DOWN is inverse
        down_mid = 1.0 - market_mid
        ask = min(0.99, down_mid + spread / 2)
        bid = max(0.01, down_mid - spread / 2)
        
    return ask, bid


def run_backtest(df: pd.DataFrame) -> BacktestState:
    """Run realistic backtest with market lag simulation"""
    
    state = BacktestState()
    model = ProbabilityModel()
    
    df['window_start'] = df['timestamp'].dt.floor('15min')
    windows = df.groupby('window_start')
    
    total_windows = len(windows)
    print(f"\n🚀 Running backtest on {total_windows} windows...")
    print(f"   Starting balance: ${state.balance:.2f}")
    print(f"   Config: MIN_PROB={MIN_PROB_TO_TRADE*100}%, MAX_PRICE=${MAX_ENTRY_PRICE}, STOP={STOP_LOSS_PCT*100}%")
    
    np.random.seed(42)  # Reproducibility
    
    for window_idx, (window_start, window_df) in enumerate(windows):
        if len(window_df) < 10:
            continue
            
        prices = window_df['close'].tolist()
        btc_open = prices[0]
        btc_close = prices[-1]
        actual_outcome = "UP" if btc_close > btc_open else "DOWN"
        
        model.new_window(btc_open)
        state.current_trade = None
        
        # Track fair value history for lag simulation
        fair_prob_history = []
        
        for minute_idx, btc_price in enumerate(prices):
            model.on_price(btc_price)
            
            time_elapsed_sec = minute_idx * 60
            time_left_sec = max(0, WINDOW_DURATION_SEC - time_elapsed_sec)
            
            p_up, p_down = model.calculate_probability(time_left_sec)
            fair_prob_history.append(p_up)
            
            # Get simulated market prices (with lag)
            up_ask, up_bid = simulate_lagged_market_price(p_up, time_elapsed_sec, fair_prob_history, "UP")
            down_ask, down_bid = simulate_lagged_market_price(1-p_up, time_elapsed_sec, [1-p for p in fair_prob_history], "DOWN")
            
            # ═══════════════════════════════════════════════════════════════════
            # CHECK EXITS
            # ═══════════════════════════════════════════════════════════════════
            if state.current_trade:
                trade = state.current_trade
                hold_time_sec = time_elapsed_sec - trade.entry_time_sec
                
                current_bid = up_bid if trade.side == "UP" else down_bid
                profit_pct = (current_bid - trade.entry_price) / trade.entry_price
                
                # Track high water mark for breakeven stop
                if profit_pct > trade.high_water_mark:
                    trade.high_water_mark = profit_pct
                
                exit_reason = None
                exit_price = current_bid
                
                # PROFIT TAKE at +50% of max potential
                max_potential = (1.0 - trade.entry_price) / trade.entry_price
                if profit_pct >= max_potential * 0.5 and profit_pct > 0.15:
                    exit_reason = "PROFIT_TAKE"
                    state.profit_take_exits += 1
                
                # BREAKEVEN STOP: If we hit +20% then dropped back
                if not exit_reason and trade.high_water_mark >= 0.20:
                    breakeven_price = trade.entry_price * 1.02  # +2% for fees
                    if current_bid <= breakeven_price:
                        exit_reason = "BREAKEVEN_STOP"
                        state.breakeven_exits += 1
                
                # MAX HOLD
                if not exit_reason and hold_time_sec >= MAX_HOLD_SEC:
                    if current_bid >= trade.entry_price * 0.10:
                        exit_reason = "MAX_HOLD"
                        state.max_hold_exits += 1
                        
                # STOP LOSS
                if not exit_reason and hold_time_sec >= MIN_HOLD_BEFORE_STOP:
                    if current_bid <= trade.stop_loss_price:
                        if current_bid >= trade.entry_price * 0.40:  # Not garbage bid
                            exit_reason = "STOP_LOSS"
                            state.stop_loss_exits += 1
                            
                if exit_reason:
                    proceeds = trade.shares * exit_price
                    fee = proceeds * (EXIT_FEE_BPS / 10000)
                    pnl = proceeds - trade.cost - fee
                    
                    trade.exit_price = exit_price
                    trade.exit_time_sec = time_elapsed_sec
                    trade.exit_reason = exit_reason
                    trade.pnl = pnl
                    trade.won = (pnl > 0)
                    
                    state.trades.append(trade)
                    state.total_pnl += pnl
                    state.balance += pnl
                    
                    if pnl > 0:
                        state.total_wins += 1
                    else:
                        state.total_losses += 1
                        
                    state.current_trade = None
                    
            # ═══════════════════════════════════════════════════════════════════
            # CHECK ENTRY
            # ═══════════════════════════════════════════════════════════════════
            if not state.current_trade and time_elapsed_sec <= TRADING_WINDOW_SEC and time_elapsed_sec >= 60:
                # Minimum 1 minute into window for data
                
                winning_prob = max(p_up, p_down)
                winning_side = "UP" if p_up > p_down else "DOWN"
                
                # Get market price for winning side
                if winning_side == "UP":
                    market_ask = up_ask
                    fair_price = p_up
                else:
                    market_ask = down_ask
                    fair_price = p_down
                
                # CHECK FILTERS
                if winning_prob < MIN_PROB_TO_TRADE:
                    state.skipped_low_prob += 1
                    continue
                    
                if market_ask > MAX_ENTRY_PRICE or market_ask < MIN_TRADEABLE_PRICE:
                    state.skipped_price_range += 1
                    continue
                    
                # Calculate edge
                gross_edge = ((fair_price - market_ask) / market_ask) * 10000
                costs = EXIT_FEE_BPS + 100  # Exit fee + spread estimate
                net_edge = gross_edge - costs
                
                if net_edge < MIN_EDGE_BPS:
                    state.skipped_low_edge += 1
                    continue
                    
                # ═══ ENTRY CONDITIONS MET ═══
                stop_loss_price = market_ask * (1.0 - STOP_LOSS_PCT)
                stop_distance = market_ask - stop_loss_price
                shares = int(MAX_LOSS_PER_TRADE / stop_distance) if stop_distance > 0 else 0
                shares = max(1, min(shares, MAX_SHARES))
                cost = shares * market_ask
                
                state.current_trade = Trade(
                    window_start=window_start,
                    side=winning_side,
                    entry_price=market_ask,
                    entry_time_sec=time_elapsed_sec,
                    shares=shares,
                    cost=cost,
                    stop_loss_price=stop_loss_price,
                    prob_at_entry=winning_prob,
                    btc_delta_at_entry=model.get_delta_bps()
                )
                
        # ═══════════════════════════════════════════════════════════════════
        # WINDOW END - Resolve any open position
        # ═══════════════════════════════════════════════════════════════════
        if state.current_trade:
            trade = state.current_trade
            won = (trade.side == actual_outcome)
            
            if won:
                exit_price = 1.0
                proceeds = trade.shares * exit_price
                fee = proceeds * (EXIT_FEE_BPS / 10000)
                pnl = proceeds - trade.cost - fee
                state.total_wins += 1
            else:
                exit_price = 0.0
                pnl = -trade.cost
                state.total_losses += 1
                
            trade.exit_price = exit_price
            trade.exit_time_sec = WINDOW_DURATION_SEC
            trade.exit_reason = "WINDOW_END_WIN" if won else "WINDOW_END_LOSS"
            trade.pnl = pnl
            trade.won = won
            
            state.trades.append(trade)
            state.total_pnl += pnl
            state.balance += pnl
            state.window_end_exits += 1
            
            state.current_trade = None
            
        # Track drawdown
        if state.balance > state.peak_balance:
            state.peak_balance = state.balance
        drawdown = state.peak_balance - state.balance
        if drawdown > state.max_drawdown:
            state.max_drawdown = drawdown
            
        # Progress
        if (window_idx + 1) % 500 == 0:
            wr = (state.total_wins / max(1, len(state.trades))) * 100
            print(f"   Window {window_idx+1}: Balance=${state.balance:.2f}, Trades={len(state.trades)}, WR={wr:.1f}%")
            
    return state


def print_report(state: BacktestState, total_windows: int):
    """Print comprehensive backtest report"""
    
    n_trades = len(state.trades)
    
    print("\n" + "═" * 80)
    print("  🏆 REALISTIC BACKTEST RESULTS ($1000 Initial) 🏆")
    print("═" * 80)
    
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
        print(f"│  Total Trades:       {n_trades:>10,} ({n_trades/total_windows:.2f}/window){' '*23}│")
        print(f"│  Win Rate:           {win_rate*100:>10.1f}%{' '*42}│")
        print(f"│  Wins:               {state.total_wins:>10,}{' '*42}│")
        print(f"│  Losses:             {state.total_losses:>10,}{' '*42}│")
        print(f"│  Avg Win:            ${avg_win:>+10.2f}{' '*42}│")
        print(f"│  Avg Loss:           ${avg_loss:>+10.2f}{' '*42}│")
        print(f"│  Profit Factor:      {profit_factor:>10.2f}x{' '*42}│")
        print(f"│  Expectancy/Trade:   ${state.total_pnl/n_trades:>+10.2f}{' '*42}│")
        print(f"└{'─'*78}┘")
        
        print(f"\n┌{'─'*78}┐")
        print(f"│{'📋 EXIT BREAKDOWN':^78}│")
        print(f"├{'─'*78}┤")
        print(f"│  Profit Take:        {state.profit_take_exits:>10,}{' '*42}│")
        print(f"│  Breakeven Stop:     {state.breakeven_exits:>10,}{' '*42}│")
        print(f"│  Max Hold:           {state.max_hold_exits:>10,}{' '*42}│")
        print(f"│  Stop Loss:          {state.stop_loss_exits:>10,}{' '*42}│")
        print(f"│  Window End:         {state.window_end_exits:>10,}{' '*42}│")
        print(f"└{'─'*78}┘")
        
        # By entry price
        price_buckets = {}
        for t in state.trades:
            bucket = f"${int(t.entry_price * 10) / 10:.1f}"
            if bucket not in price_buckets:
                price_buckets[bucket] = {'trades': 0, 'wins': 0, 'pnl': 0}
            price_buckets[bucket]['trades'] += 1
            price_buckets[bucket]['pnl'] += t.pnl
            if t.won:
                price_buckets[bucket]['wins'] += 1
                
        print(f"\n┌{'─'*78}┐")
        print(f"│{'📈 BY ENTRY PRICE':^78}│")
        print(f"├{'─'*78}┤")
        print(f"│  {'Price':<10} {'Trades':>8} {'Win%':>8} {'P&L':>12} {'Avg':>12}{' '*22}│")
        
        for price in sorted(price_buckets.keys()):
            b = price_buckets[price]
            wr = (b['wins'] / b['trades']) * 100 if b['trades'] > 0 else 0
            avg = b['pnl'] / b['trades'] if b['trades'] > 0 else 0
            print(f"│  {price:<10} {b['trades']:>8} {wr:>7.1f}% ${b['pnl']:>+10.2f} ${avg:>+10.2f}{' '*22}│")
        print(f"└{'─'*78}┘")
        
        # Last trades
        print(f"\n📜 LAST 20 TRADES:")
        print(f"   {'Side':<6} {'Entry':>7} {'Exit':>7} {'P&L':>10} {'W':>3} {'Reason':<20}")
        print(f"   {'─'*6} {'─'*7} {'─'*7} {'─'*10} {'─'*3} {'─'*20}")
        
        for trade in state.trades[-20:]:
            w = "✓" if trade.won else "✗"
            print(f"   {trade.side:<6} ${trade.entry_price:>5.2f} ${trade.exit_price:>5.2f} ${trade.pnl:>+8.2f} {w:>3} {trade.exit_reason:<20}")
    
    # Trade rejection analysis
    print(f"\n┌{'─'*78}┐")
    print(f"│{'🚫 TRADE REJECTIONS':^78}│")
    print(f"├{'─'*78}┤")
    print(f"│  Low probability:    {state.skipped_low_prob:>10,}{' '*42}│")
    print(f"│  Price out of range: {state.skipped_price_range:>10,}{' '*42}│")
    print(f"│  Low edge:           {state.skipped_low_edge:>10,}{' '*42}│")
    print(f"└{'─'*78}┘")
    
    print("\n" + "═" * 80)
    

def main():
    print("╔══════════════════════════════════════════════════════════════════════════════╗")
    print("║  🏆 REALISTIC BACKTEST WITH MARKET LAG SIMULATION 🏆                         ║")
    print("║  $1000 Initial Balance | 2000+ Windows | Current C++ Strategy                ║")
    print("╚══════════════════════════════════════════════════════════════════════════════╝")
    
    try:
        df = fetch_historical_data(days=22)
    except Exception as e:
        print(f"❌ Failed to fetch data: {e}")
        return
    
    df['window_start'] = df['timestamp'].dt.floor('15min')
    total_windows = len(df.groupby('window_start'))
    
    state = run_backtest(df)
    print_report(state, total_windows)
    
    # Save results
    output = {
        'config': {
            'min_prob': MIN_PROB_TO_TRADE,
            'min_price': MIN_TRADEABLE_PRICE,
            'max_price': MAX_ENTRY_PRICE,
            'stop_loss_pct': STOP_LOSS_PCT,
            'max_hold_sec': MAX_HOLD_SEC,
            'min_edge_bps': MIN_EDGE_BPS
        },
        'results': {
            'total_trades': len(state.trades),
            'wins': state.total_wins,
            'losses': state.total_losses,
            'win_rate': state.total_wins / len(state.trades) if state.trades else 0,
            'total_pnl': state.total_pnl,
            'final_balance': state.balance,
            'max_drawdown': state.max_drawdown,
            'return_pct': (state.total_pnl / state.initial_balance) * 100,
            'profit_factor': sum(t.pnl for t in state.trades if t.won) / abs(sum(t.pnl for t in state.trades if not t.won)) if sum(t.pnl for t in state.trades if not t.won) != 0 else 0
        }
    }
    
    with open('realistic_backtest_results.json', 'w') as f:
        json.dump(output, f, indent=2)
    print(f"\n📁 Results saved to realistic_backtest_results.json")


if __name__ == "__main__":
    main()
