import os
from dotenv import load_dotenv
from py_clob_client.client import ClobClient
from py_clob_client.clob_types import ApiCreds

# Load .env
load_dotenv("/home/ec2-user/poly-trader/.env", override=True)

private_key = os.getenv("POLYMARKET_PRIVATE_KEY")
chain_id = 137

print(f"Generating API Key for Signer (Private Key Owner)...")

try:
    # Initialize client WITHOUT creds first (just to use the signer)
    client = ClobClient(
        host="https://clob.polymarket.com",
        key=private_key,
        chain_id=chain_id
    )
    
    signer_addr = client.get_address()
    print(f"Signer Address: {signer_addr}")
    
    # Create API Key
    # Try to derive first (maybe it exists?)
    try:
        print("Attempting to derive existing key...")
        resp = client.derive_api_key()
        print("\n✅ EXISTING API KEY FOUND!")
    except Exception as e:
        print(f"Derive failed ({e}), creating new...")
        resp = client.create_api_key()
    
    print("\n✅ API KEY GENERATED/RETRIEVED SUCCESSFULLY!")
    
    # Handle object vs dict response
    if hasattr(resp, 'api_key'):
        api_key = resp.api_key
        secret = resp.api_secret
        passphrase = resp.api_passphrase
    else:
        api_key = resp['apiKey']
        secret = resp['secret']
        passphrase = resp['passphrase']

    print(f"API_KEY:    {api_key}")
    print(f"SECRET:     {secret}")
    print(f"PASSPHRASE: {passphrase}")
    
    # Verify immediately
    print("\nVerifying new keys...")
    client_verify = ClobClient(
        host="https://clob.polymarket.com",
        key=private_key,
        chain_id=chain_id,
        creds=ApiCreds(api_key, secret, passphrase)
    )
    print("Auth check:", client_verify.get_api_keys())
    
except Exception as e:
    print(f"\n❌ Error generating key: {e}")
