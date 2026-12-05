/**
 * Outbound HTTP for URLs we did not choose.
 *
 * Most of this app's requests go to hardcoded hosts (CoinGecko, Yahoo, a fixed
 * list of RPC endpoints) and need nothing from this file. NFT metadata is the
 * exception: the URL comes out of an NFT's on-chain `URI` field, which is
 * whatever the token's minter typed. A user can put anything there by minting
 * their own NFT and adding that wallet, so the request is attacker-controlled
 * and self-service.
 *
 * Without a guard, that is server-side request forgery: `http://169.254.169.254/…`
 * reaches the cloud metadata service, `http://127.0.0.1:27017` reaches the
 * database, and `http://10.x.x.x` reaches anything else inside the network.
 * Worse than blind, because the fetched name is stored and displayed and the
 * failure mode differs per port.
 *
 * The defence is to resolve the hostname first and refuse to connect to any
 * address that isn't publicly routable.
 */

import { lookup } from 'node:dns/promises';
import net from 'node:net';

/**
 * Is this literal IP address one that should never be reachable from a
 * user-supplied URL?
 *
 * Covers loopback, RFC1918 private space, link-local (which is where cloud
 * metadata services live, and the single most valuable SSRF target), carrier
 * NAT, and the IPv6 equivalents. `::ffff:10.0.0.1` — an IPv4 address written in
 * IPv6 form — is unwrapped first, because it would otherwise slip past both
 * halves of the check.
 */
export function isPrivateAddress(ip: string): boolean {
  let address = ip.toLowerCase();

  // IPv4-mapped IPv6: `::ffff:127.0.0.1`.
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) address = mapped[1];

  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return (
      a === 0 || // "this network"
      a === 10 || // RFC1918
      a === 127 || // loopback
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local — cloud metadata lives here
      (a === 172 && b >= 16 && b <= 31) || // RFC1918
      (a === 192 && b === 168) || // RFC1918
      (a === 192 && b === 0) || // IETF protocol assignments
      a >= 224 // multicast and reserved
    );
  }

  if (net.isIPv6(address)) {
    return (
      address === '::' ||
      address === '::1' || // loopback
      address.startsWith('fc') || // unique local
      address.startsWith('fd') || // unique local
      address.startsWith('fe80') || // link-local
      address.startsWith('ff') // multicast
    );
  }

  // Not a parseable IP. Fail closed.
  return true;
}

export class BlockedAddressError extends Error {
  constructor(hostname: string) {
    super(`Refusing to fetch a non-public address (${hostname})`);
    this.name = 'BlockedAddressError';
  }
}

/**
 * `fetch`, restricted to publicly routable hosts.
 *
 * Redirects are followed manually so that **each hop is re-checked**. With
 * `redirect: 'follow'`, a public host answering `302 http://169.254.169.254/`
 * would bypass the whole check — the guard has to run again on the new URL, not
 * just the first one.
 *
 * A DNS-rebinding race remains theoretically possible (the name could resolve
 * differently between this check and the socket connect). Closing that properly
 * means connecting to the validated IP directly with a custom agent while
 * preserving SNI and the Host header. Not done here: it is materially more
 * complexity, and the payload this protects — public NFT artwork metadata — does
 * not justify it while the address families above are blocked.
 */
export async function fetchPublicUrl(
  url: string,
  init: RequestInit = {},
  maxRedirects = 3
): Promise<Response> {
  const target = new URL(url);

  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    throw new Error(`Unsupported URL scheme: ${target.protocol}`);
  }

  // `all: true` matters — a host with one public and one private A record must
  // be rejected, not accepted on whichever record happens to sort first.
  const resolved = await lookup(target.hostname, { all: true });
  if (resolved.length === 0) throw new BlockedAddressError(target.hostname);
  for (const { address } of resolved) {
    if (isPrivateAddress(address)) throw new BlockedAddressError(target.hostname);
  }

  const response = await fetch(target, { ...init, redirect: 'manual' });

  const location = response.headers.get('location');
  if (response.status >= 300 && response.status < 400 && location) {
    if (maxRedirects <= 0) throw new Error('Too many redirects');
    // Resolved against the current URL so a relative `Location` works.
    const next = new URL(location, target).toString();
    return fetchPublicUrl(next, init, maxRedirects - 1);
  }

  return response;
}
