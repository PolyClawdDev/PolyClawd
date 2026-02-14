import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  // Stub route - Solana trading not enabled
  return NextResponse.json({ trades: [], totalPnl: 0 });
}
