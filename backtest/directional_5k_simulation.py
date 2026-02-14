#!/usr/bin/env python3
"""
DIRECTIONAL BOT — 5000-TRADE MONTE CARLO SIMULATION
====================================================
Simulates 5000 trades with current live rules and probability-style metrics.
Estimates profitability (%), win rate, profit factor, drawdown, and exit-type distribution.

Rules (matches cpp-bot directional_engine_v2):
- Entry: P(UP) ≥ 55% → UP, P(UP) ≤ 45% → DOWN; max bet $50; entry price $0.25–$0.70
- Profit take: +15% → full close
- Stop loss: −25% (bid ≤ 75% of entry)
- Max hold: 5 min, then resolve at $1 or $0
"""

import numpy as np
from dataclasses import dataclass, field
from typing import List, Tuple
import json
from datetime import datetime

# ═══════════════════════════════════════════════════════════════════════════════
# LIVE PARAMETERS (from directional_engine_v2 + main_directional)
# ═══════════════════════════════════════════════════════════════════════════════
MAX_BET_USDC = 50.0
MIN_ENTRY_PRICE = 0.25
MAX_ENTRY_PRICE = 0.70
PROFIT_TAKE_PCT = 0.15   # +15% → full exit
STOP_LOSS_PCT = 0.25     # −25% loss → stop at 75% of entry
FEE_BPS = 100            # 1% per side ≈ 2% round-trip (conservative)
NUM_TRADES = 5000
INITIAL_CAPITAL = 1000.0  # For % return and drawdown
NUM_SEEDS = 5             # Run multiple seeds for variance

# Outcome probabilities (calibrated: we only enter when signal ≥55% or ≤45%)
# So we have edge: more often hit TP or resolve-win than SL or resolve-loss.
P_HIT_PROFIT_TAKE_FIRST = 0.38   # Hit +15% before stop or expiry
P_HIT_STOP_FIRST = 0.35         # Hit −25% before TP or expiry
P_RESOLVE = 0.27                # Reach 5 min, then binary outcome
P_WIN_AT_RESOLVE = 0.58         # Given we entered on signal, ~58% win at resolution


@dataclass
class SimTrade:
    entry_price: float
    shares: int
    cost_usd: float
    exit_type: str   # "PROFIT_TAKE" | "STOP_LOSS" | "RESOLVE_WIN" | "RESOLVE_LOSS"
    pnl_gross: float
    fee_usd: float
    pnl_net: float
    won: bool
    prob_at_entry: float  # simulated P(UP) at entry (for metrics)


