#!/bin/bash
set -e

# ═══════════════════════════════════════════════════════════════════
# Cloudflare Tunnel Setup Script
# Run this on your EC2 server
# ═══════════════════════════════════════════════════════════════════

echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║         CLOUDFLARE TUNNEL SETUP FOR POLY TRADER                   ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

log_info() { echo -e "${GREEN}[INFO]${NC} $1"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; exit 1; }

# Check if running on EC2
if [ ! -d "/home/ec2-user" ]; then
    log_error "This script must be run on the EC2 server!"
fi

# Step 1: Install cloudflared
log_info "Step 1/5: Installing cloudflared..."
if ! command -v cloudflared &> /dev/null; then
    cd /tmp
    curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o cloudflared
    sudo mv cloudflared /usr/local/bin/
    sudo chmod +x /usr/local/bin/cloudflared
    log_info "✓ cloudflared installed successfully"
else
    log_info "✓ cloudflared already installed"
fi

cloudflared --version

# Step 2: Login to Cloudflare
log_info "Step 2/5: Login to Cloudflare..."
echo ""
log_warn "A URL will appear below. COPY IT and open it in your browser!"
log_warn "Then come back here after authorizing the tunnel."
echo ""
sleep 3

cloudflared tunnel login

if [ ! -f "$HOME/.cloudflared/cert.pem" ]; then
    log_error "Login failed or was cancelled"
fi

log_info "✓ Successfully logged in to Cloudflare!"

# Step 3: Create tunnel
log_info "Step 3/5: Creating tunnel..."
TUNNEL_NAME="poly-trader-bot"

# Check if tunnel already exists
if cloudflared tunnel list | grep -q "$TUNNEL_NAME"; then
    log_warn "Tunnel '$TUNNEL_NAME' already exists, using existing tunnel"
    TUNNEL_ID=$(cloudflared tunnel list | grep "$TUNNEL_NAME" | awk '{print $1}')
else
    cloudflared tunnel create $TUNNEL_NAME
    TUNNEL_ID=$(cloudflared tunnel list | grep "$TUNNEL_NAME" | awk '{print $1}')
fi

log_info "✓ Tunnel created: $TUNNEL_NAME"
log_info "✓ Tunnel ID: $TUNNEL_ID"

# Step 4: Create config file
log_info "Step 4/5: Creating tunnel configuration..."

mkdir -p ~/.cloudflared

cat > ~/.cloudflared/config.yml << EOF
tunnel: $TUNNEL_ID
credentials-file: /home/ec2-user/.cloudflared/$TUNNEL_ID.json

ingress:
  # Dashboard
  - hostname: trading.YOURDOMAIN.com
    service: http://localhost:3000
  # API
  - hostname: api.YOURDOMAIN.com
    service: http://localhost:3001
  # Catch-all
  - service: http_status:404
EOF

log_warn "⚠️  IMPORTANT: Edit ~/.cloudflared/config.yml and replace 'YOURDOMAIN.com' with your actual domain!"
log_info "✓ Config file created at ~/.cloudflared/config.yml"

# Step 5: Install as system service
log_info "Step 5/5: Installing tunnel as system service..."

sudo cloudflared service install
sudo systemctl enable cloudflared

log_info "✓ Tunnel installed as system service"

echo ""
echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║                    SETUP COMPLETE!                                 ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""
log_info "Tunnel ID: $TUNNEL_ID"
log_info "Config file: ~/.cloudflared/config.yml"
echo ""
log_warn "NEXT STEPS:"
echo "1. Edit config file: nano ~/.cloudflared/config.yml"
echo "2. Replace 'YOURDOMAIN.com' with your actual domain"
echo "3. Add DNS records in Cloudflare dashboard:"
echo ""
echo "   Record 1:"
echo "   - Type: CNAME"
echo "   - Name: trading"
echo "   - Target: $TUNNEL_ID.cfargotunnel.com"
echo "   - Proxy: ON (orange cloud)"
echo ""
echo "   Record 2:"
echo "   - Type: CNAME"
echo "   - Name: api"
echo "   - Target: $TUNNEL_ID.cfargotunnel.com"
echo "   - Proxy: ON (orange cloud)"
echo ""
echo "4. Start tunnel: sudo systemctl start cloudflared"
echo "5. Check status: sudo systemctl status cloudflared"
echo ""
log_info "Save this Tunnel ID somewhere safe: $TUNNEL_ID"
echo ""

