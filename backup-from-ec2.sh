#!/bin/bash

# ═══════════════════════════════════════════════════════════════════
# FULL EC2 BACKUP SCRIPT
# Downloads EVERYTHING from EC2 to local desktop
# ═══════════════════════════════════════════════════════════════════

echo ""
echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║           🔥 FULL EC2 SERVER BACKUP 🔥                            ║"
echo "║         Downloading EVERYTHING to your Desktop                    ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
MAGENTA='\033[0;35m'
CYAN='\033[0;36m'
NC='\033[0m'

log_info() { echo -e "${GREEN}[INFO]${NC} $1"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }
log_step() { echo -e "${MAGENTA}[STEP]${NC} $1"; }

# ─── Configuration ──────────────────────────────────────────────────

EC2_HOST="13.42.52.148"
EC2_USER="ec2-user"
REMOTE_DIR="/home/ec2-user"

# Try to find SSH key automatically
if [ -f ~/Downloads/liquiditysweep-london.pem ]; then
    SSH_KEY=~/Downloads/liquiditysweep-london.pem
elif [ -f ~/Desktop/liquiditysweep-london.pem ]; then
    SSH_KEY=~/Desktop/liquiditysweep-london.pem
elif [ -f ~/.ssh/polykey.pem ]; then
    SSH_KEY=~/.ssh/polykey.pem
elif [ -f ~/.ssh/id_rsa ]; then
    SSH_KEY=~/.ssh/id_rsa
else
    echo -e "${BLUE}Please provide your EC2 SSH key path:${NC}"
    read -p "SSH Key Path: " SSH_KEY_INPUT
    SSH_KEY="${SSH_KEY_INPUT/#\~/$HOME}"
fi

# Verify SSH key exists
if [ ! -f "$SSH_KEY" ]; then
    log_error "SSH key not found: $SSH_KEY"
    exit 1
fi

# Create timestamped backup folder on Desktop
TIMESTAMP=$(date +"%Y-%m-%d_%H-%M-%S")
BACKUP_DIR="$HOME/Desktop/EC2_FULL_BACKUP_$TIMESTAMP"

echo -e "${CYAN}═══════════════════════════════════════════════════════════════════${NC}"
echo -e "${CYAN}  BACKUP CONFIGURATION:${NC}"
echo -e "${CYAN}═══════════════════════════════════════════════════════════════════${NC}"
echo ""
echo "  🖥️  EC2 Server:    $EC2_USER@$EC2_HOST"
echo "  🔑 SSH Key:        $SSH_KEY"
echo "  📁 Remote Dir:     $REMOTE_DIR"
echo "  💾 Backup Dir:     $BACKUP_DIR"
echo ""

# Create backup directory
mkdir -p "$BACKUP_DIR"
mkdir -p "$BACKUP_DIR/database"
mkdir -p "$BACKUP_DIR/logs"
mkdir -p "$BACKUP_DIR/configs"
mkdir -p "$BACKUP_DIR/poly-trader"

# ═══════════════════════════════════════════════════════════════════
# STEP 1: Database Backup (PostgreSQL)
# ═══════════════════════════════════════════════════════════════════

echo ""
log_step "[1/6] 💾 BACKING UP DATABASE..."
echo ""

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH'
    echo "Creating database dump..."
    cd /home/ec2-user/poly-trader
    
    # Check if postgres container is running
    if docker ps | grep -q postgres; then
        # Dump the entire database
        docker-compose exec -T postgres pg_dumpall -U polytrader > /tmp/full_database_backup.sql 2>/dev/null || \
        docker exec $(docker ps -qf "name=postgres") pg_dumpall -U polytrader > /tmp/full_database_backup.sql 2>/dev/null
        
        # Also dump specific database in multiple formats
        docker-compose exec -T postgres pg_dump -U polytrader -d polytrader --format=plain > /tmp/polytrader_plain.sql 2>/dev/null || true
        docker-compose exec -T postgres pg_dump -U polytrader -d polytrader --format=custom > /tmp/polytrader_custom.dump 2>/dev/null || true
        
        echo "✅ Database dump created!"
        ls -lh /tmp/full_database_backup.sql /tmp/polytrader_plain.sql /tmp/polytrader_custom.dump 2>/dev/null
    else
        echo "⚠️ Postgres container not running, skipping database backup"
    fi