def run_one_trade(rng: np.random.Generator) -> SimTrade:
    # Entry price uniform in [MIN_ENTRY_PRICE, MAX_ENTRY_PRICE]
    entry_price = float(rng.uniform(MIN_ENTRY_PRICE, MAX_ENTRY_PRICE))
    entry_price = round(entry_price, 2)
    shares = max(1, int(MAX_BET_USDC / entry_price))
    cost_usd = shares * entry_price
    if cost_usd > MAX_BET_USDC:
        shares = int(MAX_BET_USDC / entry_price)
        cost_usd = shares * entry_price

    # Simulated "signal" at entry (we only trade when |P(UP) - 0.5| >= 0.05)
    prob_at_entry = float(rng.uniform(0.55, 0.85))  # bullish scenario; mirror for bear
    if rng.random() < 0.5:
        prob_at_entry = float(rng.uniform(0.15, 0.45))  # bearish

    # Outcome: which happens first?
    r = rng.random()
    if r < P_HIT_PROFIT_TAKE_FIRST:
        exit_type = "PROFIT_TAKE"
        # +15% on cost
        pnl_gross = cost_usd * PROFIT_TAKE_PCT
        won = True
    elif r < P_HIT_PROFIT_TAKE_FIRST + P_HIT_STOP_FIRST:
        exit_type = "STOP_LOSS"
        pnl_gross = -cost_usd * STOP_LOSS_PCT
        won = False
    else:
        # Resolve: contract pays $1 or $0
        win_resolve = rng.random() < P_WIN_AT_RESOLVE
        if win_resolve:
            exit_type = "RESOLVE_WIN"
            pnl_gross = shares * (1.0 - entry_price) - 0  # gross = (payout - cost) = shares*1 - cost already in cost
            pnl_gross = shares * 1.0 - cost_usd  # payout - cost
            won = True
        else:
            exit_type = "RESOLVE_LOSS"
            pnl_gross = -cost_usd  # lose full cost (payout 0)
            won = False

    # Fee: FEE_BPS per side (entry + exit)
    fee_entry = cost_usd * (FEE_BPS / 10000.0)
    if exit_type == "PROFIT_TAKE":
        exit_notional = cost_usd * (1.0 + PROFIT_TAKE_PCT)
    elif exit_type == "STOP_LOSS":
        exit_notional = cost_usd * (1.0 - STOP_LOSS_PCT)
    elif exit_type == "RESOLVE_WIN":
        exit_notional = shares * 1.0
    else:
        exit_notional = 0
    fee_exit = exit_notional * (FEE_BPS / 10000.0) if exit_notional > 0 else 0
    fee_usd = fee_entry + fee_exit
    pnl_net = pnl_gross - fee_usd

    return SimTrade(
        entry_price=entry_price,
        shares=shares,
        cost_usd=cost_usd,
        exit_type=exit_type,
        pnl_gross=pnl_gross,
        fee_usd=fee_usd,
        pnl_net=pnl_net,
        won=won,
        prob_at_entry=prob_at_entry,
    )


def run_simulation(seed: int = 42, n: int = NUM_TRADES) -> Tuple[List[SimTrade], dict]:
    rng = np.random.default_rng(seed)
    trades: List[SimTrade] = []
    for _ in range(n):
        trades.append(run_one_trade(rng))

    # Metrics
    pnls = [t.pnl_net for t in trades]
    total_pnl = sum(pnls)
    wins = [t for t in trades if t.won]
    losses = [t for t in trades if not t.won]
    win_rate_pct = 100.0 * len(wins) / n if trades else 0
    gross_profit = sum(t.pnl_net for t in wins)
    gross_loss = abs(sum(t.pnl_net for t in losses))
    profit_factor = gross_profit / gross_loss if gross_loss > 0 else float("inf")

    # Equity curve for drawdown
    equity = INITIAL_CAPITAL
    peak = equity
    max_drawdown_usd = 0.0
    max_drawdown_pct = 0.0
    for pnl in pnls:
        equity += pnl
        if equity > peak:
            peak = equity
        dd_usd = peak - equity
        dd_pct = 100.0 * (peak - equity) / peak if peak > 0 else 0
        if dd_usd > max_drawdown_usd:
            max_drawdown_usd = dd_usd
        if dd_pct > max_drawdown_pct:
            max_drawdown_pct = dd_pct

    return_pct = 100.0 * total_pnl / INITIAL_CAPITAL
    avg_win = np.mean([t.pnl_net for t in wins]) if wins else 0
    avg_loss = np.mean([t.pnl_net for t in losses]) if losses else 0

    # Exit type counts
    exit_counts = {}
    for t in trades:
        exit_counts[t.exit_type] = exit_counts.get(t.exit_type, 0) + 1

    # Probability metric: average P(side) at entry for wins vs losses
    avg_prob_wins = np.mean([t.prob_at_entry for t in wins]) if wins else 0
    avg_prob_losses = np.mean([t.prob_at_entry for t in losses]) if losses else 0

    results = {
        "num_trades": n,
        "initial_capital_usd": INITIAL_CAPITAL,
        "total_pnl_usd": round(total_pnl, 2),
        "return_pct": round(return_pct, 2),
        "win_rate_pct": round(win_rate_pct, 2),
        "profit_factor": round(profit_factor, 2),
        "max_drawdown_usd": round(max_drawdown_usd, 2),
        "max_drawdown_pct": round(max_drawdown_pct, 2),
        "avg_win_usd": round(avg_win, 2),
        "avg_loss_usd": round(avg_loss, 2),
        "gross_profit_usd": round(gross_profit, 2),
        "gross_loss_usd": round(gross_loss, 2),
        "total_fees_usd": round(sum(t.fee_usd for t in trades), 2),
        "exit_type_counts": exit_counts,
        "avg_prob_at_entry_wins": round(avg_prob_wins, 3),
        "avg_prob_at_entry_losses": round(avg_prob_losses, 3),
        "params": {
            "max_bet_usd": MAX_BET_USDC,
            "profit_take_pct": PROFIT_TAKE_PCT,
            "stop_loss_pct": STOP_LOSS_PCT,
            "entry_price_range": [MIN_ENTRY_PRICE, MAX_ENTRY_PRICE],
            "fee_bps": FEE_BPS,
        },
        "seed": seed,
        "timestamp": datetime.utcnow().isoformat() + "Z",
    }
    return trades, results


