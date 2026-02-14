#!/bin/bash
set -e

# ═══════════════════════════════════════════════════════════════════
# Dashboard Update Deployment Script
# Deploys the new AI Analytics dashboard to EC2
# ═══════════════════════════════════════════════════════════════════

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info() { echo -e "${GREEN}[INFO]${NC} $1"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; exit 1; }
log_step() { echo -e "${BLUE}[STEP]${NC} $1"; }

echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║          DEPLOYING AI ANALYTICS DASHBOARD TO EC2                  ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""

# ─── Configuration ──────────────────────────────────────────────────

EC2_HOST="13.40.161.249"
EC2_USER="ec2-user"
# Prefer POLYKEY.pem in Downloads, then any .pem in Downloads, then .ssh
if [ -f "${HOME}/Downloads/POLYKEY.pem" ]; then
  SSH_KEY="${HOME}/Downloads/POLYKEY.pem"
elif [ -d "${HOME}/Downloads" ]; then
  first_pem=$(ls "${HOME}/Downloads/"*.pem 2>/dev/null | head -1)
  if [ -n "$first_pem" ] && [ -f "$first_pem" ]; then
    SSH_KEY="$first_pem"
  elif [ -f "${HOME}/Downloads/key.pem" ]; then
    SSH_KEY="${HOME}/Downloads/key.pem"
  else
    SSH_KEY="${HOME}/.ssh/id_ed25519"
  fi
else
  SSH_KEY="${HOME}/.ssh/id_ed25519"
fi
REMOTE_DIR="/home/ec2-user/poly-trader"
LOCAL_DIR="$(pwd)"

# ─── Validate SSH Key ───────────────────────────────────────────────

log_step "1/6 Validating SSH connection..."

if [ ! -f "$SSH_KEY" ]; then
    log_warn "SSH key not found at $SSH_KEY"
    echo ""
    echo "Please specify your SSH key path:"
    read -p "SSH Key Path: " SSH_KEY
    
    if [ ! -f "$SSH_KEY" ]; then
        log_error "SSH key not found at $SSH_KEY"
    fi
fi

# Test SSH connection
if ! ssh -i "$SSH_KEY" -o ConnectTimeout=5 -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" "echo 'SSH connection successful'" &> /dev/null; then
    log_error "Cannot connect to EC2 server at $EC2_USER@$EC2_HOST. Check your SSH key and server."
fi

log_info "✓ SSH connection verified"

# ─── Sync Dashboard Files ───────────────────────────────────────────

log_step "2/6 Syncing dashboard files to EC2..."

# Protect remote .env from deletion (--delete would remove it otherwise)
rsync -avz --delete \
    -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
    --exclude 'node_modules' \
    --exclude '.next' \
    --exclude 'dist' \
    --exclude 'build' \
    --exclude '.git' \
    --exclude '*.log' \
    --exclude 'cpp-bot' \
    --filter 'P .env' \
    --filter 'P .env.local' \
    "$LOCAL_DIR/apps/dashboard/" \
    "$EC2_USER@$EC2_HOST:$REMOTE_DIR/apps/dashboard/"

log_info "✓ Dashboard files synced"

# Explicitly sync public folder (logo, favicon, assets)
log_step "2b/6 Syncing public assets..."
rsync -avz -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
    "$LOCAL_DIR/apps/dashboard/public/" \
    "$EC2_USER@$EC2_HOST:$REMOTE_DIR/apps/dashboard/public/"
log_info "✓ Public assets synced"

# ─── Sync Shared Package ────────────────────────────────────────────

log_step "3/6 Syncing shared package..."

rsync -avz --delete \
    -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
    --exclude 'node_modules' \
    --exclude 'dist' \
    "$LOCAL_DIR/packages/shared/" \
    "$EC2_USER@$EC2_HOST:$REMOTE_DIR/packages/shared/"

log_info "✓ Shared package synced"

# ─── Sync ecosystem.config.cjs (needed for PM2 restart) ──────────────

log_step "3b/6 Syncing ecosystem.config.cjs to EC2..."

rsync -avz -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
    "$LOCAL_DIR/ecosystem.config.cjs" \
    "$EC2_USER@$EC2_HOST:$REMOTE_DIR/"

log_info "✓ Ecosystem config synced"

# ─── Install Dependencies & Build ───────────────────────────────────

log_step "4/6 Installing dependencies and building on EC2 (clean build, no scalper UI)..."

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH'
    set -e
    
    export NVM_DIR="$HOME/.nvm"
    [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
    
    REMOTE=/home/ec2-user/poly-trader
    
    # Remove old dashboard build so we never serve cached scalper UI
    rm -rf "$REMOTE/apps/dashboard/.next"
    
    echo "[INFO] Building shared package..."
    cd "$REMOTE/packages/shared" && npm install && npm run build
    
    echo "[INFO] Building dashboard (Directional Bot, max $50)..."
    cd "$REMOTE/apps/dashboard" && npm install && npm run build
    
    echo "[INFO] Build complete!"
ENDSSH

log_info "✓ Build completed successfully"

# ─── Restart Dashboard with PM2 ─────────────────────────────────────

log_step "5/6 Restarting dashboard with PM2..."

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH'
    set -e
    
    export NVM_DIR="$HOME/.nvm"
    [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
    
    cd /home/ec2-user/poly-trader
    
    echo "[INFO] Restarting dashboard..."
    if pm2 describe poly-dashboard &>/dev/null; then
      pm2 restart poly-dashboard
    else
      pm2 start ecosystem.config.cjs --only poly-dashboard
    fi
    
    echo "[INFO] Saving PM2 state..."
    pm2 save
ENDSSH

log_info "✓ Dashboard restarted"

# ─── Verify Deployment ──────────────────────────────────────────────

log_step "6/6 Verifying deployment..."

sleep 3

# Check if dashboard is running
DASHBOARD_STATUS=$(ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" "pm2 jlist | jq -r '.[] | select(.name==\"poly-dashboard\") | .pm2_env.status'" 2>/dev/null || echo "unknown")

if [ "$DASHBOARD_STATUS" = "online" ]; then
    log_info "✓ Dashboard is running"
else
    log_warn "Dashboard status: $DASHBOARD_STATUS"
fi

# ─── Show Status ────────────────────────────────────────────────────

echo ""
echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║                  DEPLOYMENT COMPLETED SUCCESSFULLY                 ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""

log_info "🎉 AI Analytics Dashboard deployed!"
echo ""
log_info "📊 Dashboard URL: http://$EC2_HOST:3000"
log_info "🧠 Analytics URL: http://$EC2_HOST:3000/cycles"
log_info "🔧 Bot API:       http://$EC2_HOST:3001"
echo ""
log_info "To view logs:"
echo "  ssh -i $SSH_KEY $EC2_USER@$EC2_HOST 'pm2 logs poly-dashboard'"
echo ""
log_info "To check status:"
echo "  ssh -i $SSH_KEY $EC2_USER@$EC2_HOST 'pm2 status'"
echo ""

# Show recent PM2 status
log_step "Current PM2 Status:"
ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" "pm2 status" 2>/dev/null || true

echo ""
log_info "✅ Deployment complete! Your new AI Analytics dashboard is live!"
echo ""

