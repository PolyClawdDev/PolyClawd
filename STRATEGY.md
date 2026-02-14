# 🎯 Two Leg Bandit - Directional Trading Strategy v2.1

> **Polymarket BTC 15-Minute Binary Options Strategy**
> 
> Author: Two Leg Bandit Team  
> Last Updated: January 8, 2026  
> Bot Version: DirectionalEngineV2

---

## 📋 Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Current Configuration](#2-current-configuration)
3. [Market Structure](#3-market-structure)
4. [Probability Model](#4-probability-model)
5. [Entry Filters](#5-entry-filters)
6. [Exit Logic](#6-exit-logic)
7. [Position Sizing](#7-position-sizing)
8. [Risk Management](#8-risk-management)
9. [Performance Expectations](#9-performance-expectations)
10. [Operational Guide](#10-operational-guide)

---

## 1. Executive Summary

### What We Trade

| Attribute | Value |
|-----------|-------|
| **Market** | Polymarket BTC 15-minute binary options |
| **Instruments** | "Will BTC be UP or DOWN vs opening price?" |
| **Window Duration** | 15 minutes (900 seconds) |
| **Windows per Hour** | 4 |
| **Windows per Day** | 96 |
| **Data Source** | Binance BTC/USDT real-time |

### Strategy Overview

A **directional probability strategy** that:

1. 📊 Predicts BTC direction using a statistical probability model
2. 🎯 Only trades when model confidence exceeds **54.3%**
3. 💰 Only buys at favorable prices (**$0.25 - $0.60** range)
4. 🛡️ Uses stop-loss (**30%**), max-hold (**180s**), and **profit taking (50%)**
5. 🚪 Never exits at "garbage bids" (waits for resolution instead)
6. 📈 Dynamic position sizing based on **$120 max loss** per trade

---

## 2. Current Configuration

### 🎛️ LIVE PARAMETERS (January 8, 2026) - OPTIMAL STRATEGY v3.0

**Based on backtest: $1,000 → $6,518 (+551.8% return over 2,134 windows)**

```cpp
// ═══════════════════════════════════════════════════════════════════════════
// ENTRY FILTERS - OPTIMIZED FOR QUALITY TRADES
// ═══════════════════════════════════════════════════════════════════════════
MIN_PROB_TO_TRADE       = 60%       // High confidence only
MIN_TIME_IN_WINDOW      = 120s      // Wait 2 MINUTES for prices to settle!
MAX_VOLATILITY          = 100 bps   // Skip choppy markets
MIN_TRADEABLE_PRICE     = $0.25     // Don't buy below (too illiquid)
MAX_ENTRY_PRICE         = $0.35     // CRITICAL: $0.30 bucket = profitable!
MIN_EDGE_BPS            = 100 bps   // Need 100+ bps edge after costs

// ═══════════════════════════════════════════════════════════════════════════
// SCALE-OUT PROFIT TAKING - Lock in gains!
// ═══════════════════════════════════════════════════════════════════════════
PARTIAL_TAKE_PCT        = 15%       // Take 50% of position at +15%
FULL_TAKE_PCT           = 30%       // Take remaining at +30%
BREAKEVEN_TRIGGER_PCT   = 20%       // Move stop to breakeven after +20% profit

// ═══════════════════════════════════════════════════════════════════════════
// EXIT RULES
// ═══════════════════════════════════════════════════════════════════════════
STOP_LOSS_PCT           = 30%       // Exit if price drops 30% from entry
MAX_HOLD_SEC            = 180s      // Max 3 minutes hold time
MIN_HOLD_BEFORE_STOP    = 10s       // Must hold 10s before stop can trigger
MIN_TIME_BEFORE_EXPIRY  = 30s       // Force exit 30s before window ends
GARBAGE_BID_THRESHOLD   = 10%       // Don't sell if bid < 10% of entry

// ═══════════════════════════════════════════════════════════════════════════
// POSITION SIZING
// ═══════════════════════════════════════════════════════════════════════════
MAX_LOSS_PER_TRADE      = $120      // Maximum loss per trade (sizing basis)
MAX_SHARES_PER_SIDE     = 2000      // Maximum shares cap
MAX_POSITION_USDC       = $2000     // Maximum position value
KELLY_FRACTION          = 15%       // Conservative Kelly sizing

// ═══════════════════════════════════════════════════════════════════════════
// RISK MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════════
MAX_DAILY_LOSS          = $100      // Stop trading if daily loss exceeds
COOLDOWN_AFTER_LOSS     = 0s        // No cooldown (immediate re-entry)
MAX_ORDERS_PER_WINDOW   = 20        // Rate limiting
```

### Quick Reference Card

| Parameter | Value | Why |
|-----------|-------|-----|
| **Min Probability** | 60% | Only trade strong signals |
| **Price Range** | $0.25 - $0.35 | OPTIMAL zone (backtest proved) |
| **Min Time in Window** | 120s | Wait for market to settle |
| **Partial Take** | +15% | Lock in 50% of position |
| **Full Take** | +30% | Exit remaining position |
| **Stop Loss** | 30% | Wide enough to avoid whipsaw |
| **Max Hold** | 3 min | Exit before end-of-window illiquidity |
| **Profit Take** | 50% of max | Lock in gains at $0.75 if entry was $0.50 |
| **Max Loss/Trade** | $120 | Risk budget per trade |
| **Max Shares** | 2000 | Position limit |

---

## 3. Market Structure

### Polymarket BTC Binary Options

Each 15-minute window has two tokens:

```
┌─────────────────────────────────────────────────────────────┐
│  UP TOKEN                                                    │
│  Pays $1.00 if BTC at window end > BTC at window open       │
├─────────────────────────────────────────────────────────────┤
│  DOWN TOKEN                                                  │
│  Pays $1.00 if BTC at window end < BTC at window open       │
└─────────────────────────────────────────────────────────────┘
```

### Window Timeline

```
Time into Window    Status              Bot Behavior
─────────────────────────────────────────────────────────────────
0:00 - 1:00        ⏳ WAIT              Prices settling, NO TRADES
1:00 - 14:30       ✅ ACTIVE            Trading allowed
14:30 - 15:00      🚫 EXIT ONLY         Force exit, no new trades
15:00              📍 RESOLUTION        Window ends, tokens pay out
```

### Fee Structure

| Order Type | Fee | When Used |
|------------|-----|-----------|
| **Maker** (limit order) | 0% | Entry (preferred) |
| **Taker** (market order) | 2% | Exit (usually unavoidable) |

---

## 4. Probability Model

### Core Formula

```
P(UP) = Φ((Δ + μ·t) / (σ·√t))
```

Where:
- **Φ** = Standard normal CDF
- **Δ** = Current price move from open (basis points)
- **μ** = Drift estimate (momentum per second)
- **σ** = Volatility estimate (EWMA)
- **t** = Time remaining (seconds)

### Model Output Examples

| BTC Move | Time Left | P(UP) | Signal |
|----------|-----------|-------|--------|
| +50 bps | 10 min | 72% | Trade UP |
| +20 bps | 5 min | 65% | Trade UP |
| -30 bps | 8 min | 28% | Trade DOWN (72%) |
| +5 bps | 12 min | 52% | NO TRADE (< 54.3%) |

### Z-Score Interpretation

| Z-Score | P(UP) | Signal Strength |
|---------|-------|-----------------|
| +2.0 | 97.7% | Strong UP |
| +1.0 | 84.1% | Moderate UP |
| +0.5 | 69.1% | Slight UP |
| 0.0 | 50.0% | Neutral (NO TRADE) |
| -0.5 | 30.9% | Trade DOWN |
| -1.0 | 15.9% | Trade DOWN |
| -2.0 | 2.3% | Strong DOWN |

---

## 5. Entry Filters

### Filter Pipeline

```
┌─────────────────────────────────────────────────────────────┐
│                    NEW PRICE TICK                            │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
            ┌───────────────────────────────┐
            │ FILTER 1: Time Check          │
            │ time_into_window ≥ 60s?       │
            └───────────────────────────────┘
                    │NO              │YES
                    ▼                ▼
                 [SKIP]    ┌─────────────────────┐
                           │ FILTER 2: Volatility │
                           │ sigma ≤ 100 bps?     │
                           └─────────────────────┘
                                │NO          │YES
                                ▼            ▼
                             [SKIP]   ┌─────────────────┐
                                      │ FILTER 3: Prob  │
                                      │ P ≥ 54.3%?      │
                                      └─────────────────┘
                                           │NO     │YES
                                           ▼       ▼
                                        [SKIP]  ┌─────────────────┐
                                                │ FILTER 4: Price │
                                                │ $0.25 ≤ P ≤ $0.60│
                                                └─────────────────┘
                                                     │NO     │YES
                                                     ▼       ▼
                                                  [SKIP]  ┌─────────────┐
                                                          │ FILTER 5:   │
                                                          │ Edge ≥ 50bps│
                                                          └─────────────┘
                                                               │NO   │YES
                                                               ▼     ▼
                                                            [SKIP] [ENTER]
```

### Filter Details

#### Filter 1: Minimum Time in Window (60s)

```cpp
const int MIN_TIME_IN_WINDOW_SEC = 60;
int time_into_window = 900 - time_left;

if (time_into_window < MIN_TIME_IN_WINDOW_SEC) {
    return;  // Too early - prices still settling
}
```

**Why:** First minute has wild price swings, garbage bids, unreliable model.

#### Filter 2: Maximum Volatility (100 bps)

```cpp
const double MAX_VOLATILITY_BPS = 100.0;

if (btc_state_.sigma_1s_bps > MAX_VOLATILITY_BPS) {
    return;  // Too choppy
}
```

**Why:** High volatility = unreliable model, stop losses get hit.

#### Filter 3: Minimum Probability (54.3%)

```cpp
const double MIN_PROB_TO_TRADE = 0.543;
double winning_prob = max(P_up, P_down);

if (winning_prob < MIN_PROB_TO_TRADE) {
    return;  // Model not confident enough
}
```

**Why:** Below 54.3% is essentially a coin flip.

#### Filter 4: Price Range ($0.25 - $0.50)

```cpp
const double MIN_TRADEABLE_PRICE = 0.25;
const double MAX_ENTRY_PRICE = 0.50;  // Lowered from $0.60 to avoid high-fee zone

if (price < MIN_TRADEABLE_PRICE || price > MAX_ENTRY_PRICE) {
    return;  // Bad liquidity or bad R/R
}
```

**Why:** $0.50+ is in the HIGH-FEE ZONE (fees up to 156bps). Also bad R/R - risking 30% to make only 50%.

#### ~~Filter 5: Trend Filter~~ (REMOVED)

**Removed:** Was too aggressive - blocked almost all trades when P(UP) fluctuated between 50-99%.

| Entry Price | Stop (30%) | Max Win | Risk/Reward |
|-------------|------------|---------|-------------|
| $0.25 | $0.175 | $0.75 | 10:1 ✅ |
| $0.40 | $0.28 | $0.60 | 5:1 ✅ |
| $0.50 | $0.35 | $0.50 | 3.3:1 ✅ |
| $0.60 | $0.42 | $0.40 | 2.2:1 ✅ |
| $0.70 | $0.49 | $0.30 | 1.4:1 ❌ |

#### Filter 5: Edge Requirement (50 bps)

```cpp
const double MIN_EDGE_ABOVE_COSTS_BPS = 50.0;

if (edge_net_bps < MIN_EDGE_ABOVE_COSTS_BPS) {
    return;  // Not enough profit margin
}
```

**Why:** Need meaningful edge after fees/spread to be profitable.

---

## 6. Exit Logic

### Exit Priority Order

1. **Profit Take** (50% of max gain) → 💰 Lock in profits
2. **Breakeven Stop** (triggered after +20%) → 🛡️ Protect profits
3. **Stop Loss** (30% down) → 🛑 Cut losses
4. **Max Hold** (180 seconds) → ⏱️ Time-based exit
5. **Window End** (30s before) → 🚪 Forced exit

### Profit Taking

```cpp
const double PROFIT_TAKE_PCT = 0.50;  // Take 50% of max possible gain

double max_gain = (1.0 - entry_price) * shares;
double current_gain = (current_price - entry_price) * shares;

if (current_gain >= max_gain * PROFIT_TAKE_PCT && current_gain > 0) {
    execute_exit("PROFIT_TAKE");
}
```

**Example:**
- Entry: $0.40 (max gain = $0.60/share)
- Profit take at: $0.40 + $0.30 = **$0.70**
- With 1000 shares: Take profit at **+$300**

### Breakeven Stop (Profit Protection)

```cpp
const double BREAKEVEN_TRIGGER_PCT = 0.20;  // Trigger after +20%

// Track highest profit seen during trade
if (profit_pct > position->high_water_mark_pct) {
    position->high_water_mark_pct = profit_pct;
}

// If we hit +20% at any point, exit if drops back to breakeven
if (position->high_water_mark_pct >= 0.20) {
    double breakeven_price = entry_price * 1.02;  // +2% for fees
    if (current_price <= breakeven_price) {
        execute_exit("BREAKEVEN_STOP");
    }
}
```

**Why:** Prevents profitable trades from becoming losses.

**Example:**
- Entry: $0.30
- Price goes to $0.40 (+33% = hits trigger ✓)
- Price drops back to $0.31 → **BREAKEVEN_STOP** exits
- Result: +$0.01/share instead of potential loss

### Stop Loss

```cpp
const double STOP_LOSS_PCT = 30.0;
const int MIN_HOLD_BEFORE_STOP = 10;  // seconds

double stop_price = entry_price * 0.70;  // 30% below entry

if (hold_time >= 10 &&                   // Held at least 10s
    current_bid <= stop_price &&         // Hit stop level
    current_bid >= entry_price * 0.50) { // Bid is valid
    execute_exit("STOP_LOSS");
}
```

### Max Hold

```cpp
const int MAX_HOLD_SEC = 180;  // 3 minutes

if (hold_time >= MAX_HOLD_SEC) {
    if (current_bid >= entry_price * 0.10) {
        execute_exit("MAX_HOLD");
    } else {
        // Garbage bid - wait for resolution
        log("Bid too low, waiting for resolution");
    }
}
```

### Garbage Bid Protection

**Problem:** Near window end, losing side bid drops to $0.01.

| Action | If We Win | If We Lose |
|--------|-----------|------------|
| Sell at $0.01 | -$0.49 loss | -$0.49 loss |
| Wait for resolution | +$0.50 gain | -$0.50 loss |

**Decision:** If bid < 10% of entry, **wait for resolution**.

---

## 7. Position Sizing

### Dynamic Sizing by Max Loss

```cpp
int calculate_shares(double entry_price, double stop_price, double max_loss) {
    double stop_distance = entry_price - stop_price;
    int shares = (int)(max_loss / stop_distance);
    return min(shares, MAX_SHARES_PER_SIDE);  // Cap at 2000
}
```

### Sizing Examples (with $120 max loss)

| Entry | Stop (30%) | Distance | Shares | Position $ |
|-------|------------|----------|--------|------------|
| $0.25 | $0.175 | $0.075 | **1,600** | $400 |
| $0.30 | $0.21 | $0.09 | **1,333** | $400 |
| $0.40 | $0.28 | $0.12 | **1,000** | $400 |
| $0.50 | $0.35 | $0.15 | **800** | $400 |
| $0.60 | $0.42 | $0.18 | **667** | $400 |

**Key Insight:** Position dollar value stays roughly constant (~$400) because sizing adjusts for stop distance!

### Caps

- **Max Shares:** 2,000 per trade
- **Max Position:** $2,000 per trade
- **Max Loss:** $120 per trade

---

## 8. Risk Management

### Per-Trade Controls

| Control | Value | Purpose |
|---------|-------|---------|
| Max Loss | $120 | Worst-case per trade |
| Stop Loss | 30% | Limit downside |
| Max Hold | 180s | Avoid illiquidity |
| Profit Take | 50% | Lock in gains |
| Min Hold | 10s | Prevent whipsaw |

### Daily Controls

| Control | Value | Purpose |
|---------|-------|---------|
| Max Daily Loss | $100 | Circuit breaker |
| Cooldown | 0s | Immediate re-entry |
| Max Orders/Window | 20 | Rate limit |

### Circuit Breakers

```cpp
// Volatility spike
if (current_vol > baseline_vol * 2.5) {
    pause_trading(30);  // 30 second pause
}

// Daily loss limit
if (daily_pnl <= -100) {
    stop_trading_for_day();
}
```

---

## 9. Performance Expectations

### Trade Frequency

With current filters (54.3% prob, $0.25-$0.60, 60s wait):

| Time Period | Expected Trades |
|-------------|-----------------|
| Per Window | 0-1 |
| Per Hour | 1-3 |
| Per Day | 10-30 |

### Expected Outcomes

| Metric | Conservative | Expected | Optimistic |
|--------|--------------|----------|------------|
| Win Rate | 55% | 60% | 70% |
| Avg Win | $60 | $80 | $100 |
| Avg Loss | -$30 | -$25 | -$20 |
| Trades/Day | 10 | 20 | 30 |
| Daily P&L | +$100 | +$200 | +$400 |

### Break-Even Analysis

```
Entry: $0.40
Win: Sell at $0.70 → +$0.30 (after 2% fee = +$0.28)
Loss: Stop at $0.28 → -$0.12

Break-even win rate: $0.12 / ($0.12 + $0.28) = 30%

Our expected win rate: 60%+ >> 30% = PROFITABLE ✅
```

---

## 10. Operational Guide

### Starting the Bot

```bash
# SSH to EC2
ssh -i ~/Downloads/twolegbandit.pem ec2-user@13.42.52.148

# Start bot
cd /home/ec2-user/poly-trader/cpp-bot
pm2 start ecosystem.config.js
pm2 logs poly-trader-directional
```

### Monitoring

```bash
# Live logs
pm2 logs poly-trader-directional --lines 100

# Status
pm2 status

# Dashboard
https://twolegbandit.dev
```

### Key Log Messages

```
[STATUS] BTC: $91150 | Time: 500s | P(UP): 68.5%     ← Market state
[ENTRY] 🎯 NEW TRADE DOWN │ 1000 shares @ $0.35     ← Trade entered
[FILL] ✅ ORDER FILLED │ 1000 DOWN │ Cost: $350      ← Order filled
[EXIT] PROFIT_TAKE (+$150 = 50% of max)              ← Profit taken
[RESULT] 🏆 WIN DOWN │ $0.35 → $0.50 │ +$150         ← Trade result
```

### Emergency Stop

```bash
pm2 stop poly-trader-directional
```

### Configuration Changes

1. Edit code: `cpp-bot/src/engine/directional_engine_v2.cpp`
2. Edit defaults: `cpp-bot/include/directional_engine_v2.hpp`
3. Rebuild on EC2: `cd build && make -j4`
4. Restart: `pm2 restart poly-trader-directional`

---

## Appendix: Parameter Tuning Guide

### To Trade More Often

| Change | Current → New | Effect |
|--------|---------------|--------|
| Lower MIN_PROB | 54.3% → 52% | +30% more trades |
| Lower MIN_TIME | 60s → 30s | Trade earlier in window |
| Widen price range | $0.25-$0.60 → $0.20-$0.70 | More opportunities |

### To Trade Less Often (Higher Quality)

| Change | Current → New | Effect |
|--------|---------------|--------|
| Raise MIN_PROB | 54.3% → 60% | -40% trades, higher WR |
| Raise MIN_EDGE | 50 → 75 bps | Only trade big edges |
| Narrow price range | $0.25-$0.60 → $0.30-$0.50 | Sweet spot only |

### Risk Adjustment

| Change | Effect |
|--------|--------|
| Lower MAX_LOSS | Smaller positions |
| Tighter STOP_LOSS | Cut losses faster |
| Higher PROFIT_TAKE | Take profits sooner |

---

*Document Version: 2.1*  
*Last Updated: January 8, 2026*  
*Strategy Status: LIVE (Paper Mode)*
*Min Prob: 54.3% | Stop: 30% | Max Hold: 180s | Profit Take: 50%*
