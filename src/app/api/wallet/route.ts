import { NextRequest, NextResponse } from "next/server";
import { fetchSolPriceUsd } from "../../../lib/coingecko";
import { isValidSolanaAddress, scanSolanaWalletIdleBalances } from "../../../lib/solana";

export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get("address")?.trim() ?? "";
  if (!isValidSolanaAddress(address)) {
    return NextResponse.json({ error: "Please provide a valid Solana public key." }, { status: 400 });
  }

  try {
    const apiKey = process.env.COINGECKO_API_KEY?.trim() || null;
    const solPrice = await fetchSolPriceUsd(apiKey);
    const result = await scanSolanaWalletIdleBalances(address, solPrice);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to scan Solana wallet via RPC." },
      { status: 502 }
    );
  }
}
