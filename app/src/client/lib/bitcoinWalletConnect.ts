/**
 * Pairing with a Bitcoin wallet over WalletConnect, for the sole purpose of
 * reading which addresses its HD account currently uses.
 *
 * ## What this deliberately does not do
 *
 * The session requests exactly one method — `getAccountAddresses` — and no
 * events beyond the address-change notification. `signMessage`, `sendTransfer`
 * and `signPsbt` are all part of the bip122 namespace and all omitted, so the
 * approval screen the user sees cannot grant them. The session is then torn down
 * as soon as the addresses are read. Nothing signing-capable is requested and no
 * session is retained: this app cannot move funds and this code does not change
 * that.
 *
 * ## The honest limitation
 *
 * `getAccountAddresses` returns a *snapshot*. Per the bip122 spec a wallet
 * returns its first external address, every address holding a UTXO, and a small
 * number of unused receive and change addresses (fewer than 20, to stay inside
 * the gap limit). As the wallet spends and receives, it moves onto addresses
 * that were not in that list, and the total read here drifts low until the user
 * reconnects. An extended public key does not have this problem — it describes
 * the derivation forever. That trade-off is stated in the UI, not hidden here.
 *
 * Both `@walletconnect/universal-provider` and `qrcode` are imported lazily, so
 * the relay client and the QR encoder land in their own chunk and cost nothing
 * to anyone who never opens the dialog.
 */

/**
 * CAIP-2 identifier for Bitcoin mainnet: the first 32 hex characters of the
 * genesis block hash. Not a value to derive or guess — it is fixed by the
 * bip122 namespace definition.
 */
export const BITCOIN_CAIP2 = 'bip122:000000000019d6689c085ae165831e93';

/** The only method requested. See the note above on what is left out. */
const READ_METHOD = 'getAccountAddresses';

/** Address-set-changed notification; same payload shape as the method result. */
const ADDRESSES_CHANGED_EVENT = 'bip122_addressesChanged';

/**
 * One entry of a `getAccountAddresses` response.
 *
 * `intention` is what the RPC reference calls the field; AppKit's typings call
 * the same thing `purpose`. Wallets ship both, so both are read.
 */
interface ReturnedAddress {
  address?: unknown;
  intention?: unknown;
  purpose?: unknown;
}

/**
 * Pulls the account's own address out of the CAIP-10 account strings a session
 * reports, e.g. `bip122:000000000019d6689c085ae165831e93:bc1q…`.
 *
 * The address is the third segment, and the chain reference itself contains no
 * colon, so a plain split is safe. Returns `null` rather than guessing when the
 * shape is anything else — a wallet that reports no bip122 account has not
 * given us anything to read.
 */
export function parseBip122Account(accounts: readonly string[] | undefined): string | null {
  for (const entry of accounts ?? []) {
    const parts = entry.split(':');
    if (parts.length === 3 && parts[0] === 'bip122' && parts[2]) {
      return parts[2];
    }
  }
  return null;
}

/**
 * Normalizes a `getAccountAddresses` result into the address list this app will
 * sum.
 *
 * Three things happen here, each for a stated reason:
 *
 * - **Ordinal and Stacks addresses are dropped.** An `stx` address is not a
 *   Bitcoin address at all and an explorer lookup on it is meaningless; an
 *   `ordinal` address holds inscriptions whose sats this app has no basis to
 *   value as spendable balance. Anything unlabelled is kept — most wallets
 *   return payment addresses with no `intention` at all.
 * - **Deduplicated**, because the account identifier is itself one of the
 *   returned addresses and summing the list naively counts it twice.
 * - **Non-strings are discarded** rather than coerced. This payload crossed a
 *   public relay from software this app does not control; `String(undefined)`
 *   would put the literal `"undefined"` into a balance sweep.
 */
export function normalizeReturnedAddresses(result: unknown): string[] {
  const entries = Array.isArray(result) ? result : [];
  const kept: string[] = [];

  for (const raw of entries) {
    if (typeof raw !== 'object' || raw === null) continue;
    const entry = raw as ReturnedAddress;

    const address = typeof entry.address === 'string' ? entry.address.trim() : '';
    if (!address) continue;

    const kind = typeof entry.intention === 'string' ? entry.intention : entry.purpose;
    if (typeof kind === 'string' && (kind === 'stx' || kind === 'ordinal')) continue;

    kept.push(address);
  }

  return [...new Set(kept)];
}

