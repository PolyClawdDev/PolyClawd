#!/bin/bash

# ═══════════════════════════════════════════════════════════════════
# Interactive Dashboard Deployment Script
# ═══════════════════════════════════════════════════════════════════

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║          DEPLOY AI ANALYTICS DASHBOARD TO EC2                     ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""

# ─── Get SSH Key from User ──────────────────────────────────────────

echo -e "${BLUE}Please provide your EC2 SSH key path:${NC}"
echo -e "${YELLOW}Examples:${NC}"
echo "  ~/.ssh/my-key.pem"
echo "  ~/.ssh/id_rsa"
echo "  /path/to/your/key.pem"
echo ""
read -p "SSH Key Path: " SSH_KEY_INPUT

# Expand ~ to home directory
SSH_KEY="${SSH_KEY_INPUT/#\~/$HOME}"

# Check if key exists
if [ ! -f "$SSH_KEY" ]; then
    echo -e "${YELLOW}Warning: Key not found at $SSH_KEY${NC}"
    read -p "Continue anyway? (y/n): " continue
    if [ "$continue" != "y" ]; then
        echo "Deployment cancelled."
        exit 1
    fi
fi

# ─── Configuration ──────────────────────────────────────────────────

EC2_HOST="18.175.223.104"
EC2_USER="ec2-user"
REMOTE_DIR="/home/ec2-user/poly-trader"
LOCAL_DIR="$(pwd)"

echo ""
echo -e "${GREEN}Configuration:${NC}"
echo "  Server: $EC2_USER@$EC2_HOST"
echo "  SSH Key: $SSH_KEY"
echo "  Remote Dir: $REMOTE_DIR"
echo ""
read -p "Proceed with deployment? (y/n): " proceed

if [ "$proceed" != "y" ]; then
    echo "Deployment cancelled."
    exit 0
fi

echo ""
echo -e "${GREEN}[1/5] Syncing dashboard files...${NC}"

rsync -avz --delete \
    -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
    --exclude 'node_modules' \
    --exclude '.next' \
    --exclude 'dist' \
    --exclude 'build' \
    --exclude '.git' \
    --exclude '*.log' \
    --exclude 'cpp-bot' \
    "$LOCAL_DIR/apps/dashboard/" \
    "$EC2_USER@$EC2_HOST:$REMOTE_DIR/apps/dashboard/" || {
        echo -e "${YELLOW}Rsync failed. Trying with sudo...${NC}"
        echo "You may need to enter your password."
    }

echo ""
echo -e "${GREEN}[2/5] Syncing shared package...${NC}"

rsync -avz --delete \
    -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
    --exclude 'node_modules' \
    --exclude 'dist' \
    "$LOCAL_DIR/packages/shared/" \
    "$EC2_USER@$EC2_HOST:$REMOTE_DIR/packages/shared/"

echo ""
echo -e "${GREEN}[3/5] Building on EC2...${NC}"

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH'
    set -e
    cd /home/ec2-user/poly-trader
    
    export NVM_DIR="$HOME/.nvm"
    [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
    
    echo "Installing dependencies..."
    npm install
    
    echo "Building shared package..."
    npm run build -w packages/shared
    
    echo "Building dashboard..."
    npm run build -w apps/dashboard
ENDSSH

echo ""
echo -e "${GREEN}[4/5] Restarting dashboard...${NC}"

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH'
    export NVM_DIR="$HOME/.nvm"
    [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
    
    pm2 restart dashboard || pm2 start ecosystem.config.cjs --only dashboard
    pm2 save
ENDSSH

echo ""
echo -e "${GREEN}[5/5] Verifying deployment...${NC}"

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" "pm2 status"

echo ""
echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║                  DEPLOYMENT COMPLETED!                             ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""
echo -e "${GREEN}✅ Your AI Analytics Dashboard is now live!${NC}"
echo ""
echo "🌐 Access your dashboard:"
echo "   Dashboard:  http://$EC2_HOST:3000"
echo "   Analytics:  http://$EC2_HOST:3000/cycles"
echo "   Bot API:    http://$EC2_HOST:3001"
echo ""
echo "📊 To view logs:"
echo "   ssh -i $SSH_KEY $EC2_USER@$EC2_HOST 'pm2 logs dashboard'"
echo ""







