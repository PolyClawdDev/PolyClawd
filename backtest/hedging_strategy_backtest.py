#!/usr/bin/env python3
"""
HEDGING STRATEGY BACKTEST
=========================
Tests the "Hedge on Drawdown + Sell Loser, Run Winner" strategy.

Instead of stop loss, when losing 30%+:
1. Buy the opposite side to hedge
2. When winner > $0.75 and loser < $0.30: Sell the loser
3. Let the winner run to $0.90+ or resolution

This should turn big losses into small losses or profits!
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
# STRATEGY PARAMETERS
# ═══════════════════════════════════════════════════════════════════════════════
MIN_PROB_TO_TRADE = 0.55      # Trade when P(side) >= 55%
MIN_TRADEABLE_PRICE = 0.30    # Don't trade below $0.30
MAX_TRADEABLE_PRICE = 0.71    # Don't trade above $0.71
MIN_EDGE_CENTS = 0.02         # 2 cents minimum edge

# HEDGING PARAMETERS
HEDGE_TRIGGER_LOSS_PCT = 0.30  # Hedge when losing 30%
HEDGE_MAX_PRICE = 0.85         # Max price to pay for hedge
HEDGE_MIN_PRICE = 0.25         # Min price for hedge

# SELL LOSER, RUN WINNER
WINNER_THRESHOLD = 0.75        # Sell loser when winner >= $0.75
LOSER_THRESHOLD = 0.30         # Sell loser when loser <= $0.30
WINNER_PROFIT_TAKE = 0.90      # Take profit on winner at $0.90

# NORMAL EXIT (if not hedged)
PARTIAL_TAKE_PCT = 0.04        # Take 50% at +4%
FULL_TAKE_PCT = 0.06           # Take remaining at +6%
STOP_LOSS_PCT = 0.08           # 8% stop loss (fallback if can't hedge)

# Fees
ENTRY_FEE_BPS = 0
EXIT_FEE_BPS = 200

# Position sizing
MAX_LOSS_PER_TRADE = 120.0
MAX_SHARES = 1500
MAX_POSITION_USDC = 500.0

# Timing
WINDOW_DURATION_SEC = 900
MIN_TIME_IN_WINDOW = 30
EXIT_DEADLINE_SEC = 90
TRADE_COOLDOWN_SEC = 5


@dataclass
class Position:
    side: str
    entry_price: float
    entry_time_sec: int
    shares: int
    cost: float
    is_hedged: bool = False
    partial_taken: bool = False
    partial_pnl: float = 0.0


@dataclass
class Trade:
    window_start: datetime
    side: str
    entry_price: float
    shares: int
    cost: float
    exit_price: float = 0.0
    exit_reason: str = ""
    pnl: float = 0.0
    won: bool = False
    was_hedged: bool = False


@dataclass 
class BacktestState:
    initial_balance: float = 1000.0
    balance: float = 1000.0
    trades: List[Trade] = field(default_factory=list)
    
    up_position: Optional[Position] = None
    down_position: Optional[Position] = None
    last_trade_time_sec: int = -1000
    
    total_wins: int = 0
    total_losses: int = 0
    
    # Exit types
    profit_takes: int = 0
    stop_losses: int = 0
    hedges_placed: int = 0
    losers_salvaged: int = 0
    winners_cashed: int = 0
    resolution_exits: int = 0
    
    total_pnl: float = 0.0
    max_drawdown: float = 0.0
    peak_balance: float = 1000.0
    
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
        
        z = delta_bps / sigma_remaining
        p_up = norm.cdf(z)
        p_up = np.clip(p_up, 0.01, 0.99)
        
        return p_up, 1.0 - p_up


def fetch_historical_data(days: int = 11) -> pd.DataFrame:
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


def simulate_market_price(fair_prob: float, side: str) -> Tuple[float, float]:
    noise = np.random.normal(0, 0.02)
    mispricing = np.random.uniform(-0.03, 0.03)
    
    base_price = fair_prob + noise + mispricing
    market_mid = np.clip(base_price, 0.05, 0.95)
    
    spread = 0.02
    
    if side == "UP":
        ask = min(0.99, market_mid + spread / 2)
        bid = max(0.01, market_mid - spread / 2)
    else:
        down_mid = 1.0 - market_mid
        ask = min(0.99, down_mid + spread / 2)
        bid = max(0.01, down_mid - spread / 2)
        
    return ask, bid


def run_backtest(df: pd.DataFrame) -> BacktestState:
    """Run backtest with hedging strategy"""
    
    state = BacktestState()
    model = ProbabilityModel()
    
    df['window_start'] = df['timestamp'].dt.floor('15min')
    windows = df.groupby('window_start')
    
    total_windows = len(windows)
    print(f"\n🚀 Running HEDGING STRATEGY backtest on {total_windows} windows...")
    print(f"   Starting balance: ${state.balance:.2f}")
    print(f"   Hedge trigger: -{HEDGE_TRIGGER_LOSS_PCT*100}% loss")
    print(f"   Sell loser when: winner >= ${WINNER_THRESHOLD}, loser <= ${LOSER_THRESHOLD}")
    
    np.random.seed(42)
    
    for window_idx, (window_start, window_df) in enumerate(windows):
        if len(window_df) < 10:
            continue
            
        prices = window_df['close'].tolist()
        btc_open = prices[0]
        btc_close = prices[-1]
        actual_outcome = "UP" if btc_close >= btc_open else "DOWN"
        
        model.new_window(btc_open)
        state.up_position = None
        state.down_position = None
        state.last_trade_time_sec = -1000
        
        for second in range(0, WINDOW_DURATION_SEC, 5):
            minute_idx = min(second // 60, len(prices) - 1)
            btc_price = prices[minute_idx] + np.random.normal(0, prices[minute_idx] * 0.0001)
            
            model.on_price(btc_price)
            
            time_elapsed_sec = second
            time_left_sec = max(0, WINDOW_DURATION_SEC - time_elapsed_sec)
            
            p_up, p_down = model.calculate_probability(time_left_sec)
            
            up_ask, up_bid = simulate_market_price(p_up, "UP")
            down_ask, down_bid = simulate_market_price(1-p_up, "DOWN")
            
            # ═══════════════════════════════════════════════════════════════════
            # CHECK HEDGED POSITIONS: "Sell Loser, Run Winner"
            # ═══════════════════════════════════════════════════════════════════
            if state.up_position and state.down_position:
                # We have both sides - check for salvage opportunity
                up_price = up_bid
                down_price = down_bid
                
                up_is_winner = up_price > down_price
                winner_price = up_price if up_is_winner else down_price
                loser_price = down_price if up_is_winner else up_price
                winner_side = "UP" if up_is_winner else "DOWN"
                loser_side = "DOWN" if up_is_winner else "UP"
                
                # SALVAGE TRIGGER: Winner >= $0.75 AND Loser <= $0.30
                if winner_price >= WINNER_THRESHOLD and loser_price <= LOSER_THRESHOLD:
                    # Sell the loser!
                    loser_pos = state.down_position if up_is_winner else state.up_position
                    loser_proceeds = loser_pos.shares * loser_price
                    loser_fee = loser_proceeds * (EXIT_FEE_BPS / 10000)
                    loser_pnl = loser_proceeds - loser_pos.cost - loser_fee
                    
                    state.trades.append(Trade(
                        window_start=window_start,
                        side=loser_side,
                        entry_price=loser_pos.entry_price,
                        shares=loser_pos.shares,
                        cost=loser_pos.cost,
                        exit_price=loser_price,
                        exit_reason="SALVAGE_LOSER",
                        pnl=loser_pnl,
                        won=False,
                        was_hedged=True
                    ))
                    
                    state.total_pnl += loser_pnl
                    state.balance += loser_pnl
                    state.losers_salvaged += 1
                    
                    # Clear loser position
                    if up_is_winner:
                        state.down_position = None
                        state.up_position.is_hedged = False
                    else:
                        state.up_position = None
                        state.down_position.is_hedged = False
                        
                # WINNER PROFIT TAKE at $0.90
                elif winner_price >= WINNER_PROFIT_TAKE:
                    # Exit both - winner at profit, loser salvaged
                    winner_pos = state.up_position if up_is_winner else state.down_position
                    loser_pos = state.down_position if up_is_winner else state.up_position
                    
                    # Winner
                    winner_proceeds = winner_pos.shares * winner_price
                    winner_fee = winner_proceeds * (EXIT_FEE_BPS / 10000)
                    winner_pnl = winner_proceeds - winner_pos.cost - winner_fee
                    
                    # Loser (salvage)
                    loser_proceeds = loser_pos.shares * loser_price
                    loser_fee = loser_proceeds * (EXIT_FEE_BPS / 10000)
                    loser_pnl = loser_proceeds - loser_pos.cost - loser_fee
                    
                    total_pnl = winner_pnl + loser_pnl
                    
                    state.trades.append(Trade(
                        window_start=window_start,
                        side=winner_side,
                        entry_price=winner_pos.entry_price,
                        shares=winner_pos.shares,
                        cost=winner_pos.cost,
                        exit_price=winner_price,
                        exit_reason="HEDGE_WIN",
                        pnl=total_pnl,
                        won=(total_pnl > 0),
                        was_hedged=True
                    ))
                    
                    state.total_pnl += total_pnl
                    state.balance += total_pnl
                    state.winners_cashed += 1
                    
                    if total_pnl > 0:
                        state.total_wins += 1
                    else:
                        state.total_losses += 1
                    
                    state.up_position = None
                    state.down_position = None
                    
            # ═══════════════════════════════════════════════════════════════════
            # CHECK SINGLE POSITIONS: Normal exits OR trigger hedge
            # ═══════════════════════════════════════════════════════════════════
            for pos, bid, other_ask, other_side in [
                (state.up_position, up_bid, down_ask, "DOWN"),
                (state.down_position, down_bid, up_ask, "UP")
            ]:
                if not pos or pos.is_hedged:
                    continue
                    
                current_bid = bid
                profit_pct = (current_bid - pos.entry_price) / pos.entry_price
                loss_pct = (pos.entry_price - current_bid) / pos.entry_price
                
                exit_reason = None
                exit_price = current_bid
                
                # PROFIT TAKE at +6%
                if profit_pct >= FULL_TAKE_PCT:
                    exit_reason = "PROFIT_TAKE"
                    state.profit_takes += 1
                    
                # HEDGE TRIGGER at -30%
                elif loss_pct >= HEDGE_TRIGGER_LOSS_PCT:
                    # Can we hedge?
                    hedge_price = other_ask
                    if HEDGE_MIN_PRICE <= hedge_price <= HEDGE_MAX_PRICE:
                        # Place hedge!
                        hedge_shares = pos.shares
                        hedge_cost = hedge_shares * hedge_price
                        
                        if hedge_cost <= MAX_POSITION_USDC:
                            hedge_pos = Position(
                                side=other_side,
                                entry_price=hedge_price,
                                entry_time_sec=time_elapsed_sec,
                                shares=hedge_shares,
                                cost=hedge_cost,
                                is_hedged=True
                            )
                            
                            if other_side == "UP":
                                state.up_position = hedge_pos
                            else:
                                state.down_position = hedge_pos
                                
                            pos.is_hedged = True
                            state.hedges_placed += 1
                            continue  # Don't exit, we're hedged!
                    
                    # Can't hedge - take stop loss
                    if current_bid >= pos.entry_price * 0.40:
                        exit_reason = "STOP_LOSS"
                        state.stop_losses += 1
                        
                if exit_reason:
                    proceeds = pos.shares * exit_price
                    fee = proceeds * (EXIT_FEE_BPS / 10000)
                    pnl = proceeds - pos.cost - fee + pos.partial_pnl
                    
                    state.trades.append(Trade(
                        window_start=window_start,
                        side=pos.side,
                        entry_price=pos.entry_price,
                        shares=pos.shares,
                        cost=pos.cost,
                        exit_price=exit_price,
                        exit_reason=exit_reason,
                        pnl=pnl,
                        won=(pnl > 0),
                        was_hedged=False
                    ))
                    
                    state.total_pnl += pnl
                    state.balance += pnl
                    state.last_trade_time_sec = time_elapsed_sec
                    
                    if pnl > 0:
                        state.total_wins += 1
                    else:
                        state.total_losses += 1
                        
                    if pos.side == "UP":
                        state.up_position = None
                    else:
                        state.down_position = None
                        
            # ═══════════════════════════════════════════════════════════════════
            # CHECK ENTRY
            # ═══════════════════════════════════════════════════════════════════
            if not state.up_position and not state.down_position:
                if time_elapsed_sec < MIN_TIME_IN_WINDOW:
                    continue
                if time_left_sec < EXIT_DEADLINE_SEC:
                    continue
                if time_elapsed_sec - state.last_trade_time_sec < TRADE_COOLDOWN_SEC:
                    continue
                
                winning_prob = max(p_up, p_down)
                winning_side = "UP" if p_up > p_down else "DOWN"
                
                if winning_side == "UP":
                    market_ask = up_ask
                    fair_price = p_up
                else:
                    market_ask = down_ask
                    fair_price = p_down
                
                if winning_prob < MIN_PROB_TO_TRADE:
                    state.skipped_low_prob += 1
                    continue
                    
                if market_ask < MIN_TRADEABLE_PRICE or market_ask > MAX_TRADEABLE_PRICE:
                    state.skipped_price_range += 1
                    continue
                    
                edge_cents = fair_price - market_ask
                if edge_cents < MIN_EDGE_CENTS:
                    state.skipped_low_edge += 1
                    continue
                    
                # ENTRY
                stop_distance = market_ask * STOP_LOSS_PCT
                shares = int(MAX_LOSS_PER_TRADE / stop_distance) if stop_distance > 0 else 0
                shares = max(1, min(shares, MAX_SHARES))
                
                cost = shares * market_ask
                if cost > MAX_POSITION_USDC:
                    shares = int(MAX_POSITION_USDC / market_ask)
                    cost = shares * market_ask
                
                new_pos = Position(
                    side=winning_side,
                    entry_price=market_ask,
                    entry_time_sec=time_elapsed_sec,
                    shares=shares,
                    cost=cost
                )
                
                if winning_side == "UP":
                    state.up_position = new_pos
                else:
                    state.down_position = new_pos
                    
                state.last_trade_time_sec = time_elapsed_sec
                
        # ═══════════════════════════════════════════════════════════════════
        # WINDOW END - Resolve remaining positions
        # ═══════════════════════════════════════════════════════════════════
        for pos in [state.up_position, state.down_position]:
            if not pos:
                continue
                
            won = (pos.side == actual_outcome)
            
            if won:
                exit_price = 1.0
                proceeds = pos.shares * exit_price
                fee = proceeds * (EXIT_FEE_BPS / 10000)
                pnl = proceeds - pos.cost - fee + pos.partial_pnl
            else:
                exit_price = 0.0
                pnl = -pos.cost + pos.partial_pnl
                
            state.trades.append(Trade(
                window_start=window_start,
                side=pos.side,
                entry_price=pos.entry_price,
                shares=pos.shares,
                cost=pos.cost,
                exit_price=exit_price,
                exit_reason="RESOLUTION",
                pnl=pnl,
                won=(pnl > 0),
                was_hedged=pos.is_hedged
            ))
            
            state.total_pnl += pnl
            state.balance += pnl
            state.resolution_exits += 1
            
            if pnl > 0:
                state.total_wins += 1
            else:
                state.total_losses += 1
                
        state.up_position = None
        state.down_position = None
            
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
    print("  🛡️ HEDGING STRATEGY BACKTEST RESULTS 🛡️")
    print("═" * 80)
    
    print(f"\n  Strategy: Hedge on Drawdown + Sell Loser, Run Winner")
    print(f"    Hedge Trigger:   -{HEDGE_TRIGGER_LOSS_PCT*100}% loss")
    print(f"    Salvage Trigger: Winner >= ${WINNER_THRESHOLD}, Loser <= ${LOSER_THRESHOLD}")
    print(f"    Winner Take:     @ ${WINNER_PROFIT_TAKE}")
    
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
        
        hedged_trades = [t for t in state.trades if t.was_hedged]
        hedged_pnl = sum(t.pnl for t in hedged_trades)
        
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
        print(f"│{'🛡️ HEDGING STATS':^78}│")
        print(f"├{'─'*78}┤")
        print(f"│  Hedges Placed:      {state.hedges_placed:>10,}{' '*42}│")
        print(f"│  Losers Salvaged:    {state.losers_salvaged:>10,}{' '*42}│")
        print(f"│  Winners Cashed:     {state.winners_cashed:>10,}{' '*42}│")
        print(f"│  Hedged Trades:      {len(hedged_trades):>10,}{' '*42}│")
        print(f"│  Hedged P&L:         ${hedged_pnl:>+10.2f}{' '*42}│")
        print(f"└{'─'*78}┘")
        
        print(f"\n┌{'─'*78}┐")
        print(f"│{'📋 EXIT BREAKDOWN':^78}│")
        print(f"├{'─'*78}┤")
        print(f"│  Profit Takes:       {state.profit_takes:>10,}{' '*42}│")
        print(f"│  Stop Losses:        {state.stop_losses:>10,}{' '*42}│")
        print(f"│  Resolution:         {state.resolution_exits:>10,}{' '*42}│")
        print(f"└{'─'*78}┘")
        
        print(f"\n📜 LAST 20 TRADES:")
        print(f"   {'Side':<6} {'Entry':>7} {'Exit':>7} {'P&L':>10} {'W':>3} {'H':>3} {'Reason':<20}")
        print(f"   {'─'*6} {'─'*7} {'─'*7} {'─'*10} {'─'*3} {'─'*3} {'─'*20}")
        
        for trade in state.trades[-20:]:
            w = "✓" if trade.won else "✗"
            h = "🛡️" if trade.was_hedged else ""
            print(f"   {trade.side:<6} ${trade.entry_price:>5.2f} ${trade.exit_price:>5.2f} ${trade.pnl:>+8.2f} {w:>3} {h:>3} {trade.exit_reason:<20}")
    else:
        print("\n  ❌ NO TRADES EXECUTED")
    
    print("\n" + "═" * 80)
    
    if n_trades > 0:
        print("\n  🎯 STRATEGY VERDICT:")
        if state.total_pnl > 0:
            print(f"    ✅ PROFITABLE: ${state.total_pnl:+.2f} return ({(state.total_pnl/state.initial_balance)*100:+.1f}%)")
        else:
            print(f"    ❌ UNPROFITABLE: ${state.total_pnl:+.2f} loss")
            
        if win_rate >= 0.55:
            print(f"    ✅ WIN RATE: {win_rate*100:.1f}%")
        else:
            print(f"    ⚠️ WIN RATE: {win_rate*100:.1f}%")
            
        if profit_factor >= 1.0:
            print(f"    ✅ PROFIT FACTOR: {profit_factor:.2f}x")
        else:
            print(f"    ❌ PROFIT FACTOR: {profit_factor:.2f}x")
            
        # Compare with baseline
        baseline_avg_loss = -76.78  # From previous backtest
        print(f"\n  📊 HEDGING IMPROVEMENT:")
        print(f"    Baseline Avg Loss:   ${baseline_avg_loss:.2f}")
        print(f"    Hedging Avg Loss:    ${avg_loss:.2f}")
        improvement = ((avg_loss - baseline_avg_loss) / abs(baseline_avg_loss)) * 100
        print(f"    Improvement:         {improvement:+.1f}%")
    
    print("\n" + "═" * 80)


def main():
    print("╔══════════════════════════════════════════════════════════════════════════════╗")
    print("║  🛡️ HEDGING STRATEGY BACKTEST: Sell Loser, Run Winner 🛡️                   ║")
    print("║  $1000 Initial | Hedge at -30% | Salvage loser when winner > $0.75          ║")
    print("╚══════════════════════════════════════════════════════════════════════════════╝")
    
    try:
        df = fetch_historical_data(days=11)
    except Exception as e:
        print(f"❌ Failed to fetch data: {e}")
        return
    
    df['window_start'] = df['timestamp'].dt.floor('15min')
    total_windows = len(df.groupby('window_start'))
    
    state = run_backtest(df)
    print_report(state, total_windows)
    
    with open('hedging_strategy_results.json', 'w') as f:
        json.dump({
            'trades': len(state.trades),
            'win_rate': state.total_wins / len(state.trades) if state.trades else 0,
            'total_pnl': state.total_pnl,
            'hedges_placed': state.hedges_placed,
            'losers_salvaged': state.losers_salvaged
        }, f, indent=2)
    print(f"\n📁 Results saved to hedging_strategy_results.json")


if __name__ == "__main__":
    main()
