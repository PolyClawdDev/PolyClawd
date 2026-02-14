// PM2 Ecosystem - Directional bot (BTC 5m, max $50)
// SECURITY: All sensitive values loaded from environment variables
// Make sure .env is loaded before starting PM2

module.exports = {
  apps: [
    {
      name: 'poly-trader-directional',
      script: './build/poly-trader-directional',
      cwd: '/home/ec2-user/poly-trader/cpp-bot',
      
      // Environment variables - loaded from .env file
      // NEVER hardcode secrets here!
      env: {
        // Directional bot config (BTC 5m)
        
        // Core settings
        TRADING_MODE: 'PAPER',  // 📝 PAPER TRADING (simulated $1000)
        MARKET_PREFIX: process.env.MARKET_PREFIX || 'btc',
        
        // ═══ DYNAMIC THRESHOLD (v2.0 - NOT fixed MIN_EDGE!) ═══
        BASE_UNCERTAINTY_BUFFER_BPS: process.env.BASE_UNCERTAINTY_BUFFER_BPS || '30',
        CONFIDENCE_BUFFER_SCALE: process.env.CONFIDENCE_BUFFER_SCALE || '2.0',
        VOLATILITY_BUFFER_SCALE: process.env.VOLATILITY_BUFFER_SCALE || '0.5',
        
        // ═══ HIGH-FEE ZONE AVOIDANCE (near 0.50) ═══
        HIGH_FEE_ZONE_THRESHOLD: process.env.HIGH_FEE_ZONE_THRESHOLD || '0.10',
        TAKER_OVERRIDE_EDGE_BPS: process.env.TAKER_OVERRIDE_EDGE_BPS || '300',
        
        // ═══ POSITION SIZING ═══
        MAX_LOSS_PER_TRADE: process.env.MAX_LOSS_PER_TRADE || '50',
        MAX_POSITION_USDC: process.env.MAX_POSITION_USDC || '100',
        MAX_SHARES_PER_SIDE: '100',  // 🔒 HARDCAP at 100 shares
        KELLY_FRACTION: process.env.KELLY_FRACTION || '0.15',
        
        // ═══ RISK LIMITS ═══
        MAX_DAILY_LOSS: process.env.MAX_DAILY_LOSS || '100',
        MAX_DRAWDOWN_PCT: process.env.MAX_DRAWDOWN_PCT || '5',
        
        // ═══ EXECUTION ═══
        ORDER_COOLDOWN_MS: process.env.ORDER_COOLDOWN_MS || '100',
        MAX_ORDERS_PER_WINDOW: process.env.MAX_ORDERS_PER_WINDOW || '20',
        
        // ═══ EXIT RULES ═══
        STOP_LOSS_PCT: process.env.STOP_LOSS_PCT || '30',
        MAX_HOLD_SEC: process.env.MAX_HOLD_SEC || '180',
        
        // Database
        DATABASE_URL: process.env.DATABASE_URL,
        
        // Polymarket credentials from environment
        POLYMARKET_PRIVATE_KEY: process.env.POLYMARKET_PRIVATE_KEY,
        POLYMARKET_API_KEY: process.env.POLYMARKET_API_KEY,
        POLYMARKET_SECRET: process.env.POLYMARKET_SECRET,
        POLYMARKET_PASSPHRASE: process.env.POLYMARKET_PASSPHRASE,
        POLYMARKET_MAKER_ADDRESS: process.env.POLYMARKET_MAKER_ADDRESS,
        
        // Builder API for gasless redemption
        POLY_BUILDER_API_KEY: process.env.POLY_BUILDER_API_KEY,
        POLY_BUILDER_SECRET: process.env.POLY_BUILDER_SECRET,
        POLY_BUILDER_PASSPHRASE: process.env.POLY_BUILDER_PASSPHRASE,
        
        // Dashboard auth
        DASH_USER: process.env.DASH_USER,
        DASH_PASS: process.env.DASH_PASS,
        BOT_AUTH_CREDENTIALS: process.env.BOT_AUTH_CREDENTIALS,
        
        // Server ports
        BOT_PORT: process.env.BOT_PORT || '3001',
        WS_PORT: process.env.WS_PORT || '3002',
        OB_WS_PORT: process.env.OB_WS_PORT || '3003',
      },
      
      // Process settings
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      
      // Logging
      error_file: '/home/ec2-user/poly-trader/cpp-bot/logs/error.log',
      out_file: '/home/ec2-user/poly-trader/cpp-bot/logs/out.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
    },
  ],
};
