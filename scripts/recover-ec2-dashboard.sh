#!/bin/bash
# Run from repo root. Brings polyclawd.dev back up after a bad deploy.
set -e
EC2_HOST="${EC2_HOST:-13.40.161.249}"
EC2_USER="ec2-user"
REMOTE="/home/ec2-user/poly-trader"
if [ -f "${HOME}/Downloads/POLYKEY.pem" ]; then
  SSH_KEY="${HOME}/Downloads/POLYKEY.pem"
else
  SSH_KEY="${HOME}/.ssh/id_ed25519"
fi

echo "Connecting to EC2 and recovering dashboard..."
ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "$EC2_USER@$EC2_HOST" << ENDSSH
set -e
export NVM_DIR="\$HOME/.nvm"
[ -s "\$NVM_DIR/nvm.sh" ] && . "\$NVM_DIR/nvm.sh"
cd $REMOTE

echo "--- Checking root .env ---"
if [ ! -f .env ]; then
  echo "WARNING: $REMOTE/.env is missing. Create it with BOT_URL, BOT_AUTH_CREDENTIALS, NEXT_PUBLIC_API_URL, etc."
else
  echo "Root .env exists."
fi

echo "--- PM2 status ---"
pm2 status || true

echo "--- Restarting dashboard ---"
if pm2 describe poly-dashboard &>/dev/null; then
  pm2 restart poly-dashboard
else
  [ -f ecosystem.config.cjs ] && pm2 start ecosystem.config.cjs --only poly-dashboard || echo "No ecosystem.config.cjs; start manually: cd apps/dashboard && pm2 start npm --name poly-dashboard -- start"
fi
pm2 save

echo "--- Last 30 lines of dashboard log ---"
pm2 logs poly-dashboard --lines 30 --nostream
ENDSSH
echo "Done. Check https://polyclawd.dev"
