/**
 * Coinbase CDP SDK integration service.
 *
 * Uses @coinbase/cdp-sdk to give agents EVM wallets on Base.
 * Gracefully degrades if CDP credentials are not configured.
 */

let CdpClient: any = null;
let cdpModule: any = null;

async function loadSdk() {
  if (cdpModule) return cdpModule;
  try {
    cdpModule = await import('@coinbase/cdp-sdk');
    CdpClient = cdpModule.CdpClient;
    return cdpModule;
  } catch {
    return null;
  }
}

/* ── Check if configured ────────────────────────────────────────── */

export function isCdpConfigured(): boolean {
  return !!(
    process.env.CDP_API_KEY_ID &&
    process.env.CDP_API_KEY_SECRET &&
    process.env.CDP_WALLET_SECRET
  );
}

export function getCdpSetupError() {
  return {
    error: 'Coinbase CDP not configured',
    setup: 'Add CDP_API_KEY_ID, CDP_API_KEY_SECRET, CDP_WALLET_SECRET to .env. Get credentials at https://portal.cdp.coinbase.com/access/api',
  };
}

/* ── Initialize client ──────────────────────────────────────────── */

let _client: any = null;

async function getClient() {
  if (_client) return _client;
  const sdk = await loadSdk();
  if (!sdk || !isCdpConfigured()) return null;

  _client = new CdpClient({
    apiKeyId: process.env.CDP_API_KEY_ID!,
    apiKeySecret: process.env.CDP_API_KEY_SECRET!,
    walletSecret: process.env.CDP_WALLET_SECRET!,
  });
  return _client;
}

/* ── Get network ────────────────────────────────────────────────── */

function getNetwork(): string {
  return process.env.CDP_NETWORK || 'base-sepolia';
}

/* ── Create Base wallet for agent ───────────────────────────────── */

export async function createBaseWallet(agentName: string): Promise<{
  success: boolean;
  address?: string;
  smartAddress?: string;
  name?: string;
  network?: string;
  error?: string;
}> {
  const cdp = await getClient();
  if (!cdp) return { success: false, error: 'CDP client not available' };

  try {
    const network = getNetwork();
    const accountName = `polyclawd-${agentName}`;

    // Create or get an EVM account
    const account = await cdp.evm.getOrCreateAccount({ name: accountName });

    // Try to create a smart account for gasless operations
    let smartAddress: string | undefined;
    try {
      const smartAccount = await cdp.evm.getOrCreateSmartAccount({
        name: `${accountName}-smart`,
        owner: account,
      });
      smartAddress = smartAccount.address;
    } catch {
      // Smart accounts may not be available on all networks
    }

    return {
      success: true,
      address: account.address,
      smartAddress,
      name: accountName,
      network,
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to create Base wallet' };
  }
}

/* ── Get Base wallet balance ────────────────────────────────────── */

export async function getBaseBalance(accountName: string): Promise<{
  success: boolean;
  balances?: any[];
  error?: string;
}> {
  const cdp = await getClient();
  if (!cdp) return { success: false, error: 'CDP client not available' };

  try {
    const network = getNetwork();
    const account = await cdp.evm.getOrCreateAccount({ name: accountName });
    const balances = await account.listTokenBalances({ network });

    return {
      success: true,
      balances: balances.map((b: any) => ({
        token: b.token?.symbol || b.token?.name || 'unknown',
        amount: b.amount?.toString() || '0',
        decimals: b.token?.decimals || 18,
      })),
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to get balance' };
  }
}

/* ── Send USDC ──────────────────────────────────────────────────── */

export async function sendUsdc(
  accountName: string,
  to: string,
  amount: number,
): Promise<{
  success: boolean;
  transactionHash?: string;
  error?: string;
}> {
  const cdp = await getClient();
  if (!cdp) return { success: false, error: 'CDP client not available' };

  try {
    const network = getNetwork();
    const account = await cdp.evm.getOrCreateAccount({ name: accountName });

    // USDC has 6 decimals
    const amountBigInt = BigInt(Math.round(amount * 1_000_000));

    const result = await account.transfer({
      to,
      amount: amountBigInt,
      token: 'usdc',
      network,
    });

    return {
      success: true,
      transactionHash: result.transactionHash,
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to send USDC' };
  }
}

/* ── Swap tokens ────────────────────────────────────────────────── */

// Well-known token addresses on Base
const BASE_TOKENS: Record<string, string> = {
  usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  weth: '0x4200000000000000000000000000000000000006',
  eth: '0x4200000000000000000000000000000000000006',
  cbeth: '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22',
  dai: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb',
};

function resolveToken(token: string): string {
  const lower = token.toLowerCase();
  return BASE_TOKENS[lower] || token; // if not known, assume it's an address
}

export async function tradeTokens(
  accountName: string,
  fromToken: string,
  toToken: string,
  fromAmount: string,
): Promise<{
  success: boolean;
  transactionHash?: string;
  error?: string;
}> {
  const cdp = await getClient();
  if (!cdp) return { success: false, error: 'CDP client not available' };

  try {
    const network = getNetwork();
    const account = await cdp.evm.getOrCreateAccount({ name: accountName });

    const from = resolveToken(fromToken);
    const to = resolveToken(toToken);

    // Determine decimals (USDC=6, most others=18)
    const isUsdcFrom = fromToken.toLowerCase() === 'usdc';
    const decimals = isUsdcFrom ? 6 : 18;
    const amountNum = parseFloat(fromAmount);
    const amountBigInt = BigInt(Math.round(amountNum * (10 ** decimals)));

    const result = await account.swap({
      network,
      fromToken: from,
      toToken: to,
      fromAmount: amountBigInt,
      slippageBps: 100, // 1% slippage
    });

    return {
      success: true,
      transactionHash: result.transactionHash,
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to swap tokens' };
  }
}

/* ── Get swap price quote ───────────────────────────────────────── */

export async function getSwapPrice(
  fromToken: string,
  toToken: string,
  fromAmount: string,
  taker?: string,
): Promise<{
  success: boolean;
  toAmount?: string;
  minToAmount?: string;
  liquidityAvailable?: boolean;
  error?: string;
}> {
  const cdp = await getClient();
  if (!cdp) return { success: false, error: 'CDP client not available' };

  try {
    const network = getNetwork();
    const from = resolveToken(fromToken);
    const to = resolveToken(toToken);

    const isUsdcFrom = fromToken.toLowerCase() === 'usdc';
    const decimals = isUsdcFrom ? 6 : 18;
    const amountNum = parseFloat(fromAmount);
    const amountBigInt = BigInt(Math.round(amountNum * (10 ** decimals)));

    const price = await cdp.evm.getSwapPrice({
      network,
      fromToken: from,
      toToken: to,
      fromAmount: amountBigInt,
      taker: taker || '0x0000000000000000000000000000000000000000',
    });

    return {
      success: true,
      toAmount: price.toAmount?.toString(),
      minToAmount: price.minToAmount?.toString(),
      liquidityAvailable: price.liquidityAvailable,
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to get swap price' };
  }
}
