import { NextRequest, NextResponse } from 'next/server';

export const dynamic = "force-dynamic";

const BOT_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

// Verify dashboard authentication
function checkAuth(request: NextRequest): boolean {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return false;
  
  const expected = process.env.BOT_AUTH_CREDENTIALS || 'admin:admin';
  const expectedBasic = `Basic ${Buffer.from(expected).toString('base64')}`;
  
  return authHeader === expectedBasic;
}

export async function POST(request: NextRequest) {
  // Require authentication for mode changes
  if (!checkAuth(request)) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized' },
      { status: 401 }
    );
  }

  try {
    const { mode } = await request.json();
    
    if (!mode || (mode !== 'PAPER' && mode !== 'LIVE')) {
      return NextResponse.json(
        { success: false, error: 'Invalid mode. Must be PAPER or LIVE' },
        { status: 400 }
      );
    }

    // Send command to C++ bot with auth
    const command = mode === 'LIVE' ? 'mode live' : 'mode paper';
    const authCredentials = process.env.BOT_AUTH_CREDENTIALS || 'admin:admin';
    const auth = `Basic ${Buffer.from(authCredentials).toString('base64')}`;
    
    const response = await fetch(`${BOT_API_URL}/api/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': auth,
      },
      body: JSON.stringify({ command }),
    });

    if (!response.ok) {
      throw new Error('Failed to communicate with bot');
    }

    const data = await response.json();
    
    return NextResponse.json({
      success: data.success || true,
      data: {
        mode,
        message: data.data || `Switched to ${mode} mode`
      }
    });
  } catch (error) {
    console.error('Trading mode switch error:', error);
    return NextResponse.json(
      { 
        success: false, 
        error: 'Failed to switch trading mode' 
      },
      { status: 500 }
    );
  }
}

