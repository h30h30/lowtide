import { NextRequest, NextResponse } from "next/server";
import { getPoolsData } from "../../../lib/coingecko";

export async function GET(req: NextRequest) {
  const refresh = req.nextUrl.searchParams.get("refresh") === "1";
  const data = await getPoolsData(refresh);

  const cacheHeader = refresh
    ? "no-store"
    : data.dataSource === "live"
      ? "public, s-maxage=900, stale-while-revalidate=300"
      : "public, s-maxage=60";

  return NextResponse.json(data, {
    headers: { "Cache-Control": cacheHeader },
  });
}