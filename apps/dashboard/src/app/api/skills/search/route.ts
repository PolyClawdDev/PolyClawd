import { NextRequest, NextResponse } from 'next/server';
import { searchSkills } from '@/lib/skills-service';

export const dynamic = 'force-dynamic';

/**
 * GET /api/skills/search?q=trading – Search the skills.sh registry.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get('q');
  if (!q) {
    return NextResponse.json({ success: false, error: 'Missing "q" query parameter' }, { status: 400 });
  }

  const result = await searchSkills(q);
  return NextResponse.json({ success: true, ...result });
}
