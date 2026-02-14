/**
 * Skills.sh integration service.
 *
 * Wraps the `npx skills` CLI to install, list, remove, and search
 * skills on a per-agent basis. Each agent gets its own skills
 * directory at data/skills/<agentId>/.
 */

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { readAgents, writeAgents, type Agent } from './agents-data';

/* ── Paths ──────────────────────────────────────────────────────── */

const SKILLS_ROOT = path.join(process.cwd(), 'data', 'skills');

function agentSkillsDir(agentId: string): string {
  return path.join(SKILLS_ROOT, agentId);
}

/* ── CLI runner ─────────────────────────────────────────────────── */

function runSkillsCli(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // Ensure directory exists
    fs.mkdirSync(cwd, { recursive: true });

    execFile('npx', ['skills', ...args], {
      cwd,
      timeout: 30_000,
      env: { ...process.env, HOME: process.env.HOME || '/tmp' },
    }, (error, stdout, stderr) => {
      if (error) {
        // Still return output even on non-zero exit (some commands print useful info)
        resolve({ stdout: stdout || '', stderr: stderr || error.message });
      } else {
        resolve({ stdout: stdout || '', stderr: stderr || '' });
      }
    });
  });
}

/* ── Install skill ──────────────────────────────────────────────── */

export async function installSkill(agentId: string, skillName: string): Promise<{
  success: boolean;
  skill: string;
  output?: string;
  error?: string;
}> {
  const dir = agentSkillsDir(agentId);
  const { stdout, stderr } = await runSkillsCli(['add', skillName], dir);

  // Update agent record
  const agents = readAgents();
  const agent = agents.find(a => a.id === agentId);
  if (agent) {
    if (!agent.skills) agent.skills = [];
    if (!agent.skills.includes(skillName)) {
      agent.skills.push(skillName);
    }
    writeAgents(agents);
  }

  const hasError = stderr.toLowerCase().includes('error') && !stdout.includes('installed');

  return {
    success: !hasError,
    skill: skillName,
    output: stdout.trim() || undefined,
    error: hasError ? stderr.trim() : undefined,
  };
}

/* ── List installed skills ──────────────────────────────────────── */

export async function listInstalledSkills(agentId: string): Promise<{
  skills: string[];
  details?: string;
}> {
  const dir = agentSkillsDir(agentId);

  // Try CLI list first
  const { stdout } = await runSkillsCli(['list'], dir);

  // Also return from agent data as authoritative list
  const agents = readAgents();
  const agent = agents.find(a => a.id === agentId);

  // Scan .skills directory for installed skills if it exists
  const skillsDir = path.join(dir, '.skills');
  let fsSkills: string[] = [];
  try {
    if (fs.existsSync(skillsDir)) {
      const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
      fsSkills = entries
        .filter(e => e.isFile() && e.name.endsWith('.md'))
        .map(e => e.name.replace(/\.md$/, ''));
    }
  } catch {
    // ignore
  }

  const skills = agent?.skills || fsSkills;

  return {
    skills,
    details: stdout.trim() || undefined,
  };
}

/* ── Remove skill ───────────────────────────────────────────────── */

export async function removeSkill(agentId: string, skillName: string): Promise<{
  success: boolean;
  skill: string;
  output?: string;
}> {
  const dir = agentSkillsDir(agentId);
  const { stdout } = await runSkillsCli(['remove', skillName], dir);

  // Update agent record
  const agents = readAgents();
  const agent = agents.find(a => a.id === agentId);
  if (agent && agent.skills) {
    agent.skills = agent.skills.filter(s => s !== skillName);
    writeAgents(agents);
  }

  return {
    success: true,
    skill: skillName,
    output: stdout.trim() || undefined,
  };
}

/* ── Search skills registry ─────────────────────────────────────── */

export async function searchSkills(query: string): Promise<{
  query: string;
  results: string;
}> {
  // Run find in a temp directory (not agent-specific)
  const tmpDir = path.join(SKILLS_ROOT, '_search');
  const { stdout } = await runSkillsCli(['find', query], tmpDir);

  return {
    query,
    results: stdout.trim(),
  };
}