ENDSSH

# Download database dumps
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/tmp/full_database_backup.sql" "$BACKUP_DIR/database/" 2>/dev/null || log_warn "No full database dump found"
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/tmp/polytrader_plain.sql" "$BACKUP_DIR/database/" 2>/dev/null || true
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/tmp/polytrader_custom.dump" "$BACKUP_DIR/database/" 2>/dev/null || true

log_info "Database backup complete!"

# ═══════════════════════════════════════════════════════════════════
# STEP 2: PM2 State Backup
# ═══════════════════════════════════════════════════════════════════

echo ""
log_step "[2/6] ⚙️ BACKING UP PM2 STATE..."
echo ""

ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH'
    echo "Saving PM2 state..."
    pm2 save
    pm2 status > /tmp/pm2_status.txt 2>&1 || true
    pm2 list --json > /tmp/pm2_list.json 2>&1 || true
    pm2 prettylist > /tmp/pm2_prettylist.txt 2>&1 || true
    echo "✅ PM2 state saved!"
ENDSSH

scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/tmp/pm2_status.txt" "$BACKUP_DIR/configs/" 2>/dev/null || true
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/tmp/pm2_list.json" "$BACKUP_DIR/configs/" 2>/dev/null || true
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/tmp/pm2_prettylist.txt" "$BACKUP_DIR/configs/" 2>/dev/null || true
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:~/.pm2/dump.pm2" "$BACKUP_DIR/configs/" 2>/dev/null || true

log_info "PM2 state backed up!"

# ═══════════════════════════════════════════════════════════════════
# STEP 3: Download PM2 Logs
# ═══════════════════════════════════════════════════════════════════

echo ""
log_step "[3/6] 📋 BACKING UP PM2 LOGS..."
echo ""

rsync -avz --progress \
    -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
    "$EC2_USER@$EC2_HOST:~/.pm2/logs/" \
    "$BACKUP_DIR/logs/pm2-logs/" 2>/dev/null || log_warn "No PM2 logs found"

log_info "PM2 logs backed up!"

# ═══════════════════════════════════════════════════════════════════
# STEP 4: Download the ENTIRE poly-trader directory
# ═══════════════════════════════════════════════════════════════════

echo ""
log_step "[4/6] 📦 BACKING UP ENTIRE POLY-TRADER DIRECTORY (THIS MAY TAKE A WHILE)..."
echo ""

rsync -avz --progress \
    -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
    --exclude 'node_modules' \
    --exclude '.next' \
    --exclude 'build/*.o' \
    "$EC2_USER@$EC2_HOST:/home/ec2-user/poly-trader/" \
    "$BACKUP_DIR/poly-trader/" || log_warn "Could not backup poly-trader directory"

log_info "Poly-trader directory backed up!"

# ═══════════════════════════════════════════════════════════════════
# STEP 5: Backup System Configs & Env Files
# ═══════════════════════════════════════════════════════════════════

echo ""
log_step "[5/6] 🔐 BACKING UP ENVIRONMENT & SYSTEM CONFIGS..."
echo ""

# Download .env files
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/home/ec2-user/poly-trader/.env" "$BACKUP_DIR/configs/poly-trader.env" 2>/dev/null || log_warn "No .env found"
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/home/ec2-user/poly-trader/cpp-bot/.env" "$BACKUP_DIR/configs/cpp-bot.env" 2>/dev/null || true

# Download ecosystem config
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/home/ec2-user/poly-trader/ecosystem.config.cjs" "$BACKUP_DIR/configs/" 2>/dev/null || true

# Download docker-compose
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/home/ec2-user/poly-trader/docker-compose.yml" "$BACKUP_DIR/configs/" 2>/dev/null || true

