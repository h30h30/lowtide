import { SOLANA_TRACKED_MINTS } from "./config";
import type { WalletScanResponse, WalletTokenBalance } from "./types";

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const CG_BASE = "https://pro-api.coingecko.com/api/v3";

// Fallback metadata only used if CoinGecko API key is absent; live mode resolves symbols & prices dynamically via tokens/multi
const FALLBACK_SOLANA_TOKENS: Record<string, { symbol: string; fallbackUsd?: number; solMultiple?: number }> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: "USDC", fallbackUsd: 1 },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: "USDT", fallbackUsd: 1 },
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": { symbol: "PYUSD", fallbackUsd: 1 },
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: { symbol: "USDS", fallbackUsd: 1 },
  A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6: { symbol: "USDY", fallbackUsd: 1.08 },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: { symbol: "mSOL", solMultiple: 1.25 },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { symbol: "JitoSOL", solMultiple: 1.18 },
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: { symbol: "bSOL", solMultiple: 1.18 },
};

export function isValidSolanaAddress(address: string): boolean {
  return BASE58_RE.test(address.trim());
}

const FALLBACK_RPCS = [
  "https://api.mainnet-beta.solana.com",
];

async function rpcCallSingle<T>(rpcEndpoint: string, method: string, params: unknown[], timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(rpcEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status}`);
    const json = (await res.json()) as { result?: T; error?: { message?: string } };
    if (json.error) throw new Error(json.error.message || "Solana RPC error");
    return json.result as T;
  } finally {
    clearTimeout(timer);
  }
}

async function rpcCall<T>(rpcEndpoint: string, method: string, params: unknown[], timeoutMs = 6500): Promise<T> {
  const endpoints = Array.from(new Set([rpcEndpoint, ...FALLBACK_RPCS]));
  let lastErr: unknown = null;
  for (const ep of endpoints) {
    try {
      return await rpcCallSingle<T>(ep, method, params, timeoutMs);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("All Solana RPC endpoints failed");
}

interface ParsedTokenAccount {
  account?: {
    data?: {
      parsed?: {
        info?: {
          mint?: string;
          tokenAmount?: { uiAmount?: number | null; uiAmountString?: string };
        };
      };
    };
  };
}

async function fetchCoinGeckoTokenMeta(
  mints: string[]
): Promise<Record<string, { symbol?: string; priceUsd?: number }>> {
  const apiKey = process.env.COINGECKO_API_KEY?.trim();
  if (!apiKey || mints.length === 0) return {};
  try {
    const unique = Array.from(new Set(mints)).slice(0, 30);
    const res = await fetch(
      `${CG_BASE}/onchain/networks/solana/tokens/multi/${unique.join(",")}`,
      {
        headers: { accept: "application/json", "x-cg-pro-api-key": apiKey },
        cache: "no-store",
      }
    );
    if (!res.ok) return {};
    const json = (await res.json()) as {
      data?: Array<{ attributes?: { address?: string; symbol?: string; price_usd?: string | null } }>;
    };
    const out: Record<string, { symbol?: string; priceUsd?: number }> = {};
    for (const item of json?.data ?? []) {
      const a = item.attributes;
      if (!a?.address) continue;
      const price = Number(a.price_usd);
      out[a.address] = {
        symbol: a.symbol?.trim() || undefined,
        priceUsd: Number.isFinite(price) && price > 0 ? price : undefined,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function collectHoldings(accounts: ParsedTokenAccount[], target: Map<string, number>) {
  for (const acc of accounts) {
    const info = acc?.account?.data?.parsed?.info;
    const mint = info?.mint;
    const uiAmt = Number(info?.tokenAmount?.uiAmount ?? info?.tokenAmount?.uiAmountString ?? 0);
    if (!mint || !Number.isFinite(uiAmt) || uiAmt <= 0) continue;
    target.set(mint, (target.get(mint) ?? 0) + uiAmt);
  }
}

export async function scanSolanaWalletIdleBalances(
  rawAddress: string,
  solPriceUsd: number
): Promise<WalletScanResponse> {
  const address = rawAddress.trim();
  if (!isValidSolanaAddress(address)) {
    throw new Error("Invalid Solana public key format.");
  }

  const rpcEndpoint = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";

  // 1. Native SOL balance (single non-batched RPC call)
  const balResult = await rpcCall<{ value?: number }>(rpcEndpoint, "getBalance", [
    address,
    { commitment: "confirmed" },
  ]);
  const lamports = Number(balResult?.value ?? 0);
  const solAmount = Number.isFinite(lamports) ? lamports / 1e9 : 0;

  // 2. Dynamically scan ALL SPL + Token-2022 accounts (catches USDC, mSOL, JupSOL, INF, PYUSD, RWAs, etc.)
  const holdingsByMint = new Map<string, number>();
  let fullScanSucceeded = false;

  try {
    const splRes = await rpcCall<{ value?: ParsedTokenAccount[] }>(
      rpcEndpoint,
      "getTokenAccountsByOwner",
      [address, { programId: SPL_TOKEN_PROGRAM_ID }, { encoding: "jsonParsed", commitment: "confirmed" }],
      6500
    );
    collectHoldings(splRes?.value ?? [], holdingsByMint);
    fullScanSucceeded = true;

    const t22Res = await rpcCall<{ value?: ParsedTokenAccount[] }>(
      rpcEndpoint,
      "getTokenAccountsByOwner",
      [address, { programId: TOKEN_2022_PROGRAM_ID }, { encoding: "jsonParsed", commitment: "confirmed" }],
      7000
    ).catch(() => null);
    if (t22Res?.value) collectHoldings(t22Res.value, holdingsByMint);
  } catch {
    // Fallback for mega-treasury wallets with thousands of token accounts
    const fallbackMints = [
      ...SOLANA_TRACKED_MINTS.map((t) => t.mint),
      "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
      "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
    ];
    for (const mint of fallbackMints) {
      try {
        const res = await rpcCall<{ value?: ParsedTokenAccount[] }>(
          rpcEndpoint,
          "getTokenAccountsByOwner",
          [address, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }],
          4500
        );
        collectHoldings(res?.value ?? [], holdingsByMint);
      } catch {
        // skip individual timeout
      }
    }
  }

  // 3. Dynamically resolve symbols & USD prices via CoinGecko tokens/multi
  const discoveredMints = Array.from(holdingsByMint.keys());
  discoveredMints.sort((a, b) => Number(Boolean(FALLBACK_SOLANA_TOKENS[b])) - Number(Boolean(FALLBACK_SOLANA_TOKENS[a])));
  const liveMeta = await fetchCoinGeckoTokenMeta(discoveredMints);

  const balances: WalletTokenBalance[] = [];

  if (solAmount > 0.0001) {
    balances.push({
      symbol: "SOL",
      mint: "So11111111111111111111111111111111111111112",
      amount: solAmount,
      priceUsd: solPriceUsd,
      valueUsd: solAmount * solPriceUsd,
    });
  }

  for (const [mint, amount] of holdingsByMint.entries()) {
    const known = FALLBACK_SOLANA_TOKENS[mint];
    const meta = liveMeta[mint];
    const priceUsd =
      meta?.priceUsd ??
      (known?.fallbackUsd !== undefined
        ? known.fallbackUsd
        : known?.solMultiple !== undefined
          ? solPriceUsd * known.solMultiple
          : 0);

    const valueUsd = amount * priceUsd;
    // Include any CoinGecko-priced token >= $0.10 (filters unpriced spam NFTs/dust)
    if (valueUsd >= 0.01 && (meta?.priceUsd || known || fullScanSucceeded)) {
      balances.push({
        symbol: meta?.symbol ?? known?.symbol ?? `${mint.slice(0, 4)}..${mint.slice(-3)}`,
        mint,
        amount,
        priceUsd,
        valueUsd,
      });
    }
  }

  balances.sort((a, b) => b.valueUsd - a.valueUsd);
  const totalIdleUsd = balances.reduce((sum, b) => sum + b.valueUsd, 0);

  return {
    address,
    rpcEndpoint: new URL(rpcEndpoint).hostname,
    scannedAt: new Date().toISOString(),
    totalIdleUsd,
    balances,
  };
}