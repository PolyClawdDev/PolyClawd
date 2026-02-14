#!/usr/bin/env python3
import sys, os, json, time, hmac, hashlib, base64
from py_clob_client.signer import Signer
from py_clob_client.order_builder.builder import OrderBuilder
from py_clob_client.clob_types import OrderArgs, CreateOrderOptions
from py_clob_client.utilities import order_to_json
from py_order_utils.model import POLY_PROXY
import httpx

def create_l2_headers(api_key, secret, passphrase, signer_addr, method, path, body=""):
    timestamp = str(int(time.time()))
    message = timestamp + method + path + body
    secret_bytes = base64.urlsafe_b64decode(secret + "==")
    sig = hmac.new(secret_bytes, message.encode(), hashlib.sha256).digest()
    signature = base64.urlsafe_b64encode(sig).decode().rstrip("=")
    return {
        "POLY_API_KEY": api_key,
        "POLY_TIMESTAMP": timestamp,
        "POLY_SIGNATURE": signature,
        "POLY_PASSPHRASE": passphrase,
        "POLY_ADDRESS": signer_addr,  # SIGNER address, not funder!
        "Content-Type": "application/json"
    }

if __name__ == "__main__":
    key = os.environ.get("POLYMARKET_PRIVATE_KEY")
    funder = os.environ.get("POLYMARKET_TRADING_WALLET")
    api_key = os.environ.get("POLYMARKET_API_KEY")
    secret = os.environ.get("POLYMARKET_SECRET")
    passphrase = os.environ.get("POLYMARKET_PASSPHRASE")
    proxy = os.environ.get("PROXY_URL")
    
    token_id = sys.argv[1]
    side = sys.argv[2]
    size = float(sys.argv[3])
    price = float(sys.argv[4])
    
    # Build order
    signer = Signer(key, 137)
    builder = OrderBuilder(signer, sig_type=POLY_PROXY, funder=funder)
    args = OrderArgs(token_id=token_id, price=price, size=size, side=side)
    options = CreateOrderOptions(tick_size="0.01", neg_risk=False)
    signed = builder.create_order(args, options)
    
    payload = order_to_json(signed.order, signed.signature, "POLY_PROXY")
    body = json.dumps(payload)
    
    # Use SIGNER address for POLY_ADDRESS (0x2D2a5C...)
    headers = create_l2_headers(api_key, secret, passphrase, signer.address(), "POST", "/order", body)
    
    print(f"POLY_ADDRESS: {signer.address()}", file=sys.stderr)
    
    with httpx.Client(proxy=proxy, timeout=15.0) as client:
        resp = client.post("https://clob.polymarket.com/order", content=body, headers=headers)
        print(f"Status: {resp.status_code}", file=sys.stderr)
        if resp.status_code != 200:
            print(f"Response: {resp.text[:500]}", file=sys.stderr)
        try:
            print(json.dumps(resp.json()))
        except:
            print(json.dumps({"error": resp.text[:200]}))