# Capture system info
ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << 'ENDSSH' > "$BACKUP_DIR/configs/system_info.txt"
    echo "═══════════════════════════════════════════════════════════════════"
    echo "SYSTEM INFORMATION SNAPSHOT"
    echo "═══════════════════════════════════════════════════════════════════"
    echo ""
    echo "DATE: $(date)"
    echo "HOSTNAME: $(hostname)"
    echo "UPTIME: $(uptime)"
    echo ""
    echo "═══ DISK USAGE ═══"
    df -h
    echo ""
    echo "═══ MEMORY ═══"
    free -h
    echo ""
    echo "═══ RUNNING CONTAINERS ═══"
    docker ps -a
    echo ""
    echo "═══ DOCKER IMAGES ═══"
    docker images
    echo ""
    echo "═══ NODE VERSION ═══"
    node -v 2>/dev/null || echo "Node not installed"
    echo ""
    echo "═══ NPM VERSION ═══"
    npm -v 2>/dev/null || echo "NPM not installed"
    echo ""
    echo "═══ ENVIRONMENT VARIABLES (non-sensitive) ═══"
    env | grep -E '^(PATH|HOME|USER|SHELL|PWD|NVM)' | sort
    echo ""
    echo "═══ CRONTAB ═══"
    crontab -l 2>/dev/null || echo "No crontab"
    echo ""
    echo "═══ SYSTEMD SERVICES ═══"
    systemctl list-units --type=service --state=running 2>/dev/null | head -30 || echo "systemctl not available"
ENDSSH

log_info "System configs backed up!"

# ═══════════════════════════════════════════════════════════════════
# STEP 6: Backup any additional logs in poly-trader
# ═══════════════════════════════════════════════════════════════════

echo ""
log_step "[6/6] 📄 BACKING UP ADDITIONAL LOG FILES..."
echo ""

rsync -avz --progress \
    -e "ssh -i $SSH_KEY -o StrictHostKeyChecking=no" \
    "$EC2_USER@$EC2_HOST:/home/ec2-user/poly-trader/logs/" \
    "$BACKUP_DIR/logs/app-logs/" 2>/dev/null || log_warn "No additional logs found"

# Try to get C++ bot logs from build directory
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/home/ec2-user/poly-trader/cpp-bot/build/*.log" "$BACKUP_DIR/logs/" 2>/dev/null || true
scp -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST:/home/ec2-user/poly-trader/cpp-bot/*.log" "$BACKUP_DIR/logs/" 2>/dev/null || true

log_info "Additional logs backed up!"

# ═══════════════════════════════════════════════════════════════════
# COMPLETE!
# ═══════════════════════════════════════════════════════════════════

echo ""
echo "╔═══════════════════════════════════════════════════════════════════╗"
echo "║               ✅ FULL BACKUP COMPLETE! ✅                          ║"
echo "╚═══════════════════════════════════════════════════════════════════╝"
echo ""

# Show backup summary
echo -e "${CYAN}═══════════════════════════════════════════════════════════════════${NC}"
echo -e "${CYAN}  BACKUP SUMMARY:${NC}"
echo -e "${CYAN}═══════════════════════════════════════════════════════════════════${NC}"
echo ""
echo -e "  📁 ${GREEN}Backup Location:${NC} $BACKUP_DIR"
echo ""
echo -e "  📊 ${GREEN}Backup Contents:${NC}"
echo ""

# Show directory structure
if command -v tree &> /dev/null; then
    tree -L 2 "$BACKUP_DIR"
else
    find "$BACKUP_DIR" -maxdepth 2 -type d | head -20
fi

echo ""

# Calculate total size
TOTAL_SIZE=$(du -sh "$BACKUP_DIR" | cut -f1)
echo -e "  💾 ${GREEN}Total Backup Size:${NC} $TOTAL_SIZE"
echo ""

# List important files
echo -e "  📋 ${GREEN}Key Files Backed Up:${NC}"
echo ""
echo "     ├── database/"
ls -lh "$BACKUP_DIR/database/" 2>/dev/null | awk 'NR>1 {print "     │   └── " $NF " (" $5 ")"}' || echo "     │   └── (no database files)"
echo "     ├── configs/"
ls -lh "$BACKUP_DIR/configs/" 2>/dev/null | awk 'NR>1 {print "     │   └── " $NF " (" $5 ")"}' || echo "     │   └── (no config files)"
echo "     ├── logs/"
echo "     │   └── (pm2-logs, app-logs)"
echo "     └── poly-trader/"
echo "         └── (full source code, cpp-bot, dashboard, etc.)"

echo ""
echo -e "${CYAN}═══════════════════════════════════════════════════════════════════${NC}"
echo ""
echo -e "${GREEN}🎉 Your EC2 server is now fully backed up to your Desktop!${NC}"
echo ""
echo -e "📂 Open in Finder: ${BLUE}open \"$BACKUP_DIR\"${NC}"
echo ""
