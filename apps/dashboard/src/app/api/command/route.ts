import { NextRequest, NextResponse } from 'next/server';

export const dynamic = "force-dynamic";

// This proxies command requests from the frontend to the C++ bot
// The C++ bot blocks external requests, but allows localhost requests
const BOT_URL = process.env.BOT_URL || 'http://localhost:3001';

// Verify dashboard authentication
function checkAuth(request: NextRequest): boolean {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return false;
  
  const expected = process.env.BOT_AUTH_CREDENTIALS || 'admin:admin';
  const expectedBasic = `Basic ${Buffer.from(expected).toString('base64')}`;
  
  return authHeader === expectedBasic;
}

export async function POST(request: NextRequest) {
  // Require authentication for commands
  if (!checkAuth(request)) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized' },
      { status: 401 }
    );
  }

  try {
    const body = await request.json();
    
    // Forward auth to bot
    const authCredentials = process.env.BOT_AUTH_CREDENTIALS || 'admin:admin';
    const auth = `Basic ${Buffer.from(authCredentials).toString('base64')}`;
    
    const response = await fetch(`${BOT_URL}/api/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': auth,
      },
      body: JSON.stringify(body),
    });

    const data = await response.json();
    return NextResponse.json(data);
  } catch (error) {
    console.error('[API] Command proxy error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to send command to bot' },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({ success: true, message: 'Command endpoint ready' });
}

