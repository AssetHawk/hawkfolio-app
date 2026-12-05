/**
 * The facts the legal pages are built from.
 *
 * Kept out of the page components for two reasons. First, a privacy policy is
 * only worth anything if it describes what the code actually does — so the list
 * of third parties below is a **contract with the codebase**: adding an outbound
 * call to a new provider means adding it here, or the policy becomes false.
 * Second, the contact address appears in the policy, the terms, and a server
 * error message, and three copies of an email address is three chances to
 * change two of them.
 */

/** Product name, used in prose. */
export const PRODUCT = 'hawkfolio';

/**
 * The entity the contract is with, and the controller named in the policy.
 *
 * For a sole trader the entity is a natural person and this is their own legal
 * name — a DBA would not change that, since an assumed name is not a legal person.
 *
 */
export const LEGAL_ENTITY = 'Digital Asset Hawk';

/**
 * Where privacy requests and legal notices go. This must be a monitored inbox —
 * GDPR gives you one month to answer an access or erasure request.
 */
export const CONTACT_EMAIL = 'support@hawkfolio.app';

/**
 * Which law governs the terms.
 *
 * A **state**, not "the United States": US contract and consumer law is state
 * law, so naming the country would name no forum, and a clause that names no
 * forum decides nothing. Pick the operator's own state, which is where
 * they would have to defend a claim regardless of what this says.
 */
export const GOVERNING_LAW = 'Wisconsin, USA';

/**
 * Shown as "Last updated". A fixed string on purpose.
 *
 * The previous placeholder rendered `new Date()`, so the page always claimed to
 * have been updated today — which quietly destroys the one thing a reader needs
 * from that line: whether the terms changed since they agreed to them.
 *
 * Bump this by hand whenever either document changes in substance.
 */
export const LAST_UPDATED = '5 December 2026';

/** Minimum age, matching GDPR Art. 8's ceiling for consent without a parent. */
export const MINIMUM_AGE = 16;

export type RecipientGroup = {
  title: string;
  /** What this whole group receives, and why. Written for a non-engineer. */
  note: string;
  entries: { name: string; receives: string }[];
};

/**
 * Everyone data reaches, grouped by what they actually get.
 *
 * The grouping is the substance. "We share data with third parties" is useless;
 * the distinction that matters to a reader is that price feeds only ever see a
 * ticker symbol, while blockchain nodes see the wallet addresses they asked us
 * to watch. Those are very different disclosures and are kept apart here.
 */
