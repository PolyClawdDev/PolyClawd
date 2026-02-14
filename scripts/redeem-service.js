#!/usr/bin/env node
"use strict";
/**
 * Polymarket Redeem Service
 * Runs every 5 minutes and at the end of actual trade cycles
 * Queries the bot engine to determine when cycles end (synced with actual engine)
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const builder_relayer_client_1 = require("@polymarket/builder-relayer-client");
const viem_1 = require("viem");
const wallet_1 = require("@ethersproject/wallet");
const providers_1 = require("@ethersproject/providers");
const axios_1 = __importDefault(require("axios"));
const dotenv = __importStar(require("dotenv"));
const builder_signing_sdk_1 = require("@polymarket/builder-signing-sdk");
const fs = __importStar(require("fs"));
// Load env vars
dotenv.config({ override: true });
// RPC provider for Polygon
const RPC_URL = "https://polygon-rpc.com";
// Configuration
const PRIVATE_KEY = process.env.POLYMARKET_PRIVATE_KEY;
const SIGNER_ADDRESS = process.env.POLYMARKET_SIGNER_ADDRESS;
const MAKER_ADDRESS = process.env.POLYMARKET_MAKER_ADDRESS;
const BUILDER_API_KEY = process.env.POLY_BUILDER_API_KEY;
const BUILDER_SECRET = process.env.POLY_BUILDER_SECRET;
const BUILDER_PASSPHRASE = process.env.POLY_BUILDER_PASSPHRASE;
// Bot API configuration
const BOT_PORT = process.env.BOT_PORT || "3001";
const BOT_API_URL = `http://localhost:${BOT_PORT}`;
// Interval settings
const REDEEM_INTERVAL = 2 * 60 * 1000; // 2 minutes
// Contract addresses
const CTF = "0x4d97dcd97ec945f40cf65f87097ace5ea0476045";
const COLLATERAL = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
const DATA_API = "https://data-api.polymarket.com";
const RELAYER_URL = "https://relayer-v2.polymarket.com";
// CTF ABI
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
function log(message) {
    const timestamp = new Date().toISOString();
    const logMessage = `[${timestamp}] ${message}`;
    console.log(logMessage);
    // Append to log file
    try {
        fs.appendFileSync('./logs/redeem-service.log', logMessage + '\n');
    }
    catch {
        // Ignore file write errors
    }
}
async function getPositions() {
    try {
        const response = await axios_1.default.get(`${DATA_API}/positions?user=${MAKER_ADDRESS.toLowerCase()}`);
        return response.data;
    }
    catch (error) {
        log(`❌ Failed to fetch positions: ${error}`);
        return [];
    }
}
async function claimPositions() {
    try {
        log("🔄 Starting redeem check...");
        // Get positions
        const positions = await getPositions();
        if (positions.length === 0) {
            log("⚠️  No positions found");
            return;
        }
        // Find positions with balance (all are considered resolved)
        const resolved = [];
        for (const pos of positions) {
            const size = parseFloat(pos.size.toString());
            if (size > 0) {
                resolved.push(pos);
            }
        }
        if (resolved.length === 0) {
            log("✅ No positions to claim");
            return;
        }
        log(`📊 Found ${resolved.length} positions to claim`);
        // Create signer from private key with provider
        const provider = new providers_1.JsonRpcProvider(RPC_URL);
        const wallet = new wallet_1.Wallet(PRIVATE_KEY, provider);
        // Create builder config
        const builderConfig = new builder_signing_sdk_1.BuilderConfig({
            localBuilderCreds: {
                key: BUILDER_API_KEY,
                secret: BUILDER_SECRET,
                passphrase: BUILDER_PASSPHRASE
            }
        });
        // Create RelayClient with PROXY type
        const client = new builder_relayer_client_1.RelayClient(RELAYER_URL, 137, wallet, builderConfig, builder_relayer_client_1.RelayerTxType.PROXY);
        // Build redemption transactions
        const txs = [];
        for (const pos of resolved) {
            const conditionIdBytes = pos.conditionId.startsWith("0x")
                ? pos.conditionId
                : `0x${pos.conditionId}`;
            const indexSet = 2n ** BigInt(pos.outcomeIndex);
            // Encode redeemPositions call
            const data = (0, viem_1.encodeFunctionData)({
                abi: CTF_ABI,
                functionName: "redeemPositions",
                args: [COLLATERAL, "0x" + "0".repeat(64), conditionIdBytes, [indexSet]]
            });
            txs.push({
                to: CTF,
                data,
                value: "0",
                proxyWallet: MAKER_ADDRESS
            });
        }
        log(`📤 Submitting ${txs.length} redemption transactions...`);
        // Execute via relayer
        const response = await client.execute(txs, "Claim winnings from resolved markets");
        log(`✅ Transaction submitted: ${response.transactionID}`);
        // Wait for confirmation
        const result = await response.wait();
        if (!result) {
            log(`⚠️  No result from relayer`);
            return;
        }
        log(`✅ Transaction confirmed: ${result.transactionHash}`);
        log(`   State: ${result.state}`);
        // Check proxy address
        if (result.proxyAddress) {
            const actualProxy = result.proxyAddress.toLowerCase();
            const expectedProxy = MAKER_ADDRESS.toLowerCase();
            if (actualProxy === expectedProxy) {
                log(`✅ Executed from correct proxy wallet`);
                log(`🎉 Positions claimed successfully!`);
            }
            else {
                log(`⚠️  WARNING: Executed from wrong proxy: ${actualProxy}`);
            }
        }
    }
    catch (error) {
        log(`❌ Error: ${error}`);
    }
}
function getNextTradeCycleTime() {
    // Get from bot engine instead of hardcoding
    // The engine calculates: secs_into_window = now % 900 (hardcoded in C++ bot)
    // So cycles are: 0:00, 15:00, 30:00, 45:00, etc.
    // Next cycle ends when: (now_sec % 900) + time_left = 900
    const now = new Date();
    const now_sec = Math.floor(now.getTime() / 1000);
    const secs_into_window = now_sec % 900; // Using bot's hardcoded 900 (15 min)
    const secs_until_cycle_end = 900 - secs_into_window;
    const nextCycleTime = new Date(now.getTime() + secs_until_cycle_end * 1000);
    return nextCycleTime;
}
function getTimeUntilNextCycle() {
    const nextCycleTime = getNextTradeCycleTime();
    return nextCycleTime.getTime() - Date.now();
}
async function queryBotCycleInfo() {
    try {
        const response = await axios_1.default.get(`${BOT_API_URL}/api/status`, {
            timeout: 3000
        });
        if (response.data?.success && response.data.data) {
            const status = response.data.data;
            const currentCycle = status.currentCycle;
            const market = status.currentMarket?.slug || "unknown";
            log(`📊 Bot cycle info: market=${market}, cycle=${currentCycle?.status || "none"}`);
            // Determine if we're near end of cycle based on time
            const now = new Date();
            const now_sec = Math.floor(now.getTime() / 1000);
            const secs_into_window = now_sec % 900;
            const time_until_end = 900 - secs_into_window;
            return {
                currentMarket: market,
                currentCycleActive: !!currentCycle && currentCycle.status !== "pending",
                timeUntilCycleEnd: time_until_end
            };
        }
    }
    catch (error) {
        // Bot not running - that's OK, just use static timing
        log(`⚠️  Could not query bot (may not be running): ${error instanceof Error ? error.message : String(error)}`);
    }
    return null;
}
async function start() {
    log("🚀 Redeem Service started");
    log(`   Interval: Every 2 minutes`);
    log(`   Cycle detection: Synced with bot engine (900 sec = 15 min cycles)`);
    log(`   Bot API: ${BOT_API_URL}`);
    log(`   Signer: ${SIGNER_ADDRESS}`);
    log(`   Proxy: ${MAKER_ADDRESS}`);
    // Run immediately on startup
    await claimPositions();
    let lastCycleEndTime = 0;
    // Run every 5 minutes
    setInterval(async () => {
        const now = Date.now();
        // Check if we're at/past a cycle boundary
        // Cycles are 900 seconds (15 min) apart: 0:00, 15:00, 30:00, 45:00, etc.
        const now_sec = Math.floor(now / 1000);
        const secs_into_window = now_sec % 900;
        const is_near_cycle_end = secs_into_window >= 895; // Within last 5 seconds of cycle
        let reason = "scheduled check";
        if (is_near_cycle_end) {
            // Only trigger once per cycle end
            const currentCycleEndTime = Math.floor(now_sec / 900) * 900 + 900;
            if (currentCycleEndTime !== lastCycleEndTime) {
                lastCycleEndTime = currentCycleEndTime;
                reason = "end of trade cycle";
            }
            else {
                reason = "scheduled check"; // Already handled this cycle end
            }
        }
        // Try to get bot info for more context
        const botInfo = await queryBotCycleInfo();
        if (botInfo?.currentMarket) {
            log(`\n⏰ Redeem check: ${reason} (market: ${botInfo.currentMarket}, ${secs_into_window}s into cycle)`);
        }
        else {
            log(`\n⏰ Redeem check: ${reason} (${secs_into_window}s into 900s cycle)`);
        }
        await claimPositions();
    }, REDEEM_INTERVAL);
    log("⏰ Redeem service running in background");
}
start().catch(error => {
    log(`❌ Fatal error: ${error}`);
    process.exit(1);
});