export interface BitcoinWalletConnectResult {
  /** The account identifier — the wallet's first external address. */
  account: string;
  /** Every other address of the same account, deduped and identifier-free. */
  siblings: string[];
}

export interface ConnectBitcoinWalletOptions {
  projectId: string;
  /** Called with the pairing URI as soon as the relay issues one. */
  onUri: (uri: string) => void;
  /** Aborts the pairing when the user closes the dialog. */
  signal?: AbortSignal;
}

/** Renders a pairing URI as a data-URL QR code, in the app's own palette. */
export async function pairingQrCode(uri: string): Promise<string> {
  const { default: QRCode } = await import('qrcode');
  return QRCode.toDataURL(uri, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 240,
    color: { dark: '#071A2E', light: '#F4EFE0' },
  });
}

/**
 * Pairs, reads the address set, and disconnects.
 *
 * Throws on every failure path rather than returning a partial answer: a
 * rejected approval, a wallet with no bip122 account, and a wallet that returns
 * no readable address are all reasons not to add a wallet, and inventing an
 * empty one would show a confident 0 BTC.
 */
export async function connectBitcoinWallet({
  projectId,
  onUri,
  signal,
}: ConnectBitcoinWalletOptions): Promise<BitcoinWalletConnectResult> {
  const { UniversalProvider } = await import('@walletconnect/universal-provider');

  const provider = await UniversalProvider.init({
    projectId,
    metadata: {
      name: 'Hawkeye',
      description: 'Read-only portfolio tracking',
      // From the live origin, never a build-time constant: the sandbox and the
      // production domain differ and wallets display this to the user.
      url: window.location.origin,
      icons: [`${window.location.origin}/favicon.ico`],
    },
  });

  const onDisplayUri = (uri: string) => onUri(uri);
  provider.on('display_uri', onDisplayUri);

  try {
    const session = await Promise.race([
      provider.connect({
        // `optionalNamespaces`, so a wallet that supports bip122 through a
        // different chain id can still approve rather than hard-failing.
        optionalNamespaces: {
          bip122: {
            chains: [BITCOIN_CAIP2],
            methods: [READ_METHOD],
            events: [ADDRESSES_CHANGED_EVENT],
          },
        },
      }),
      abortion(signal),
    ]);

    if (!session) {
      throw new Error('Your wallet did not approve the connection');
    }

    const account = parseBip122Account(session.namespaces?.bip122?.accounts);
    if (!account) {
      throw new Error('That wallet did not share a Bitcoin account');
    }

    // Some wallets pre-serialize the response into session properties, which
    // saves a relay round trip. Read it when present and only ask otherwise.
    const preloaded = session.sessionProperties?.[`bip122_${READ_METHOD}`];
    let addresses = preloaded ? normalizeReturnedAddresses(safeJson(preloaded)) : [];

    // Falls through to the live request when the shortcut yielded nothing —
    // whether the property was absent, malformed or empty. The round trip costs
    // a second; getting the address set wrong costs the balance.
    if (addresses.length === 0) {
      addresses = normalizeReturnedAddresses(
        await provider.request<unknown>(
          { method: READ_METHOD, params: { account } },
          BITCOIN_CAIP2,
        ),
      );
    }

    // The account identifier is a valid address in its own right, and the spec
    // requires the wallet to include it — but a wallet that omits it must not
    // cost us the one address we are certain about.
    const siblings = addresses.filter((entry) => entry !== account);

    return { account, siblings };
  } finally {
    provider.off('display_uri', onDisplayUri);
    // Unconditional: on the success path there is nothing left to keep, and on
    // the failure path a half-open session is worse than none.
    await provider.disconnect().catch(() => {});
  }
}

/** Rejects when the dialog is closed, so a pairing never outlives its UI. */
function abortion(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) reject(new Error('Connection cancelled'));
    signal.addEventListener('abort', () => reject(new Error('Connection cancelled')), {
      once: true,
    });
  });
}

/** A malformed pre-serialized property is treated as absent, not as a crash. */
function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