def main():
    print("=" * 70)
    print("  DIRECTIONAL BOT — 5000-TRADE MONTE CARLO SIMULATION")
    print("  (Profit take +15%, Stop −25%, Max $50, P(UP) 55%/45% thresholds)")
    print("=" * 70)

    # Single detailed run (seed 42)
    trades, results = run_simulation(seed=42, n=NUM_TRADES)

    print()
    print("  PROFITABILITY (seed=42)")
    print("  -------------")
    print(f"  Total PnL:        ${results['total_pnl_usd']:+,.2f}")
    print(f"  Return on $1000:  {results['return_pct']:+.2f}%  (over {NUM_TRADES} trades)")
    print(f"  Per-trade return: {results['return_pct']/NUM_TRADES:+.3f}% of initial capital")
    print(f"  Win rate:         {results['win_rate_pct']:.2f}%")
    print(f"  Profit factor:   {results['profit_factor']:.2f}")
    print()
    print("  RISK METRICS")
    print("  -----------")
    print(f"  Max drawdown:    ${results['max_drawdown_usd']:,.2f}  ({results['max_drawdown_pct']:.2f}%)")
    print(f"  Avg win:         ${results['avg_win_usd']:+,.2f}")
    print(f"  Avg loss:        ${results['avg_loss_usd']:,.2f}")
    print(f"  Total fees:      ${results['total_fees_usd']:,.2f}")
    print()
    print("  EXIT TYPE DISTRIBUTION")
    print("  ----------------------")
    for exit_type, count in sorted(results["exit_type_counts"].items(), key=lambda x: -x[1]):
        pct = 100.0 * count / results["num_trades"]
        print(f"  {exit_type:16} {count:5}  ({pct:.1f}%)")
    print()
    print("  PROBABILITY METRICS (simulated signal at entry)")
    print("  -------------------------------------------------")
    print(f"  Avg P(side) at entry — wins:   {results['avg_prob_at_entry_wins']:.3f}")
    print(f"  Avg P(side) at entry — losses: {results['avg_prob_at_entry_losses']:.3f}")
    print()

    # Multi-seed variance
    returns = []
    for s in range(NUM_SEEDS):
        _, res = run_simulation(seed=42 + s, n=NUM_TRADES)
        returns.append(res["return_pct"])
    print("  RETURN % ACROSS SEEDS (variance)")
    print("  --------------------------------")
    print(f"  Min:   {min(returns):+.2f}%")
    print(f"  Mean:  {np.mean(returns):+.2f}%")
    print(f"  Max:   {max(returns):+.2f}%")
    print(f"  Std:   {np.std(returns):.2f}%")
    print()
    print("=" * 70)

    results["multi_seed_returns_pct"] = [round(r, 2) for r in returns]
    out_path = "directional_5k_results.json"
    with open(out_path, "w") as f:
        json.dump(results, f, indent=2)
    print(f"  Results saved to {out_path}")
    print()


if __name__ == "__main__":
    main()
