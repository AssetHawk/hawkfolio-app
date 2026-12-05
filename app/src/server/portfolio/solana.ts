/**
 * Read-only Solana account reader.
 *
 * Watch-only by construction: this module can fetch balances and nothing else.
 * It never handles keys, never signs, and never submits a transaction.
 *
 * Solana gets its own file because it's the one supported chain whose RPC can
 * enumerate every SPL token account for an address **without an API key**. The
 * other chains live in `chains.ts` and read a known asset list instead.
 */

import { BASE58_ALPHABET, decodeBase58, type WalletAsset, type WalletBalances } from './chains';

export type { WalletAsset, WalletBalances };

/** Mint -> display + price feed. Every entry verified against Jupiter's token
 *  registry (symbol + decimals) and CoinGecko (`/simple/price` returned a live
 *  price for the coin id), so nothing here is guessed. */
const SPL_TOKENS: Record<string, { symbol: string; name: string; coinId: string }> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: {
    symbol: 'USDC',
    name: 'USD Coin',
    coinId: 'usd-coin',
  },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: {
    symbol: 'USDT',
    name: 'Tether',
    coinId: 'tether',
  },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: {
    symbol: 'JUP',
    name: 'Jupiter',
    coinId: 'jupiter-exchange-solana',
  },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: {
    symbol: 'BONK',
    name: 'Bonk',
    coinId: 'bonk',
  },
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: {
    symbol: 'JTO',
    name: 'Jito',
    coinId: 'jito-governance-token',
  },
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: {
    symbol: 'WIF',
    name: 'dogwifhat',
    coinId: 'dogwifcoin',
  },
  '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R': {
    symbol: 'RAY',
    name: 'Raydium',
    coinId: 'raydium',
  },
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: {
    symbol: 'PYTH',
    name: 'Pyth Network',
    coinId: 'pyth-network',
  },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: {
    symbol: 'JITOSOL',
    name: 'Jito Staked SOL',
    coinId: 'jito-staked-sol',
  },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: {
    symbol: 'MSOL',
    name: 'Marinade Staked SOL',
    coinId: 'msol',
  },
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs': {
    symbol: 'ETH',
    name: 'Ether (Portal)',
    coinId: 'ethereum',
  },
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh': {
    symbol: 'WBTC',
    name: 'Wrapped BTC (Portal)',
    coinId: 'wrapped-bitcoin',
  },
};

const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
/** Token-2022 accounts live under a different program and are missed otherwise. */
const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

const LAMPORTS_PER_SOL = 1_000_000_000;
const RPC_TIMEOUT_MS = 12_000;

/**
 * Public mainnet endpoints, tried in order. Both were verified reachable and
 * keyless; the fallback matters because public RPCs rate-limit aggressively.
 */
const RPC_ENDPOINTS = [
  'https://api.mainnet-beta.solana.com',
  'https://solana-rpc.publicnode.com',
];

/**
 * A Solana address is a 32-byte ed25519 public key in base58, with no checksum.
 * Checking the decoded length catches truncated pastes, but not every typo —
 * a mistyped address can still decode to 32 valid bytes.
 */
export function isValidSolanaAddress(address: string): boolean {
  const decoded = decodeBase58(address, BASE58_ALPHABET);
  return decoded !== null && decoded.length === 32;
}

async function rpc(method: string, params: unknown[]): Promise<any> {
  let lastError: Error | null = null;

  for (const endpoint of RPC_ENDPOINTS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });

      if (!res.ok) {
        throw new Error(
          res.status === 429
            ? 'Solana RPC rate limit reached'
            : `Solana RPC responded ${res.status}`
        );
      }

      const body = await res.json();
      if (body?.error) {
        throw new Error(String(body.error.message ?? 'Solana RPC error'));
      }
      return body?.result;
    } catch (error) {
      lastError = error as Error;
      console.warn(`[solana] ${method} failed via ${endpoint}: ${lastError.message}`);
    }
  }

  throw lastError ?? new Error('Solana RPC unreachable');
}

async function fetchTokenAccounts(address: string, programId: string) {
  const result = await rpc('getTokenAccountsByOwner', [
    address,
    { programId },
    { encoding: 'jsonParsed' },
  ]);
  return Array.isArray(result?.value) ? result.value : [];
}

/**
 * Reads SOL + SPL token balances for one address.
 *
 * Note this reflects *liquid* account balances. Stake accounts and DeFi LP
 * positions are separate on-chain accounts and are not included — the UI says
 * so rather than quietly under-reporting.
 */
export async function fetchSolanaBalances(address: string): Promise<WalletBalances> {
  const [lamports, standard, token2022] = await Promise.all([
    rpc('getBalance', [address]),
    fetchTokenAccounts(address, TOKEN_PROGRAM_ID),
    fetchTokenAccounts(address, TOKEN_2022_PROGRAM_ID),
  ]);

  const assets: WalletAsset[] = [];

  const sol = Number(lamports?.value ?? 0) / LAMPORTS_PER_SOL;
  if (sol > 0) {
    assets.push({
      chainAsset: 'native',
      symbol: 'SOL',
      name: 'Solana',
      coinId: 'solana',
      quantity: sol,
    });
  }

  // One address can hold several accounts for the same mint; sum them so the
  // portfolio shows a position, not an accounting artifact.
  const byMint = new Map<string, number>();
  let unknownTokens = 0;

  for (const entry of [...standard, ...token2022]) {
    const info = entry?.account?.data?.parsed?.info;
    const mint = typeof info?.mint === 'string' ? info.mint : null;
    const amount = Number(info?.tokenAmount?.uiAmount ?? 0);
    if (!mint || !Number.isFinite(amount) || amount <= 0) continue;

    if (!SPL_TOKENS[mint]) {
      unknownTokens += 1;
      continue;
    }
    byMint.set(mint, (byMint.get(mint) ?? 0) + amount);
  }

  for (const [mint, quantity] of byMint) {
    const token = SPL_TOKENS[mint];
    assets.push({
      chainAsset: mint,
      symbol: token.symbol,
      name: token.name,
      coinId: token.coinId,
      quantity,
    });
  }

  return { assets, unknownTokens };
}
