/**
 * Public IPFS gateways, and how to move a URL between them.
 *
 * IPFS is content-addressed: a CID names the bytes, not the host, so any
 * gateway can serve any CID it can find on the network. A URL like
 * `https://ipfs.io/ipfs/<cid>` is therefore not an address — it is one
 * suggestion for where to ask. Treating it as an address is what breaks
 * galleries, because gateways go down and rate-limit while the CID stays valid.
 *
 * ## Why the order is what it is
 *
 * Gateway behaviour observed against sample collection CIDs:
 *
 * | Gateway                      | Result                  |
 * | ---------------------------- | ----------------------- |
 * | `ipfs.raribleuserdata.com`   | 200 in ~0.2–0.4s        |
 * | `gateway.pinata.cloud`       | 200 in ~6s              |
 * | `ipfs.io`                    | **429**                 |
 * | `dweb.link`                  | **429**                 |
 * | `w3s.link`, `nftstorage.link`, `gateway.ipfs.io` | **429** |
 * | `4everland.io`               | 301 redirect loop       |
 * | `ipfs.algonode.xyz`          | 403                     |
 * | `storry.tv`                  | 500                     |
 *
 * The critical row is the group of 429s: `ipfs.io`, `dweb.link`, `w3s.link`,
 * `nftstorage.link` and `gateway.ipfs.io` are **the same operator behind the
 * same rate limiter**. Falling back from one to another is not a fallback. Any
 * retry chain has to cross operators to mean anything, so the list below is
 * ordered by *independence first*, then by measured speed.
 *
 * Protocol Labs' gateways stay on the list — they serve fine when you are not
 * loading forty tiles at once, and dropping them would leave only two operators
 * — but they are no longer first, and no longer each other's backup.
 *
 * ## Why this is shared
 *
 * The server walks these to fetch token metadata; the browser walks them to
 * fetch the artwork. Two copies of the list drifted apart once already: the
 * client's retry pointed at `dweb.link`, which had joined the same rate limiter
 * as the primary, so every retry in the gallery was spending a request to be
 * told 429 by the host that had just said 429.
 */

/** Ordered by operator independence, then measured latency. */
export const IPFS_GATEWAYS = [
  'https://ipfs.raribleuserdata.com/ipfs/',
  'https://gateway.pinata.cloud/ipfs/',
  'https://ipfs.io/ipfs/',
  'https://dweb.link/ipfs/',
];

/**
 * The `<cid>[/path]` part of a gateway URL, or `null` if this is not one.
 *
 * Handles both shapes in the wild: a path gateway (`https://host/ipfs/<cid>`)
 * and a subdomain gateway (`https://<cid>.ipfs.<host>/<path>`), the latter
 * being what web3.storage and Filebase hand out.
 *
 * Returns `null` for an Arweave URL or a project's own CDN. Those are real
 * addresses, not suggestions — there is no other host to try, and rewriting
 * them onto an IPFS gateway would produce a URL that 404s by construction.
 */
export function ipfsPath(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('ipfs://')) {
    // Some URIs write `ipfs://ipfs/<cid>`; the gateway path already has /ipfs/.
    return trimmed.slice('ipfs://'.length).replace(/^ipfs\//, '') || null;
  }

  const path = trimmed.match(/^https?:\/\/[^/]+\/ipfs\/(.+)$/);
  if (path) return path[1];

  const subdomain = trimmed.match(/^https?:\/\/([a-z0-9]+)\.ipfs\.[^/]+\/?(.*)$/i);
  if (subdomain) return subdomain[2] ? `${subdomain[1]}/${subdomain[2]}` : subdomain[1];

  return null;
}

/**
 * Every host worth asking for this URL, best first.
 *
 * For an IPFS-shaped URL: each gateway in turn, then the original host last if
 * it was not already in the list. Last rather than first deliberately — the
 * stored URL records whichever gateway happened to answer when the token was
 * first resolved, sometimes years ago, and that is not evidence about today. It
 * stays on the end because a subdomain gateway occasionally holds a pin nobody
 * else does.
 *
 * For anything else: the URL alone. One attempt, because a second request to
 * the identical host returns the identical answer.
 */
export function gatewayUrls(url: string): string[] {
  const path = ipfsPath(url);
  if (!path) return [url.trim()].filter(Boolean);

  const urls = IPFS_GATEWAYS.map((gateway) => gateway + path);
  const original = url.trim();
  if (!original.startsWith('ipfs://') && !urls.includes(original)) urls.push(original);
  return urls;
}
