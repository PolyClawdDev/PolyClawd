#!/usr/bin/env python3
"""
Generate a new Ethereum Wallet (Signer)
Run this to get a fresh Private Key and Address to use as a Signer for your Gnosis Safe.
"""

import secrets
from eth_account import Account

def generate_wallet():
    # Generate a random private key
    priv = secrets.token_hex(32)
    private_key = "0x" + priv
    
    # Derive the account
    account = Account.from_key(private_key)
    
    print("\n" + "="*60)
    print("🆕 NEW ETHEREUM WALLET GENERATED")
    print("="*60)
    print(f"\n📍 Address:      {account.address}")
    print(f"🔑 Private Key:  {private_key}")
    print("\n" + "="*60)
    print("⚠️  SAVE THIS PRIVATE KEY SECURELY! NEVER SHARE IT!")
    print("="*60 + "\n")
    print("NEXT STEPS:")
    print("1. Send a small amount of MATIC to this address (for gas fees).")
    print("2. Use this Address as an 'Owner' when creating your Gnosis Safe.")
    print("3. Put this Private Key in your .env file as POLYMARKET_PRIVATE_KEY.")
    print("\n")

if __name__ == "__main__":
    generate_wallet()
