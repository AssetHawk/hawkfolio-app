import { describe, expect, it } from 'vitest';

import {
  CHANGE_BRANCH,
  GAP_LIMIT,
  MAX_ADDRESSES_PER_BRANCH,
  RECEIVE_BRANCH,
  candidateScriptTypes,
  deriveAddress,
  deriveAddressRange,
  isExtendedPublicKey,
  parseExtendedKey,
  scanExtendedKey,
  type AddressStats,
  type AddressWindowReader,
} from './bitcoinHd';

/**
 * Every key and address below comes from the **official BIP test vectors**, all
 * derived from the standard `abandon abandon … about` mnemonic:
 *
 *  - BIP44 (`xpub`, `1…`)  — github.com/bitcoin/bips/blob/master/bip-0044
 *  - BIP49 (`ypub`, `3…`)  — bip-0049, test vector 1
 *  - BIP84 (`zpub`, `bc1q…`) — bip-0084, test vector 1
 *  - BIP86 (`xpub`, `bc1p…`) — bip-0086, test vector 1
 *
 * They are the whole point of this suite. A derivation mistake yields addresses
 * that are perfectly valid and belong to a stranger, so the wallet reads as
 * empty and nothing throws. Only a published expected value catches that, which
 * is why these are hard-coded rather than computed.
 */
const BIP44_XPUB =
  'xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj';
const BIP49_YPUB =
  'ypub6Ww3ibxVfGzLrAH1PNcjyAWenMTbbAosGNB6VvmSEgytSER9azLDWCxoJwW7Ke7icmizBMXrzBx9979FfaHxHcrArf3zbeJJJUZPf663zsP';
const BIP84_ZPUB =
  'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';
const BIP86_XPUB =
  'xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ';

function derive(
  key: string,
  scriptType: Parameters<typeof deriveAddress>[1],
  branch: number,
  index: number,
) {
  const parsed = parseExtendedKey(key);
  if (!parsed) throw new Error('key did not parse');
  return deriveAddress(parsed, scriptType, branch, index);
}

describe('parseExtendedKey', () => {
  it('reads the script type from the SLIP-132 prefix', () => {
    expect(parseExtendedKey(BIP49_YPUB)?.scriptType).toBe('p2sh-p2wpkh');
    expect(parseExtendedKey(BIP84_ZPUB)?.scriptType).toBe('p2wpkh');
  });

  it('leaves the script type undecided for a plain xpub', () => {
    // Legacy and taproot share this prefix, so the prefix cannot settle it.
    expect(parseExtendedKey(BIP44_XPUB)?.scriptType).toBeNull();
  });

  it('rejects an extended private key', () => {
    // The one input this parser must never accept: it would put spending
    // authority in the database.
    const xprv =
      'xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi';
    expect(parseExtendedKey(xprv)).toBeNull();
    expect(isExtendedPublicKey(xprv)).toBe(false);
  });

  it('rejects a plain address, prose and a truncated key', () => {
    expect(parseExtendedKey('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')).toBeNull();
    expect(parseExtendedKey('not a key at all')).toBeNull();
    expect(parseExtendedKey(BIP84_ZPUB.slice(0, 60))).toBeNull();
  });

  it('rejects a key whose checksum was broken by a typo', () => {
    // Last character changed: base58check must catch it.
    const typo = `${BIP84_ZPUB.slice(0, -1)}t`;
    expect(parseExtendedKey(typo)).toBeNull();
  });

  it('tolerates surrounding whitespace from a paste', () => {
    expect(isExtendedPublicKey(`  ${BIP84_ZPUB}\n`)).toBe(true);
  });
});

describe('candidateScriptTypes', () => {
  it('returns exactly the one type a prefixed key promises', () => {
    const parsed = parseExtendedKey(BIP84_ZPUB)!;
    expect(candidateScriptTypes(parsed)).toEqual(['p2wpkh']);
  });

  it('returns every plausible type for an ambiguous xpub', () => {
    const parsed = parseExtendedKey(BIP44_XPUB)!;
    expect(candidateScriptTypes(parsed)).toEqual([
      'p2pkh',
      'p2sh-p2wpkh',
      'p2wpkh',
      'p2tr',
    ]);
  });

  /**
   * Regression guard with a name, because the omission was invisible: Ledger Live
   * exports every account under `xpub` version bytes, so a BIP49 account arrives
   * here indistinguishable from a legacy one. Excluding wrapped segwit from the
   * probe on the grounds that it "has its own ypub prefix" made those wallets
   * read as empty.
   */
  it('probes wrapped segwit for a bare xpub, since Ledger exports BIP49 as xpub', () => {
    const parsed = parseExtendedKey(BIP44_XPUB)!;
    expect(candidateScriptTypes(parsed)).toContain('p2sh-p2wpkh');
  });
});

