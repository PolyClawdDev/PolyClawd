#!/bin/bash
# ═══════════════════════════════════════════════════════════════════
# INSTANT LOG SHARING - No domain required!
# Creates a temporary public URL to share logs with friends
# Run this on your EC2 server
# ═══════════════════════════════════════════════════════════════════

set -e

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'

echo -e "${CYAN}"
echo "╔═══════════════════════════════════════════════════════════╗"
echo "║   🚀 INSTANT LOG SHARING - Copy & Send URL!              ║"
echo "╚═══════════════════════════════════════════════════════════╝"
echo -e "${NC}"

# Install cloudflared if needed
if ! command -v cloudflared &> /dev/null; then
    echo -e "${YELLOW}[!] Installing cloudflared...${NC}"
    curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /tmp/cloudflared
    sudo mv /tmp/cloudflared /usr/local/bin/
    sudo chmod +x /usr/local/bin/cloudflared
fi

echo -e "${GREEN}[✓] Starting public tunnel to dashboard...${NC}"
echo -e "${YELLOW}[!] This will show a public HTTPS URL - share it with your friend!${NC}"
echo ""
echo -e "${CYAN}────────────────────────────────────────────────────────────${NC}"
echo ""

# Create tunnel to dashboard (port 3000)
cloudflared tunnel --url http://localhost:3000

