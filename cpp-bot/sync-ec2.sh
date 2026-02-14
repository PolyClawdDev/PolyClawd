#!/bin/bash
set -e

# ═══════════════════════════════════════════════════════════════════
# DIRECTIONAL HFT BOT v2.0 - Sync to EC2 and Restart
# ═══════════════════════════════════════════════════════════════════

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
RED='\033[0;31m'
CYAN='\033[0;36m'
NC='\033[0m'

echo ""
echo -e "${CYAN}╔══════════════════════════════════════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║                                                                              ║${NC}"
echo -e "${CYAN}║   🔥 DIRECTIONAL HFT BOT v2.0 - DEPLOY TO EC2                               ║${NC}"
echo -e "${CYAN}║                                                                              ║${NC}"
echo -e "${CYAN}╠══════════════════════════════════════════════════════════════════════════════╣${NC}"
echo -e "${CYAN}║   v2.0 FEATURES:                                                            ║${NC}"
echo -e "${CYAN}║   ✅ Correct Polymarket fee model (output asset basis)                     ║${NC}"
echo -e "${CYAN}║   ✅ Dynamic threshold (NOT fixed MIN_EDGE_BPS!)                           ║${NC}"
echo -e "${CYAN}║   ✅ Distance-to-open probability model                                    ║${NC}"
echo -e "${CYAN}║   ✅ Avoid taker near 0.50 (fees are 156+ bps there!)                      ║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════════════════════════════════════════╝${NC}"
echo ""

# ─── Configuration ──────────────────────────────────────────────────

# Try to find SSH key automatically
if [ -f ~/Downloads/POLYKEY.pem ]; then
    SSH_KEY=~/Downloads/POLYKEY.pem
elif [ -f ~/Desktop/POLYKEY.pem ]; then
    SSH_KEY=~/Desktop/POLYKEY.pem
elif [ -f ~/.ssh/POLYKEY.pem ]; then
    SSH_KEY=~/.ssh/POLYKEY.pem
elif [ -f ~/.ssh/id_rsa ]; then
    SSH_KEY=~/.ssh/id_rsa
else
    echo -e "${BLUE}Please provide your EC2 SSH key path:${NC}"
    read -p "SSH Key Path: " SSH_KEY_INPUT
    SSH_KEY="${SSH_KEY_INPUT/#\~/$HOME}"
fi

EC2_HOST="13.42.52.148"
EC2_USER="ec2-user"
REMOTE_DIR="/home/ec2-user/poly-trader/cpp-bot"
LOCAL_DIR="$(pwd)"

echo -e "${GREEN}Configuration:${NC}"
echo "  Server: $EC2_USER@$EC2_HOST"
echo "  SSH Key: $SSH_KEY"
echo "  Local: $LOCAL_DIR"
echo "  Remote: $REMOTE_DIR"
echo ""

# ─── Sync Files ─────────────────────────────────────────────────────

echo -e "${GREEN}[1/5] Syncing source files to EC2...${NC}"

rsync -avz --delete \
    -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
    --exclude 'build/' \
    --exclude '.git' \
    --exclude '*.o' \
    --exclude '*.log' \
    --exclude 'logs/' \
    "$LOCAL_DIR/" \
    "$EC2_USER@$EC2_HOST:$REMOTE_DIR/" || {
        echo -e "${RED}❌ Rsync failed!${NC}"
        exit 1
    }

echo ""
echo -e "${GREEN}[2/5] Building DIRECTIONAL HFT BOT v2.0 on EC2...${NC}"

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH'
    set -e
    cd /home/ec2-user/poly-trader/cpp-bot
    
    echo "Creating build directory..."
    mkdir -p build
    mkdir -p logs
    cd build
    
    echo "Running CMake..."
    cmake -DCMAKE_BUILD_TYPE=Release ..
    
    echo "Compiling DIRECTIONAL BOT..."
    make -j$(nproc) poly-trader-directional
    
    echo ""
    echo "✅ Build complete!"
    echo ""
    echo "Built executable:"
    ls -lh poly-trader-directional 2>/dev/null || ls -lh
ENDSSH

echo ""
echo -e "${GREEN}[3/5] Stopping old bots...${NC}"

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH'
    echo "Stopping old processes..."
    
    # Stop ALL old bots
    pm2 stop all 2>/dev/null || true
    pm2 delete all 2>/dev/null || true
    
    echo "✅ All old bots stopped"
ENDSSH

echo ""
echo -e "${GREEN}[4/5] Starting DIRECTIONAL HFT BOT v2.0...${NC}"

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH'
    cd /home/ec2-user/poly-trader/cpp-bot
    
    # Load environment variables
    if [ -f /home/ec2-user/poly-trader/.env ]; then
        export $(cat /home/ec2-user/poly-trader/.env | grep -v '^#' | xargs)
        echo "✅ Loaded .env file"
    fi
    
    # Start directional bot using PM2 with ecosystem config
    pm2 start ecosystem.config.js
    pm2 save
    
    echo ""
    echo "✅ DIRECTIONAL HFT BOT v2.0 STARTED!"
ENDSSH

echo ""
echo -e "${GREEN}[5/5] Checking status...${NC}"

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH'
    echo ""
    echo "PM2 Process Status:"
    pm2 status
    echo ""
    echo "Recent Logs:"
    echo "────────────────────────────────────────────────────────────────────"
    pm2 logs poly-trader-directional --lines 30 --nostream 2>/dev/null || pm2 logs --lines 30 --nostream
ENDSSH

echo ""
echo -e "${CYAN}╔══════════════════════════════════════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║                                                                              ║${NC}"
echo -e "${CYAN}║   🔥 DIRECTIONAL HFT BOT v2.0 DEPLOYED!                                     ║${NC}"
echo -e "${CYAN}║                                                                              ║${NC}"
echo -e "${CYAN}╠══════════════════════════════════════════════════════════════════════════════╣${NC}"
echo -e "${CYAN}║                                                                              ║${NC}"
echo -e "${CYAN}║   Strategy: BTC Directional Trading on 15-min Markets                       ║${NC}"
echo -e "${CYAN}║   v2.0: Corrected fees, dynamic thresholds, distance-to-open model          ║${NC}"
echo -e "${CYAN}║                                                                              ║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════════════════════════════════════════╝${NC}"
echo ""
echo -e "${GREEN}📊 To view live logs:${NC}"
echo "   ssh -i $SSH_KEY $EC2_USER@$EC2_HOST 'pm2 logs poly-trader-directional'"
echo ""
echo -e "${GREEN}🔧 To SSH into server:${NC}"
echo "   ssh -i $SSH_KEY $EC2_USER@$EC2_HOST"
echo ""
echo -e "${GREEN}⚙️  To adjust config:${NC}"
echo "   Edit ecosystem.config.js then re-run this script"
echo ""
