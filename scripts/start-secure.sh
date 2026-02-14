#!/bin/bash
# ═══════════════════════════════════════════════════════════════════════════════
# SECURE BOT STARTUP SCRIPT
# ═══════════════════════════════════════════════════════════════════════════════
# This script fetches secrets from AWS Secrets Manager and starts the bot
# The secrets are loaded into environment variables (never written to disk)
# ═══════════════════════════════════════════════════════════════════════════════

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

echo "╔══════════════════════════════════════════════════════════════════╗"
echo "║         🔐 SECURE BOT STARTUP                                    ║"
echo "╚══════════════════════════════════════════════════════════════════╝"
echo ""

# Get region from AWS config or default
REGION=$(aws configure get region 2>/dev/null || echo "eu-west-2")
SECRET_NAME="polytrader/credentials"

echo "🔑 Fetching secrets from AWS Secrets Manager..."
echo "   Region: $REGION"
echo "   Secret: $SECRET_NAME"
echo ""

# Fetch secrets from AWS
SECRETS_JSON=$(aws secretsmanager get-secret-value \
    --secret-id "$SECRET_NAME" \
    --region "$REGION" \
    --query 'SecretString' \
    --output text 2>/dev/null)

if [ -z "$SECRETS_JSON" ]; then
    echo "❌ Failed to fetch secrets from AWS!"
    echo "   Make sure you've run: ./setup-aws-secrets.sh"
    exit 1
fi

echo "✅ Secrets fetched successfully!"
echo ""

# Parse JSON and export as environment variables
# Using jq if available, otherwise python
if command -v jq &> /dev/null; then
    export POLYMARKET_PRIVATE_KEY=$(echo "$SECRETS_JSON" | jq -r '.POLYMARKET_PRIVATE_KEY')
    export POLYMARKET_API_KEY=$(echo "$SECRETS_JSON" | jq -r '.POLYMARKET_API_KEY')
    export POLYMARKET_SECRET=$(echo "$SECRETS_JSON" | jq -r '.POLYMARKET_SECRET')
    export POLYMARKET_PASSPHRASE=$(echo "$SECRETS_JSON" | jq -r '.POLYMARKET_PASSPHRASE')
    export POLYMARKET_MAKER_ADDRESS=$(echo "$SECRETS_JSON" | jq -r '.POLYMARKET_MAKER_ADDRESS')
    export POLYMARKET_SIGNER_ADDRESS=$(echo "$SECRETS_JSON" | jq -r '.POLYMARKET_SIGNER_ADDRESS')
    export POLY_BUILDER_API_KEY=$(echo "$SECRETS_JSON" | jq -r '.POLY_BUILDER_API_KEY')
    export POLY_BUILDER_SECRET=$(echo "$SECRETS_JSON" | jq -r '.POLY_BUILDER_SECRET')
    export POLY_BUILDER_PASSPHRASE=$(echo "$SECRETS_JSON" | jq -r '.POLY_BUILDER_PASSPHRASE')
    export OPENAI_API_KEY=$(echo "$SECRETS_JSON" | jq -r '.OPENAI_API_KEY // empty')
    export ANTHROPIC_API_KEY=$(echo "$SECRETS_JSON" | jq -r '.ANTHROPIC_API_KEY // empty')
else
    # Fallback to Python
    eval $(python3 -c "
import json, sys
secrets = json.loads('''$SECRETS_JSON''')
for key, value in secrets.items():
    if value:
        print(f'export {key}=\"{value}\"')
")
fi

echo "✅ Environment variables set (not written to disk!)"
echo ""

# Load non-sensitive config from .env if it exists
if [ -f "$PROJECT_DIR/.env" ]; then
    echo "📄 Loading non-sensitive config from .env..."
    set -a
    source "$PROJECT_DIR/.env"
    set +a
fi

# Verify critical variables are set
if [ -z "$POLYMARKET_PRIVATE_KEY" ]; then
    echo "❌ POLYMARKET_PRIVATE_KEY not set!"
    exit 1
fi

if [ -z "$POLYMARKET_MAKER_ADDRESS" ]; then
    echo "❌ POLYMARKET_MAKER_ADDRESS not set!"
    exit 1
fi

echo "✅ Credentials verified:"
echo "   Maker: ${POLYMARKET_MAKER_ADDRESS:0:10}...${POLYMARKET_MAKER_ADDRESS: -4}"
echo "   Signer: ${POLYMARKET_SIGNER_ADDRESS:0:10}...${POLYMARKET_SIGNER_ADDRESS: -4}"
echo ""

# Start the bot based on argument
BOT_TYPE="${1:-directional}"

case "$BOT_TYPE" in
    "directional")
        echo "🚀 Starting Directional Bot..."
        cd "$PROJECT_DIR/cpp-bot"
        ./build/poly-trader-directional
        ;;
    "pm2")
        echo "🚀 Starting with PM2..."
        cd "$PROJECT_DIR/cpp-bot"
        pm2 start ecosystem.config.js
        pm2 logs poly-trader-directional
        ;;
    "dashboard")
        echo "🚀 Starting Dashboard..."
        cd "$PROJECT_DIR/apps/dashboard"
        npm run start
        ;;
    "all")
        echo "🚀 Starting Bot + Dashboard with PM2..."
        cd "$PROJECT_DIR/cpp-bot"
        pm2 start ecosystem.config.js
        cd "$PROJECT_DIR/apps/dashboard"
        pm2 start npm --name "dashboard" -- start
        pm2 logs
        ;;
    *)
        echo "Usage: $0 [directional|pm2|dashboard|all]"
        exit 1
        ;;
esac
