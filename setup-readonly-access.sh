#!/bin/bash
# ═══════════════════════════════════════════════════════════════════
# QUICK SETUP: Read-Only Log Access via Cloudflare Tunnel
# Run this on your EC2 server to give friends access to logs
# ═══════════════════════════════════════════════════════════════════

set -e

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

echo -e "${BLUE}╔═══════════════════════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║   POLY TRADER - Read-Only Log Access Setup               ║${NC}"
echo -e "${BLUE}╚═══════════════════════════════════════════════════════════╝${NC}"
echo ""

log() { echo -e "${GREEN}[✓]${NC} $1"; }
warn() { echo -e "${YELLOW}[!]${NC} $1"; }

# Check if cloudflared is installed
if ! command -v cloudflared &> /dev/null; then
    log "Installing cloudflared..."
    curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /tmp/cloudflared
    sudo mv /tmp/cloudflared /usr/local/bin/
    sudo chmod +x /usr/local/bin/cloudflared
    log "Cloudflared installed!"
fi

# Login to Cloudflare if not already
if [ ! -f "$HOME/.cloudflared/cert.pem" ]; then
    warn "Opening browser to login to Cloudflare..."
    warn "Follow the link that appears below:"
    echo ""
    cloudflared tunnel login
    echo ""
fi

# Create tunnel if it doesn't exist
TUNNEL_NAME="poly-trader-readonly"
if cloudflared tunnel list 2>/dev/null | grep -q "$TUNNEL_NAME"; then
    log "Using existing tunnel"
    TUNNEL_ID=$(cloudflared tunnel list | grep "$TUNNEL_NAME" | awk '{print $1}')
else
    log "Creating new tunnel..."
    cloudflared tunnel create $TUNNEL_NAME
    TUNNEL_ID=$(cloudflared tunnel list | grep "$TUNNEL_NAME" | awk '{print $1}')
fi

# Create config
mkdir -p ~/.cloudflared
cat > ~/.cloudflared/config.yml << EOF
tunnel: $TUNNEL_ID
credentials-file: /home/ec2-user/.cloudflared/$TUNNEL_ID.json

ingress:
  - hostname: polytrader.CHANGEME.com
    service: http://localhost:3000
  - service: http_status:404
EOF

log "Tunnel created: $TUNNEL_NAME"
log "Tunnel ID: $TUNNEL_ID"
echo ""

echo -e "${YELLOW}═══════════════════════════════════════════════════════════${NC}"
echo -e "${YELLOW}NEXT STEPS:${NC}"
echo ""
echo "1. Go to Cloudflare Dashboard → Your Domain → DNS"
echo "2. Add CNAME record:"
echo "   - Name: polytrader (or any subdomain you want)"
echo "   - Target: ${TUNNEL_ID}.cfargotunnel.com"
echo "   - Proxy: ON (orange cloud)"
echo ""
echo "3. Update config with your domain:"
echo "   nano ~/.cloudflared/config.yml"
echo "   (Replace CHANGEME.com with your actual domain)"
echo ""
echo "4. Start the tunnel:"
echo "   cloudflared tunnel run $TUNNEL_NAME &"
echo ""
echo "5. Share this URL with your friend:"
echo "   https://polytrader.YOURDOMAIN.com"
echo ""
echo -e "${GREEN}They'll see live logs - no login needed!${NC}"
echo -e "${YELLOW}═══════════════════════════════════════════════════════════${NC}"

