import { NextRequest, NextResponse } from 'next/server';
import { spawn } from 'child_process';

export const dynamic = "force-dynamic";
import { resolve } from 'path';

interface RedeemResult {
  success: boolean;
  checked: number;
  redeemed: number;
  total_value?: number;
  error?: string;
  results?: Array<{
    condition_id: string;
    title: string;
    size: number;
    success: boolean;
    tx_hash?: string;
    error?: string;
  }>;
}

// Verify dashboard authentication
function checkAuth(request: NextRequest): boolean {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return false;
  
  const expected = process.env.BOT_AUTH_CREDENTIALS || 'admin:admin';
  const expectedBasic = `Basic ${Buffer.from(expected).toString('base64')}`;
  
  return authHeader === expectedBasic;
}

// Run the Python redeem script directly from Next.js server
async function runRedeemScript(conditionId?: string): Promise<RedeemResult> {
  return new Promise((resolvePromise) => {
    // Try to find the script in the project
    const possiblePaths = [
      resolve(process.cwd(), 'scripts/redeem_positions.py'),
      resolve(process.cwd(), '../../scripts/redeem_positions.py'),
      '/home/ec2-user/poly-trader/scripts/redeem_positions.py',
    ];
    
    const scriptPath = possiblePaths.find(p => {
      try {
        require('fs').accessSync(p);
        return true;
      } catch {
        return false;
      }
    }) || possiblePaths[0];
    
    const args = conditionId ? [scriptPath, conditionId] : [scriptPath];
    
    console.log(`[REDEEM-API] Executing: python3 ${args.join(' ')}`);
    
    const proc = spawn('python3', args, {
      env: process.env,
      cwd: process.cwd(),
    });
    
    let stdout = '';
    let stderr = '';
    
    proc.stdout.on('data', (data: Buffer) => {
      stdout += data.toString();
    });
    
    proc.stderr.on('data', (data: Buffer) => {
      stderr += data.toString();
      console.log(`[REDEEM-PY] ${data.toString().trim()}`);
    });
    
    proc.on('close', (code: number | null) => {
      try {
        // Find JSON in stdout
        const jsonMatch = stdout.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const result = JSON.parse(jsonMatch[0]) as RedeemResult;
          resolvePromise(result);
        } else {
          resolvePromise({
            success: false,
            checked: 0,
            redeemed: 0,
            error: `No JSON output. Exit code: ${code}. Output: ${stdout.slice(0, 200)}`,
          });
        }
      } catch (e) {
        resolvePromise({
          success: false,
          checked: 0,
          redeemed: 0,
          error: `Parse error: ${e}. Output: ${stdout.slice(0, 200)}`,
        });
      }
    });
    
    proc.on('error', (err: Error) => {
      resolvePromise({
        success: false,
        checked: 0,
        redeemed: 0,
        error: `Spawn error: ${err.message}`,
      });
    });
    
    // Timeout after 60 seconds
    setTimeout(() => {
      proc.kill();
      resolvePromise({
        success: false,
        checked: 0,
        redeemed: 0,
        error: 'Timeout after 60 seconds',
      });
    }, 60000);
  });
}

// GET: Check for claimable positions (read-only)
export async function GET(request: NextRequest) {
  try {
    // For now, proxy to the C++ bot's /api/claimable endpoint
    const botUrl = process.env.BOT_URL || 'http://localhost:3001';
    
    const response = await fetch(`${botUrl}/api/claimable`, {
      headers: { 'Content-Type': 'application/json' },
    });
    
    if (response.ok) {
      const data = await response.json();
      return NextResponse.json(data);
    }
    
    return NextResponse.json({
      success: false,
      error: 'Failed to fetch claimable positions',
    }, { status: 502 });
  } catch (error) {
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    }, { status: 500 });
  }
}

// POST: Trigger redemption
export async function POST(request: NextRequest) {
  // Require authentication for redemptions
  if (!checkAuth(request)) {
    return NextResponse.json(
      { success: false, checked: 0, redeemed: 0, error: 'Unauthorized' },
      { status: 401 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const conditionId = body.conditionId as string | undefined;
    
    console.log('[REDEEM-API] Redemption requested', conditionId ? `for ${conditionId}` : 'for all');
    
    const result = await runRedeemScript(conditionId);
    
    if (result.success && result.redeemed > 0) {
      console.log(`[REDEEM-API] ✅ Redeemed ${result.redeemed} positions`);
    } else if (result.success) {
      console.log(`[REDEEM-API] ℹ️ Checked ${result.checked} positions - none ready`);
    } else {
      console.log(`[REDEEM-API] ❌ Error: ${result.error}`);
    }
    
    return NextResponse.json(result);
  } catch (error) {
    console.error('[REDEEM-API] Error:', error);
    return NextResponse.json({
      success: false,
      checked: 0,
      redeemed: 0,
      error: error instanceof Error ? error.message : 'Unknown error',
    }, { status: 500 });
  }
}






