#!/usr/bin/env python3
"""
Claim all resolved positions from Polymarket via Relayer HTTP API
Magic Link: Signer 0xeB6f3bfb0E701b73CA936CC57F760bB5CFEE2260 → Funder 0x35d36446ab1294a539549a434dd0b8a23f9838a8
"""

import os
import sys
import json
import time
import requests
from web3 import Web3
from dotenv import load_dotenv
from eth_account import Account
from eth_keys import keys

# Load .env file - force reload
load_dotenv(override=True)

try:
    from py_builder_signing_sdk.config import BuilderConfig, BuilderApiKeyCreds
    from py_builder_relayer_client.client import RelayClient
    from py_builder_relayer_client.builder.safe import SafeTransaction, SafeTransactionArgs, build_safe_transaction_request
    from py_builder_relayer_client.encode.safe import OperationType
    from py_builder_relayer_client.exceptions import RelayerClientException
    from py_builder_relayer_client.response import ClientRelayerTransactionResponse
except ImportError as e:
    print(f"ERROR: {e}")
    print("pip install py_builder_relayer_client py_builder_signing_sdk")
    sys.exit(1)


# Custom RelayClient that uses the actual proxy wallet instead of deriving from signer
class CustomRelayClient(RelayClient):
    def __init__(self, relayer_url, chain_id, private_key, builder_config, safe_address=None):
        super().__init__(relayer_url, chain_id, private_key, builder_config)
        self.custom_safe_address = safe_address
    
    def get_expected_safe(self):
        """Override to use custom safe address instead of deriving from signer"""
        if self.custom_safe_address:
            return self.custom_safe_address
        # Fall back to default behavior if no custom address provided
        return super().get_expected_safe()
    
    def execute(self, transactions, metadata=None):
        """Override execute to patch the safe address after deriving"""
        # Call parent's execute but intercept before submit
        self.assert_signer_needed()
        self.assert_builder_creds_needed()
        
        # Use custom safe address instead of derived
        safe_address = self.custom_safe_address or self.get_expected_safe()
        
        deployed = self.get_deployed(safe_address)
        if not deployed:
            raise RelayerClientException(
                f"expected safe {safe_address} is not deployed"
            )
        
        from_address = self.signer.address()
        nonce_payload = self.get_nonce(from_address, "SAFE")
        
        if nonce_payload is None or nonce_payload.get("nonce") is None:
            raise RelayerClientException("invalid nonce payload received")
        
        nonce = nonce_payload.get("nonce")
        
        safe_args = SafeTransactionArgs(
            from_address=from_address,
            nonce=nonce,
            chain_id=self.chain_id,
            transactions=transactions,
        )
        
        txn_request = build_safe_transaction_request(
            signer=self.signer,
            args=safe_args,
            config=self.contract_config,
            metadata=metadata,
        ).to_dict()
        
        # CRITICAL FIX: Override for existing Magic Link proxy wallet
        txn_request["safeAddress"] = self.custom_safe_address
        txn_request["type"] = "PROXY"  # Use PROXY type for existing proxy wallets, not SAFE (which derives)
        
        self.logger.debug(f"Created transaction request: {txn_request}")
        resp = self._post_request("POST", "/submit", txn_request)
        
        return ClientRelayerTransactionResponse(
            resp.get("transactionID"),
            resp.get("transactionHash"),
            self,
        )

# Load environment
PRIVATE_KEY = os.getenv("POLYMARKET_PRIVATE_KEY")
SIGNER_ADDRESS = os.getenv("POLYMARKET_SIGNER_ADDRESS")
MAKER_ADDRESS = os.getenv("POLYMARKET_MAKER_ADDRESS")  # Funder/Proxy wallet where positions live
BUILDER_API_KEY = os.getenv("POLY_BUILDER_API_KEY")
BUILDER_SECRET = os.getenv("POLY_BUILDER_SECRET")
BUILDER_PASSPHRASE = os.getenv("POLY_BUILDER_PASSPHRASE")

