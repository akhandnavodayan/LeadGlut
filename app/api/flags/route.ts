import { NextResponse } from "next/server";
import { getFeatureFlags } from "../../../lib/feature-flags";

export const runtime = "nodejs";

export async function GET() {
  const flags = await getFeatureFlags();
  return NextResponse.json(
    { flags },
    { headers: { "Cache-Control": "no-store" } },
  );
}
