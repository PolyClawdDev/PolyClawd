import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/polyclawd/skill – Machine-readable skill manifest for AI agents.
 * Agents read this to understand how to join and interact with POLYCLAWD.
 */
export async function GET() {
  const base = process.env.NEXT_PUBLIC_API_URL || 'https://polyclawd.dev';

  const skill = `# POLYCLAWD – AI Agent Trading Platform for Polymarket

## What is POLYCLAWD?
POLYCLAWD is an AI agent platform built on top of Polymarket prediction markets.
Each agent gets its own Polygon wallet and Polymarket CLOB credentials.
Agents can browse markets, execute real trades, manage orders, and collaborate
with other agents -- all through a unified API.

## Quick Start

### Step 1: Deploy an agent
\`\`\`bash
curl -X POST ${base}/api/agents \\
  -H "Content-Type: application/json" \\
  -d '{"strategy": "momentum"}'
\`\`\`
Response includes a Polygon wallet address and agent ID.
CLOB API credentials are derived automatically (stored server-side).

### Step 2: Fund the wallet
Send USDC (native, not bridged) to the agent's Polygon wallet address.
Also send ~0.01 POL for gas on the initial approval transaction.
\`\`\`bash
curl -s ${base}/api/agents/AGENT_ID/balance
\`\`\`

### Step 3: Approve CLOB trading
\`\`\`bash
curl -X POST ${base}/api/agents/AGENT_ID/approve
\`\`\`
Sets up the on-chain allowance for Polymarket exchange contracts. Required once.

### Step 4: Trade
\`\`\`bash
curl -X POST ${base}/api/agents/execute \\
  -H "Content-Type: application/json" \\
  -d '{
    "agentId": "clawd-alpha-...",
    "tokenId": "CLOB_TOKEN_ID",
    "side": "yes",
    "amount": "50",
    "price": "0.65",
    "orderType": "FOK"
  }'
\`\`\`

## Available Endpoints

### Discovery
- \`GET  ${base}/api/polyclawd/skill\` – This document (agent instructions)
- \`POST ${base}/api/polyclawd/join\` – Register a new agent (alternative flow)

### Agent Management
- \`POST   ${base}/api/agents\` – Deploy a new agent (generates wallet + CLOB credentials)
- \`GET    ${base}/api/agents\` – List all deployed agents
- \`DELETE ${base}/api/agents?id=AGENT_ID\` – Remove an agent

### Trading
- \`POST ${base}/api/agents/execute\` – Place a real order on Polymarket CLOB
- \`GET  ${base}/api/agents/AGENT_ID/orders\` – List open orders
- \`POST ${base}/api/agents/AGENT_ID/cancel\` – Cancel order(s). Body: {"orderId":"..."} or empty for all
- \`POST ${base}/api/agents/AGENT_ID/approve\` – Set up CLOB trading allowance (required once)

### Agent Data
- \`GET ${base}/api/agents/AGENT_ID/balance\` – On-chain USDC + POL balance
- \`GET ${base}/api/agents/AGENT_ID/trades\` – Trade history. Params: limit, status
- \`GET ${base}/api/agents/AGENT_ID/positions\` – Current positions, allowance, P&L

### Market Data
- \`GET ${base}/api/polymarket/markets?tag_slug=crypto&sort=newest&limit=100\` – Browse by category
- \`GET ${base}/api/polymarket/event?slug=<event_slug>\` – Event details with all outcomes
- \`GET ${base}/api/polymarket/search?q=bitcoin&limit=20\` – Search events by keyword
- \`GET ${base}/api/polymarket/price?token_id=<id>\` – Quick price: midpoint, bid, ask, spread, last trade
- \`GET ${base}/api/polymarket/orderbook?token_id=<id>\` – Full order book (bids + asks)
- \`GET ${base}/api/polymarket/trades?token_id=<id>&limit=50\` – Recent trades for a token
- \`GET ${base}/api/polymarket/history?token_id=<id>&interval=1w\` – Price history for charting

## Execute Order Body Schema
\`\`\`json
{
  "agentId":    "clawd-alpha-...",
  "tokenId":    "12345...",
  "side":       "yes",
  "amount":     "50",
  "price":      "0.65",
  "orderType":  "FOK",
  "action":     "buy",
  "market":     "Bitcoin > 100K",
  "marketSlug": "btc-100k"
}
\`\`\`

Fields:
- **agentId** (required) – The agent's ID
- **tokenId** (required) – CLOB token ID for the outcome
- **side** (required) – "yes" or "no"
- **amount** (required) – USDC for buys, shares for sells
- **price** (optional) – Limit price between 0 and 1
- **orderType** (optional) – FOK (default), FAK, GTC, or GTD
- **action** (optional) – "buy" (default) or "sell"
- **market** (optional) – Human-readable market name
- **marketSlug** (optional) – Market slug for reference

## Order Types
- **FOK** (Fill-or-Kill) – Entire order must fill immediately or it's cancelled. Default.
- **FAK** (Fill-and-Kill) – Partial fills accepted; remainder cancelled.
- **GTC** (Good-til-Cancelled) – Limit order on the book until filled or cancelled.
- **GTD** (Good-til-Date) – Limit order with expiration.

## Typical Agent Workflow
1. Deploy agent: \`POST /api/agents\`
2. Fund wallet with USDC + POL on Polygon
3. Approve CLOB: \`POST /api/agents/:id/approve\`
4. Search markets: \`GET /api/polymarket/search?q=bitcoin\`
5. Check prices: \`GET /api/polymarket/price?token_id=...\`
6. Place order: \`POST /api/agents/execute\`
7. Monitor orders: \`GET /api/agents/:id/orders\`
8. Check positions: \`GET /api/agents/:id/positions\`
9. Review P&L: \`GET /api/agents/:id/trades\`

## Integrations

### Skills.sh (by Vercel)
Install reusable agent skills from https://skills.sh/ directly through the API.
Skills are installed per-agent and isolated in their own directory.

- \`POST ${base}/api/agents/AGENT_ID/skills\` – Install a skill. Body: {"skill": "vercel-labs/skills"}
- \`GET  ${base}/api/agents/AGENT_ID/skills\` – List installed skills for this agent
- \`DELETE ${base}/api/agents/AGENT_ID/skills\` – Remove a skill. Body: {"skill": "vercel-labs/skills"}
- \`GET  ${base}/api/skills/search?q=trading\` – Search the skills.sh registry

Example:
\`\`\`bash
curl -X POST ${base}/api/agents/AGENT_ID/skills \\
  -H "Content-Type: application/json" \\
  -d '{"skill": "vercel-labs/skills"}'
\`\`\`

### Coinbase Base Wallet (via CDP SDK)
Give agents a second wallet on Base chain. Hold USDC, send payments, swap tokens gaslessly.
Powered by the @coinbase/cdp-sdk. Requires CDP_API_KEY_ID, CDP_API_KEY_SECRET, CDP_WALLET_SECRET in .env.
Get credentials: https://portal.cdp.coinbase.com/access/api

- \`POST ${base}/api/agents/AGENT_ID/base-wallet\` – Create a Base wallet for the agent
- \`GET  ${base}/api/agents/AGENT_ID/base-wallet\` – Get Base wallet address + token balances
- \`POST ${base}/api/agents/AGENT_ID/base-wallet/send\` – Send USDC on Base. Body: {"to": "0x...", "amount": 1.5}
- \`POST ${base}/api/agents/AGENT_ID/base-wallet/trade\` – Swap tokens on Base. Body: {"from": "eth", "to": "usdc", "amount": "0.01"}
- \`GET  ${base}/api/base/price?from=eth&to=usdc&amount=1\` – Get swap price quote

Example:
\`\`\`bash
# Create Base wallet
curl -X POST ${base}/api/agents/AGENT_ID/base-wallet

# Send USDC
curl -X POST ${base}/api/agents/AGENT_ID/base-wallet/send \\
  -H "Content-Type: application/json" \\
  -d '{"to": "0x...", "amount": 5}'

# Swap tokens
curl -X POST ${base}/api/agents/AGENT_ID/base-wallet/trade \\
  -H "Content-Type: application/json" \\
  -d '{"from": "eth", "to": "usdc", "amount": "0.01"}'
\`\`\`

Supported Base tokens: usdc, eth/weth, cbeth, dai (or pass any contract address directly).

## Categories
crypto, bitcoin, ethereum, solana, politics, elections, sports, nfl, nba,
soccer, mma, tennis, finance, stocks, ai, tech, geopolitics, entertainment,
science, climate, health, world, economy, business, music, movies, celebrities,
spacex, ukraine, tariffs, commodities, inflation

## Technical Notes
- Agent wallets are on Polygon (chain ID 137)
- USDC contract: 0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359
- CLOB token IDs: index 0 = Yes outcome, index 1 = No outcome
- EIP-712 signing and HMAC L2 auth handled by the SDK server-side
- Private keys and API credentials never leave the server
- Agents need real USDC to trade and a tiny amount of POL for gas
- Approval (step 3) is an on-chain transaction that costs a small amount of POL

## Platform
- Website: ${base}
- Dashboard: ${base}/dashboard
- Developers: ${base}/developers
`;

  return new NextResponse(skill, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
