/**
 * Polymarket CLOB Service Layer
 *
 * Wraps @polymarket/clob-client to provide helpers for agent trading.
 * Uses ethers v5 (via @ethersproject/wallet) since the SDK expects it.
 */

import { Wallet } from '@ethersproject/wallet';
import { JsonRpcProvider } from '@ethersproject/providers';
import { Contract } from '@ethersproject/contracts';
import { ClobClient, ApiKeyCreds, Side, OrderType, Chain } from '@polymarket/clob-client';

/* ── Constants ────────────────────────────────────────────────────── */

const CLOB_HOST = 'https://clob.polymarket.com';
const CHAIN_ID = Chain.POLYGON; // 137

// Polygon USDC (native, not bridged)
const USDC_ADDRESS = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359';
const USDC_DECIMALS = 6;

// Minimal ERC-20 ABI for balanceOf
const ERC20_ABI = ['function balanceOf(address owner) view returns (uint256)'];

// Public Polygon RPC (fallback)
const POLYGON_RPC =
  process.env.POLYGON_RPC_URL || 'https://polygon-rpc.com';

/* ── Client creation ──────────────────────────────────────────────── */

/**
 * Creates a ClobClient for an agent.
 * If API credentials are provided, uses L2 auth (required for trading).
 * Without credentials, can still do L1 auth (for key derivation) and reads.
 */
export function createAgentClient(
  privateKey: string,
  creds?: ApiKeyCreds,
): ClobClient {
  const wallet = new Wallet(privateKey);
  return new ClobClient(
    CLOB_HOST,
    CHAIN_ID,
    wallet,
    creds,
    undefined, // signatureType — defaults to EOA (0)
    undefined, // funderAddress — defaults to signer address
  );
}

/* ── API key derivation ───────────────────────────────────────────── */

/**
 * Derives (or creates) Polymarket CLOB API credentials for an agent wallet.
 * This performs L1 authentication (signing a message with the private key)
 * and returns apiKey, secret, and passphrase for L2 auth.
 */
export async function deriveApiCredentials(
  privateKey: string,
): Promise<ApiKeyCreds> {
  const client = createAgentClient(privateKey);
  const creds = await client.createOrDeriveApiKey();
  return creds;
}

/* ── Order placement ──────────────────────────────────────────────── */

export interface PlaceOrderParams {
  tokenId: string;
  side: 'buy' | 'sell';
  amount: number; // USDC for buys, shares for sells
  price?: number; // limit price (omit for market orders)
  orderType?: 'GTC' | 'FOK' | 'GTD' | 'FAK';
}

export interface PlaceOrderResult {
  success: boolean;
  orderID?: string;
  status?: string;
  transactionsHashes?: string[];
  takingAmount?: string;
  makingAmount?: string;
  errorMsg?: string;
}

/**
 * Places an order on Polymarket CLOB using the agent's credentials.
 *
 * For limit orders (GTC/GTD): uses createAndPostOrder with UserOrder
 * For market orders (FOK/FAK): uses createAndPostMarketOrder with UserMarketOrder
 */
export async function placeOrder(
  privateKey: string,
  creds: ApiKeyCreds,
  params: PlaceOrderParams,
): Promise<PlaceOrderResult> {
  const client = createAgentClient(privateKey, creds);
  const sdkSide = params.side === 'buy' ? Side.BUY : Side.SELL;
  const ot = params.orderType || 'FOK';

  try {
    let result: any;

    if (ot === 'GTC' || ot === 'GTD') {
      // Limit order — requires price and size (in shares)
      if (!params.price) {
        return { success: false, errorMsg: 'Limit orders require a price' };
      }

      // For limit orders, "size" is in conditional tokens (shares)
      // Convert USDC amount to shares: shares = amount / price
      const size = params.side === 'buy'
        ? params.amount / params.price
        : params.amount;

      result = await client.createAndPostOrder(
        {
          tokenID: params.tokenId,
          price: params.price,
          size,
          side: sdkSide,
        },
        undefined, // options — SDK auto-resolves tickSize and negRisk
        ot === 'GTC' ? OrderType.GTC : OrderType.GTD,
      );
    } else {
      // Market order (FOK or FAK)
      result = await client.createAndPostMarketOrder(
        {
          tokenID: params.tokenId,
          amount: params.amount,
          side: sdkSide,
          price: params.price,
          orderType: ot === 'FAK' ? OrderType.FAK : OrderType.FOK,
        },
        undefined,
        ot === 'FAK' ? OrderType.FAK : OrderType.FOK,
      );
    }

    return {
      success: result?.success ?? (result?.orderID ? true : false),
      orderID: result?.orderID,
      status: result?.status,
      transactionsHashes: result?.transactionsHashes,
      takingAmount: result?.takingAmount,
      makingAmount: result?.makingAmount,
      errorMsg: result?.errorMsg,
    };
  } catch (error: any) {
    console.error('[CLOB] placeOrder error:', error);
    return {
      success: false,
      errorMsg: error?.message || String(error),
    };
  }
}

/* ── Balance queries ──────────────────────────────────────────────── */

/**
 * Queries on-chain USDC balance for a Polygon address.
 * Returns balance in human-readable units (e.g. 50.25 USDC).
 */
export async function getUsdcBalance(address: string): Promise<number> {
  try {
    const provider = new JsonRpcProvider(POLYGON_RPC);
    const usdc = new Contract(USDC_ADDRESS, ERC20_ABI, provider);
    const raw: any = await usdc.balanceOf(address);
    // raw is a BigNumber (ethers v5) — divide by 10^6
    return Number(raw.toString()) / 10 ** USDC_DECIMALS;
  } catch (error) {
    console.error('[CLOB] getUsdcBalance error:', error);
    return 0;
  }
}

/**
 * Queries native POL (MATIC) balance for gas.
 */
export async function getPolBalance(address: string): Promise<number> {
  try {
    const provider = new JsonRpcProvider(POLYGON_RPC);
    const raw = await provider.getBalance(address);
    return Number(raw.toString()) / 1e18;
  } catch (error) {
    console.error('[CLOB] getPolBalance error:', error);
    return 0;
  }
}

/* ── Open orders ──────────────────────────────────────────────────── */

/**
 * Returns open orders for an agent.
 */
export async function getOpenOrders(
  privateKey: string,
  creds: ApiKeyCreds,
) {
  try {
    const client = createAgentClient(privateKey, creds);
    const orders = await client.getOpenOrders();
    return orders;
  } catch (error) {
    console.error('[CLOB] getOpenOrders error:', error);
    return [];
  }
}

/* ── Cancel order ─────────────────────────────────────────────────── */

/**
 * Cancels an open order by order ID.
 */
export async function cancelOrder(
  privateKey: string,
  creds: ApiKeyCreds,
  orderId: string,
) {
  try {
    const client = createAgentClient(privateKey, creds);
    const result = await client.cancelOrder({ orderID: orderId });
    return { success: true, result };
  } catch (error: any) {
    console.error('[CLOB] cancelOrder error:', error);
    return { success: false, error: error?.message || String(error) };
  }
}

/**
 * Cancels all open orders for an agent.
 */
export async function cancelAllOrders(
  privateKey: string,
  creds: ApiKeyCreds,
) {
  try {
    const client = createAgentClient(privateKey, creds);
    const result = await client.cancelAll();
    return { success: true, result };
  } catch (error: any) {
    console.error('[CLOB] cancelAllOrders error:', error);
    return { success: false, error: error?.message || String(error) };
  }
}

/* ── Re-exports for convenience ───────────────────────────────────── */

export { Side, OrderType, Chain };
export type { ApiKeyCreds };
