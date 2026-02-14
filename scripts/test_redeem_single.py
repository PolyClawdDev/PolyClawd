#!/usr/bin/env python3
"""
Test redeeming a single position to debug the issue
"""

import os
import sys
import requests
from web3 import Web3
from dotenv import load_dotenv

load_dotenv(override=True)

try:
    from py_builder_signing_sdk.config import BuilderConfig, BuilderApiKeyCreds
    from py_builder_relayer_client.client import RelayClient
    from py_builder_relayer_client.encode.safe import OperationType
except ImportError as e:
    print(f"ERROR: {e}")
    sys.exit(1)

# Load environment
PRIVATE_KEY = os.getenv("POLYMARKET_PRIVATE_KEY")
MAKER_ADDRESS = os.getenv("POLYMARKET_MAKER_ADDRESS")
BUILDER_API_KEY = os.getenv("POLY_BUILDER_API_KEY")
BUILDER_SECRET = os.getenv("POLY_BUILDER_SECRET")
BUILDER_PASSPHRASE = os.getenv("POLY_BUILDER_PASSPHRASE")

CTF = "0x4d97dcd97ec945f40cf65f87097ace5ea0476045"
COLLATERAL = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174"
RELAYER_URL = "https://relayer-v2.polymarket.com"
DATA_API = "https://data-api.polymarket.com"

# Get first resolved position
url = f"{DATA_API}/positions?user={MAKER_ADDRESS}"
resp = requests.get(url, timeout=10)
positions = resp.json()

if not positions:
    print("No positions found")
    sys.exit(1)

pos = positions[0]
cond_id = pos.get("conditionId")
outcome_idx = pos.get("outcomeIndex", 0)

print(f"Testing with 1 position:")
print(f"  Condition ID: {cond_id}")
print(f"  Outcome Index: {outcome_idx}")
print(f"  Size: {pos.get('size')}")
print()

# Setup builder config
builder_config = BuilderConfig(
    local_builder_creds=BuilderApiKeyCreds(
        key=BUILDER_API_KEY,
        secret=BUILDER_SECRET,
        passphrase=BUILDER_PASSPHRASE
    )
)

# Setup relayer client
client = RelayClient(
    RELAYER_URL,
    137,
    PRIVATE_KEY,
    builder_config
)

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

# Format condition ID as bytes
cond_id_hex = cond_id if cond_id.startswith("0x") else f"0x{cond_id}"
cond_id_bytes = bytes.fromhex(cond_id_hex[2:] if cond_id_hex.startswith("0x") else cond_id_hex)

# Redeem only the outcome you hold
index_set = 2 ** outcome_idx

print(f"Encoding redemption:")
print(f"  Collateral: {COLLATERAL}")
print(f"  Condition ID: {cond_id_hex}")
print(f"  Index Set: {index_set}")
print()

# Encode the function call
data = contract.encode_abi("redeemPositions", [
    Web3.to_checksum_address(COLLATERAL),
    bytes(32),
    cond_id_bytes,
    [index_set]
])

print(f"Encoded data: {data[:66]}...")
print()

# Create transaction
tx = type('Tx', (), {
    'to': Web3.to_checksum_address(CTF),
    'data': data,
    'value': 0,
    'operation': OperationType.Call
})()

print("Submitting to relayer...")
try:
    response = client.execute([tx], "Test redeem single position")
    print(f"✅ Response: {response}")
    print(f"Response type: {type(response)}")
    print(f"Response attributes: {dir(response)}")
    
    if hasattr(response, 'transaction_hash'):
        print(f"Transaction hash: {response.transaction_hash}")
    
except Exception as e:
    print(f"❌ Error: {e}")
    import traceback
    traceback.print_exc()