export const DATA_RECIPIENTS: RecipientGroup[] = [
  {
    title: 'Infrastructure',
    note: 'Runs the service itself and can access what is stored in it.',
    entries: [
      {
        name: 'Modelence Cloud',
        receives:
          'Hosting, the database, transactional email and performance monitoring. Everything hawkfolio stores lives here, and server logs recording IP addresses and request paths pass through it.',
      },
    ],
  },
  {
    title: 'Market data',
    note:
      'Asked for prices by ticker symbol or coin identifier. They are never told how much you hold, what you paid, what your portfolio is worth, or who is asking — the request comes from our servers, not from you.',
    entries: [
      {
        name: 'CoinGecko',
        receives: 'Crypto symbols and coin identifiers, for prices, 24-hour change and charts.',
      },
      { name: 'Nasdaq', receives: 'Equity and ETF ticker symbols, for quotes.' },
      {
        name: 'Yahoo Finance',
        receives: 'Equity and ETF ticker symbols, for quotes and charts, as a fallback.',
      },
      {
        name: 'Twelve Data',
        receives:
          'Equity and ETF ticker symbols — only if an API key has been configured for this deployment.',
      },
    ],
  },
  {
    title: 'Public blockchain nodes',
    note:
      'Queried for the balances and tokens held by the wallet addresses you ask hawkfolio to track. These requests contain those addresses. They are sent from our servers, so the node operator sees our address rather than yours, and they may keep their own logs.',
    entries: [
      {
        name: 'XRPL public clusters (xrplcluster.com, s1.ripple.com, s2.ripple.com)',
        receives: 'XRP Ledger addresses.',
      },
      { name: 'xrpl.to', receives: 'XRP Ledger addresses, for NFT collection data.' },
      { name: 'Stellar Horizon', receives: 'Stellar addresses.' },
      {
        name: 'Solana public RPC (api.mainnet-beta.solana.com, solana-rpc.publicnode.com)',
        receives: 'Solana addresses.',
      },
      {
        name: 'Ethereum, XDC and Flare public RPC endpoints',
        receives: 'EVM-compatible addresses.',
      },
      { name: 'Hedera mirror nodes', receives: 'Hedera account identifiers.' },
      {
        name: 'XPR Network public nodes (proton.eosusa.io, api.protonnz.com, proton.greymass.com) and proton.light-api.net',
        receives: 'XPR Network account names.',
      },
      {
        name: 'Blockstream and mempool.space',
        receives:
          'Bitcoin addresses. If you added an extended public key (xpub, ypub or zpub), the key itself is never sent — the addresses it derives are worked out here, and only those individual addresses are looked up.',
      },
      {
        name: 'WalletConnect relay (relay.walletconnect.org), only if you connect a Bitcoin wallet that way',
        receives:
          'A pairing session between your browser and your wallet, and the Bitcoin addresses your wallet chooses to send back over it. The relay passes messages and cannot read them. The session asks your wallet for one thing — its list of addresses — requests no permission to sign anything, and is closed as soon as the addresses arrive.',
      },
      {
        name: 'Blockscout explorers (eth.blockscout.com, flare-explorer.flare.network)',
        receives:
          'EVM-compatible addresses, for transaction history and for the NFTs an address holds. An address is what these requests are, so the explorer can see everything that address has ever done — which is already public.',
      },
    ],
  },
  {
    title: 'Connected exchange accounts',
    note:
      'Contacted only for exchanges you have chosen to connect, and only with the read-only permission you approved on the exchange’s own screen. These requests carry the read-only token you granted, so the exchange knows exactly which of its accounts is being read — it is your own. Nothing about your other wallets, holdings or portfolio total is ever sent to them. Removing a connection deletes the token and asks the exchange to revoke it.',
    entries: [
      {
        name: 'Coinbase (login.coinbase.com, api.coinbase.com)',
        receives:
          'The authorization code from your consent screen, exchanged for a read-only token, and then requests for your wallet balances and your account identifier.',
      },
      {
        name: 'Uphold (wallet.uphold.com, api.uphold.com)',
        receives:
          'The authorization code from your consent screen, exchanged for a read-only token, and then requests for your card balances and your account identifier. The list of assets Uphold supports is also fetched without any token.',
      },
    ],
  },
  {
    title: 'Artwork and metadata',
    note:
      'Asked what a collection or token looks like. They receive public collection and token identifiers, never your holdings.',
    entries: [
      { name: 'OpenSea', receives: 'Public collection slugs, for artwork, names and supply.' },
      {
        name: 'IPFS and Arweave gateways (ipfs.raribleuserdata.com, gateway.pinata.cloud, ipfs.io, dweb.link, ipfs.explorer.flare.network, arweave.net, and any host named in a token’s own metadata)',
        receives: 'Content identifiers taken from NFT metadata.',
      },
    ],
  },
];

/**
 * Hosts the **browser** contacts directly, which is a materially different
 * disclosure: these see the reader's own IP address and user agent, not the
 * server's. Anything served as an `<img>` from a third party is in this list.
 */
export const BROWSER_LOADED_HOSTS = [
  'CoinGecko’s image CDN and financialmodelingprep.com, for asset logos.',
  'NFT artwork hosts — IPFS gateways and whatever host a collection’s metadata points at. These images are requested without a referrer, so the host is not told which page they appeared on.',
  'Coinbase and Uphold, but only when you start connecting one: your browser leaves hawkfolio for their own sign-in and consent pages, so you enter your exchange password on their site and never on ours.',
];