describe('BIP84 native segwit (zpub → bc1q…)', () => {
  it('matches the spec vector on the receive branch', () => {
    expect(derive(BIP84_ZPUB, 'p2wpkh', RECEIVE_BRANCH, 0)).toBe(
      'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
    );
    expect(derive(BIP84_ZPUB, 'p2wpkh', RECEIVE_BRANCH, 1)).toBe(
      'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g',
    );
  });

  it('matches the spec vector on the change branch', () => {
    // The branch that a single pasted address always misses.
    expect(derive(BIP84_ZPUB, 'p2wpkh', CHANGE_BRANCH, 0)).toBe(
      'bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el',
    );
  });
});

describe('BIP49 wrapped segwit (ypub → 3…)', () => {
  it('matches the spec vector', () => {
    expect(derive(BIP49_YPUB, 'p2sh-p2wpkh', RECEIVE_BRANCH, 0)).toBe(
      '37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf',
    );
  });
});

describe('BIP44 legacy (xpub → 1…)', () => {
  it('matches the spec vector', () => {
    expect(derive(BIP44_XPUB, 'p2pkh', RECEIVE_BRANCH, 0)).toBe(
      '1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA',
    );
  });
});

describe('BIP86 taproot (xpub → bc1p…)', () => {
  /**
   * These three matter most. Taproot needs the TapTweak and the even-Y
   * normalisation, and getting either wrong still yields a well-formed `bc1p`
   * address — for about half of all indices, which is why more than one index is
   * pinned here.
   */
  it('matches the spec vector on the receive branch', () => {
    expect(derive(BIP86_XPUB, 'p2tr', RECEIVE_BRANCH, 0)).toBe(
      'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
    );
    expect(derive(BIP86_XPUB, 'p2tr', RECEIVE_BRANCH, 1)).toBe(
      'bc1p4qhjn9zdvkux4e44uhx8tc55attvtyu358kutcqkudyccelu0was9fqzwh',
    );
  });

  it('matches the spec vector on the change branch', () => {
    expect(derive(BIP86_XPUB, 'p2tr', CHANGE_BRANCH, 0)).toBe(
      'bc1p3qkhfews2uk44qtvauqyr2ttdsw7svhkl9nkm9s9c3x4ax5h60wqwruhk7',
    );
  });
});

describe('deriveAddressRange', () => {
  it('agrees with deriveAddress index for index', () => {
    // The range helper hoists the branch node out of the loop; this pins that
    // optimisation to the same answers the simple path gives.
    const parsed = parseExtendedKey(BIP84_ZPUB)!;
    const range = deriveAddressRange(parsed, 'p2wpkh', RECEIVE_BRANCH, 0, 5);
    expect(range).toEqual(
      [0, 1, 2, 3, 4].map((i) => deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, i)),
    );
  });

  it('starts where it is told and returns the count asked for', () => {
    const parsed = parseExtendedKey(BIP84_ZPUB)!;
    const range = deriveAddressRange(parsed, 'p2wpkh', RECEIVE_BRANCH, 3, 2);
    expect(range).toEqual([
      deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, 3),
      deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, 4),
    ]);
  });

  it('produces distinct addresses across branches and types', () => {
    const parsed = parseExtendedKey(BIP44_XPUB)!;
    const all = new Set([
      deriveAddress(parsed, 'p2pkh', RECEIVE_BRANCH, 0),
      deriveAddress(parsed, 'p2pkh', CHANGE_BRANCH, 0),
      deriveAddress(parsed, 'p2tr', RECEIVE_BRANCH, 0),
      deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, 0),
    ]);
    expect(all.size).toBe(4);
  });
});

