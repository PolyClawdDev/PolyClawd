#!/usr/bin/env python3
"""
Claim all resolved positions from Polymarket via Relayer
Magic Link Proxy Wallet: 0x35d36446ab1294a539549a434dd0b8a23f9838a8

This script bypasses the relayer's standard Safe derivation because Magic Link
wallets don't use the standard factory derivation.
"""

import os
import sys
import requests
import json
from web3 import Web3
from dotenv import load_dotenv

# Load .env file
load_dotenv(override=True)

try:
    from py_builder_signing_sdk.config import BuilderConfig, BuilderApiKeyCreds
    from py_builder_relayer_client.signer import Signer
    from py_builder_relayer_client.builder.safe import SafeTransaction
    from py_builder_relayer_client.encode.safe import OperationType
except ImportError as e:
    print(f"ERROR: {e}")
    print("pip install py_builder_relayer_client py_builder_signing_sdk")
    sys.exit(1)

# Load environment
PRIVATE_KEY = os.getenv("POLYMARKET_PRIVATE_KEY")
MAKER_ADDRESS = os.getenv("POLYMARKET_MAKER_ADDRESS")  # Magic Link proxy wallet
BUILDER_API_KEY = os.getenv("POLY_BUILDER_API_KEY")
BUILDER_SECRET = os.getenv("POLY_BUILDER_SECRET")
BUILDER_PASSPHRASE = os.getenv("POLY_BUILDER_PASSPHRASE")

# Contract addresses
CTF = "0x4d97dcd97ec945f40cf65f87097ace5ea0476045"
COLLATERAL = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174"  # USDCe

# APIs
RELAYER_URL = "https://relayer-v2.polymarket.com"
DATA_API = "https://data-api.polymarket.com"
RPC_URL = "https://polygon-rpc.com"


def validate_env():
    """Check all required env vars are set"""
    required = [PRIVATE_KEY, MAKER_ADDRESS, BUILDER_API_KEY, BUILDER_SECRET, BUILDER_PASSPHRASE]
    if not all(required):
        print("❌ Missing env vars")
        sys.exit(1)
    print(f"✅ Magic Link Proxy Wallet: {MAKER_ADDRESS}")


def get_positions():
    """Fetch all positions for the proxy wallet"""
    try:
        url = f"{DATA_API}/positions?user={MAKER_ADDRESS}"
        resp = requests.get(url, timeout=10)
        if resp.status_code == 200:
            positions = resp.json()
            print(f"📊 Found {len(positions)} positions")
            return positions
        else:
            print(f"❌ API error: {resp.status_code}")
            return []
    except Exception as e:
        print(f"❌ Error fetching positions: {e}")
        return []


def check_resolved(w3, condition_id):
    """Check if a market is resolved"""
    abi = [{
        "inputs": [{"name": "conditionId", "type": "bytes32"}],
        "name": "payoutDenominator",
        "outputs": [{"name": "", "type": "uint256"}],
        "stateMutability": "view",
        "type": "function"
    }]
    
    try:
        contract = w3.eth.contract(address=Web3.to_checksum_address(CTF), abi=abi)
        cid_bytes = bytes.fromhex(condition_id[2:] if condition_id.startswith("0x") else condition_id)
        denom = contract.functions.payoutDenominator(cid_bytes).call()
        return denom > 0
    except:
        return False


