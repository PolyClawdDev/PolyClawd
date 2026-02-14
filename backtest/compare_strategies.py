#!/usr/bin/env python3
"""
STRATEGY COMPARISON BACKTEST
============================
Compare different parameter sets to find optimal balance.
Starting balance: $1000, 2000+ historical windows.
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
# COMMON PARAMETERS
# ═══════════════════════════════════════════════════════════════════════════════
STOP_LOSS_PCT = 0.30          # 30% stop loss
MAX_HOLD_SEC = 180            # 3 minute max hold
MIN_HOLD_BEFORE_STOP = 60     # Wait 60s before allowing stop
ENTRY_FEE_BPS = 0             # Maker = 0 fee
EXIT_FEE_BPS = 200            # 2% taker fee on exit
SPREAD_BUFFER_BPS = 100       # Typical spread cost
MAX_LOSS_PER_TRADE = 120.0    # Max $120 loss per trade
WINDOW_DURATION_SEC = 900     # 15 minute windows
TRADING_WINDOW_SEC = 600      # Trade in first 10 minutes
EWMA_LAMBDA_FAST = 0.94
MIN_SIGMA_1S_BPS = 0.3

# ═══════════════════════════════════════════════════════════════════════════════
# STRATEGIES TO TEST
# ═══════════════════════════════════════════════════════════════════════════════
STRATEGIES = [
    {
        "name": "AGGRESSIVE",
        "min_prob": 0.54,
        "min_price": 0.20,
        "max_price": 0.50,
        "min_edge_bps": 50
    },
    {
        "name": "BALANCED", 
        "min_prob": 0.57,
        "min_price": 0.25,
        "max_price": 0.50,
        "min_edge_bps": 75
    },
    {
        "name": "CONSERVATIVE",
        "min_prob": 0.60,
        "min_price": 0.25,
        "max_price": 0.45,
        "min_edge_bps": 100
    },
    {
        "name": "SNIPER",
        "min_prob": 0.65,
        "min_price": 0.20,
        "max_price": 0.35,
        "min_edge_bps": 150
    }
]


@dataclass
class Trade:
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
    won: bool = False
    prob_at_entry: float = 0.0


@dataclass
class BacktestState:
    initial_balance: float = 1000.0
    balance: float = 1000.0
    trades: List[Trade] = field(default_factory=list)
    current_trade: Optional[Trade] = None
    total_wins: int = 0
    total_losses: int = 0
    total_pnl: float = 0.0
    max_drawdown: float = 0.0
    peak_balance: float = 1000.0


class ProbabilityModel:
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
            
    def calculate_probability(self, time_left_sec: int) -> Tuple[float, float]:
        """Returns (p_up, p_down)"""
        if self.btc_open <= 0 or len(self.prices) == 0:
            return 0.5, 0.5
            
        btc_current = self.prices[-1]
        delta_bps = ((btc_current - self.btc_open) / self.btc_open) * 10000.0
        
        if time_left_sec <= 0:
            p_up = 1.0 if delta_bps > 0 else 0.0
            return p_up, 1.0 - p_up
            
        sigma_1s = max(MIN_SIGMA_1S_BPS, np.sqrt(self.ewma_var) * 10000.0)
        t_left = max(1.0, float(time_left_sec))
        sigma_remaining = sigma_1s * np.sqrt(t_left)
        sigma_remaining = max(10.0, sigma_remaining)
        
        # NO DRIFT (disabled in C++)
        z = delta_bps / sigma_remaining
        
        p_up = norm.cdf(z)
        p_up = np.clip(p_up, 0.01, 0.99)
        
        return p_up, 1.0 - p_up


def fetch_historical_data(days: int = 22) -> pd.DataFrame:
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
        
        if (i + 1) % 10 == 0:
            print(f"   Batch {i+1}/{num_requests}")
        time.sleep(0.1)
        
    full_df = pd.concat(all_data, ignore_index=True)
    full_df = full_df.sort_values('timestamp').reset_index(drop=True)
    full_df = full_df.drop_duplicates(subset='timestamp')
    
    print(f"✅ Total: {len(full_df)} candles")
    return full_df


def simulate_market_prices(p_up: float, time_elapsed_sec: int) -> Tuple[float, float, float, float]:
    """Simulate realistic Polymarket prices based on model probability."""
    noise = np.random.normal(0, 0.02)
    time_pct = min(1.0, time_elapsed_sec / WINDOW_DURATION_SEC)
    noise_factor = 1.0 - (time_pct * 0.5)
    effective_noise = noise * noise_factor
    
    up_mid = np.clip(p_up + effective_noise, 0.05, 0.95)
    spread = max(0.01, 0.02 * (1.0 - time_pct))
    up_ask = min(0.99, up_mid + spread / 2)
    up_bid = max(0.01, up_mid - spread / 2)
    
    down_mid = 1.0 - up_mid
    down_ask = min(0.99, down_mid + spread / 2)
    down_bid = max(0.01, down_mid - spread / 2)
    
    return up_ask, up_bid, down_ask, down_bid


def calculate_edge_bps(fair_price: float, market_price: float, spread: float) -> float:
    if market_price <= 0:
        return 0
    gross_edge_bps = ((fair_price - market_price) / market_price) * 10000
    net_edge = gross_edge_bps - ENTRY_FEE_BPS - EXIT_FEE_BPS - (spread / market_price) * 10000 - 90
    return net_edge


def calculate_shares(entry_price: float, stop_loss_price: float) -> int:
    stop_distance = entry_price - stop_loss_price
    if stop_distance <= 0:
        return 0
    shares = int(MAX_LOSS_PER_TRADE / stop_distance)
    return max(1, min(shares, 2000))


def run_backtest(df: pd.DataFrame, strategy: dict) -> BacktestState:
    """Run full trading simulation with given strategy params"""
    
    state = BacktestState()
    model = ProbabilityModel()
    
    MIN_PROB = strategy["min_prob"]
    MIN_PRICE = strategy["min_price"]
    MAX_PRICE = strategy["max_price"]
    MIN_EDGE = strategy["min_edge_bps"]
    
    df['window_start'] = df['timestamp'].dt.floor('15min')
    windows = df.groupby('window_start')
    
    np.random.seed(42)  # Reproducibility
    
    for window_start, window_df in windows:
        if len(window_df) < 10:
            continue
            
        prices = window_df['close'].tolist()
        btc_open = prices[0]
        btc_close = prices[-1]
        actual_outcome = "UP" if btc_close > btc_open else "DOWN"
        
        model.new_window(btc_open)
        state.current_trade = None
        
        for minute_idx, btc_price in enumerate(prices):
            model.on_price(btc_price)
            
            time_elapsed_sec = minute_idx * 60
            time_left_sec = max(0, WINDOW_DURATION_SEC - time_elapsed_sec)
            
            p_up, p_down = model.calculate_probability(time_left_sec)
            up_ask, up_bid, down_ask, down_bid = simulate_market_prices(p_up, time_elapsed_sec)
            
            # CHECK EXITS
            if state.current_trade:
                trade = state.current_trade
                hold_time_sec = time_elapsed_sec - trade.entry_time_sec
                
                current_bid = up_bid if trade.side == "UP" else down_bid
                exit_reason = None
                
                if hold_time_sec >= MAX_HOLD_SEC:
                    if current_bid >= trade.entry_price * 0.10:
                        exit_reason = "MAX_HOLD"
                        
                if not exit_reason and hold_time_sec >= MIN_HOLD_BEFORE_STOP:
                    if current_bid <= trade.stop_loss_price:
                        if current_bid >= trade.entry_price * 0.50:
                            exit_reason = "STOP_LOSS"
                            
                if exit_reason:
                    proceeds = trade.shares * current_bid
                    fee = proceeds * (EXIT_FEE_BPS / 10000)
                    pnl = proceeds - trade.cost - fee
                    
                    trade.exit_price = current_bid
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
                    
            # CHECK ENTRY
            if not state.current_trade and time_elapsed_sec <= TRADING_WINDOW_SEC:
                winning_prob = max(p_up, p_down)
                winning_side = "UP" if p_up > p_down else "DOWN"
                
                if winning_prob < MIN_PROB:
                    continue
                    
                market_price = up_ask if winning_side == "UP" else down_ask
                fair_price = p_up if winning_side == "UP" else p_down
                spread = (up_ask - up_bid) if winning_side == "UP" else (down_ask - down_bid)
                
                if market_price > MAX_PRICE or market_price < MIN_PRICE:
                    continue
                    
                edge_bps = calculate_edge_bps(fair_price, market_price, spread)
                if edge_bps < MIN_EDGE:
                    continue
                    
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
                    prob_at_entry=winning_prob
                )
                
        # WINDOW END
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
            trade.exit_reason = "WINDOW_END"
            trade.pnl = pnl
            trade.won = won
            
            state.trades.append(trade)
            state.total_pnl += pnl
            state.balance += pnl
            
            state.current_trade = None
            
        # Track drawdown
        if state.balance > state.peak_balance:
            state.peak_balance = state.balance
        drawdown = state.peak_balance - state.balance
        if drawdown > state.max_drawdown:
            state.max_drawdown = drawdown
            
    return state


def main():
    print("╔══════════════════════════════════════════════════════════════════════════════╗")
    print("║  🏆 STRATEGY COMPARISON BACKTEST - $1000 Initial, 2000+ Windows 🏆           ║")
    print("╚══════════════════════════════════════════════════════════════════════════════╝")
    
    try:
        df = fetch_historical_data(days=22)
    except Exception as e:
        print(f"❌ Failed to fetch data: {e}")
        return
    
    # Group data into windows
    df['window_start'] = df['timestamp'].dt.floor('15min')
    total_windows = len(df.groupby('window_start'))
    print(f"\n📊 Testing {len(STRATEGIES)} strategies on {total_windows} windows")
    print("═" * 80)
    
    results = []
    
    for strategy in STRATEGIES:
        print(f"\n🔬 Testing: {strategy['name']}")
        print(f"   Min Prob: {strategy['min_prob']*100:.0f}% | Price: ${strategy['min_price']:.2f}-${strategy['max_price']:.2f} | Edge: {strategy['min_edge_bps']}bps")
        
        state = run_backtest(df.copy(), strategy)
        
        n_trades = len(state.trades)
        win_rate = (state.total_wins / n_trades * 100) if n_trades > 0 else 0
        
        results.append({
            "strategy": strategy["name"],
            "trades": n_trades,
            "wins": state.total_wins,
            "losses": state.total_losses,
            "win_rate": win_rate,
            "total_pnl": state.total_pnl,
            "final_balance": state.balance,
            "max_drawdown": state.max_drawdown,
            "return_pct": (state.total_pnl / state.initial_balance) * 100,
            "trades_per_window": n_trades / total_windows
        })
        
        print(f"   → Trades: {n_trades} | WR: {win_rate:.1f}% | P&L: ${state.total_pnl:+.2f}")
    
    # COMPARISON TABLE
    print("\n" + "═" * 80)
    print("  📊 STRATEGY COMPARISON RESULTS")
    print("═" * 80)
    print(f"\n  {'Strategy':<15} {'Trades':>8} {'Win%':>8} {'P&L':>12} {'Return':>10} {'MaxDD':>10} {'Trade/Win':>10}")
    print(f"  {'─'*15} {'─'*8} {'─'*8} {'─'*12} {'─'*10} {'─'*10} {'─'*10}")
    
    for r in results:
        trades_per_win = r["trades"] / max(1, total_windows)
        print(f"  {r['strategy']:<15} {r['trades']:>8} {r['win_rate']:>7.1f}% ${r['total_pnl']:>+10.2f} {r['return_pct']:>+9.1f}% ${r['max_drawdown']:>8.2f} {trades_per_win:>9.2f}")
    
    # Find best strategy
    best_by_pnl = max(results, key=lambda x: x["total_pnl"])
    best_by_wr = max(results, key=lambda x: x["win_rate"] if x["trades"] > 10 else 0)
    best_by_sharpe = max(results, key=lambda x: x["total_pnl"] / max(1, x["max_drawdown"]))
    
    print("\n" + "═" * 80)
    print("  🏆 RECOMMENDATIONS")
    print("═" * 80)
    print(f"\n  Best by P&L:         {best_by_pnl['strategy']} (${best_by_pnl['total_pnl']:+.2f})")
    print(f"  Best Win Rate:       {best_by_wr['strategy']} ({best_by_wr['win_rate']:.1f}%)")
    print(f"  Best Risk-Adjusted:  {best_by_sharpe['strategy']} (P&L/DD ratio)")
    
    # Optimal recommendation
    print("\n  📌 OPTIMAL STRATEGY:")
    
    # Find strategy with best balance of trades and win rate
    scored = [(r, r["trades"] * r["win_rate"] / 100 * (r["total_pnl"] if r["total_pnl"] > 0 else -1)) for r in results]
    best_overall = max(scored, key=lambda x: x[1])[0]
    
    print(f"     {best_overall['strategy']}")
    print(f"     - {best_overall['trades']} trades over {total_windows} windows")
    print(f"     - {best_overall['win_rate']:.1f}% win rate")
    print(f"     - ${best_overall['total_pnl']:+.2f} profit ({best_overall['return_pct']:+.1f}% return)")
    print(f"     - Max drawdown: ${best_overall['max_drawdown']:.2f}")
    
    print("\n" + "═" * 80)
    
    # Save results
    with open('strategy_comparison_results.json', 'w') as f:
        json.dump(results, f, indent=2)
    print(f"\n📁 Results saved to strategy_comparison_results.json")


if __name__ == "__main__":
    main()
