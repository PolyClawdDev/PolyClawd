// PM2 Ecosystem Configuration - SECURE VERSION
// Uses AWS Secrets Manager instead of environment variables
// Secrets are fetched at startup and never written to disk

const { execSync } = require('child_process');

// Fetch secrets from AWS Secrets Manager at PM2 startup
function fetchSecrets() {
  try {
    const region = process.env.AWS_REGION || 'eu-west-2';
    const secretName = 'polytrader/credentials';
    
    const result = execSync(
      `aws secretsmanager get-secret-value --secret-id "${secretName}" --region "${region}" --query 'SecretString' --output text`,
      { encoding: 'utf8', timeout: 10000 }
    );
    
    return JSON.parse(result.trim());
  } catch (error) {
    console.error('❌ Failed to fetch secrets from AWS:', error.message);
    console.error('   Make sure AWS CLI is configured and secrets are stored.');
    console.error('   Run: ./scripts/setup-aws-secrets.sh');
    process.exit(1);
  }
}

// Fetch secrets
console.log('🔐 Fetching secrets from AWS Secrets Manager...');
const secrets = fetchSecrets();
console.log('✅ Secrets loaded successfully!');

module.exports = {
  apps: [
    {
      name: 'poly-trader-directional',
      script: './build/poly-trader-directional',
      cwd: '/home/ec2-user/poly-trader/cpp-bot',
      
      // Environment variables - sensitive ones from AWS, non-sensitive from config
      env: {
        // ═══════════════════════════════════════════════════════════════════
        // SECURE CONFIGURATION - Secrets from AWS Secrets Manager
        // ═══════════════════════════════════════════════════════════════════
        
        // From AWS Secrets Manager (encrypted, audited)
        POLYMARKET_PRIVATE_KEY: secrets.POLYMARKET_PRIVATE_KEY,
        POLYMARKET_API_KEY: secrets.POLYMARKET_API_KEY,
        POLYMARKET_SECRET: secrets.POLYMARKET_SECRET,
        POLYMARKET_PASSPHRASE: secrets.POLYMARKET_PASSPHRASE,
        POLYMARKET_MAKER_ADDRESS: secrets.POLYMARKET_MAKER_ADDRESS,
        POLYMARKET_SIGNER_ADDRESS: secrets.POLYMARKET_SIGNER_ADDRESS,
        POLY_BUILDER_API_KEY: secrets.POLY_BUILDER_API_KEY,
        POLY_BUILDER_SECRET: secrets.POLY_BUILDER_SECRET,
        POLY_BUILDER_PASSPHRASE: secrets.POLY_BUILDER_PASSPHRASE,
        OPENAI_API_KEY: secrets.OPENAI_API_KEY || '',
        ANTHROPIC_API_KEY: secrets.ANTHROPIC_API_KEY || '',
        
        // ═══════════════════════════════════════════════════════════════════
        // NON-SENSITIVE CONFIGURATION
        // ═══════════════════════════════════════════════════════════════════
        
        TRADING_MODE: 'LIVE',
        MARKET_PREFIX: process.env.MARKET_PREFIX || 'btc',
        
        // Dynamic threshold settings
        BASE_UNCERTAINTY_BUFFER_BPS: process.env.BASE_UNCERTAINTY_BUFFER_BPS || '30',
        CONFIDENCE_BUFFER_SCALE: process.env.CONFIDENCE_BUFFER_SCALE || '2.0',
        VOLATILITY_BUFFER_SCALE: process.env.VOLATILITY_BUFFER_SCALE || '0.5',
        HIGH_FEE_ZONE_THRESHOLD: process.env.HIGH_FEE_ZONE_THRESHOLD || '0.10',
        TAKER_OVERRIDE_EDGE_BPS: process.env.TAKER_OVERRIDE_EDGE_BPS || '300',
        
        // Position sizing
        MAX_LOSS_PER_TRADE: process.env.MAX_LOSS_PER_TRADE || '50',
        MAX_POSITION_USDC: process.env.MAX_POSITION_USDC || '100',
        MAX_SHARES_PER_SIDE: '100',
        KELLY_FRACTION: process.env.KELLY_FRACTION || '0.15',
        
        // Risk limits
        MAX_DAILY_LOSS: process.env.MAX_DAILY_LOSS || '100',
        MAX_DRAWDOWN_PCT: process.env.MAX_DRAWDOWN_PCT || '5',
        
        // Execution
        ORDER_COOLDOWN_MS: process.env.ORDER_COOLDOWN_MS || '100',
        MAX_ORDERS_PER_WINDOW: process.env.MAX_ORDERS_PER_WINDOW || '20',
        STOP_LOSS_PCT: process.env.STOP_LOSS_PCT || '30',
        MAX_HOLD_SEC: process.env.MAX_HOLD_SEC || '180',
        
        // Database (non-sensitive - local connection)
        DATABASE_URL: process.env.DATABASE_URL || 'postgresql://polytrader:polytrader@localhost:5432/polytrader',
        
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
