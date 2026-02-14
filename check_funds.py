import os
from web3 import Web3
from dotenv import load_dotenv

load_dotenv("/home/ec2-user/poly-trader/.env", override=True)

maker_address = Web3.to_checksum_address(os.getenv("POLYMARKET_MAKER_ADDRESS"))
signer_address = Web3.to_checksum_address(os.getenv("POLYMARKET_SIGNER_ADDRESS"))

print(f"Checking funds for Safe: {maker_address}")

# Polygon RPC
rpc_url = "https://polygon-rpc.com"
w3 = Web3(Web3.HTTPProvider(rpc_url))

if not w3.is_connected():
    print("❌ Failed to connect to Polygon RPC")
    exit(1)

# USDC Contract (Bridged USDC.e - most common on Polymarket)
usdc_e_address = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174"
# Native USDC
usdc_native_address = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"

abi = [
    {
        "constant": True,
        "inputs": [{"name": "_owner", "type": "address"}],
        "name": "balanceOf",
        "outputs": [{"name": "balance", "type": "uint256"}],
        "type": "function"
    },
    {
        "constant": True,
        "inputs": [],
        "name": "decimals",
        "outputs": [{"name": "", "type": "uint8"}],
        "type": "function"
    }
]

def check_token(name, address, wallet):
    try:
        contract = w3.eth.contract(address=address, abi=abi)
        balance = contract.functions.balanceOf(wallet).call()
        decimals = contract.functions.decimals().call()
        readable = balance / (10 ** decimals)
        print(f"{name}: ${readable:.2f}")
        return readable
    except Exception as e:
        print(f"Error checking {name}: {e}")
        return 0

print("\n--- Balances ---")
check_token("USDC.e (Bridged)", usdc_e_address, maker_address)
check_token("USDC (Native)", usdc_native_address, maker_address)
check_token("MATIC (Gas)", "0x0000000000000000000000000000000000001010", maker_address) # MATIC is native but let's check gas

# Check MATIC balance
matic_balance = w3.eth.get_balance(maker_address)
print(f"MATIC (Native): {matic_balance / 10**18:.4f}")

print("\n--- Signer (Gas Check) ---")
matic_signer = w3.eth.get_balance(signer_address)
print(f"Signer MATIC: {matic_signer / 10**18:.4f}")