/* -------------------------------------------------------- the gap scan ----- */

/**
 * A reader backed by a plain map instead of an explorer.
 *
 * The scan's job is arithmetic — where to stop, which branches to include,
 * which script types to drop — and none of that needs a network. Injecting the
 * reader also lets each test assert on *what was requested*, which is the only
 * way to prove the scan does not waste lookups (or, worse, skip them).
 */
function fakeReader(funded: Record<string, AddressStats>) {
  const requested: string[] = [];
  const read: AddressWindowReader = async (addresses) => {
    requested.push(...addresses);
    return addresses.map((address) => funded[address] ?? { sats: 0, txCount: 0 });
  };
  return { read, requested };
}

/** Marks an address as having received and still holding `sats`. */
function held(sats: number): AddressStats {
  return { sats, txCount: 1 };
}

describe('scanExtendedKey', () => {
  it('rejects anything that is not an extended key', async () => {
    await expect(scanExtendedKey('bc1qnotakey', fakeReader({}).read)).rejects.toThrow(
      /not a valid Bitcoin extended public key/,
    );
  });

  it('reads an empty wallet as zero without reporting a script type', async () => {
    const { read, requested } = fakeReader({});
    const scan = await scanExtendedKey(BIP84_ZPUB, read);

    expect(scan).toEqual({ sats: 0, usedAddresses: 0, scriptTypes: [] });
    // One window of the receive branch, and nothing else: an unused receive
    // branch means the change branch cannot hold anything either.
    expect(requested.length).toBe(GAP_LIMIT);
  });

  it('sums receive and change branches together', async () => {
    const parsed = parseExtendedKey(BIP84_ZPUB)!;
    const { read } = fakeReader({
      [deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, 0)]: held(150_000),
      [deriveAddress(parsed, 'p2wpkh', CHANGE_BRANCH, 0)]: held(70_000),
    });

    const scan = await scanExtendedKey(BIP84_ZPUB, read);

    // Change is where a wallet that has spent keeps most of its balance, so
    // omitting it is the same class of bug as reading a single address.
    expect(scan.sats).toBe(220_000);
    expect(scan.usedAddresses).toBe(2);
    expect(scan.scriptTypes).toEqual(['p2wpkh']);
  });

  it('keeps scanning past a gap shorter than the gap limit', async () => {
    const parsed = parseExtendedKey(BIP84_ZPUB)!;
    const far = GAP_LIMIT + 5;
    const { read, requested } = fakeReader({
      [deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, 0)]: held(1_000),
      [deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, far)]: held(2_000),
    });

    const scan = await scanExtendedKey(BIP84_ZPUB, read);

    // A wallet that generated addresses it never received on leaves holes. The
    // run of empties has to reach GAP_LIMIT before the scan may stop.
    expect(scan.sats).toBe(3_000);
    expect(requested).toContain(deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, far + GAP_LIMIT));
  });

  it('stops at the first window boundary past the gap limit', async () => {
    const parsed = parseExtendedKey(BIP84_ZPUB)!;
    const { read, requested } = fakeReader({
      [deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, 0)]: held(1_000),
    });

    await scanExtendedKey(BIP84_ZPUB, read);

    // Index 0 is used, so the twentieth consecutive empty is index 20 — which
    // sits in the *second* window. The gap is only checked once a window is
    // back, so that whole window gets fetched: batching is what buys the
    // concurrency, and a per-address check would mean twenty serial round
    // trips. What matters is that it ends there.
    expect(requested).toContain(deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, GAP_LIMIT * 2 - 1));
    expect(requested).not.toContain(deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, GAP_LIMIT * 2));
    // Two receive windows plus one change window, and nothing more.
    expect(requested.length).toBe(GAP_LIMIT * 3);
  });

  it('propagates a reader failure instead of reporting an empty wallet', async () => {
    // If an explorer throttles mid-sweep, a failed sync is the honest outcome.
    // Reporting 0 BTC would look entirely correct on screen, which is what
    // makes it the worse failure.
    const read: AddressWindowReader = async () => {
      throw new Error('Bitcoin API rate limit reached');
    };

    await expect(scanExtendedKey(BIP84_ZPUB, read)).rejects.toThrow(/rate limit/);
  });

  it('treats an address the explorer has never seen as unused', async () => {
    // `null` is the reader's 404, not its error — an address with no history is
    // a real answer meaning zero. Errors throw, per the test above; the two
    // must not be conflated, or a throttled sweep becomes a zero balance.
    const read: AddressWindowReader = async (addresses) => addresses.map(() => null);
    const scan = await scanExtendedKey(BIP84_ZPUB, read);
    expect(scan).toEqual({ sats: 0, usedAddresses: 0, scriptTypes: [] });
  });

  it('holds a balance found on the last address of a window', async () => {
    const parsed = parseExtendedKey(BIP84_ZPUB)!;
    const { read } = fakeReader({
      [deriveAddress(parsed, 'p2wpkh', RECEIVE_BRANCH, GAP_LIMIT - 1)]: held(5_000),
    });

    // An off-by-one in the window arithmetic would drop this one silently.
    const scan = await scanExtendedKey(BIP84_ZPUB, read);
    expect(scan.sats).toBe(5_000);
  });

  it('picks only the script types an ambiguous xpub actually uses', async () => {
    const parsed = parseExtendedKey(BIP44_XPUB)!;
    const { read, requested } = fakeReader({
      [deriveAddress(parsed, 'p2pkh', RECEIVE_BRANCH, 0)]: held(400_000),
    });

    const scan = await scanExtendedKey(BIP44_XPUB, read);

    // A bare `xpub` could be BIP44, BIP49, BIP84 or BIP86, so every one is
    // probed — but only the one with history is reported and totalled.
    expect(scan.scriptTypes).toEqual(['p2pkh']);
    expect(scan.sats).toBe(400_000);
    expect(requested).toContain(deriveAddress(parsed, 'p2tr', RECEIVE_BRANCH, 0));
    // The unused types cost one window each, never a change branch too.
    expect(requested).not.toContain(deriveAddress(parsed, 'p2tr', CHANGE_BRANCH, 0));
    expect(requested).not.toContain(deriveAddress(parsed, 'p2wpkh', CHANGE_BRANCH, 0));
  });

  /**
   * The Ledger Live case, end to end. Ledger stamps `xpub` version bytes on its
   * BIP49 "SegWit" accounts, so the balance sits on `3…` addresses behind a key
   * whose prefix claims legacy. Before wrapped segwit joined the probe this
   * returned zero sats and looked exactly like an empty wallet.
   */
  it('finds a Ledger BIP49 balance held under a bare xpub', async () => {
    const parsed = parseExtendedKey(BIP44_XPUB)!;
    const { read } = fakeReader({
      [deriveAddress(parsed, 'p2sh-p2wpkh', RECEIVE_BRANCH, 0)]: held(250_000),
      [deriveAddress(parsed, 'p2sh-p2wpkh', CHANGE_BRANCH, 3)]: held(75_000),
    });

    const scan = await scanExtendedKey(BIP44_XPUB, read);

    expect(scan.scriptTypes).toEqual(['p2sh-p2wpkh']);
    expect(scan.sats).toBe(325_000);
  });

  it('adds up a wallet that uses two script types under one xpub', async () => {
    const parsed = parseExtendedKey(BIP44_XPUB)!;
    const { read } = fakeReader({
      [deriveAddress(parsed, 'p2pkh', RECEIVE_BRANCH, 0)]: held(100_000),
      [deriveAddress(parsed, 'p2tr', RECEIVE_BRANCH, 0)]: held(30_000),
    });

    const scan = await scanExtendedKey(BIP44_XPUB, read);

    expect(scan.sats).toBe(130_000);
    expect(scan.scriptTypes).toEqual(['p2pkh', 'p2tr']);
  });

  it('fails closed rather than returning a total missing its tail', async () => {
    // Every address looks used, so the gap limit is never reached. The scan has
    // to give up loudly: a balance that is quietly too low reads as correct,
    // and there is nothing for the user to notice.
    const read: AddressWindowReader = async (addresses) =>
      addresses.map(() => ({ sats: 1, txCount: 1 }));

    await expect(scanExtendedKey(BIP84_ZPUB, read)).rejects.toThrow(
      new RegExp(`more than ${MAX_ADDRESSES_PER_BRANCH} used addresses`),
    );
  });
});
