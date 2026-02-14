import { NextRequest, NextResponse } from 'next/server';
import { findAgent } from '@/lib/agents-data';
import { installSkill, listInstalledSkills, removeSkill } from '@/lib/skills-service';

export const dynamic = 'force-dynamic';

/**
 * GET /api/agents/:id/skills – List installed skills for an agent.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  const found = findAgent(params.id);
  if (!found) {
    return NextResponse.json({ success: false, error: 'Agent not found' }, { status: 404 });
  }

  const result = await listInstalledSkills(params.id);
  return NextResponse.json({
    success: true,
    agentId: params.id,
    ...result,
  });
}

/**
 * POST /api/agents/:id/skills – Install a skill.
 * Body: { "skill": "vercel-labs/skills" }
 */
export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const found = findAgent(params.id);
  if (!found) {
    return NextResponse.json({ success: false, error: 'Agent not found' }, { status: 404 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const skillName = body.skill;
  if (!skillName || typeof skillName !== 'string') {
    return NextResponse.json({ success: false, error: 'Missing "skill" in body (e.g. "vercel-labs/skills")' }, { status: 400 });
  }

  const result = await installSkill(params.id, skillName);
  return NextResponse.json({ agentId: params.id, ...result });
}

/**
 * DELETE /api/agents/:id/skills – Remove a skill.
 * Body: { "skill": "vercel-labs/skills" }
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const found = findAgent(params.id);
  if (!found) {
    return NextResponse.json({ success: false, error: 'Agent not found' }, { status: 404 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const skillName = body.skill;
  if (!skillName || typeof skillName !== 'string') {
    return NextResponse.json({ success: false, error: 'Missing "skill" in body' }, { status: 400 });
  }

  const result = await removeSkill(params.id, skillName);
  return NextResponse.json({ agentId: params.id, ...result });
}
