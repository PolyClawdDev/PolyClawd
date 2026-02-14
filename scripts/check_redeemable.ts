#!/usr/bin/env npx tsx
/**
 * Check which positions are TRULY redeemable
 * - Market must be resolved
 * - Position must hold the winning outcome token
 * - Balance must be > 0 on-chain
 */

import 'dotenv/config';
import { createPublicClient, http } from 'viem';
import { polygon } from 'viem/chains';

const DATA_API = "https://data-api.polymarket.com";
const CLOB_API = "https://clob.polymarket.com";
const CONDITIONAL_TOKENS = "0x4D97DCd97eC945f40cF65F87097ACe5EA0476045";

const CT_ABI = [
    {
        inputs: [
            { name: "account", type: "address" },
            { name: "id", type: "uint256" }
        ],
        name: "balanceOf",
        outputs: [{ name: "", type: "uint256" }],
        stateMutability: "view",
        type: "function"
    }
];

async function checkTrulyRedeemable() {
    const address = process.env.POLYMARKET_MAKER_ADDRESS;

    if (!address) {
        console.log('ERROR: POLYMARKET_MAKER_ADDRESS not set');
        process.exit(1);
    }

    console.log(`\nChecking TRULY redeemable positions for: ${address}\n`);

    const publicClient = createPublicClient({
        chain: polygon,
        transport: http('https://polygon-rpc.com'),
    });

    try {
        // Fetch all positions from API
        const posResponse = await fetch(`${DATA_API}/positions?user=${address}`);
        const positions = await posResponse.json();

        console.log(`Found ${positions.length} total positions in API\n`);
        console.log('=== TRULY REDEEMABLE POSITIONS ===\n');

        let trulyRedeemable = [];

        for (const pos of positions) {
            const conditionId = pos.conditionId || pos.condition_id;
            const tokenId = pos.token_id || pos.tokenId || pos.asset_id;
            const title = pos.title || 'Unknown';
            const size = pos.size;

            if (!conditionId) continue;

            try {
                // Get market info from CLOB
                const marketResponse = await fetch(`${CLOB_API}/markets?condition_id=${conditionId}`);
                const marketData = await marketResponse.json();

                // CLOB returns data nested in a property
                let market = marketData.data?.[0] || marketData?.[0] || marketData;

                if (!market || typeof market !== 'object') {
                    console.log(`⏳ ${title} - Market not found`);
                    continue;
                }

                // Check if market is closed/resolved
                if (!market.closed) {
                    console.log(`⏳ ${title} - Market not closed`);
                    continue;
                }

                // Find winning token
                const winningTokens = market.tokens?.filter((t: any) => t.winner === true);

                if (!winningTokens || winningTokens.length === 0) {
                    console.log(`❌ ${title} - No winning token found`);
                    continue;
                }

                const winningToken = winningTokens[0];

                // Check if position's token ID matches winning token
                if (tokenId && tokenId !== winningToken.token_id) {
                    console.log(`❌ ${title} - Does not hold winning token`);
                    continue;
                }

                // Check on-chain balance
                const balance = await publicClient.readContract({
                    address: CONDITIONAL_TOKENS as `0x${string}`,
                    abi: CT_ABI,
                    functionName: 'balanceOf',
                    args: [address as `0x${string}`, BigInt(winningToken.token_id)]
                });

                const balanceNum = Number(balance) / 1e6; // USDC has 6 decimals

                if (balanceNum === 0) {
                    console.log(`✓ ${title} - Already redeemed (0 balance)`);
                    continue;
                }

                // This is TRULY redeemable!
                trulyRedeemable.push({
                    title,
                    size,
                    conditionId,
                    winningTokenId: winningToken.token_id,
                    balance: balanceNum
                });

                console.log(`✅ REDEEMABLE: ${title}`);
                console.log(`   Size: ${size}`);
                console.log(`   On-chain balance: ${balanceNum.toFixed(6)}`);
                console.log(`   Condition: ${conditionId.slice(0, 20)}...`);
                console.log();

            } catch (e: any) {
                console.log(`⚠️  ${title} - Error checking: ${e.message}`);
            }
        }

        console.log(`\n=== SUMMARY ===`);
        console.log(`Truly redeemable positions: ${trulyRedeemable.length}`);

        trulyRedeemable.forEach((p, i) => {
            console.log(`${i + 1}. ${p.title} (${p.balance.toFixed(6)} tokens)`);
        });

    } catch (e) {
        console.error('Error:', e);
    }
}

checkTrulyRedeemable();
