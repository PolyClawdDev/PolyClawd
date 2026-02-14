#!/usr/bin/env node

import axios from 'axios';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { ethers } from 'ethers';

dotenv.config();

const CONDITIONAL_TOKENS = '0x4D97DCd97eC945f40cF65F87097ACe5EA0476045';
const USDC = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174';
const DATA_API = 'https://data-api.polymarket.com';
const RELAYER_URL = 'https://relayer-v2.polymarket.com';

function encodeRedeemPositions(conditionId) {
    const iface = new ethers.Interface([
        'function redeemPositions(address collateralToken, bytes32 parentCollectionId, bytes32 conditionId, uint256[] indexSets)',
    ]);

    const cid = conditionId.startsWith('0x') ? conditionId.slice(2) : conditionId;

    return iface.encodeFunctionData('redeemPositions', [
        USDC,
        ethers.ZeroHash,
        '0x' + cid,
        [1n, 2n],
    ]);
}

function buildHmacSignature(secret, timestamp, method, path, body) {
    const message = timestamp + method + path + body;
    // Secret is base64-encoded, we need to decode it first
    const secretBuffer = Buffer.from(secret, 'base64');
    // Create HMAC using the decoded secret
    const hmac = crypto.createHmac('sha256', secretBuffer);
    hmac.update(message, 'utf8');
    // Return as base64
    return hmac.digest('base64');
}

function createBuilderHeaders(method, path, body, apiKey, secret, passphrase) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = buildHmacSignature(secret, timestamp, method, path, body);

    return {
        'Content-Type': 'application/json',
        'POLY_BUILDER_API_KEY': apiKey,
        'POLY_BUILDER_TIMESTAMP': timestamp,
        'POLY_BUILDER_PASSPHRASE': passphrase,
        'POLY_BUILDER_SIGNATURE': signature,
    };
}

async function getResolvedPositions(makerAddress) {
    try {
        const url = `${DATA_API}/positions?user=${makerAddress}`;
        console.log(`[1/3] Fetching positions from: ${url}`);

        const response = await axios.get(url, { timeout: 10000 });
        const allPositions = response.data;
        console.log(`Retrieved ${allPositions.length} total positions`);

        const redeemable = allPositions.filter((p) => p.redeemable && parseFloat(p.size) > 0);

        console.log(`Found ${redeemable.length} redeemable positions\n`);
        return redeemable;
    } catch (error) {
        console.error(`API error: ${error.message}`);
        return [];
    }
}

async function submitRedemption(to, data, description, apiKey, secret, passphrase) {
    const method = 'POST';
    const path = '/submit';

    const bodyObj = {
        transactions: [
            {
                to,
                data,
                value: '0',
            },
        ],
        metadata: description,
        walletType: 'PROXY',
    };

    const body = JSON.stringify(bodyObj);
    const headers = createBuilderHeaders(method, path, body, apiKey, secret, passphrase);

    console.log(`  Submitting to relayer...`);
    console.log(`  Debug: Path=${path}, Body length=${body.length}`);

    try {
        const response = await axios.post(`${RELAYER_URL}${path}`, body, {
            headers,
            timeout: 30000,
        });

        if (response.status === 200 || response.status === 201) {
            const result = response.data;
            return {
                success: true,
                txId: result.transactionID || result.id,
                txHash: result.transactionHash || result.hash,
            };
        } else {
            return {
                success: false,
                error: `HTTP ${response.status}: ${JSON.stringify(response.data)}`,
            };
        }
    } catch (error) {
        if (error.response) {
            console.log(`  Debug: Response headers:`, error.response.headers);
            return {
                success: false,
                error: `HTTP ${error.response.status}: ${JSON.stringify(error.response.data)}`,
            };
        }
        return {
            success: false,
            error: error.message,
        };
    }
}