# Contract addresses
CTF = "0x4d97dcd97ec945f40cf65f87097ace5ea0476045"
COLLATERAL = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174"  # USDCe

# APIs
DATA_API = "https://data-api.polymarket.com"
RPC_URL = "https://polygon-rpc.com"
RELAYER_URL = "https://relayer-v2.polymarket.com"


def validate_env():
    """Check all required env vars are set"""
    required = [PRIVATE_KEY, SIGNER_ADDRESS, MAKER_ADDRESS, BUILDER_API_KEY, BUILDER_SECRET, BUILDER_PASSPHRASE]
    if not all(required):
        print("❌ Missing env vars")
        sys.exit(1)
    print(f"✅ Signer (EOA): {SIGNER_ADDRESS}")
    print(f"✅ Funder (Proxy): {MAKER_ADDRESS}")


def get_positions():
    """Fetch all positions for the proxy wallet"""
    try:
        # Use the proxy wallet address for querying positions
        proxy_wallet = Web3.to_checksum_address(MAKER_ADDRESS)
        url = f"{DATA_API}/positions?user={proxy_wallet}"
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
    """Claim all resolved positions"""
    validate_env()
    
    w3 = Web3(Web3.HTTPProvider(RPC_URL))
    positions = get_positions()
    
    if not positions:
        print("⚠️  No positions found")
        return
    
    # Find resolved positions with actual balance
    resolved = []
    for pos in positions:
        size = float(pos.get("size", 0))
        if size > 0:
            cond_id = pos.get("conditionId")
            if cond_id and check_resolved(w3, cond_id):
                resolved.append(pos)
                print(f"  ✅ Market {cond_id[:10]}... resolved (size: {size})")
    
    if not resolved:
        print("⚠️  No resolved positions with balance to claim")
        return
    
    print(f"\n🔄 Claiming {len(resolved)} resolved positions...\n")
    
    # Setup builder config with API credentials
    builder_creds = BuilderApiKeyCreds(
        key=BUILDER_API_KEY,
        secret=BUILDER_SECRET,
        passphrase=BUILDER_PASSPHRASE
    )
    
    builder_config = BuilderConfig(
        local_builder_creds=builder_creds
    )
    
    # Debug: Verify config
    print(f"🔧 Configuration:")
    print(f"  Relayer URL: {RELAYER_URL}")
    print(f"  Signer: {SIGNER_ADDRESS}")
    print(f"  Funder: {MAKER_ADDRESS}")
    
    # Build redeem transactions
    txs = []
    
    # Create contract instance for encoding redemption data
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
        
        # Encode the redemption function call
        data = contract.encode_abi("redeemPositions", [
            Web3.to_checksum_address(COLLATERAL),
            bytes(32),  # parentCollectionId (null)
            cond_id_bytes,  # conditionId as bytes
            [index_set]  # Only redeem the outcome you hold
        ])
        
        # Create transaction with SafeTransaction class for relayer
        tx = SafeTransaction(
            to=Web3.to_checksum_address(CTF),
            data=data,
            value=0,
            operation=OperationType.Call
        )
        txs.append(tx)
    
    # Debug output
    print(f"\n🔧 Debug Info:")
    print(f"  Transactions to submit: {len(txs)}\n")
    
    try:
        print(f"📤 Submitting {len(txs)} redemption transactions via HTTP Relayer...\n")
        
        # Get nonce from relayer first
        from_address = SIGNER_ADDRESS
        nonce_url = f"{RELAYER_URL}/nonce?address={from_address}&type=SAFE"
        
        nonce_response = requests.get(nonce_url, timeout=10)
        if nonce_response.status_code != 200:
            print(f"❌ Failed to get nonce: {nonce_response.text}")
            sys.exit(1)
        
        nonce = nonce_response.json().get("nonce", 0)
        print(f"📋 Nonce: {nonce}")
        
        # Prepare transaction payload for HTTP API
        tx_payloads = []
        for tx in txs:
            # Convert SafeTransaction to dict format for HTTP API
            tx_dict = {
                "to": tx.to,
                "data": tx.data,
                "value": str(tx.value),
                "operation": tx.operation.value,  # OperationType enum has .value property
            }
            tx_payloads.append(tx_dict)
        
        # Build the transaction request that will be signed
        # Use MAKER_ADDRESS as safeAddress to ensure it executes from the right proxy
        txn_request = {
            "safeAddress": MAKER_ADDRESS,  # ← KEY: Use actual proxy wallet, not derived from signer
            "to": MAKER_ADDRESS,  # Safe executes from itself
            "value": "0",
            "nonce": str(nonce),
            "chainId": 137,
            "transactionType": "SAFE",
            "transactions": tx_payloads,
            "metadata": "Claim winnings from resolved markets"
        }
        
        print(f"📋 Request details:")
        print(f"  Safe Address: {MAKER_ADDRESS}")
        print(f"  Transactions: {len(tx_payloads)}")
        print(f"  ChainId: 137\n")
        
        # Sign the request with builder credentials
        builder_creds = BuilderApiKeyCreds(
            key=BUILDER_API_KEY,
            secret=BUILDER_SECRET,
            passphrase=BUILDER_PASSPHRASE
        )
        
        builder_config = BuilderConfig(
            local_builder_creds=builder_creds
        )
        
        # Generate signed headers for POST request
        body_str = json.dumps(txn_request)
        
        signed_headers = builder_config.generate_builder_headers(
            "POST",
            "/submit",
            body_str
        ).to_dict()
        
        print(f"🔐 Signing request with Builder API credentials...")
        
        # Submit to relayer with signed headers
        response = requests.post(
            f"{RELAYER_URL}/submit",
            json=txn_request,
            headers=signed_headers,
            timeout=30
        )
        
        if response.status_code != 200:
            print(f"❌ Relayer error ({response.status_code}): {response.text}")
            sys.exit(1)
        
        result = response.json()
        tx_id = result.get("transactionID", "unknown")
        print(f"✅ Transaction submitted!")
        print(f"  Transaction ID: {tx_id}")
        print(f"  State: {result.get('state', 'unknown')}")
        
        # Check the proxy address used
        if "proxyAddress" in result:
            actual_proxy = result.get("proxyAddress", "").lower()
            expected_proxy = MAKER_ADDRESS.lower()
            print(f"\n🔍 Proxy Address Check:")
            print(f"  Expected: {expected_proxy}")
            print(f"  Actual:   {actual_proxy}")
            
            if actual_proxy == expected_proxy:
                print(f"  ✅ CORRECT proxy wallet used!")
            else:
                print(f"  ⚠️  WARNING: Wrong proxy wallet!")
        
        # Wait for confirmation with polling
        print(f"\n⏳ Waiting for relayer to process...")
        for i in range(60):  # Wait up to 60 seconds
            time.sleep(1)
            
            # Check status via relayer API
            status_response = requests.get(
                f"{RELAYER_URL}/transactions/{tx_id}",
                timeout=10
            )
            
            if status_response.status_code == 200:
                status = status_response.json()
                state = status.get("state", "unknown")
                
                if "MINED" in state or "CONFIRMED" in state:
                    print(f"✅ Transaction mined!")
                    print(f"  Hash: {status.get('transactionHash', 'N/A')}")
                    print(f"\n🎉 All positions claimed successfully!")
                    return
                elif "ERROR" in state or "FAILED" in state:
                    print(f"❌ Transaction failed: {state}")
                    sys.exit(1)
                else:
                    print(f"  State: {state}...", end='\r')
        
        print(f"\n⏰ Timeout waiting for confirmation")
        print(f"   Monitor progress at: {RELAYER_URL}")
        
    except Exception as e:
        print(f"❌ Error: {e}")
        import traceback
        traceback.print_exc()
        sys.exit(1)


if __name__ == "__main__":
    claim_all()
