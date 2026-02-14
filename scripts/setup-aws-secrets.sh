#!/bin/bash
# ═══════════════════════════════════════════════════════════════════════════════
# AWS SECRETS MANAGER SETUP SCRIPT
# ═══════════════════════════════════════════════════════════════════════════════
# This script stores your secrets in AWS Secrets Manager
# Run this ONCE to set up your secrets, then use start-secure.sh to run the bot
# ═══════════════════════════════════════════════════════════════════════════════

set -e

echo "╔══════════════════════════════════════════════════════════════════╗"
echo "║         AWS SECRETS MANAGER SETUP                                 ║"
echo "╚══════════════════════════════════════════════════════════════════╝"
echo ""

# Check if AWS CLI is installed
if ! command -v aws &> /dev/null; then
    echo "❌ AWS CLI not installed. Install it first:"
    echo "   curl 'https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip' -o 'awscliv2.zip'"
    echo "   unzip awscliv2.zip && sudo ./aws/install"
    exit 1
fi

# Check if AWS is configured
if ! aws sts get-caller-identity &> /dev/null; then
    echo "❌ AWS CLI not configured. Run: aws configure"
    exit 1
fi

echo "✅ AWS CLI configured"
echo ""

# Get the AWS region
REGION=$(aws configure get region || echo "eu-west-2")
echo "📍 Using region: $REGION"
echo ""

# Prompt for secrets
echo "Enter your Polymarket credentials (they will be stored securely in AWS):"
echo ""

read -p "POLYMARKET_PRIVATE_KEY (with 0x prefix): " PRIVATE_KEY
read -p "POLYMARKET_API_KEY: " API_KEY
read -p "POLYMARKET_SECRET: " API_SECRET
read -p "POLYMARKET_PASSPHRASE: " PASSPHRASE
read -p "POLYMARKET_MAKER_ADDRESS: " MAKER_ADDRESS
read -p "POLYMARKET_SIGNER_ADDRESS: " SIGNER_ADDRESS
echo ""
read -p "POLY_BUILDER_API_KEY: " BUILDER_API_KEY
read -p "POLY_BUILDER_SECRET: " BUILDER_SECRET
read -p "POLY_BUILDER_PASSPHRASE: " BUILDER_PASSPHRASE
echo ""
read -p "OPENAI_API_KEY (optional, press enter to skip): " OPENAI_KEY
read -p "ANTHROPIC_API_KEY (optional, press enter to skip): " ANTHROPIC_KEY

# Create the secret JSON
SECRET_JSON=$(cat <<EOF
{
  "POLYMARKET_PRIVATE_KEY": "$PRIVATE_KEY",
  "POLYMARKET_API_KEY": "$API_KEY",
  "POLYMARKET_SECRET": "$API_SECRET",
  "POLYMARKET_PASSPHRASE": "$PASSPHRASE",
  "POLYMARKET_MAKER_ADDRESS": "$MAKER_ADDRESS",
  "POLYMARKET_SIGNER_ADDRESS": "$SIGNER_ADDRESS",
  "POLY_BUILDER_API_KEY": "$BUILDER_API_KEY",
  "POLY_BUILDER_SECRET": "$BUILDER_SECRET",
  "POLY_BUILDER_PASSPHRASE": "$BUILDER_PASSPHRASE",
  "OPENAI_API_KEY": "$OPENAI_KEY",
  "ANTHROPIC_API_KEY": "$ANTHROPIC_KEY"
}
EOF
)

echo ""
echo "📤 Storing secrets in AWS Secrets Manager..."

# Check if secret already exists
if aws secretsmanager describe-secret --secret-id "polytrader/credentials" --region "$REGION" &> /dev/null; then
    echo "🔄 Secret already exists, updating..."
    aws secretsmanager update-secret \
        --secret-id "polytrader/credentials" \
        --secret-string "$SECRET_JSON" \
        --region "$REGION"
else
    echo "🆕 Creating new secret..."
    aws secretsmanager create-secret \
        --name "polytrader/credentials" \
        --description "Polymarket trading bot credentials" \
        --secret-string "$SECRET_JSON" \
        --region "$REGION"
fi

echo ""
echo "╔══════════════════════════════════════════════════════════════════╗"
echo "║  ✅ SECRETS STORED SUCCESSFULLY!                                  ║"
echo "╠══════════════════════════════════════════════════════════════════╣"
echo "║                                                                   ║"
echo "║  Your secrets are now stored in AWS Secrets Manager:             ║"
echo "║  Secret Name: polytrader/credentials                             ║"
echo "║  Region: $REGION                                                 ║"
echo "║                                                                   ║"
echo "║  NEXT STEPS:                                                      ║"
echo "║  1. Remove secrets from your .env file                           ║"
echo "║  2. Use ./start-secure.sh to start the bot                       ║"
echo "║                                                                   ║"
echo "╚══════════════════════════════════════════════════════════════════╝"
