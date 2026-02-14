#!/bin/bash
# Setup Python dependencies for redemption script

echo "📦 Installing Python dependencies for Polymarket redemption..."

# Check if pip3 is installed
if ! command -v pip3 &> /dev/null; then
    echo "❌ pip3 not found. Please install Python 3 first."
    exit 1
fi

# Install dependencies
pip3 install -r requirements.txt

if [ $? -eq 0 ]; then
    echo "✅ Python dependencies installed successfully!"
    echo ""
    echo "You can now use:"
    echo "  - Bot terminal command: 'redeem'"
    echo "  - Direct script: 'python3 scripts/redeem_positions.py'"
else
    echo "❌ Failed to install dependencies"
    exit 1
fi

