/**
 * The verified Flare token registry.
 *
 * Lifted out of `flarePools.ts` when the transaction ledger needed the same
 * allowlist. It was never really about pools: it is the answer to "which token
 * contracts on Flare do we trust enough to name and to price", and every
 * reader that surfaces arbitrary tokens has to ask that question.
 *
 * **Why an allowlist rather than reading `symbol()`.** A token's symbol and
 * name are arbitrary strings chosen by whoever deployed it, and airdropping a
 * worthless token into a wallet costs the sender almost nothing. That makes a
 * naive reader's UI free billboard space for an attacker. This is not
 * hypothetical here: some real wallets' Uniswap V3 positions on Flare are
 * airdropped lures holding tokens called `Owem.org ❙ bridge` and `Flaro.org`,
 * plus counterfeit `USD₮0` and `FXRP` deployed at non-canonical addresses with
 * 18 decimals instead of 6. Decoded naively they came to roughly $18,000.
 *
 * So: a token is either in this map, keyed by lower-cased contract address, or
 * it is not trusted. Untrusted does not always mean hidden — the ledger still
 * shows unrecognised tokens, because history is full of small legitimate ones
 * — but it always means unpriced, uncounted, and never displayed with a
 * chain-supplied string. See `sanitizeSymbol` in `src/shared/ledger.ts`.
 *
 * Every address below was read off Flare mainnet (`symbol()`, `name()`,
 * `decimals()`) before being written down.
 */

export interface FlareTokenSpec {
  symbol: string;
  decimals: number;
  /**
   * CoinGecko id, or null for a genuine token we cannot price. Null means the
   * amount shows and the dollar column says so — never a guessed price. A
   * ticker lookup is not allowed here: `APS` and `JOULE` are exactly the kind
   * of short symbol that collides with something worthless on another chain.
   */
  coinId: string | null;
  /**
   * Set for tokens that are a claim on a *different* priced asset at a rate
   * that has to be read on chain. Today only sFLR, whose shares are worth more
   * than one FLR each and increasingly so — that drift is the staking yield.
   */
  rate?: 'sflr';
}

/** Keys are lower-case, because that is how they come out of an ABI word. */
export const FLARE_TOKENS: Record<string, FlareTokenSpec> = {
  // Wrapping is a prerequisite for FTSO delegation, so WFLR is the default
  // quote asset on Flare. Priced as FLR for the same reason `chains.ts` does:
  // WNat mints and burns 1:1 on demand, and the `wrapped-flare` market is thin
  // enough to drift ~10% from the asset it is a receipt for.
  '0x1d80c49bbbcd1c0911346656b529df9e5c2f783d': { symbol: 'WFLR', decimals: 18, coinId: 'flare-networks' },
  // Sceptre liquid staking. Priced by conversion, not by a market quote.
  '0x12e605bc104e93b45e1ad99f9e555f659051c2bb': { symbol: 'sFLR', decimals: 18, coinId: 'flare-networks', rate: 'sflr' },
  // The genuine FAsset FXRP: 6 decimals, and the same address `flare.ts`
  // already reads balances from. Valued at XRP, which is what it redeems for.
  // Counterfeits of this symbol have been found in real wallets; both have 18
  // decimals and different addresses, and neither is here.
  '0xad552a648c74d49e10027ab8a618a3ad4901c5be': { symbol: 'FXRP', decimals: 6, coinId: 'ripple' },
  // LayerZero omnichain USDT, 6 decimals. Redeemable 1:1, so priced as USDT on
  // the same reasoning as WFLR. Three counterfeits of this symbol were found.
  '0xe7cd86e13ac4309349f30b3435a9d337750fc82d': { symbol: 'USD₮0', decimals: 6, coinId: 'tether' },
  // Stargate-bridged USDC, 6 decimals. Priced as USDC, same reasoning.
  '0xfbda5f676cb37624f28265a144a48b0d6e87d3b6': { symbol: 'USDC.e', decimals: 6, coinId: 'usd-coin' },
  // Genuine Flare-native tokens with no price feed we are confident in. They
  // show as token amounts with no dollar value rather than a guess.
  '0xff56eb5b1a7faa972291117e5e9565da29bc808d': { symbol: 'APS', decimals: 18, coinId: null },
  '0xe6505f92583103af7ed9974dec451a7af4e3a3be': { symbol: 'JOULE', decimals: 18, coinId: null },
  // Firelight liquid-staked XRP. Redeems for FXRP at a rate above 1 that this
  // file does not read, so pricing it as XRP would understate it — left null
  // rather than approximated.
  '0x4c18ff3c89632c3dd62e796c0afa5c07c4c1b2b3': { symbol: 'stXRP', decimals: 6, coinId: null },
  // Reward Flare. The incentive token distributed by the rFLR distributor;
  // read live off mainnet (`Reward Flare` / `rFLR` / 18). No market of its own
  // — it converts to FLR on a schedule — so it is deliberately unpriced.
  '0x26d460c3cf931fb2014fa436a49e3af08619810e': { symbol: 'rFLR', decimals: 18, coinId: null },
};

/** The native coin, given a pseudo-address so it can share the asset shape. */
export const NATIVE_FLARE = 'native';
