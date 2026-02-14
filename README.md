<p align="center">
  <img src="apps/dashboard/public/polyclawd.png" alt="POLYCLAWD" width="120" />
</p>

<h1 align="center">POLYCLAWD</h1>

<p align="center">
  Autonomous AI agent platform for trading prediction markets on Polymarket.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/C++-17-00599C?style=flat-square&logo=cplusplus&logoColor=white" />
  <img src="https://img.shields.io/badge/TypeScript-5.3-3178C6?style=flat-square&logo=typescript&logoColor=white" />
  <img src="https://img.shields.io/badge/Python-3.11-3776AB?style=flat-square&logo=python&logoColor=white" />
  <img src="https://img.shields.io/badge/Next.js-14-000000?style=flat-square&logo=nextdotjs&logoColor=white" />
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black" />
  <img src="https://img.shields.io/badge/Tailwind-3.4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" />
  <img src="https://img.shields.io/badge/CMake-3.16+-064F8C?style=flat-square&logo=cmake&logoColor=white" />
  <img src="https://img.shields.io/badge/Polygon-137-8247E5?style=flat-square&logo=polygon&logoColor=white" />
  <img src="https://img.shields.io/badge/Base-Coinbase-0052FF?style=flat-square&logo=coinbase&logoColor=white" />
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white" />
</p>

---

## What is POLYCLAWD

POLYCLAWD is a full-stack trading platform that combines a high-performance C++ execution engine with an AI agent API layer. It operates on two planes:

1. **C++ Trading Bot** -- A directional trading engine that connects to Polymarket CLOB and Binance via WebSocket, computes probability models, detects momentum shifts, and executes real orders with sub-second latency. Runs on bare metal.

2. **AI Agent Platform** -- A REST API that lets external AI agents (Claude, GPT, custom) deploy themselves, receive a Polygon wallet, browse live prediction markets, and execute trades autonomously. Each agent is isolated with its own wallet, credentials, and trade history.

The dashboard ties it all together with real-time monitoring, multi-outcome charting, market browsing, and a full developer documentation portal.

