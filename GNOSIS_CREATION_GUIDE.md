# How to Create a Gnosis Safe Wallet

The bot supports trading via a Gnosis Safe (now called **Safe**), which is a smart contract wallet that requires a "Signer" (your private key) to authorize transactions.

## Step 1: Get a Signer Wallet
You need a standard Ethereum wallet (EOA) to be the "Owner" of the Safe.
-   You can use your existing Metamask address.
-   OR generate a fresh dedicated signer wallet for the bot:
    ```bash
    python3 scripts/generate_signer_wallet.py
    ```
    *Save the Private Key! You will need it for the `.env` file.*

## Step 2: Create the Safe
1.  Go to **[https://app.safe.global/](https://app.safe.global/)**.
2.  Connect your wallet (Metamask, etc).
3.  Click **"Create new Safe"**.
4.  **Select Network**: Choose **Polygon (Matic)**. Polymarket lives on Polygon.
5.  **Name**: Give it a name (e.g., "PolyBot Safe").
6.  **Owners**: 
    -   Add the **Address** of the Signer Wallet you chose in Step 1.
    -   You can add multiple owners if you want (e.g., your main wallet + the bot wallet).
7.  **Threshold**: Set to **1 out of N** if you want the bot to be able to trade autonomously.
    -   *Note: If you set it to 2/2, the bot cannot trade alone!*
8.  **Review & Deploy**: You will need to pay a small gas fee (in MATIC) to deploy the Safe.

## Step 3: Fund the Safe
Once created, you will see your **Safe Address** (starts with `0x...`) in the top left.
1.  Send **USDC (Polygon)** to this Safe Address. This is the capital the bot will trade with.
2.  (Optional) The Safe itself doesn't need MATIC for gas if you use the Relay, but it's good practice to send a little MATIC to it just in case.
3.  **Important**: The *Signer Wallet* (from Step 1) needs a small amount of **MATIC** to pay for gas fees when signing orders.

## Step 4: Configure the Bot
Edit your `.env` file:

```bash
# The Private Key of the Signer (Step 1)
POLYMARKET_PRIVATE_KEY="0x..."

# The Address of the Safe (Step 2)
POLYMARKET_MAKER_ADDRESS="0x..."
```

## Step 5: Grant Permissions (Proxy)
For the bot to trade on Polymarket using the Safe, the Safe needs to enable the Polymarket CTF Exchange as a module or approve tokens.
1.  Go to Polymarket.com and log in with your wallet (via WalletConnect -> Safe).
2.  Or, simply deposit funds into the Proxy via the Polymarket UI if possible.
3.  *Advanced*: The bot uses `signatureType: 2` which allows the Signer to sign on behalf of the Safe without on-chain transactions for every order.

## Summary
-   **Signer**: Holds the Private Key, pays gas (MATIC), signs orders.
-   **Safe**: Holds the Funds (USDC), is the "Maker" of the trade.
