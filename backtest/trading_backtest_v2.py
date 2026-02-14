#!/usr/bin/env python3
"""
TRADING STRATEGY BACKTESTER v2.0
================================
EXACT match to current C++ directional_engine_v2.cpp config.
Simulates 1000+ historical windows with real trading logic.

Author: World's Best Analyst Mode 🏆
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
# EXACT PARAMETERS FROM C++ directional_engine_v2.cpp
# ═══════════════════════════════════════════════════════════════════════════════

# Entry conditions (MUST match C++ - UPDATED 2026-01-08)
MIN_PROB_TO_TRADE = 0.60      # Only trade when model >60% confident (was 57%)
MIN_TRADEABLE_PRICE = 0.25    # Don't buy below $0.25
MAX_ENTRY_PRICE = 0.40        # Don't buy above $0.40 (was 0.60 - stay far from 50/50)
MIN_EDGE_BPS = 100            # Need 100+ bps edge after costs (was 50)

# Exit conditions
STOP_LOSS_PCT = 0.30          # 30% stop loss (current config)
MAX_HOLD_SEC = 180            # 3 minute max hold
MIN_HOLD_BEFORE_STOP = 60     # Wait 60s before allowing stop loss

# Costs (Polymarket)
ENTRY_FEE_BPS = 0             # Maker = 0 fee
EXIT_FEE_BPS = 200            # 2% taker fee on exit
SPREAD_BUFFER_BPS = 100       # Typical spread cost

# Position sizing
MAX_LOSS_PER_TRADE = 120.0    # Max $120 loss per trade

# Window timing
WINDOW_DURATION_SEC = 900     # 15 minute windows
TRADING_WINDOW_SEC = 600      # Trade in first 10 minutes

# Probability model constants
EWMA_LAMBDA_FAST = 0.94
MIN_SIGMA_1S_BPS = 0.3


@dataclass
class Trade:
    """Single trade record"""
    window_start: datetime
    side: str
    entry_price: float
    entry_time_sec: int
    shares: int
    cost: float
    stop_loss_price: float
    
    exit_price: float = 0.0
    exit_time_sec: int = 0
    exit_reason: str = ""
    pnl: float = 0.0
    gross_pnl: float = 0.0
    fees: float = 0.0
    won: bool = False
    
    prob_at_entry: float = 0.0
    edge_bps: float = 0.0
    btc_open: float = 0.0
    btc_at_entry: float = 0.0
    btc_close: float = 0.0


@dataclass
class BacktestState:
    """Full backtest state"""
    initial_balance: float = 1000.0
    balance: float = 1000.0
    trades: List[Trade] = field(default_factory=list)
    current_trade: Optional[Trade] = None
    
    # Stats
    total_wins: int = 0
    total_losses: int = 0
    stop_loss_exits: int = 0
    max_hold_exits: int = 0
    window_end_exits: int = 0
    
    total_pnl: float = 0.0
    max_drawdown: float = 0.0
    peak_balance: float = 1000.0
    
    # By price bucket
    trades_by_price_bucket: dict = field(default_factory=dict)
    
    # No-trade reasons
    skipped_low_prob: int = 0
    skipped_price_too_high: int = 0
    skipped_price_too_low: int = 0
    skipped_low_edge: int = 0
    skipped_already_in_trade: int = 0


class ProbabilityModel:
    """Exact Python replication of C++ probability model"""
    
    def __init__(self):
        self.btc_open = 0.0
        self.prices = []
        self.ewma_var = 0.0
        self.ewma_initialized = False
        
    def new_window(self, open_price: float):
        self.btc_open = open_price
        self.prices = [open_price]
        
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
            self.ewma_var = EWMA_LAMBDA_FAST * self.ewma_var + (1 - EWMA_LAMBDA_FAST) * ret_sq
            
    def _estimate_drift(self) -> float:
        if len(self.prices) < 10:
            return 0.0
        lookback = min(10, len(self.prices) - 1)
        total_ret = 0.0
        for i in range(lookback):
            idx = len(self.prices) - 1 - i
            if idx == 0:
                break
            total_ret += (self.prices[idx] - self.prices[idx-1]) / self.prices[idx-1]
        return (total_ret / lookback) * 10000.0  # bps
        
    def calculate_probability(self, time_left_sec: int) -> Tuple[float, float, float]:
        """Returns (p_up, p_down, z_score)"""
        if self.btc_open <= 0 or len(self.prices) == 0:
            return 0.5, 0.5, 0.0
            
        btc_current = self.prices[-1]
        delta_bps = ((btc_current - self.btc_open) / self.btc_open) * 10000.0
        
        if time_left_sec <= 0:
            p_up = 1.0 if delta_bps > 0 else 0.0
            return p_up, 1.0 - p_up, 0.0
            
        sigma_1s = max(MIN_SIGMA_1S_BPS, np.sqrt(self.ewma_var) * 10000.0)
        t_left = max(1.0, float(time_left_sec))
        sigma_remaining = sigma_1s * np.sqrt(t_left)
        sigma_remaining = max(10.0, sigma_remaining)
        
        # DRIFT DISABLED - was causing inverted predictions (fixed 2026-01-08)
        # mu_remaining = self._estimate_drift() * t_left
        mu_remaining = 0.0  # Just use delta, no drift prediction
        z = (delta_bps + mu_remaining) / sigma_remaining
        
        p_up = norm.cdf(z)
        p_up = np.clip(p_up, 0.01, 0.99)
        
        return p_up, 1.0 - p_up, z


def fetch_historical_data(days: int = 14) -> pd.DataFrame:
    """Fetch BTC 1-minute data from Binance"""
    print(f"📡 Fetching {days} days of BTC 1-minute data from Binance...")
    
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
        
        print(f"   Batch {i+1}/{num_requests}: {len(df)} candles")
        time.sleep(0.1)
        
    full_df = pd.concat(all_data, ignore_index=True)
    full_df = full_df.sort_values('timestamp').reset_index(drop=True)
    full_df = full_df.drop_duplicates(subset='timestamp')
    
    print(f"✅ Total: {len(full_df)} candles")
    return full_df


def simulate_market_prices(p_up: float, time_elapsed_sec: int) -> Tuple[float, float, float, float]:
    """
    Simulate realistic Polymarket prices based on model probability.
    Returns: (up_ask, up_bid, down_ask, down_bid)
    
    Key insight: Early in window, prices are noisy. Late, they converge.
    """
    # Base price from probability
    noise = np.random.normal(0, 0.02)  # 2% random noise
    
    # Time factor: more noise early, less late
    time_pct = min(1.0, time_elapsed_sec / WINDOW_DURATION_SEC)
    noise_factor = 1.0 - (time_pct * 0.5)  # Reduce noise over time
    
    effective_noise = noise * noise_factor
    
    # UP market
    up_mid = np.clip(p_up + effective_noise, 0.05, 0.95)
    spread = max(0.01, 0.02 * (1.0 - time_pct))  # Spread narrows over time
    up_ask = min(0.99, up_mid + spread / 2)
    up_bid = max(0.01, up_mid - spread / 2)
    
    # DOWN market (inverse)
    down_mid = 1.0 - up_mid
    down_ask = min(0.99, down_mid + spread / 2)
    down_bid = max(0.01, down_mid - spread / 2)
    
    return up_ask, up_bid, down_ask, down_bid


def calculate_edge_bps(fair_price: float, market_price: float, spread: float) -> float:
    """Calculate edge in basis points after costs"""
    if market_price <= 0:
        return 0
        
    gross_edge_bps = ((fair_price - market_price) / market_price) * 10000
    
    # Subtract costs
    entry_cost = ENTRY_FEE_BPS
    exit_cost = EXIT_FEE_BPS
    spread_cost = (spread / market_price) * 10000
    buffer = 90  # Safety buffer
    
    net_edge = gross_edge_bps - entry_cost - exit_cost - spread_cost - buffer
    return net_edge


def calculate_shares(entry_price: float, stop_loss_price: float) -> int:
    """Size position by max loss"""
    stop_distance = entry_price - stop_loss_price
    if stop_distance <= 0:
        return 0
    
    shares = int(MAX_LOSS_PER_TRADE / stop_distance)
    return max(1, min(shares, 2000))  # Cap at 2000 shares


def run_backtest(df: pd.DataFrame) -> BacktestState:
    """Run full trading simulation"""
    
    state = BacktestState()
    model = ProbabilityModel()
    
    # Group by 15-minute windows
    df['window_start'] = df['timestamp'].dt.floor('15min')
    windows = df.groupby('window_start')
    
    total_windows = len(windows)
    print(f"\n🚀 Running backtest on {total_windows} windows...")
    print(f"   Starting balance: ${state.balance:.2f}")
    print(f"   Config: MIN_PROB={MIN_PROB_TO_TRADE*100}%, STOP={STOP_LOSS_PCT*100}%, MAX_HOLD={MAX_HOLD_SEC}s")
    
    for window_idx, (window_start, window_df) in enumerate(windows):
        if len(window_df) < 10:
            continue
            
        prices = window_df['close'].tolist()
        btc_open = prices[0]
        btc_close = prices[-1]
        actual_outcome = "UP" if btc_close > btc_open else "DOWN"
        
        model.new_window(btc_open)
        state.current_trade = None
        
        # Simulate minute by minute (each candle = 1 minute = 60 seconds)
        for minute_idx, btc_price in enumerate(prices):
            model.on_price(btc_price)
            
            time_elapsed_sec = minute_idx * 60
            time_left_sec = max(0, WINDOW_DURATION_SEC - time_elapsed_sec)
            
            # Get probability
            p_up, p_down, z_score = model.calculate_probability(time_left_sec)
            
            # Simulate market prices
            up_ask, up_bid, down_ask, down_bid = simulate_market_prices(p_up, time_elapsed_sec)
            
            # ═══════════════════════════════════════════════════════════════════
            # CHECK EXITS (if in position)
            # ═══════════════════════════════════════════════════════════════════
            if state.current_trade:
                trade = state.current_trade
                hold_time_sec = time_elapsed_sec - trade.entry_time_sec
                
                # Current price for our side
                if trade.side == "UP":
                    current_bid = up_bid
                else:
                    current_bid = down_bid
                    
                exit_reason = None
                exit_price = current_bid
                
                # Check MAX HOLD (3 min)
                if hold_time_sec >= MAX_HOLD_SEC:
                    # But don't sell at garbage bids
                    if current_bid >= trade.entry_price * 0.10:
                        exit_reason = "MAX_HOLD"
                        state.max_hold_exits += 1
                    # else: hold until resolution
                    
                # Check STOP LOSS
                if not exit_reason and hold_time_sec >= MIN_HOLD_BEFORE_STOP:
                    if current_bid <= trade.stop_loss_price:
                        # Only if bid is valid (not garbage)
                        if current_bid >= trade.entry_price * 0.50:
                            exit_reason = "STOP_LOSS"
                            state.stop_loss_exits += 1
                            
                # Execute exit if triggered
                if exit_reason:
                    proceeds = trade.shares * exit_price
                    fee = proceeds * (EXIT_FEE_BPS / 10000)
                    pnl = proceeds - trade.cost - fee
                    
                    trade.exit_price = exit_price
                    trade.exit_time_sec = time_elapsed_sec
                    trade.exit_reason = exit_reason
                    trade.gross_pnl = proceeds - trade.cost
                    trade.fees = fee
                    trade.pnl = pnl
                    trade.won = (pnl > 0)
                    trade.btc_close = btc_close
                    
                    state.trades.append(trade)
                    state.total_pnl += pnl
                    state.balance += pnl
                    
                    if pnl > 0:
                        state.total_wins += 1
                    else:
                        state.total_losses += 1
                        
                    state.current_trade = None
                    
            # ═══════════════════════════════════════════════════════════════════
            # CHECK ENTRY (if no position)
            # ═══════════════════════════════════════════════════════════════════
            if not state.current_trade and time_elapsed_sec <= TRADING_WINDOW_SEC:
                
                # Determine winning side
                winning_prob = max(p_up, p_down)
                model_says_up = (p_up > p_down)
                winning_side = "UP" if model_says_up else "DOWN"
                
                # Check probability threshold
                if winning_prob < MIN_PROB_TO_TRADE:
                    state.skipped_low_prob += 1
                    continue
                    
                # Get market price for winning side
                if winning_side == "UP":
                    market_price = up_ask  # Pay ask to buy
                    fair_price = p_up
                    spread = up_ask - up_bid
                else:
                    market_price = down_ask
                    fair_price = p_down
                    spread = down_ask - down_bid
                    
                # Check price limits
                if market_price > MAX_ENTRY_PRICE:
                    state.skipped_price_too_high += 1
                    continue
                    
                if market_price < MIN_TRADEABLE_PRICE:
                    state.skipped_price_too_low += 1
                    continue
                    
                # Check edge
                edge_bps = calculate_edge_bps(fair_price, market_price, spread)
                if edge_bps < MIN_EDGE_BPS:
                    state.skipped_low_edge += 1
                    continue
                    
                # ═══ ENTRY CONDITIONS MET ═══
                stop_loss_price = market_price * (1.0 - STOP_LOSS_PCT)
                shares = calculate_shares(market_price, stop_loss_price)
                cost = shares * market_price
                
                state.current_trade = Trade(
                    window_start=window_start,
                    side=winning_side,
                    entry_price=market_price,
                    entry_time_sec=time_elapsed_sec,
                    shares=shares,
                    cost=cost,
                    stop_loss_price=stop_loss_price,
                    prob_at_entry=winning_prob,
                    edge_bps=edge_bps,
                    btc_open=btc_open,
                    btc_at_entry=btc_price
                )
                
        # ═══════════════════════════════════════════════════════════════════
        # END OF WINDOW - Resolve any open position
        # ═══════════════════════════════════════════════════════════════════
        if state.current_trade:
            trade = state.current_trade
            won = (trade.side == actual_outcome)
            
            if won:
                exit_price = 1.0  # Winner pays $1
                proceeds = trade.shares * exit_price
                fee = proceeds * (EXIT_FEE_BPS / 10000)
                pnl = proceeds - trade.cost - fee
                state.total_wins += 1
            else:
                exit_price = 0.0  # Loser pays $0
                proceeds = 0
                fee = 0
                pnl = -trade.cost
                state.total_losses += 1
                
            trade.exit_price = exit_price
            trade.exit_time_sec = WINDOW_DURATION_SEC
            trade.exit_reason = "WINDOW_END_WIN" if won else "WINDOW_END_LOSS"
            trade.gross_pnl = proceeds - trade.cost
            trade.fees = fee
            trade.pnl = pnl
            trade.won = won
            trade.btc_close = btc_close
            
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
        if (window_idx + 1) % 200 == 0:
            wr = (state.total_wins / max(1, len(state.trades))) * 100
            print(f"   Window {window_idx+1}: Balance=${state.balance:.2f}, Trades={len(state.trades)}, WR={wr:.1f}%")
            
    return state


def print_comprehensive_report(state: BacktestState):
    """Print detailed analysis like a world-class analyst"""
    
    n_trades = len(state.trades)
    
    print("\n" + "═" * 80)
    print("  🏆 COMPREHENSIVE TRADING STRATEGY BACKTEST REPORT 🏆")
    print("═" * 80)
    
    print(f"\n┌{'─'*78}┐")
    print(f"│{'CONFIGURATION':^78}│")
    print(f"├{'─'*78}┤")
    print(f"│  MIN_PROB_TO_TRADE:  {MIN_PROB_TO_TRADE*100:.0f}%{' '*52}│")
    print(f"│  PRICE RANGE:        ${MIN_TRADEABLE_PRICE:.2f} - ${MAX_ENTRY_PRICE:.2f}{' '*43}│")
    print(f"│  STOP LOSS:          {STOP_LOSS_PCT*100:.0f}%{' '*52}│")
    print(f"│  MAX HOLD:           {MAX_HOLD_SEC}s{' '*52}│")
    print(f"│  MIN EDGE:           {MIN_EDGE_BPS} bps{' '*49}│")
    print(f"└{'─'*78}┘")
    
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
        total_losses_pnl = sum(t.pnl for t in losses)
        profit_factor = abs(total_wins_pnl / total_losses_pnl) if total_losses_pnl != 0 else float('inf')
        
        print(f"\n┌{'─'*78}┐")
        print(f"│{'📊 TRADE STATISTICS':^78}│")
        print(f"├{'─'*78}┤")
        print(f"│  Total Trades:       {n_trades:>10,}{' '*42}│")
        print(f"│  Win Rate:           {win_rate*100:>10.1f}%{' '*42}│")
        print(f"│  Wins:               {state.total_wins:>10,}{' '*42}│")
        print(f"│  Losses:             {state.total_losses:>10,}{' '*42}│")
        print(f"│  Avg Win:            ${avg_win:>+10.2f}{' '*42}│")
        print(f"│  Avg Loss:           ${avg_loss:>+10.2f}{' '*42}│")
        print(f"│  Profit Factor:      {profit_factor:>10.2f}x{' '*42}│")
        print(f"│  Expectancy/Trade:   ${state.total_pnl/n_trades:>+10.2f}{' '*42}│")
        print(f"└{'─'*78}┘")
        
        print(f"\n┌{'─'*78}┐")
        print(f"│{'📋 EXIT ANALYSIS':^78}│")
        print(f"├{'─'*78}┤")
        print(f"│  Stop Loss Exits:    {state.stop_loss_exits:>10,}{' '*42}│")
        print(f"│  Max Hold Exits:     {state.max_hold_exits:>10,}{' '*42}│")
        print(f"│  Window End Exits:   {state.window_end_exits:>10,}{' '*42}│")
        print(f"└{'─'*78}┘")
        
        # Analyze by entry price bucket
        price_buckets = {}
        for t in state.trades:
            bucket = f"${int(t.entry_price * 10) / 10:.1f}"
            if bucket not in price_buckets:
                price_buckets[bucket] = {'trades': [], 'wins': 0, 'losses': 0, 'pnl': 0}
            price_buckets[bucket]['trades'].append(t)
            price_buckets[bucket]['pnl'] += t.pnl
            if t.won:
                price_buckets[bucket]['wins'] += 1
            else:
                price_buckets[bucket]['losses'] += 1
                
        print(f"\n┌{'─'*78}┐")
        print(f"│{'📈 PERFORMANCE BY ENTRY PRICE':^78}│")
        print(f"├{'─'*78}┤")
        print(f"│  {'Price':<10} {'Trades':>8} {'Wins':>6} {'Losses':>6} {'WR':>8} {'P&L':>12} {'Avg':>10} │")
        print(f"│  {'─'*10} {'─'*8} {'─'*6} {'─'*6} {'─'*8} {'─'*12} {'─'*10} │")
        
        for price in sorted(price_buckets.keys()):
            b = price_buckets[price]
            n = len(b['trades'])
            wr = (b['wins'] / n) * 100 if n > 0 else 0
            avg = b['pnl'] / n if n > 0 else 0
            print(f"│  {price:<10} {n:>8} {b['wins']:>6} {b['losses']:>6} {wr:>7.1f}% ${b['pnl']:>+10.2f} ${avg:>+8.2f} │")
        print(f"└{'─'*78}┘")
        
        # Side analysis
        up_trades = [t for t in state.trades if t.side == "UP"]
        down_trades = [t for t in state.trades if t.side == "DOWN"]
        
        up_wins = sum(1 for t in up_trades if t.won)
        down_wins = sum(1 for t in down_trades if t.won)
        up_pnl = sum(t.pnl for t in up_trades)
        down_pnl = sum(t.pnl for t in down_trades)
        
        print(f"\n┌{'─'*78}┐")
        print(f"│{'📊 PERFORMANCE BY SIDE':^78}│")
        print(f"├{'─'*78}┤")
        n_up = len(up_trades)
        n_down = len(down_trades)
        up_wr = (up_wins/n_up)*100 if n_up > 0 else 0
        down_wr = (down_wins/n_down)*100 if n_down > 0 else 0
        print(f"│  UP:    {n_up:>5} trades | {up_wins:>4} wins | WR: {up_wr:>5.1f}% | P&L: ${up_pnl:>+10.2f}{' '*12}│")
        print(f"│  DOWN:  {n_down:>5} trades | {down_wins:>4} wins | WR: {down_wr:>5.1f}% | P&L: ${down_pnl:>+10.2f}{' '*12}│")
        print(f"└{'─'*78}┘")
        
        # Probability analysis
        print(f"\n┌{'─'*78}┐")
        print(f"│{'🎯 ACCURACY BY PROBABILITY CONFIDENCE':^78}│")
        print(f"├{'─'*78}┤")
        
        prob_buckets = {
            '57-60%': (0.57, 0.60),
            '60-65%': (0.60, 0.65),
            '65-70%': (0.65, 0.70),
            '70-80%': (0.70, 0.80),
            '80%+': (0.80, 1.01)
        }
        
        for label, (low, high) in prob_buckets.items():
            bucket_trades = [t for t in state.trades if low <= t.prob_at_entry < high]
            if bucket_trades:
                bucket_wins = sum(1 for t in bucket_trades if t.won)
                bucket_wr = (bucket_wins / len(bucket_trades)) * 100
                bucket_pnl = sum(t.pnl for t in bucket_trades)
                print(f"│  {label:<8}: {len(bucket_trades):>5} trades | WR: {bucket_wr:>5.1f}% | P&L: ${bucket_pnl:>+10.2f}{' '*18}│")
        print(f"└{'─'*78}┘")
        
    # Skip reasons
    print(f"\n┌{'─'*78}┐")
    print(f"│{'🚫 TRADE REJECTIONS':^78}│")
    print(f"├{'─'*78}┤")
    print(f"│  Low probability (<{MIN_PROB_TO_TRADE*100:.0f}%):  {state.skipped_low_prob:>10,}{' '*34}│")
    print(f"│  Price too high (>${MAX_ENTRY_PRICE:.2f}): {state.skipped_price_too_high:>10,}{' '*35}│")
    print(f"│  Price too low (<${MIN_TRADEABLE_PRICE:.2f}):  {state.skipped_price_too_low:>10,}{' '*35}│")
    print(f"│  Low edge (<{MIN_EDGE_BPS}bps):        {state.skipped_low_edge:>10,}{' '*35}│")
    print(f"└{'─'*78}┘")
    
    # Final verdict
    print("\n" + "═" * 80)
    print("  🏆 STRATEGY VERDICT")
    print("═" * 80)
    
    if n_trades > 0:
        win_rate = state.total_wins / n_trades
        expectancy = state.total_pnl / n_trades
        
        print(f"\n  WIN RATE: {win_rate*100:.1f}%")
        if win_rate >= 0.55:
            print("    ✅ EXCELLENT - Significantly above breakeven")
        elif win_rate >= 0.50:
            print("    ⚠️  MARGINAL - Close to breakeven, profits depend on sizing")
        else:
            print("    ❌ POOR - Below 50%, strategy needs improvement")
            
        print(f"\n  EXPECTANCY: ${expectancy:.2f} per trade")
        if expectancy > 5:
            print("    ✅ STRONG - Each trade adds meaningful value")
        elif expectancy > 0:
            print("    ⚠️  POSITIVE - Making money but could be better")
        else:
            print("    ❌ NEGATIVE - Losing money on average")
            
        print(f"\n  PROFIT FACTOR: {profit_factor:.2f}")
        if profit_factor >= 2.0:
            print("    ✅ EXCELLENT - Wins are 2x+ larger than losses")
        elif profit_factor >= 1.5:
            print("    ⚠️  GOOD - Acceptable risk/reward")
        elif profit_factor >= 1.0:
            print("    ⚠️  MARGINAL - Barely profitable")
        else:
            print("    ❌ LOSING - Losses exceed wins")
            
        # Risk assessment
        risk_ratio = state.max_drawdown / state.initial_balance
        print(f"\n  MAX DRAWDOWN: {risk_ratio*100:.1f}% of capital")
        if risk_ratio < 0.10:
            print("    ✅ LOW RISK - Excellent capital preservation")
        elif risk_ratio < 0.25:
            print("    ⚠️  MODERATE RISK - Acceptable but monitor closely")
        else:
            print("    ❌ HIGH RISK - Consider reducing position sizes")
            
    else:
        print("\n  ❌ NO TRADES - Strategy too conservative or conditions never met")
        
    print("\n" + "═" * 80)
    
    # Show last 15 trades
    print(f"\n📜 LAST 15 TRADES:")
    print(f"   {'Side':<6} {'Entry':>8} {'Exit':>8} {'P&L':>12} {'WR':>5} {'Reason':<15}")
    print(f"   {'─'*6} {'─'*8} {'─'*8} {'─'*12} {'─'*5} {'─'*15}")
    
    for trade in state.trades[-15:]:
        wr_str = "✓" if trade.won else "✗"
        print(f"   {trade.side:<6} ${trade.entry_price:>6.2f} ${trade.exit_price:>6.2f} ${trade.pnl:>+10.2f} {wr_str:>5} {trade.exit_reason:<15}")


def main():
    print("╔══════════════════════════════════════════════════════════════════════════════╗")
    print("║  🏆 TRADING STRATEGY BACKTESTER v2.0 - World's Best Analyst Mode 🏆          ║")
    print("║  Exact replication of C++ directional_engine_v2.cpp logic                    ║")
    print("╚══════════════════════════════════════════════════════════════════════════════╝")
    
    try:
        df = fetch_historical_data(days=22)  # ~2000 windows (96 windows/day)
    except Exception as e:
        print(f"❌ Failed to fetch data: {e}")
        return
        
    state = run_backtest(df)
    print_comprehensive_report(state)
    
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
            'win_rate': state.total_wins / len(state.trades) if state.trades else 0,
            'total_pnl': state.total_pnl,
            'final_balance': state.balance,
            'max_drawdown': state.max_drawdown,
            'return_pct': (state.total_pnl / state.initial_balance) * 100,
            'profit_factor': abs(sum(t.pnl for t in state.trades if t.won) / sum(t.pnl for t in state.trades if not t.won)) if sum(t.pnl for t in state.trades if not t.won) != 0 else 0
        },
        'timestamp': datetime.now().isoformat()
    }
    
    with open('trading_backtest_v2_results.json', 'w') as f:
        json.dump(output, f, indent=2)
    print(f"\n📁 Results saved to trading_backtest_v2_results.json")


if __name__ == "__main__":
    main()

