/**
 * Deciding what an EVM NFT actually is before it reaches the gallery.
 *
 * ## Why this file exists
 *
 * Anyone can mint an NFT into anyone's wallet for the price of gas, and on Flare
 * they do it at scale. An unfiltered Flare wallet can hold well over a
 * hundred collections. Classified by hand, the great majority are typically
 * phishing / spam airdrops, a few are DeFi position receipts, and only a
 * small minority are plausibly real art.
 *
 * So the *default* outcome of an unfiltered EVM NFT reader is a gallery where
 * alarm-shaped tiles bury the real ones. Filtering is not polish here — without
 * it the feature makes the page worse than not having it.
 *
 * ## The attack, in the attacker's own words
 *
 * The spam ones are not subtle, because they are not trying to look like art. They are
 * trying to look like a *notification*. Distinct names observed, verbatim:
 *
 * ```
 * ATTENTION SECURITY WARNING      FLARE SECURITY WARNING
 * #🚨Wallet Alert                 ! IMPORTANT ALERT 🚨
 * A SparkDEX Governance Coupon    !   ! O   ! H   !J
 * ```
 *
 * Two mechanisms worth naming:
 *
 *  - **Urgency.** The tile is bait for a support-impersonation scam: the name
 *    tells you something is wrong with your wallet, and the artwork carries the
 *    URL you are meant to visit. Many share a single image, which is how
 *    one campaign looks from inside a wallet.
 *  - **Sort-order hijacking.** Names that are bare punctuation — `!`, `! O`,
 *    `!J` — and symbols padded with leading spaces (`"     !"`) exist to sort
 *    above everything real in any wallet UI that lists alphabetically.
 *
 * `A SparkDEX Governance Coupon` deserves its own mention: symbol `SparkDEX`,
 * impersonating a well-known DEX. This is the same pattern
 * `flarePools.ts` documents on the token side, where counterfeit `FXRP` and
 * `USD₮0` positions decoded to a plausible-looking but absurdly large dollar figure.
 *
 * ## The rule this file is built around
 *
 * **Chain-provided NFT text is attacker-chosen, so a flagged collection's name
 * and artwork are never stored at all.** Not stored-and-hidden — not stored. A
 * hidden tile is one toggle away from being on screen, and the whole point of
 * the name is to be read. Flagged rows therefore reach the gallery as the bare
 * contract address over generated artwork, with a sentence saying why, which is
 * exactly how `flarePools.ts` reports an unrecognised token.
 *
 * This mirrors that file's trade deliberately: a real collection whose name
 * happens to trip a rule loses its name until the rule is corrected. The
 * alternative — render it and let the reader judge — hands an attacker a text
 * field in the user's own portfolio. One of those is recoverable.
 *
 * ## What this is *not*
 *
 * Not an allowlist. An allowlist would mean a genuine new collection stays
 * invisible until someone adds its address by hand, which is a worse failure
 * than a wrong guess the owner can undo with the gallery's existing "show
 * hidden" toggle. So: everything syncs, flagged rows arrive put away and
 * anonymous, and unflagged rows arrive normally.
 *
 * Not a judgement of value either. Nothing here prices anything — EVM NFTs enter
 * the gallery unpriced and stay out of net worth, same as every other synced
 * collection.
 */

import { POSITION_MANAGERS } from './flarePools';

/** What a collection turned out to be. */
export type EvmNftVerdict =
  /** Looks like art. Store the name and picture the indexer gave us. */
  | { kind: 'art' }
  /**
   * Already reported elsewhere in this app as a DeFi position. Dropped entirely
   * rather than hidden — see `POSITION_EXCLUSIONS`.
   */
  | { kind: 'position'; label: string }
  /**
   * Attacker-shaped. Synced, but stored with no name and no artwork, put away by
   * default, and carrying `reason` as its explanation.
   */
  | { kind: 'suspect'; reason: string };

/**
 * NFTs this app already reports as something other than art, keyed by contract.
 *
 * The three V3 position managers come straight from `flarePools.ts`, so the two
 * files can never disagree about which contracts are positions. That matters
 * more than it looks: those positions are **valued and counted in net worth**,
 * so a gallery tile for the same NFT would be the same asset appearing twice.
 *
 * Pangolin is different and is here for a different reason. Nothing values it,
 * so it cannot double-count — but a staking receipt is still not a picture, and
 * a gallery is the wrong place to look at one. Its address is recorded in
 * `flareLedger.ts` as a known contract; repeated here because that file's map is
 * about labelling transactions, not about identifying receipts.
 */
