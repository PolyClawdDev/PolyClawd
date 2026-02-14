#!/usr/bin/env python3
"""
CURRENT STRATEGY BACKTEST (January 2026)
=========================================
Matches the LIVE C++ bot parameters exactly.

Fetches Binance BTC data and simulates 1000+ windows.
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
# CURRENT LIVE PARAMETERS (from directional_engine_v2.cpp)
# ═══════════════════════════════════════════════════════════════════════════════
MIN_PROB_TO_TRADE = 0.55      # Trade when P(side) >= 55%
MIN_TRADEABLE_PRICE = 0.30    # Don't trade below $0.30
MAX_TRADEABLE_PRICE = 0.71    # Don't trade above $0.71
MIN_EDGE_CENTS = 0.02         # 2 cents minimum edge

STOP_LOSS_PCT = 0.08          # 8% stop loss
MAX_HOLD_SEC = 60             # 1 minute max hold
MIN_HOLD_BEFORE_STOP = 10     # Wait 10s before allowing stop

# Fees (Polymarket maker/taker)
ENTRY_FEE_BPS = 0             # Maker = 0
EXIT_FEE_BPS = 200            # 2% taker

# Position sizing
MAX_LOSS_PER_TRADE = 120.0    # $120 max loss per trade
MAX_SHARES = 1500             # Cap at 1500 shares
MAX_POSITION_USDC = 500.0     # $500 max position

# Timing
WINDOW_DURATION_SEC = 900     # 15 minutes
MIN_TIME_IN_WINDOW = 30       # Wait 30s into window
EXIT_DEADLINE_SEC = 90        # Stop trading 90s before end
TRADE_COOLDOWN_SEC = 5        # 5s between trades

# Scale-out profit taking (SCALPER MODE)
PARTIAL_TAKE_PCT = 0.04       # Take 50% profit at +4%
FULL_TAKE_PCT = 0.06          # Take remaining at +6%
BREAKEVEN_TRIGGER = 0.20      # If hit +20%, don't let it become a loss

# Market simulation params
PRICE_LAG_SECONDS = 15        # Market lags fair value by ~15s
PRICE_NOISE_STD = 0.02        # Price noise
MARKET_INEFFICIENCY = 0.03    # Random mispricing


@dataclass
class Trade:
    window_start: datetime
    side: str
    entry_price: float
    entry_time_sec: int
    shares: int
    cost: float
    stop_loss_price: float
    
    partial_taken: bool = False
    partial_pnl: float = 0.0
    high_water_mark: float = 0.0
    
    exit_price: float = 0.0
    exit_time_sec: int = 0
    exit_reason: str = ""
    pnl: float = 0.0
    won: bool = False
    prob_at_entry: float = 0.0


@dataclass 
class BacktestState:
    initial_balance: float = 1000.0
    balance: float = 1000.0
    trades: List[Trade] = field(default_factory=list)
    current_trade: Optional[Trade] = None
    last_trade_time_sec: int = -1000  # For cooldown
    
    total_wins: int = 0
    total_losses: int = 0
    
    # Exit types
    partial_takes: int = 0
    full_takes: int = 0
    breakeven_exits: int = 0
    max_hold_exits: int = 0
    stop_loss_exits: int = 0
    window_end_exits: int = 0
    
    total_pnl: float = 0.0
    max_drawdown: float = 0.0
    peak_balance: float = 1000.0
    
    skipped_low_prob: int = 0
    skipped_price_range: int = 0
    skipped_low_edge: int = 0
    skipped_early_window: int = 0
    skipped_late_window: int = 0
    skipped_cooldown: int = 0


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
        
        # NO DRIFT (neutral model)
        z = delta_bps / sigma_remaining
        
        p_up = norm.cdf(z)
        p_up = np.clip(p_up, 0.01, 0.99)
        
        return p_up, 1.0 - p_up


def fetch_historical_data(days: int = 11) -> pd.DataFrame:
    """Fetch ~1000 windows (11 days × 96 windows/day)"""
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
        
        all_data.append(df[['timestamp', 'close']])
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


def simulate_market_price(fair_prob: float, time_elapsed_sec: int, side: str) -> Tuple[float, float]:
    """Simulate market prices with lag and noise."""
    noise = np.random.normal(0, PRICE_NOISE_STD)
    mispricing = np.random.uniform(-MARKET_INEFFICIENCY, MARKET_INEFFICIENCY)
    
    base_price = fair_prob + noise + mispricing
    market_mid = np.clip(base_price, 0.05, 0.95)
    
    # Spread decreases as window progresses
    time_pct = min(1.0, time_elapsed_sec / WINDOW_DURATION_SEC)
    spread = max(0.01, 0.02 * (1.0 - time_pct * 0.5))
    
    if side == "UP":
        ask = min(0.99, market_mid + spread / 2)
        bid = max(0.01, market_mid - spread / 2)
    else:
        down_mid = 1.0 - market_mid
        ask = min(0.99, down_mid + spread / 2)
        bid = max(0.01, down_mid - spread / 2)
        
    return ask, bid


def run_backtest(df: pd.DataFrame) -> BacktestState:
    """Run backtest with current strategy parameters"""
    
    state = BacktestState()
    model = ProbabilityModel()
    
    df['window_start'] = df['timestamp'].dt.floor('15min')
    windows = df.groupby('window_start')
    
    total_windows = len(windows)
    print(f"\n🚀 Running CURRENT STRATEGY backtest on {total_windows} windows...")
    print(f"   Starting balance: ${state.balance:.2f}")
    print(f"   Config: MIN_PROB={MIN_PROB_TO_TRADE*100}%, PRICE=${MIN_TRADEABLE_PRICE}-${MAX_TRADEABLE_PRICE}")
    print(f"   Scalp: Partial@{PARTIAL_TAKE_PCT*100}%, Full@{FULL_TAKE_PCT*100}%, Stop@{STOP_LOSS_PCT*100}%")
    
    np.random.seed(42)
    
    for window_idx, (window_start, window_df) in enumerate(windows):
        if len(window_df) < 10:
            continue
            
        prices = window_df['close'].tolist()
        btc_open = prices[0]
        btc_close = prices[-1]
        actual_outcome = "UP" if btc_close >= btc_open else "DOWN"
        
        model.new_window(btc_open)
        state.current_trade = None
        state.last_trade_time_sec = -1000
        
        # Simulate second-by-second within window
        for second in range(0, WINDOW_DURATION_SEC, 5):  # 5-second ticks
            minute_idx = min(second // 60, len(prices) - 1)
            btc_price = prices[minute_idx]
            
            # Add some intra-minute noise
            noise = np.random.normal(0, btc_price * 0.0001)
            btc_price += noise
            
            model.on_price(btc_price)
            
            time_elapsed_sec = second
            time_left_sec = max(0, WINDOW_DURATION_SEC - time_elapsed_sec)
            
            p_up, p_down = model.calculate_probability(time_left_sec)
            
            up_ask, up_bid = simulate_market_price(p_up, time_elapsed_sec, "UP")
            down_ask, down_bid = simulate_market_price(1-p_up, time_elapsed_sec, "DOWN")
            
            # ═══════════════════════════════════════════════════════════════════
            # CHECK EXITS
            # ═══════════════════════════════════════════════════════════════════
            if state.current_trade:
                trade = state.current_trade
                hold_time_sec = time_elapsed_sec - trade.entry_time_sec
                
                current_bid = up_bid if trade.side == "UP" else down_bid
                profit_pct = (current_bid - trade.entry_price) / trade.entry_price
                
                # Track high water mark
                if profit_pct > trade.high_water_mark:
                    trade.high_water_mark = profit_pct
                
                exit_reason = None
                exit_price = current_bid
                
                # PARTIAL PROFIT TAKE at +4% (take 50% of position)
                if not trade.partial_taken and profit_pct >= PARTIAL_TAKE_PCT:
                    partial_shares = trade.shares // 2
                    partial_proceeds = partial_shares * current_bid
                    partial_fee = partial_proceeds * (EXIT_FEE_BPS / 10000)
                    partial_cost = partial_shares * trade.entry_price
                    trade.partial_pnl = partial_proceeds - partial_cost - partial_fee
                    trade.partial_taken = True
                    trade.shares -= partial_shares
                    trade.cost -= partial_cost
                    state.partial_takes += 1
                    state.total_pnl += trade.partial_pnl
                    state.balance += trade.partial_pnl
                
                # FULL PROFIT TAKE at +6%
                if profit_pct >= FULL_TAKE_PCT:
                    exit_reason = "PROFIT_TAKE"
                    state.full_takes += 1
                
                # BREAKEVEN STOP
                if not exit_reason and trade.high_water_mark >= BREAKEVEN_TRIGGER:
                    breakeven_price = trade.entry_price * 1.02
                    if current_bid <= breakeven_price:
                        exit_reason = "BREAKEVEN_STOP"
                        state.breakeven_exits += 1
                
                # MAX HOLD (60s)
                if not exit_reason and hold_time_sec >= MAX_HOLD_SEC:
                    if current_bid >= trade.entry_price * 0.10:
                        exit_reason = "MAX_HOLD"
                        state.max_hold_exits += 1
                        
                # STOP LOSS (8%)
                if not exit_reason and hold_time_sec >= MIN_HOLD_BEFORE_STOP:
                    if current_bid <= trade.stop_loss_price:
                        if current_bid >= trade.entry_price * 0.40:
                            exit_reason = "STOP_LOSS"
                            state.stop_loss_exits += 1
                            
                if exit_reason:
                    proceeds = trade.shares * exit_price
                    fee = proceeds * (EXIT_FEE_BPS / 10000)
                    final_pnl = proceeds - trade.cost - fee
                    
                    trade.exit_price = exit_price
                    trade.exit_time_sec = time_elapsed_sec
                    trade.exit_reason = exit_reason
                    trade.pnl = final_pnl + trade.partial_pnl
                    trade.won = (trade.pnl > 0)
                    
                    state.trades.append(trade)
                    state.total_pnl += final_pnl
                    state.balance += final_pnl
                    state.last_trade_time_sec = time_elapsed_sec
                    
                    if trade.pnl > 0:
                        state.total_wins += 1
                    else:
                        state.total_losses += 1
                        
                    state.current_trade = None
                    
            # ═══════════════════════════════════════════════════════════════════
            # CHECK ENTRY
            # ═══════════════════════════════════════════════════════════════════
            if not state.current_trade:
                
                # Wait for MIN_TIME_IN_WINDOW (30s)
                if time_elapsed_sec < MIN_TIME_IN_WINDOW:
                    state.skipped_early_window += 1
                    continue
                
                # Don't trade in last 90s
                if time_left_sec < EXIT_DEADLINE_SEC:
                    state.skipped_late_window += 1
                    continue
                    
                # Trade cooldown (5s)
                if time_elapsed_sec - state.last_trade_time_sec < TRADE_COOLDOWN_SEC:
                    state.skipped_cooldown += 1
                    continue
                
                # Pick the winning side
                winning_prob = max(p_up, p_down)
                winning_side = "UP" if p_up > p_down else "DOWN"
                
                if winning_side == "UP":
                    market_ask = up_ask
                    fair_price = p_up
                else:
                    market_ask = down_ask
                    fair_price = p_down
                
                # FILTER 1: Probability threshold (55%)
                if winning_prob < MIN_PROB_TO_TRADE:
                    state.skipped_low_prob += 1
                    continue
                    
                # FILTER 2: Price range ($0.30 - $0.71)
                if market_ask < MIN_TRADEABLE_PRICE or market_ask > MAX_TRADEABLE_PRICE:
                    state.skipped_price_range += 1
                    continue
                    
                # FILTER 3: Edge check (2 cents minimum)
                edge_cents = fair_price - market_ask
                if edge_cents < MIN_EDGE_CENTS:
                    state.skipped_low_edge += 1
                    continue
                    
                # ENTRY
                stop_loss_price = market_ask * (1.0 - STOP_LOSS_PCT)
                stop_distance = market_ask - stop_loss_price
                shares = int(MAX_LOSS_PER_TRADE / stop_distance) if stop_distance > 0 else 0
                shares = max(1, min(shares, MAX_SHARES))
                
                # Cap by max position
                cost = shares * market_ask
                if cost > MAX_POSITION_USDC:
                    shares = int(MAX_POSITION_USDC / market_ask)
                    cost = shares * market_ask
                
                state.current_trade = Trade(
                    window_start=window_start,
                    side=winning_side,
                    entry_price=market_ask,
                    entry_time_sec=time_elapsed_sec,
                    shares=shares,
                    cost=cost,
                    stop_loss_price=stop_loss_price,
                    prob_at_entry=winning_prob
                )
                state.last_trade_time_sec = time_elapsed_sec
                
        # WINDOW END
        if state.current_trade:
            trade = state.current_trade
            won = (trade.side == actual_outcome)
            
            if won:
                exit_price = 1.0
                proceeds = trade.shares * exit_price
                fee = proceeds * (EXIT_FEE_BPS / 10000)
                final_pnl = proceeds - trade.cost - fee
                state.total_wins += 1
            else:
                exit_price = 0.0
                final_pnl = -trade.cost
                state.total_losses += 1
                
            trade.exit_price = exit_price
            trade.exit_time_sec = WINDOW_DURATION_SEC
            trade.exit_reason = "WINDOW_END"
            trade.pnl = final_pnl + trade.partial_pnl
            trade.won = (trade.pnl > 0)
            
            state.trades.append(trade)
            state.total_pnl += final_pnl
            state.balance += final_pnl
            state.window_end_exits += 1
            
            state.current_trade = None
            
        # Drawdown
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
    print("  🏆 CURRENT STRATEGY BACKTEST RESULTS 🏆")
    print("═" * 80)
    
    print(f"\n  Configuration (matching LIVE bot):")
    print(f"    MIN_PROB:        {MIN_PROB_TO_TRADE*100:.0f}%")
    print(f"    PRICE RANGE:     ${MIN_TRADEABLE_PRICE:.2f} - ${MAX_TRADEABLE_PRICE:.2f}")
    print(f"    MIN_EDGE:        {MIN_EDGE_CENTS*100:.0f}¢")
    print(f"    STOP LOSS:       {STOP_LOSS_PCT*100:.0f}%")
    print(f"    MAX HOLD:        {MAX_HOLD_SEC}s")
    print(f"    SCALE-OUT:       Partial@{PARTIAL_TAKE_PCT*100}%, Full@{FULL_TAKE_PCT*100}%")
    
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
        print(f"│  Total Windows:      {total_windows:>10,}{' '*42}│")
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
        print(f"│  Partial Takes:      {state.partial_takes:>10,}{' '*42}│")
        print(f"│  Full Profit Take:   {state.full_takes:>10,}{' '*42}│")
        print(f"│  Breakeven Stop:     {state.breakeven_exits:>10,}{' '*42}│")
        print(f"│  Max Hold:           {state.max_hold_exits:>10,}{' '*42}│")
        print(f"│  Stop Loss:          {state.stop_loss_exits:>10,}{' '*42}│")
        print(f"│  Window End:         {state.window_end_exits:>10,}{' '*42}│")
        print(f"└{'─'*78}┘")
        
        # Last trades
        print(f"\n📜 LAST 20 TRADES:")
        print(f"   {'Side':<6} {'Entry':>7} {'Exit':>7} {'P&L':>10} {'W':>3} {'Reason':<20}")
        print(f"   {'─'*6} {'─'*7} {'─'*7} {'─'*10} {'─'*3} {'─'*20}")
        
        for trade in state.trades[-20:]:
            w = "✓" if trade.won else "✗"
            print(f"   {trade.side:<6} ${trade.entry_price:>5.2f} ${trade.exit_price:>5.2f} ${trade.pnl:>+8.2f} {w:>3} {trade.exit_reason:<20}")
    else:
        print("\n  ❌ NO TRADES EXECUTED")
    
    print(f"\n┌{'─'*78}┐")
    print(f"│{'🚫 TRADE REJECTIONS':^78}│")
    print(f"├{'─'*78}┤")
    print(f"│  Early in window:    {state.skipped_early_window:>10,}{' '*42}│")
    print(f"│  Late in window:     {state.skipped_late_window:>10,}{' '*42}│")
    print(f"│  Cooldown:           {state.skipped_cooldown:>10,}{' '*42}│")
    print(f"│  Low probability:    {state.skipped_low_prob:>10,}{' '*42}│")
    print(f"│  Price out of range: {state.skipped_price_range:>10,}{' '*42}│")
    print(f"│  Low edge:           {state.skipped_low_edge:>10,}{' '*42}│")
    print(f"└{'─'*78}┘")
    
    print("\n" + "═" * 80)
    
    # VERDICT
    if n_trades > 0:
        print("\n  🎯 STRATEGY VERDICT:")
        if state.total_pnl > 0:
            print(f"    ✅ PROFITABLE: ${state.total_pnl:+.2f} return ({(state.total_pnl/state.initial_balance)*100:+.1f}%)")
        else:
            print(f"    ❌ UNPROFITABLE: ${state.total_pnl:+.2f} loss ({(state.total_pnl/state.initial_balance)*100:+.1f}%)")
            
        if win_rate >= 0.60:
            print(f"    ✅ EXCELLENT WIN RATE: {win_rate*100:.1f}%")
        elif win_rate >= 0.50:
            print(f"    ✅ SOLID WIN RATE: {win_rate*100:.1f}%")
        else:
            print(f"    ⚠️  WIN RATE: {win_rate*100:.1f}% (needs improvement)")
            
        if profit_factor >= 1.5:
            print(f"    ✅ GOOD RISK/REWARD: {profit_factor:.2f}x profit factor")
        elif profit_factor >= 1.0:
            print(f"    ⚠️  MARGINAL: {profit_factor:.2f}x profit factor (aim for 1.5+)")
        else:
            print(f"    ❌ NEGATIVE EXPECTANCY: {profit_factor:.2f}x profit factor")
    
    print("\n" + "═" * 80)


def main():
    print("╔══════════════════════════════════════════════════════════════════════════════╗")
    print("║  🏆 CURRENT STRATEGY BACKTEST (Matching LIVE Bot Parameters) 🏆             ║")
    print("║  $1000 Initial | Price=$0.30-$0.71 | MIN_PROB=55% | Scalp@4%/6%             ║")
    print("╚══════════════════════════════════════════════════════════════════════════════╝")
    
    try:
        # Fetch ~1000 windows (11 days)
        df = fetch_historical_data(days=11)
    except Exception as e:
        print(f"❌ Failed to fetch data: {e}")
        return
    
    df['window_start'] = df['timestamp'].dt.floor('15min')
    total_windows = len(df.groupby('window_start'))
    
    state = run_backtest(df)
    print_report(state, total_windows)
    
    # Save
    results = {
        'config': {
            'min_prob': MIN_PROB_TO_TRADE,
            'min_price': MIN_TRADEABLE_PRICE,
            'max_price': MAX_TRADEABLE_PRICE,
            'min_edge_cents': MIN_EDGE_CENTS,
            'stop_loss': STOP_LOSS_PCT,
            'partial_take': PARTIAL_TAKE_PCT,
            'full_take': FULL_TAKE_PCT,
            'max_hold_sec': MAX_HOLD_SEC
        },
        'results': {
            'total_windows': total_windows,
            'trades': len(state.trades),
            'win_rate': state.total_wins / len(state.trades) if state.trades else 0,
            'total_pnl': state.total_pnl,
            'max_drawdown': state.max_drawdown,
            'profit_factor': (sum(t.pnl for t in state.trades if t.won) / 
                             abs(sum(t.pnl for t in state.trades if not t.won))) if state.trades else 0
        }
    }
    
    with open('current_strategy_results.json', 'w') as f:
        json.dump(results, f, indent=2)
    print(f"\n📁 Results saved to current_strategy_results.json")


if __name__ == "__main__":
    main()