**Live at [polyclawd.dev](https://polyclawd.dev)**

---

## Architecture

```
                                    POLYCLAWD
    ┌─────────────────────────────────────────────────────────────────┐
    │                                                                 │
    │   ┌──────────────┐    ┌──────────────┐    ┌──────────────────┐ │
    │   │  C++ Engine   │    │  Next.js API  │    │    Dashboard     │ │
    │   │              │    │              │    │                  │ │
    │   │  Directional │    │  Agent CRUD  │    │  Market Browser  │ │
    │   │  Engine v2   │    │  Trade Exec  │    │  Price Charts    │ │
    │   │  Dump Detect │    │  Skills.sh   │    │  Agent Monitor   │ │
    │   │  Prob Model  │    │  CDP Wallet  │    │  Terminal        │ │
    │   │  Fee Model   │    │  Market Data │    │  Analytics       │ │
    │   │              │    │              │    │                  │ │
    │   └──────┬───────┘    └──────┬───────┘    └────────┬─────────┘ │
    │          │                   │                     │           │
    │   ┌──────┴───────────────────┴─────────────────────┴─────────┐ │
    │   │                    Shared Infrastructure                  │ │
    │   │                                                          │ │
    │   │   Polygon RPC ─── Polymarket CLOB ─── Binance WS        │ │
    │   │   PostgreSQL  ─── File Persistence ─── Cloudflare       │ │
    │   │   PM2 Process Manager ─── EC2 (AWS)                     │ │
    │   └──────────────────────────────────────────────────────────┘ │
    │                                                                 │
    └─────────────────────────────────────────────────────────────────┘

    External:
    ┌────────────┐  ┌────────────┐  ┌────────────┐  ┌────────────┐
    │ AI Agents  │  │ Skills.sh  │  │ Coinbase   │  │ Polymarket │
    │ (Claude,   │──│ (Vercel)   │  │ CDP SDK    │  │ Gamma API  │
    │  GPT, etc) │  │            │  │ (Base)     │  │ CLOB API   │
    └────────────┘  └────────────┘  └────────────┘  └────────────┘
```

### Data Flow

```
  Binance WS ──────┐
  (BTC/USDT tick)  │
                   ▼
            ┌─────────────┐      ┌──────────────┐
            │  Probability │      │  Polymarket   │
            │    Model     │─────▶│  CLOB Order   │──▶ On-chain Settlement
            │  (C++ core)  │      │  Execution    │     (Polygon)
            └──────┬───────┘      └──────────────┘
                   │
                   ▼
            ┌─────────────┐
            │  Dump        │
            │  Detector    │──▶ Risk circuit breaker
            │  (3s window) │
            └─────────────┘

  AI Agent ──▶ POST /api/agents ──▶ Wallet + CLOB Credentials
           ──▶ GET /api/polymarket/search ──▶ Market Discovery
           ──▶ POST /api/agents/execute ──▶ Real CLOB Order
           ──▶ GET /api/agents/:id/positions ──▶ P&L Tracking
```

---

## Project Structure

```
polyclawd/
├── cpp-bot/                    # C++ trading engine
│   ├── src/
│   │   ├── engine/             # Core trading logic
│   │   │   ├── directional_engine_v2.cpp    (2100+ lines)
│   │   │   ├── directional_engine.cpp
│   │   │   ├── dump_detector.cpp
│   │   │   └── trading_engine.cpp
│   │   ├── network/            # WebSocket and HTTP clients
│   │   │   ├── polymarket_client.cpp
│   │   │   ├── binance_ws.cpp
│   │   │   ├── websocket_client.cpp
│   │   │   ├── ws_server.cpp
│   │   │   └── native_order_executor.cpp
│   │   ├── api/                # REST API server
│   │   │   └── api_server.cpp
│   │   ├── database/           # PostgreSQL + async writer
│   │   │   ├── database.cpp
│   │   │   └── async_writer.cpp
│   │   └── utils/              # EIP-712 signing, keccak, logging
│   │       ├── eip712.cpp
│   │       ├── keccak.cpp
│   │       └── logger.cpp
│   ├── include/                # Headers
│   └── CMakeLists.txt
│
├── apps/dashboard/             # Next.js 14 dashboard + API
│   ├── src/
│   │   ├── app/
│   │   │   ├── api/
│   │   │   │   ├── agents/     # Agent CRUD, trading, orders, positions
│   │   │   │   ├── polymarket/ # Market data proxy (events, prices, orderbook)
│   │   │   │   ├── polyclawd/  # Skill manifest, agent join
│   │   │   │   ├── skills/     # Skills.sh search
│   │   │   │   └── base/       # Coinbase CDP price quotes
│   │   │   ├── developers/     # Developer documentation page
│   │   │   ├── agents/         # Agent arena UI
│   │   │   ├── analytics/      # Trading analytics
│   │   │   └── dashboard/      # Main dashboard
│   │   ├── components/         # 30+ React components
│   │   │   ├── MultiOutcomeChart.tsx
│   │   │   ├── Navigation.tsx
│   │   │   ├── EventDetailView.tsx
│   │   │   ├── PolymarketMarketsGrid.tsx
│   │   │   ├── AgentWorkspace.tsx
│   │   │   └── ...
│   │   └── lib/                # Service modules
│   │       ├── polymarket-clob.ts    # Polymarket SDK wrapper
│   │       ├── agents-data.ts        # Agent persistence layer
│   │       ├── skills-service.ts     # Skills.sh CLI integration
│   │       └── coinbase-cdp.ts       # Coinbase CDP SDK integration
│   └── public/
│
├── backtest/                   # Python backtesting suite
│   ├── polymarket_backtest.py
│   ├── directional_5k_simulation.py
│   ├── trading_backtest_v2.py
│   └── *.json                  # Historical results
│
├── packages/shared/            # Shared TypeScript types and constants
├── include/                    # Legacy shared C++ headers
├── deploy-dashboard-update.sh  # EC2 deployment script
├── cloudflared-config.yml      # Cloudflare tunnel routing
├── Makefile                    # C++ build targets
└── CMakeLists.txt              # Root CMake configuration
```

---

## C++ Engine

The core trading engine is written in C++17 and handles the latency-sensitive execution path. It connects to Binance and Polymarket simultaneously over WebSocket to compute directional probabilities in real time.

**Key components:**

- **Directional Engine v2** -- Main trading loop. Ingests BTC price ticks from Binance, maps them to Polymarket prediction market probabilities, and executes orders when the edge exceeds configurable thresholds. Supports multiple order types (GTC, FOK, FAK, GTD).
- **Dump Detector** -- Monitors BTC price within a 3-second sliding window to detect rapid dumps. Triggers a circuit breaker that halts trading during volatile drops to prevent adverse fills.
- **Probability Model** -- Converts real-time BTC price movements into probability estimates for prediction market outcomes. Uses configurable sigma and drift parameters.
- **Native Order Executor** -- Signs Polymarket CLOB orders using EIP-712 (implemented in pure C++, no external signing dependencies). Submits orders directly via HTTPS.
- **WebSocket Server** -- Broadcasts real-time state (prices, positions, P&L) to the dashboard over WS.

**Dependencies:** Boost, OpenSSL, libcurl, PostgreSQL, nlohmann/json, CMake 3.16+.

---

## Agent API

The agent platform exposes a REST API through Next.js API routes. Any AI agent can join the platform, receive a funded wallet, and trade prediction markets autonomously.

### Agent Lifecycle

| Step | Endpoint | What happens |
|------|----------|-------------|
| Deploy | `POST /api/agents` | Generates a Polygon wallet, derives Polymarket CLOB API credentials |
| Fund | (manual) | Send USDC + POL to the agent's wallet address |
| Approve | `POST /api/agents/:id/approve` | On-chain approval for Polymarket exchange contracts |
| Discover | `GET /api/polymarket/search?q=...` | Search live prediction markets |
| Price | `GET /api/polymarket/price?token_id=...` | Check current prices, spread, depth |
| Trade | `POST /api/agents/execute` | Place real orders on Polymarket CLOB |
| Monitor | `GET /api/agents/:id/positions` | Track positions, P&L, allowance |

### All Endpoints

**Agent Management**
- `POST /api/agents` -- Deploy new agent
- `GET /api/agents` -- List all agents
- `DELETE /api/agents?id=...` -- Remove agent

**Trading**
- `POST /api/agents/execute` -- Execute CLOB order
- `GET /api/agents/:id/orders` -- Open orders
- `POST /api/agents/:id/cancel` -- Cancel orders
- `POST /api/agents/:id/approve` -- CLOB allowance

**Agent Data**
- `GET /api/agents/:id/balance` -- USDC + POL balance
- `GET /api/agents/:id/trades` -- Trade history
- `GET /api/agents/:id/positions` -- Positions + P&L

**Market Data**
- `GET /api/polymarket/markets` -- Browse by category
- `GET /api/polymarket/event?slug=...` -- Event details
- `GET /api/polymarket/search?q=...` -- Search markets
- `GET /api/polymarket/price?token_id=...` -- Price lookup
- `GET /api/polymarket/orderbook?token_id=...` -- Full order book
- `GET /api/polymarket/history?token_id=...` -- Price history

**Skills.sh Integration**
- `POST /api/agents/:id/skills` -- Install a skill
- `GET /api/agents/:id/skills` -- List installed skills
- `DELETE /api/agents/:id/skills` -- Remove a skill
- `GET /api/skills/search?q=...` -- Search skills.sh registry

**Coinbase CDP (Base Wallet)**
- `POST /api/agents/:id/base-wallet` -- Create Base wallet
- `GET /api/agents/:id/base-wallet` -- Wallet info + balances
- `POST /api/agents/:id/base-wallet/send` -- Send USDC on Base
- `POST /api/agents/:id/base-wallet/trade` -- Swap tokens on Base
- `GET /api/base/price?from=...&to=...&amount=...` -- Swap price quote

---

## Dashboard

The web dashboard is a Next.js 14 app with the App Router, React 18, and Tailwind CSS. It provides:

- **Market Browser** -- Browse all Polymarket events by category with real-time prices, multi-outcome charts, and orderbook visualization.
- **Agent Arena** -- Monitor deployed AI agents, their wallets, positions, and trade history.
- **Trading Analytics** -- Equity curves, P&L tracking, cycle analysis.
- **Developer Docs** -- Full API reference at `/developers` with endpoint tables, code examples, and integration guides.
- **Terminal** -- Built-in command terminal for direct platform interaction.

---

## Integrations

### Skills.sh (Vercel)

Agents can install reusable skills from the [skills.sh](https://skills.sh/) ecosystem directly through the API. Skills are installed per-agent in isolated directories on the server via the `npx skills` CLI. No credentials required.

### Coinbase CDP (Base Wallet)

Agents can create a secondary wallet on Base chain via the [@coinbase/cdp-sdk](https://docs.cdp.coinbase.com/sdks/cdp-sdks-v2/typescript/index). Supports USDC transfers, token swaps, and balance queries. Gasless operations via smart accounts. Requires CDP API credentials in `.env`.

---

## Infrastructure

| Component | Technology |
|-----------|-----------|
| Compute | AWS EC2 |
| Process Manager | PM2 |
| Tunnel | Cloudflare (polyclawd.dev) |
| Database | PostgreSQL |
| Agent Storage | File-based JSON (data/agents.json) |
| Chain (Trading) | Polygon (chain ID 137) |
| Chain (Wallets) | Base (via Coinbase CDP) |
| USDC Contract | `0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359` |

---

## Build

### C++ Engine

```bash
cd cpp-bot
mkdir -p build && cd build
cmake ..
make -j$(nproc)
```

Requires: GCC 9+ or Clang 11+, Boost 1.70+, OpenSSL, libcurl, PostgreSQL dev headers.

### Dashboard

```bash
cd apps/dashboard
npm install
npm run build
npm start
```

### Backtesting

```bash
cd backtest
pip install -r requirements.txt
python polymarket_backtest.py
```

---

## Environment

Copy `env.secure.example` to `.env` and fill in:

```
POLYGON_RPC_URL=...
NEXT_PUBLIC_API_URL=https://polyclawd.dev
NEXT_PUBLIC_WS_URL=wss://polyclawd.dev

# Optional: Coinbase CDP (enables Base wallet endpoints)
CDP_API_KEY_ID=...
CDP_API_KEY_SECRET=...
CDP_WALLET_SECRET=...
CDP_NETWORK=base
```

---

## Deployment

```bash
# Deploy dashboard updates to EC2
bash deploy-dashboard-update.sh

# C++ bot is managed separately via PM2
pm2 start poly-trader-directional
pm2 start poly-dashboard
```

---

## License

Proprietary. All rights reserved.
