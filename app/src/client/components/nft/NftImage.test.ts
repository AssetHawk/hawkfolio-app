/**
 * The retry chain is the part of `NftImage` worth pinning down.
 *
 * A wrong retry target is invisible: it fails, the tile falls back, and the art
 * looks unpinned when it is actually fine. That is exactly the bug this
 * replaced — the single alternate pointed at `dweb.link`, which shares a rate
 * limiter with `ipfs.io`, so every retry in the gallery spent a request to be
 * told 429 by the operator that had just said 429.
 *
 * Both stored URL shapes appear in real data — path gateways
 * (`ipfs.io/ipfs/<cid>`) for most collections, subdomain gateways
 * (`<cid>.ipfs.w3s.link`) for two — so both have to survive the rewrite.
 */

import { describe, expect, it } from 'vitest';
import { __test } from './NftImage';
import { IPFS_GATEWAYS } from '@/shared/ipfsGateways';

const { attemptUrls } = __test;

function hostsOf(urls: string[]): string[] {
  return urls.map((url) => new URL(url).host);
}

describe('attemptUrls', () => {
  it('offers every gateway for a path-gateway URL', () => {
    const urls = attemptUrls('https://ipfs.io/ipfs/bafyabc');
    expect(urls.length).toBeGreaterThanOrEqual(IPFS_GATEWAYS.length);
    for (const gateway of IPFS_GATEWAYS) {
      expect(urls).toContain(`${gateway}bafyabc`);
    }
  });

  it('never repeats a host', () => {
    // A second request to a host that just failed returns the same answer, and
    // spends a slot in a chain that is deliberately short.
    const hosts = hostsOf(attemptUrls('https://ipfs.io/ipfs/bafyabc'));
    expect(new Set(hosts).size).toBe(hosts.length);
  });

  it('does not retry inside one operator first', () => {
    // The regression guard. ipfs.io, dweb.link, w3s.link and nftstorage.link
    // are one rate limiter; the first fallback has to leave it.
    const protocolLabs = ['ipfs.io', 'dweb.link', 'w3s.link', 'nftstorage.link', 'gateway.ipfs.io'];
    const [first] = hostsOf(attemptUrls('https://ipfs.io/ipfs/bafyabc'));
    expect(protocolLabs).not.toContain(first);
  });

  it('keeps the path under the CID', () => {
    const urls = attemptUrls('https://ipfs.filebase.io/ipfs/bafyabc/images/7.png');
    expect(urls[0]).toBe(`${IPFS_GATEWAYS[0]}bafyabc/images/7.png`);
  });

  it('flattens a subdomain gateway into path gateways', () => {
    const urls = attemptUrls('https://bafyabc.ipfs.w3s.link/art.png');
    expect(urls[0]).toBe(`${IPFS_GATEWAYS[0]}bafyabc/art.png`);
    // The original stays on the end: a subdomain gateway occasionally holds a
    // pin nobody else does.
    expect(urls.at(-1)).toBe('https://bafyabc.ipfs.w3s.link/art.png');
  });

  it('handles a subdomain gateway with no path', () => {
    expect(attemptUrls('https://bafyabc.ipfs.w3s.link')[0]).toBe(`${IPFS_GATEWAYS[0]}bafyabc`);
  });

  it('tries a non-IPFS URL exactly once', () => {
    // Arweave and plain HTTPS art exist in the data. There is no second host to
    // try, so the fallback should render immediately rather than after a guess.
    expect(attemptUrls('https://arweave.net/abc123')).toEqual(['https://arweave.net/abc123']);
    expect(attemptUrls('https://example.com/art/1.png')).toHaveLength(1);
  });

  it('has nothing to try when there is no URL', () => {
    expect(attemptUrls(null)).toEqual([]);
  });
});