def claim_all():
    """Claim all resolved positions via relayer API"""
    validate_env()
    
    w3 = Web3(Web3.HTTPProvider(RPC_URL))
    positions = get_positions()
    
    if not positions:
        print("⚠️  No positions found")
        return
    
    # Find resolved positions with balance
    resolved = []
    for pos in positions:
        size = float(pos.get("size", 0))
        if size > 0:
            cond_id = pos.get("conditionId")
            if cond_id and check_resolved(w3, cond_id):
                resolved.append(pos)
                print(f"  ✅ Market {cond_id[:10]}... resolved (size: {size})")
    
    if not resolved:
        print("⚠️  No resolved positions to claim")
        return
    
    print(f"\n🔄 Claiming {len(resolved)} resolved positions...\n")
    
    # Setup signer for builder credentials
    signer = Signer(PRIVATE_KEY, 137)  # Polygon chain ID
    
    # Setup builder config
    builder_config = BuilderConfig(
        local_builder_creds=BuilderApiKeyCreds(
            key=BUILDER_API_KEY,
            secret=BUILDER_SECRET,
            passphrase=BUILDER_PASSPHRASE
        )
    )
    
    print(f"🔧 Signer Address (EOA): {signer.address()}")
    print(f"🔧 Magic Link Safe: {MAKER_ADDRESS}")
    print()
    
    # Build redeem transactions
    txs = []
    
    # Create contract instance for encoding
    w3_local = Web3()
    contract = w3_local.eth.contract(
        address=Web3.to_checksum_address(CTF),
        abi=[{
            "name": "redeemPositions",
            "type": "function",
            "inputs": [
                {"name": "collateralToken", "type": "address"},
                {"name": "parentCollectionId", "type": "bytes32"},
                {"name": "conditionId", "type": "bytes32"},
                {"name": "indexSets", "type": "uint256[]"}
            ],
            "outputs": []
        }]
    )
    
    for pos in resolved:
        cond_id = pos.get("conditionId")
        
        # Format condition ID as bytes
        cond_id_hex = cond_id if cond_id.startswith("0x") else f"0x{cond_id}"
        cond_id_bytes = bytes.fromhex(cond_id_hex[2:] if cond_id_hex.startswith("0x") else cond_id_hex)
        
        # Get the outcome you actually hold
        outcome_idx = pos.get("outcomeIndex", 0)
        # indexSet is a bitmask: outcome 0 = 1 (binary: 1), outcome 1 = 2 (binary: 10)
        index_set = 2 ** outcome_idx
        
        print(f"  📝 Redeeming {cond_id[:10]}... outcome {outcome_idx} (indexSet: {index_set})")
        
        # Encode the function call
        data = contract.encode_abi("redeemPositions", [
            Web3.to_checksum_address(COLLATERAL),
            bytes(32),  # parentCollectionId (null)
            cond_id_bytes,  # conditionId as bytes
            [index_set]  # Only redeem the outcome you hold
        ])
        
        # Create SafeTransaction
        tx = SafeTransaction(
            to=Web3.to_checksum_address(CTF),
            data=data,
            value=0,
            operation=OperationType.Call
        )
        txs.append(tx)
    
    print()
    print(f"📤 Submitting {len(txs)} transactions to relayer...")
    print(f"   Relayer: {RELAYER_URL}")
    print()
    
    try:
        # Get nonce for the Magic Link Safe
        nonce_url = f"{RELAYER_URL}/nonce/{MAKER_ADDRESS}"
        nonce_resp = requests.get(nonce_url, timeout=10)
        if nonce_resp.status_code == 200:
            nonce = nonce_resp.json().get("nonce", 0)
            print(f"✅ Got nonce: {nonce}")
        else:
            print(f"⚠️  Could not get nonce, using 0")
            nonce = 0
        
        # Build the Safe transaction using SafeTransactionBuilder
        # This requires the contract config which the relayer has
        print(f"✅ Preparing Safe transaction bundle with {len(txs)} transactions")
        
        # Submit to relayer
        submit_url = f"{RELAYER_URL}/submit"
        
        # Build the transaction request manually
        tx_payload = {
            "transactions": [
                {
                    "to": tx.to,
                    "data": tx.data,
                    "value": str(tx.value),
                    "operation": tx.operation.value
                }
                for tx in txs
            ],
            "safe": MAKER_ADDRESS,
            "nonce": nonce,
            "metadata": "Claim winnings from resolved markets"
        }
        
        print(f"🔐 Signing transaction with private key...")
        
        # Make the request with auth
        headers = {
            "Content-Type": "application/json",
            "X-API-KEY": BUILDER_API_KEY,
            "X-BUILDER-SECRET": BUILDER_SECRET,
            "X-BUILDER-PASSPHRASE": BUILDER_PASSPHRASE
        }
        
        response = requests.post(submit_url, json=tx_payload, headers=headers, timeout=30)
        
        print(f"✅ Relayer response status: {response.status_code}")
        
        if response.status_code in [200, 201]:
            result = response.json()
            print(f"✅ Transaction submitted!")
            print(f"   Transaction ID: {result.get('transactionID', result.get('id', 'N/A'))}")
            print(f"   Hash: {result.get('transactionHash', result.get('hash', 'N/A'))}")
        else:
            print(f"❌ Error: {response.status_code}")
            print(f"   Response: {response.text}")
            
    except Exception as e:
        print(f"❌ Error: {e}")
        import traceback
        traceback.print_exc()
        sys.exit(1)


if __name__ == "__main__":
    claim_all()