async function main() {
    console.log('='.repeat(60));
    console.log('CLAIM WINNINGS - Magic Link Proxy Wallet Redemption');
    console.log('Using Direct Relayer HTTP API');
    console.log('='.repeat(60));

    const privateKey = process.env.POLYMARKET_PRIVATE_KEY;
    const makerAddress = process.env.POLYMARKET_MAKER_ADDRESS;
    const apiKey = process.env.POLY_BUILDER_API_KEY;
    const secret = process.env.POLY_BUILDER_SECRET;
    const passphrase = process.env.POLY_BUILDER_PASSPHRASE;

    const missing = [];
    if (!privateKey) missing.push('POLYMARKET_PRIVATE_KEY');
    if (!makerAddress) missing.push('POLYMARKET_MAKER_ADDRESS');
    if (!apiKey) missing.push('POLY_BUILDER_API_KEY');
    if (!secret) missing.push('POLY_BUILDER_SECRET');
    if (!passphrase) missing.push('POLY_BUILDER_PASSPHRASE');

    if (missing.length > 0) {
        console.error(`\n❌ Missing environment variables: ${missing.join(', ')}`);
        process.exit(1);
    }

    console.log(`\nProxy Wallet: ${makerAddress}`);

    const signer = new ethers.Wallet(privateKey);
    console.log(`Signer: ${signer.address}`);
    console.log(`Builder API Key: ${apiKey.substring(0, 8)}...`);
    console.log(`Builder Secret (base64): ${secret.substring(0, 8)}...`);
    console.log(`Builder Passphrase: ${passphrase.substring(0, 8)}...\n`);

    // Fetch redeemable positions
    const positions = await getResolvedPositions(makerAddress);

    if (positions.length === 0) {
        console.log('No redeemable positions found.');
        return;
    }

    // Build transactions
    console.log('[2/3] Building redemption transactions...');
    const transactions = [];
    const details = [];

    for (let i = 0; i < positions.length; i++) {
        const pos = positions[i];
        const title = pos.title.substring(0, 50);
        const conditionId = pos.conditionId || pos.condition_id;
        const size = parseFloat(String(pos.size));
        const value = parseFloat(String(pos.currentValue));

        console.log(`  [${i + 1}] ${title}`);
        console.log(`      Size: ${size} shares | Value: $${value.toFixed(2)}`);
        console.log(`      Condition: ${conditionId.substring(0, 20)}...`);

        try {
            const data = encodeRedeemPositions(conditionId);
            transactions.push({
                to: CONDITIONAL_TOKENS,
                data,
            });
            details.push({ title, conditionId, value });
            console.log(`      ✓ Ready to redeem`);
        } catch (error) {
            console.error(`      ✗ Error encoding: ${error.message}`);
        }
    }

    if (transactions.length === 0) {
        console.log('\nNo transactions to submit.');
        return;
    }

    // Submit transactions
    console.log(`\n[3/3] Submitting ${transactions.length} redemption(s) via Relayer...`);

    let successCount = 0;

    for (let i = 0; i < transactions.length; i++) {
        const tx = transactions[i];
        const detail = details[i];

        console.log(`\n  [${i + 1}/${transactions.length}] ${detail.title.substring(0, 40)}`);

        const result = await submitRedemption(
            tx.to,
            tx.data,
            `Redeem: ${detail.title} (~$${detail.value.toFixed(2)} USDC)`,
            apiKey,
            secret,
            passphrase,
        );

        if (result.success) {
            console.log(`    ✅ Submitted`);
            console.log(`    TX ID: ${result.txId}`);
            successCount++;
        } else {
            console.error(`    ❌ Failed: ${result.error}`);
        }

        // Small delay between submissions to avoid rate limiting
        if (i < transactions.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
    }

    // Summary
    console.log('\n' + '='.repeat(60));
    console.log(`SUMMARY: ${successCount}/${transactions.length} redemptions submitted`);
    console.log('='.repeat(60));

    process.exit(successCount === transactions.length ? 0 : 1);
}

main().catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
});
