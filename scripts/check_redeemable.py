#!/usr/bin/env python3
"""
Check which positions have redeemable tokens (balance > 0 on-chain)
"""

import os
import sys
import json
from web3 import Web3
from eth_abi import encode
import requests

# Contract addresses
CONDITIONAL_TOKENS = "0x4D97DCd97eC945f40cF65F87097ACe5EA0476045"
RPC_URL = "https://polygon-rpc.com"

# ConditionalTokens ABI (minimal for checking balances)
CT_ABI = [
    {
        "inputs": [
            {"name": "account", "type": "address"},
            {"name": "id", "type": "uint256"}
        ],
        "name": "balanceOf",
        "outputs": [{"name": "", "type": "uint256"}],
        "stateMutability": "view",
        "type": "function"
    },
    {
        "inputs": [{"name": "conditionId", "type": "bytes32"}],
        "name": "payoutDenominator",
        "outputs": [{"name": "", "type": "uint256"}],
        "stateMutability": "view",
        "type": "function"
    }
]


def get_web3():
    return Web3(Web3.HTTPProvider(RPC_URL))


def get_positions(address: str) -> list:
    """Fetch positions from API"""
    try:
        url = f"https://data-api.polymarket.com/positions?user={address}"
        resp = requests.get(url, timeout=10)
        if resp.status_code == 200:
            return resp.json()
    except Exception as e:
        print(f"API error: {e}")
    return []


def check_balance(w3, address: str, condition_id: str) -> tuple:
    """Check if position has balance on-chain"""
    ct = w3.eth.contract(address=CONDITIONAL_TOKENS, abi=CT_ABI)
    
    try:
        # Compute token IDs for both outcomes
        cond_bytes = bytes.fromhex(condition_id[2:] if condition_id.startswith("0x") else condition_id)
        
        # Token IDs are computed as: keccak256(collectionId || conditionId || indexSet)
        # For binary markets: indexSet 1 (YES) and 2 (NO)
        collection_id = bytes(32)  # 0x00...00 for root
        
        # Token ID for YES (index 1)
        token_id_yes = int.from_bytes(
            Web3.keccak(collection_id + cond_bytes + encode(['uint256'], [1])),
            'big'
        )
        
        # Token ID for NO (index 2)
        token_id_no = int.from_bytes(
            Web3.keccak(collection_id + cond_bytes + encode(['uint256'], [2])),
            'big'
        )
        
        balance_yes = ct.functions.balanceOf(address, token_id_yes).call()
        balance_no = ct.functions.balanceOf(address, token_id_no).call()
        
        return (balance_yes, balance_no)
    except Exception as e:
        print(f"  Error checking balance: {e}")
        return (0, 0)


def is_resolved(w3, condition_id: str) -> bool:
    """Check if market is resolved"""
    ct = w3.eth.contract(address=CONDITIONAL_TOKENS, abi=CT_ABI)
    try:
        cond_bytes = bytes.fromhex(condition_id[2:] if condition_id.startswith("0x") else condition_id)
        denom = ct.functions.payoutDenominator(cond_bytes).call()
        return denom > 0
    except:
        return False


def main():
    address = os.environ.get("POLYMARKET_MAKER_ADDRESS")
    
    if not address:
        print("ERROR: POLYMARKET_MAKER_ADDRESS not set")
        sys.exit(1)
    
    print(f"Checking positions for: {address}\n")
    
    w3 = get_web3()
    positions = get_positions(address)
    
    if not positions:
        print("No positions found")
        return
    
    print(f"Found {len(positions)} positions in API")
    print("-" * 80)
    
    redeemable = []
    
    for pos in positions:
        condition_id = pos.get("conditionId") or pos.get("condition_id")
        title = pos.get("title", "Unknown")[:50]
        size_api = float(pos.get("size", 0))
        
        if not condition_id:
            continue
        
        # Check on-chain balance
        balance_yes, balance_no = check_balance(w3, address, condition_id)
        total_balance = balance_yes + balance_no
        
        # Check if resolved
        resolved = is_resolved(w3, condition_id)
        
        if total_balance > 0 and resolved:
            redeemable.append({
                "condition_id": condition_id,
                "title": title,
                "api_size": size_api,
                "balance_yes": balance_yes / 1e6,  # Convert from wei (USDC has 6 decimals)
                "balance_no": balance_no / 1e6,
                "total_balance": total_balance / 1e6
            })
            
            print(f"\n✅ REDEEMABLE: {title}")
            print(f"   Condition: {condition_id[:20]}...")
            print(f"   API size: {size_api}")
            print(f"   On-chain balance (YES): {balance_yes / 1e6:.6f}")
            print(f"   On-chain balance (NO): {balance_no / 1e6:.6f}")
            print(f"   Total on-chain: {total_balance / 1e6:.6f}")
        elif total_balance == 0 and resolved:
            print(f"\n⚠️  ALREADY REDEEMED: {title}")
            print(f"   Condition: {condition_id[:20]}...")
            print(f"   (0 balance on-chain)")
        elif total_balance > 0 and not resolved:
            print(f"\n⏳ NOT RESOLVED: {title}")
            print(f"   Condition: {condition_id[:20]}...")
            print(f"   On-chain balance: {total_balance / 1e6:.6f}")
    
    print("\n" + "=" * 80)
    print(f"\nSummary: {len(redeemable)} positions are redeemable\n")
    
    if redeemable:
        print("Redeemable positions:")
        for i, pos in enumerate(redeemable, 1):
            print(f"{i}. {pos['title']}")
            print(f"   {pos['total_balance']:.6f} tokens")
            print(f"   Condition ID: {pos['condition_id']}")


if __name__ == "__main__":
    main()
