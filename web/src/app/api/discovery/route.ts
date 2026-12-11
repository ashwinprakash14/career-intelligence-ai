import { NextRequest, NextResponse } from "next/server";
import { readDiscoveryDashboardData } from "@/lib/discovery-data";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const digestParam = req.nextUrl.searchParams.get("digest") ?? undefined;
  const data = readDiscoveryDashboardData(digestParam);
  return NextResponse.json(data);
}
