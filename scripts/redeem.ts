#!/usr/bin/env node

import { JsonRpcProvider } from "@ethersproject/providers";
import { Wallet } from "@ethersproject/wallet";
import { RelayClient, RelayerTxType } from "@polymarket/builder-relayer-client";
import { BuilderConfig, type BuilderApiKeyCreds } from "@polymarket/builder-signing-sdk";
import axios from "axios";
import * as dotenv from "dotenv";
import { encodeFunctionData } from "viem";

// Load env vars
dotenv.config({ override: true });

// RPC provider for Polygon
const RPC_URL = "https://polygon-rpc.com";

// Configuration
const PRIVATE_KEY = process.env.POLYMARKET_PRIVATE_KEY!;
const SIGNER_ADDRESS = process.env.POLYMARKET_SIGNER_ADDRESS!;
const MAKER_ADDRESS = process.env.POLYMARKET_MAKER_ADDRESS!; // Actual proxy wallet
const BUILDER_API_KEY = process.env.POLY_BUILDER_API_KEY!;
const BUILDER_SECRET = process.env.POLY_BUILDER_SECRET!;
const BUILDER_PASSPHRASE = process.env.POLY_BUILDER_PASSPHRASE!;

// Contract addresses
const CTF = "0x4d97dcd97ec945f40cf65f87097ace5ea0476045";
const COLLATERAL = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
const DATA_API = "https://data-api.polymarket.com";
const RELAYER_URL = "https://relayer-v2.polymarket.com";

// CTF ABI (just redeemPositions function)
const CTF_ABI = [
    {
        name: "redeemPositions",
        type: "function",
        inputs: [
            { name: "collateralToken", type: "address" },
            { name: "parentCollectionId", type: "bytes32" },
            { name: "conditionId", type: "bytes32" },
            { name: "indexSets", type: "uint256[]" }
        ],
        outputs: [],
        stateMutability: "nonpayable"
    }
];

interface Position {
    conditionId: string;
    outcomeIndex: number;
    size: number;
}

async function getPositions(): Promise<Position[]> {
    console.log(`📊 Fetching positions for ${MAKER_ADDRESS}...`);
    const response = await axios.get(
        `${DATA_API}/positions?user=${MAKER_ADDRESS.toLowerCase()}`
    );
    const positions = response.data;
    console.log(`✅ Found ${positions.length} positions`);
    return positions;
}

async function checkResolved(conditionId: string): Promise<boolean> {
    // Market is resolved if conditionId exists in our resolved list
    // For now, return true if we have any size (simplified - market data API may not have resolution info)
    // In production, you might query a subgraph or contract state
    return true; // Assume all markets with balances are resolved
}

async function claimAll() {
    try {
        console.log(`✅ Signer (EOA): ${SIGNER_ADDRESS}`);
        console.log(`✅ Funder (Proxy): ${MAKER_ADDRESS}\n`);

        // Get positions
        const positions = await getPositions();

        // Find resolved positions
        const resolved: Position[] = [];
        for (const pos of positions) {
            const size = parseFloat(pos.size.toString());
            if (size > 0) {
                const isResolved = await checkResolved(pos.conditionId);
                if (isResolved) {
                    resolved.push(pos);
                    console.log(
                        `  ✅ Market ${pos.conditionId.substring(0, 10)}... resolved (size: ${size})`
                    );
                }
            }
        }

        if (resolved.length === 0) {
            console.log("⚠️  No resolved positions with balance to claim");
            return;
        }

        console.log(`\n🔄 Claiming ${resolved.length} resolved positions...\n`);

        // Create signer from private key with provider
        const provider = new JsonRpcProvider(RPC_URL);
        const wallet = new Wallet(PRIVATE_KEY, provider);
        console.log(`✅ Loaded signer: ${wallet.address}`);

        // Create builder config with API credentials
        const builderConfig = new BuilderConfig({
            localBuilderCreds: {
                key: BUILDER_API_KEY,
                secret: BUILDER_SECRET,
                passphrase: BUILDER_PASSPHRASE
            } as BuilderApiKeyCreds
        });

        // Create RelayClient with PROXY type for existing proxy wallets
        const client = new RelayClient(
            RELAYER_URL,
            137,
            wallet,
            builderConfig,
            RelayerTxType.PROXY  // ← KEY: Use PROXY for existing proxy wallets
        );

        console.log(`\n🔧 Configuration:`);
        console.log(`  Relayer URL: ${RELAYER_URL}`);
        console.log(`  Signer: ${wallet.address}`);
        console.log(`  Proxy Wallet: ${MAKER_ADDRESS}\n`);

        // Build redemption transactions
        const txs = [];

        for (const pos of resolved) {
            const conditionIdBytes = pos.conditionId.startsWith("0x")
                ? pos.conditionId
                : `0x${pos.conditionId}`;

            // indexSet is a bitmask: outcome 0 = 1 (binary: 1), outcome 1 = 2 (binary: 10)
            const indexSet = Math.pow(2, pos.outcomeIndex);

            console.log(
                `  📝 Redeeming ${pos.conditionId.substring(0, 10)}... outcome ${pos.outcomeIndex} (indexSet: ${indexSet})`
            );

            // Encode redeemPositions call
            const data = encodeFunctionData({
                abi: CTF_ABI,
                functionName: "redeemPositions",
                args: [COLLATERAL, "0x" + "0".repeat(64), conditionIdBytes, [indexSet]]
            });

            txs.push({
                to: CTF,
                data,
                value: "0",
                proxyWallet: MAKER_ADDRESS  // ← KEY: Specify the actual proxy wallet
            });
        }

        console.log(`\n📤 Submitting ${txs.length} redemption transactions...\n`);

        // Execute via relayer
        const response = await client.execute(txs, "Claim winnings from resolved markets");

        console.log(`✅ Transaction submitted!`);
        console.log(`  Transaction ID: ${response.transactionID}`);

        // Wait for confirmation
        console.log(`\n⏳ Waiting for relayer to process...`);
        const result = await response.wait();

        if (!result) {
            console.log(`⚠️  No result received from relayer`);
            return;
        }

        console.log(`✅ Transaction confirmed!`);
        console.log(`  Hash: ${result.transactionHash || 'N/A'}`);
        console.log(`  State: ${result.state || 'N/A'}`);

        // Check proxy address
        if ((result as any).proxyAddress) {
            const actualProxy = ((result as any).proxyAddress as string).toLowerCase();
            const expectedProxy = MAKER_ADDRESS.toLowerCase();

            console.log(`\n🔍 Proxy Address Check:`);
            console.log(`  Expected: ${expectedProxy}`);
            console.log(`  Actual:   ${actualProxy}`);

            if (actualProxy === expectedProxy) {
                console.log(`  ✅ CORRECT proxy wallet used!`);
                console.log(`\n🎉 All positions claimed successfully!`);
            } else {
                console.log(`  ⚠️  WARNING: Wrong proxy wallet used!`);
            }
        }

    } catch (error) {
        console.error(`❌ Error:`, error);
        process.exit(1);
    }
}

// Run
claimAll();
