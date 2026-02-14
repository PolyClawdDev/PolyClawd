// Load environment variables from .env file (optional: dotenv may not be installed at repo root)
try {
  require('dotenv').config({ path: '/home/ec2-user/poly-trader/.env', override: true });
} catch (e) {
  // dotenv not installed or .env missing; rely on shell env
}

module.exports = {
  apps: [
    // BTC Bot
    {
      name: 'cpp-bot-btc',
      script: './cpp-bot/build/poly-trader-cpp',
      cwd: '/home/ec2-user/poly-trader',
      restart_delay: 5000,
      max_restarts: 10,
      min_uptime: 10000,
      env: {
        MARKET_PREFIX: 'btc',
        DEFAULT_TRADING_MODE: 'LIVE',  // ALWAYS start in LIVE mode
        POLYMARKET_PRIVATE_KEY: process.env.POLYMARKET_PRIVATE_KEY,
        POLYMARKET_API_KEY: process.env.POLYMARKET_API_KEY,
        POLYMARKET_SECRET: process.env.POLYMARKET_SECRET,
        POLYMARKET_PASSPHRASE: process.env.POLYMARKET_PASSPHRASE,
        POLYMARKET_MAKER_ADDRESS: process.env.POLYMARKET_MAKER_ADDRESS,
        POLYMARKET_SIGNER_ADDRESS: process.env.POLYMARKET_SIGNER_ADDRESS,
        BOT_AUTH_CREDENTIALS: process.env.BOT_AUTH_CREDENTIALS,
        DATABASE_URL: process.env.DATABASE_URL,
        BOT_PORT: '3001',
        WS_PORT: '3002',
        OB_WS_PORT: '3003',
        ENTRY_THRESHOLD: process.env.ENTRY_THRESHOLD,
        SHARES: process.env.SHARES,
        SUM_TARGET: process.env.SUM_TARGET,
        MAX_POSITION_DOLLARS: process.env.MAX_POSITION_DOLLARS,
        DOLLARS_PER_TRADE: process.env.DOLLARS_PER_TRADE,
        CHEAP_SIDE_MULTIPLIER: process.env.CHEAP_SIDE_MULTIPLIER,
        HEDGE_COOLDOWN_MS: process.env.HEDGE_COOLDOWN_MS,
        TRADING_WINDOW_SEC: process.env.TRADING_WINDOW_SEC,
      },
    },
    // SOL Bot
    {
      name: 'cpp-bot-sol',
      script: './cpp-bot-sol/build/poly-trader-cpp',
      cwd: '/home/ec2-user/poly-trader',
      restart_delay: 5000,
      max_restarts: 10,
      min_uptime: 10000,
      env: {
        MARKET_PREFIX: 'sol',
        DEFAULT_TRADING_MODE: 'LIVE',  // ALWAYS start in LIVE mode
        POLYMARKET_PRIVATE_KEY: process.env.POLYMARKET_PRIVATE_KEY,
        POLYMARKET_API_KEY: process.env.POLYMARKET_API_KEY,
        POLYMARKET_SECRET: process.env.POLYMARKET_SECRET,
        POLYMARKET_PASSPHRASE: process.env.POLYMARKET_PASSPHRASE,
        POLYMARKET_MAKER_ADDRESS: process.env.POLYMARKET_MAKER_ADDRESS,
        POLYMARKET_SIGNER_ADDRESS: process.env.POLYMARKET_SIGNER_ADDRESS,
        BOT_AUTH_CREDENTIALS: process.env.BOT_AUTH_CREDENTIALS,
        DATABASE_URL: process.env.DATABASE_URL,
        BOT_PORT: '3004',
        WS_PORT: '3005',
        OB_WS_PORT: '3006',
        ENTRY_THRESHOLD: process.env.ENTRY_THRESHOLD,
        SHARES: process.env.SHARES,
        SUM_TARGET: process.env.SUM_TARGET,
        MAX_POSITION_DOLLARS: process.env.MAX_POSITION_DOLLARS,
        DOLLARS_PER_TRADE: process.env.DOLLARS_PER_TRADE,
        CHEAP_SIDE_MULTIPLIER: process.env.CHEAP_SIDE_MULTIPLIER,
        HEDGE_COOLDOWN_MS: process.env.HEDGE_COOLDOWN_MS,
        TRADING_WINDOW_SEC: process.env.TRADING_WINDOW_SEC,
      },
    },
    // Dashboard
    {
      name: 'poly-dashboard',
      script: 'npm',
      args: 'start',
      cwd: '/home/ec2-user/poly-trader/apps/dashboard',
      instances: 1,
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
        PORT: '3000',
        NEXT_PUBLIC_API_URL: 'https://twolegbandit.dev',
        BOT_AUTH_CREDENTIALS: process.env.BOT_AUTH_CREDENTIALS,
        BOT_URL: 'http://localhost:3001',
        OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      },
    },
    // Redeem Service
    {
      name: 'poly-redeem-service',
      script: './scripts/redeem-service.js',
      cwd: '/home/ec2-user/poly-trader',
      instances: 1,
      exec_mode: 'cluster',
      env: {
        POLYMARKET_PRIVATE_KEY: process.env.POLYMARKET_PRIVATE_KEY,
        POLYMARKET_SIGNER_ADDRESS: process.env.POLYMARKET_SIGNER_ADDRESS,
        POLYMARKET_MAKER_ADDRESS: process.env.POLYMARKET_MAKER_ADDRESS,
        POLY_BUILDER_API_KEY: process.env.POLY_BUILDER_API_KEY,
        POLY_BUILDER_SECRET: process.env.POLY_BUILDER_SECRET,
        POLY_BUILDER_PASSPHRASE: process.env.POLY_BUILDER_PASSPHRASE,
        BOT_PORT: '3001',
      },
    },
  ],
};

