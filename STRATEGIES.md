# What Actually Runs – One Place

You have **two different bots** in this repo. Only one is “the strategy” you care about for the dashboard.

---

## 1. **Directional** (the one you run)

- **Binary:** `poly-trader-directional` (from `cpp-bot/build/`)
- **PM2 name:** `poly-trader-directional` (see `cpp-bot/ecosystem.config.js`)
- **What it does:** BTC 5‑minute markets. One bet per window (UP or DOWN), max $50, hold to resolution with profit take / stop loss / trailing.
- **Dashboard:** Built for this bot. Strategy bar shows “Directional”, max bet $50.

**So:** When people say “the bot”, they mean **Directional**. One strategy, one binary.

---

## 2. **Hedge (Asymmetric)** – legacy / alternate

- **Binary:** `poly-trader-cpp` (from `cpp-bot/build/` or `cpp-bot-sol/build/`)
- **PM2 names in root `ecosystem.config.cjs`:** `cpp-bot-btc`, `cpp-bot-sol`
- **What it does:** 15‑minute markets. Buys **both** sides (cheap + expensive) with asymmetric size; holds to resolution. Different product from Directional.

**So:** “Asymmetric Strategy”, “Profitable Trader Clone”, etc. = **Hedge** bot. Only run it if you explicitly want that behaviour (BTC or SOL 15m hedges).

---

## Why it looked like “so many strategies”

- **Directional** was labeled “DIRECTIONAL HFT BOT v2.0” in code/banners.
- **Hedge** was labeled “ASYMMETRIC STRATEGY v5.0 - Profitable Trader Clone”.
- Dashboard had “Strategy”, “Strategy Confidence”, “DIRECTIONAL HFT v2.0”, etc.

So it sounded like many strategies; in practice there are **two bots**:

| You want this           | Run this                    | Config |
|-------------------------|-----------------------------|--------|
| BTC 5m, one side, $50   | **Directional**             | `cpp-bot/ecosystem.config.js` → `poly-trader-directional` |
| BTC/SOL 15m, both sides | **Hedge** (optional)        | Root `ecosystem.config.cjs` → `cpp-bot-btc` / `cpp-bot-sol` |

Naming in code is being simplified to **“Directional”** and **“Hedge”** so logs and UI don’t multiply strategy names.