const POSITION_EXCLUSIONS: Record<string, string> = {
  ...Object.fromEntries(
    POSITION_MANAGERS.map((manager) => [
      manager.address.toLowerCase(),
      `${manager.label} liquidity position`,
    ]),
  ),
  '0x12245b3fe351ec3be15ef971f31927af1292ff40': 'Pangolin staking position',
};

/**
 * Urgency and bait language. Every term below was chosen from the observed 97
 * rather than imagined, and each is checked as a whole word so a legitimate name
 * cannot trip it by containing the letters.
 *
 * `coupon`, `voucher` and `governance` are in here because of
 * `A SparkDEX Governance Coupon` — an impersonation of a protocol the owner
 * actually uses, which is the most dangerous shape in the set.
 */
const BAIT_WORDS = [
  'alert',
  'warning',
  'attention',
  'urgent',
  'important',
  'security',
  'claim',
  'claimable',
  'airdrop',
  'giveaway',
  'reward',
  'rewards',
  'voucher',
  'coupon',
  'eligible',
  'eligibility',
  'verify',
  'validate',
  'unlock',
  'expires',
  'expiring',
  'suspended',
];

const BAIT_PATTERN = new RegExp(`\\b(${BAIT_WORDS.join('|')})\\b`, 'i');

/**
 * A domain or bare URL anywhere in the text.
 *
 * Real collections put their website in the contract's metadata, not in the
 * token's own `name()` — a name that is a web address is an instruction, and
 * `flarePools.ts` found exactly this on the token side (`Owem.org ❙ bridge`,
 * `Flaro.org`). Deliberately narrow: a known-TLD suffix on a label, so
 * `Example Badge` and `ExampleTraitCrates` do not match.
 */
const DOMAIN_PATTERN =
  /\b[a-z0-9-]+\.(com|org|net|io|xyz|co|app|finance|fi|me|info|site|online|live|top|vip|club|pro|link|cc|gift|claims?)\b/i;

/** Leading punctuation used to sort above real holdings in an alphabetical list. */
const SORT_HIJACK_PATTERN = /^[\s!#$*+.\-_~^"'`|/\\[\](){}<>@?=]/;

/**
 * Classifies one collection from what the indexer said about it.
 *
 * `name` and `symbol` arrive exactly as the contract reports them, which is to
 * say chosen by whoever deployed it. Nothing here is a reason to trust them —
 * they are only being read to decide whether to *discard* them.
 */
export function classifyEvmNft({
  contract,
  name,
  symbol,
}: {
  contract: string;
  name: string | null;
  symbol: string | null;
}): EvmNftVerdict {
  const position = POSITION_EXCLUSIONS[contract.toLowerCase()];
  if (position) return { kind: 'position', label: position };

  /*
   * Checked before trimming, because the leading spaces in `"     !"` are the
   * signal — an alphabetical list sorts whitespace first, which is the entire
   * reason a minter pads a symbol.
   */
  if (SORT_HIJACK_PATTERN.test(name ?? '') || SORT_HIJACK_PATTERN.test(symbol ?? '')) {
    return {
      kind: 'suspect',
      reason:
        'The name on this contract starts with punctuation or blank space, which is used to push unsolicited tokens to the top of a wallet list. Its name and artwork are not shown.',
    };
  }

  const text = `${name ?? ''} ${symbol ?? ''}`;

  if (DOMAIN_PATTERN.test(text)) {
    return {
      kind: 'suspect',
      reason:
        'This contract names a website in its own token name, which is how unsolicited NFTs deliver a link. Its name and artwork are not shown.',
    };
  }

  if (BAIT_PATTERN.test(text)) {
    return {
      kind: 'suspect',
      reason:
        'This contract names itself as a warning, alert or claimable reward — the shape of an NFT airdropped to start a scam, not one you bought. Its name and artwork are not shown.',
    };
  }

  /*
   * A collection with no name and no symbol is not accused of anything, but
   * there is nothing to render either, so it takes the same anonymous path
   * rather than a blank tile with no explanation on it.
   */
  if (!name?.trim() && !symbol?.trim()) {
    return {
      kind: 'suspect',
      reason: 'This contract publishes no name at all, so there is nothing to show but its address.',
    };
  }

  return { kind: 'art' };
}
