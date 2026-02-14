import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

// ═══════════════════════════════════════════════════════════════════════════
// 🔐 SITE-WIDE PASSWORD PROTECTION
// ═══════════════════════════════════════════════════════════════════════════
const ADMIN_USER = process.env.DASH_USER || 'admin';
const ADMIN_PASS = process.env.DASH_PASS || 'admin';

function checkBasicAuth(request: NextRequest): boolean {
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Basic ')) {
    return false;
  }
  
  const base64Credentials = authHeader.split(' ')[1];
  const credentials = Buffer.from(base64Credentials, 'base64').toString('utf-8');
  const [username, password] = credentials.split(':');
  
  return username === ADMIN_USER && password === ADMIN_PASS;
}

function requireAuth(): NextResponse {
  return new NextResponse('Authentication required', {
    status: 401,
    headers: {
      'WWW-Authenticate': 'Basic realm="Two Leg Bandit Dashboard"',
      'Content-Type': 'text/plain',
    },
  });
}

// Public API endpoints that allow CORS (no auth required)
const PUBLIC_API_PATHS = [
  '/api/token-price',
  '/api/burns',
  '/api/trades',
  '/api/status',
];

// Simple in-memory rate limiting
// 60 requests per minute per IP for public APIs
const RATE_LIMIT = 60;
const RATE_WINDOW = 60 * 1000; // 1 minute in ms
const rateLimitMap = new Map<string, { count: number; resetTime: number }>();

// Clean up old entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, value] of rateLimitMap.entries()) {
    if (now > value.resetTime) {
      rateLimitMap.delete(key);
    }
  }
}, 5 * 60 * 1000);

function checkRateLimit(ip: string): { allowed: boolean; remaining: number; resetIn: number } {
  const now = Date.now();
  const record = rateLimitMap.get(ip);
  
  if (!record || now > record.resetTime) {
    // New window
    rateLimitMap.set(ip, { count: 1, resetTime: now + RATE_WINDOW });
    return { allowed: true, remaining: RATE_LIMIT - 1, resetIn: RATE_WINDOW };
  }
  
  if (record.count >= RATE_LIMIT) {
    // Rate limited
    return { allowed: false, remaining: 0, resetIn: record.resetTime - now };
  }
  
  // Increment count
  record.count++;
  return { allowed: true, remaining: RATE_LIMIT - record.count, resetIn: record.resetTime - now };
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  
  // Check if this is a public API endpoint
  const isPublicApi = PUBLIC_API_PATHS.some(path => pathname.startsWith(path));
  
  // ═══════════════════════════════════════════════════════════════════════════
  // 🔐 PASSWORD PROTECTION DISABLED FOR NOW
  // ═══════════════════════════════════════════════════════════════════════════
  // if (!isPublicApi && !checkBasicAuth(request)) {
  //   return requireAuth();
  // }
  
  // Handle CORS preflight requests for public APIs
  if (isPublicApi && request.method === 'OPTIONS') {
    return new NextResponse(null, {
      status: 200,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  
  // Rate limit public API endpoints
  if (isPublicApi) {
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 
               request.headers.get('x-real-ip') || 
               'unknown';
    
    const { allowed, remaining, resetIn } = checkRateLimit(ip);
    
    if (!allowed) {
      return new NextResponse(
        JSON.stringify({ 
          error: 'Rate limit exceeded', 
          message: 'Too many requests. Please slow down.',
          retryAfter: Math.ceil(resetIn / 1000)
        }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Retry-After': String(Math.ceil(resetIn / 1000)),
            'X-RateLimit-Limit': String(RATE_LIMIT),
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': String(Math.ceil(resetIn / 1000)),
          },
        }
      );
    }
  }
  
  // Real-time trading dashboard - NEVER cache
  const response = NextResponse.next();
  
  // Add CORS headers for public API endpoints
  if (isPublicApi) {
    response.headers.set('Access-Control-Allow-Origin', '*');
    response.headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
    response.headers.set('Access-Control-Allow-Headers', 'Content-Type');
  }
  
  // OVERRIDE Next.js default cache headers - DELETE and SET new ones
  response.headers.delete('Cache-Control');
  response.headers.set('Cache-Control', 'private, no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  response.headers.set('Pragma', 'no-cache');
  response.headers.set('Expires', '0');
  response.headers.set('CDN-Cache-Control', 'no-store');
  response.headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
  
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
