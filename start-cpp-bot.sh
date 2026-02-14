#!/bin/bash
# Wrapper script to start C++ bot with .env loaded

# Load environment variables from .env
set -a
source /home/ec2-user/poly-trader/.env
set +a

# Start the bot
cd /home/ec2-user/poly-trader/cpp-bot/build
exec ./poly-trader-cpp

