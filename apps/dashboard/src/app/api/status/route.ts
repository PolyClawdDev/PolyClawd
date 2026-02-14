import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const botPort = process.env.BOT_PORT || "3001";
    const response = await fetch(`http://localhost:${botPort}/api/status`, {
      headers: { "Accept": "application/json" },
      cache: "no-store",
    });
    if (!response.ok) {
      return NextResponse.json({ error: "Bot not responding" }, { status: 502 });
    }
    const data = await response.json();
    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json({ error: "Bot offline" }, { status: 502 });
  }
}
