/**
 * Sample exchange responses, verbatim in shape from each exchange's docs.
 *
 * Two jobs:
 *
 * 1. **Mock mode.** With `portfolio.exchangeMockMode` on, adapters serve these
 *    instead of calling the network, so the entire connect → validate → sync →
 *    display flow can be exercised without a real API key. Every adapter still
 *    runs its real normalizer over them, so mock mode tests the part most
 *    likely to be wrong.
 * 2. **Unit tests.** `coinbase.test.ts` and `uphold.test.ts` assert on their
 *    normalizer's output for exactly this input.
 *
 * The fixtures are deliberately awkward: a zero balance, funds on hold, a dust
 * amount, USD cash, and a non-USD fiat account. Those are the five cases that
 * break naive normalizers, so a fixture set of "two clean crypto balances"
 * would test nothing worth testing.
 */

/** `GET /api/v3/brokerage/accounts` — page 1 of 1. */
export const COINBASE_ACCOUNTS_FIXTURE = {
  accounts: [
    {
      uuid: '8bfc20d7-f7c6-4422-bf07-8243ca4169fe',
      name: 'BTC Wallet',
      currency: 'BTC',
      available_balance: { value: '0.41250000', currency: 'BTC' },
      default: true,
      active: true,
      created_at: '2021-05-31T09:59:59Z',
      updated_at: '2024-01-04T18:22:11Z',
      deleted_at: null,
      type: 'ACCOUNT_TYPE_CRYPTO',
      ready: true,
      // Locked in an open sell order. Still the user's coins, so it counts.
      hold: { value: '0.05000000', currency: 'BTC' },
      retail_portfolio_id: 'e2b1c6c9-0000-4a37-9ae2-4d2b1d1c1a11',
    },
    {
      uuid: '2f5a6c07-1c1e-4c5f-9b0e-2b0f7a5d1c33',
      name: 'ETH Wallet',
      currency: 'ETH',
      available_balance: { value: '3.75500000', currency: 'ETH' },
      default: true,
      active: true,
      created_at: '2021-05-31T09:59:59Z',
      updated_at: '2024-01-04T18:22:11Z',
      deleted_at: null,
      type: 'ACCOUNT_TYPE_CRYPTO',
      ready: true,
      hold: { value: '0', currency: 'ETH' },
      retail_portfolio_id: 'e2b1c6c9-0000-4a37-9ae2-4d2b1d1c1a11',
    },
    {
      uuid: '5c9a1f2b-77aa-4c1d-8f3e-1d9b6a0c2e44',
      name: 'USD Wallet',
      currency: 'USD',
      available_balance: { value: '1284.32', currency: 'USD' },
      default: true,
      active: true,
      created_at: '2021-05-31T09:59:59Z',
      updated_at: '2024-01-04T18:22:11Z',
      deleted_at: null,
      type: 'ACCOUNT_TYPE_FIAT',
      ready: true,
      hold: { value: '0', currency: 'USD' },
      retail_portfolio_id: 'e2b1c6c9-0000-4a37-9ae2-4d2b1d1c1a11',
    },
    {
      uuid: '9d3e4a55-3311-4f2a-b7c8-6e5f4d3c2b11',
      name: 'EUR Wallet',
      currency: 'EUR',
      available_balance: { value: '210.00', currency: 'EUR' },
      default: false,
      active: true,
      created_at: '2021-05-31T09:59:59Z',
      updated_at: '2024-01-04T18:22:11Z',
      deleted_at: null,
      type: 'ACCOUNT_TYPE_FIAT',
      ready: true,
      hold: { value: '0', currency: 'EUR' },
      retail_portfolio_id: 'e2b1c6c9-0000-4a37-9ae2-4d2b1d1c1a11',
    },
    {
      uuid: 'a1b2c3d4-9999-4e8a-8c7b-0f1e2d3c4b55',
      name: 'SOL Wallet',
      currency: 'SOL',
      available_balance: { value: '0', currency: 'SOL' },
      default: true,
      active: true,
      created_at: '2021-05-31T09:59:59Z',
      updated_at: '2024-01-04T18:22:11Z',
      deleted_at: null,
      type: 'ACCOUNT_TYPE_CRYPTO',
      ready: true,
      hold: { value: '0', currency: 'SOL' },
      retail_portfolio_id: 'e2b1c6c9-0000-4a37-9ae2-4d2b1d1c1a11',
    },
    {
      uuid: 'bb77cc11-4444-4d2e-9a1f-7c8b9a0d1e66',
      name: 'MATIC Wallet',
      currency: 'MATIC',
      // Dust from a rewards payout. Real, tiny, and must not be rounded away.
      available_balance: { value: '0.00000042', currency: 'MATIC' },
      default: true,
      active: true,
      created_at: '2021-05-31T09:59:59Z',
      updated_at: '2024-01-04T18:22:11Z',
      deleted_at: null,
      type: 'ACCOUNT_TYPE_CRYPTO',
      ready: true,
      hold: { value: '0', currency: 'MATIC' },
      retail_portfolio_id: 'e2b1c6c9-0000-4a37-9ae2-4d2b1d1c1a11',
    },
  ],
  has_next: false,
  cursor: '',
  size: 6,
};

/**
 * `GET /v2/accounts` — the Coinbase App API shape, which is what an OAuth grant
 * reads. Different from the brokerage fixture above in three ways that matter:
 * one balance figure instead of available-plus-hold, `currency` as an object,
 * and `type: 'fiat'` rather than `ACCOUNT_TYPE_FIAT`.
 *
 * Same awkwardness on purpose: a zero balance, dust, USD cash, non-USD fiat,
 * two wallets in the same currency (which must collapse to one position), and
 * one account carrying the older bare-string `currency` shape.
 */
export const COINBASE_V2_ACCOUNTS_FIXTURE = {
  data: [
    {
      id: '58542935-67b5-56e1-a3f9-42686e07fa40',
      name: 'BTC Wallet',
      primary: true,
      type: 'wallet',
      currency: { code: 'BTC', name: 'Bitcoin', type: 'crypto' },
      balance: { amount: '0.46250000', currency: 'BTC' },
    },
    {
      id: '2bbf394c-193b-5b2a-9155-3b4732659ede',
      name: 'ETH Wallet',
      primary: true,
      type: 'wallet',
      currency: { code: 'ETH', name: 'Ethereum', type: 'crypto' },
      balance: { amount: '3.75500000', currency: 'ETH' },
    },
    {
      // Same currency as the first, a second wallet. Must not double-count as
      // two positions — one row, quantities summed.
      id: 'a1c2f3d4-1111-2222-3333-444455556666',
      name: 'BTC Vault',
      primary: false,
      type: 'vault',
      currency: { code: 'BTC', name: 'Bitcoin', type: 'crypto' },
      balance: { amount: '0.10000000', currency: 'BTC' },
    },
    {
      id: '7d5e2b60-8bbf-5f14-9a24-0b6b1f5f8b21',
      name: 'Cash (USD)',
      primary: true,
      type: 'fiat',
      currency: { code: 'USD', name: 'US Dollar', type: 'fiat' },
      balance: { amount: '412.55', currency: 'USD' },
    },
    {
      id: '9f1a7c3d-2222-4d4e-8f8a-1c2d3e4f5a6b',
      name: 'Cash (EUR)',
      primary: false,
      type: 'fiat',
      currency: { code: 'EUR', name: 'Euro', type: 'fiat' },
      balance: { amount: '75.20', currency: 'EUR' },
    },
    {
      id: 'c4b3a2d1-3333-4444-5555-666677778888',
      name: 'SOL Wallet',
      primary: true,
      type: 'wallet',
      // Untouched auto-created wallet. Dropped silently, not reported.
      currency: { code: 'SOL', name: 'Solana', type: 'crypto' },
      balance: { amount: '0', currency: 'SOL' },
    },
    {
      id: 'd5c4b3a2-4444-5555-6666-777788889999',
      name: 'MATIC Wallet',
      primary: true,
      type: 'wallet',
      // Older API dates return `currency` as a bare code. Still has to parse.
      currency: 'MATIC',
      balance: { amount: '0.00000042', currency: 'MATIC' },
    },
  ],
  pagination: { next_starting_after: null, next_uri: null },
};

/**
 * `GET /v2/user` — only the two fields the connect flow reads. The id is the
 * duplicate-detection key; the email is what the connection card shows, masked.
 */
export const COINBASE_V2_USER_FIXTURE = {
  data: {
    id: '9da7a204-544e-5fd1-9a12-61176c5d4cd8',
    name: 'Mock Coinbase account',
    email: 'mock@example.com',
  },
};

/**
 * `GET /v0/assets` — the slice of Uphold's catalogue the card fixture needs.
 *
 * Uphold really returns hundreds of these. Only the codes appearing in
 * `UPHOLD_CARDS_FIXTURE` are here, plus deliberately one that is *missing* from
 * it (`ZZZ`) so the unknown-asset fallback has something to exercise.
 */
export const UPHOLD_ASSETS_FIXTURE = [
  { code: 'BTC', name: 'Bitcoin', status: 'open', type: 'cryptocurrency' },
  { code: 'USDC', name: 'USD Coin', status: 'open', type: 'stablecoin' },
  { code: 'BAT', name: 'Basic Attention Token', status: 'open', type: 'utility_token' },
  { code: 'USD', name: 'US Dollar', status: 'open', type: 'fiat' },
  { code: 'GBP', name: 'Pound Sterling', status: 'open', type: 'fiat' },
  { code: 'XAU', name: 'Gold', status: 'open', type: 'commodity' },
  { code: 'TSLA', name: 'Tesla', status: 'extended', type: 'equity' },
];

/**
 * `GET /v0/me/cards`.
 *
 * Every row is a case that breaks a naive normalizer:
 *
 * - two BTC cards, because Uphold allows several per currency and they have to
 *   collapse into one position with one blended rate;
 * - an equity, which must not be priced off a crypto feed;
 * - gold and sterling, which have no feed here at all and are valued from
 *   Uphold's own `normalized` figure;
 * - USD cash, which is worth a dollar and must never be looked up as a ticker;
 * - an emptied card, which Uphold keeps forever and we drop silently;
 * - and an asset with a balance but no USD valuation, which is the one case
 *   that has to be reported as skipped rather than guessed at.
 */
export const UPHOLD_CARDS_FIXTURE = [
  {
    id: '024e51fc-5513-4d82-882c-9b22024280cc',
    label: 'BTC card',
    currency: 'BTC',
    available: '0.40000000',
    // Larger than `available`: 0.0125 is still settling. It is the user's, so
    // `balance` is the number that counts.
    balance: '0.41250000',
    normalized: [{ available: '24000.00', balance: '24750.00', currency: 'USD' }],
  },
  {
    id: '7c4a1b90-2222-4f0a-9d31-5b6c7d8e9f01',
    label: 'Savings BTC',
    currency: 'BTC',
    available: '0.08750000',
    balance: '0.08750000',
    normalized: [{ available: '5250.00', balance: '5250.00', currency: 'USD' }],
  },
  {
    id: 'bc9b3911-4bc1-4c6d-ac05-0ae87dcfc9b3',
    label: 'GBP card',
    currency: 'GBP',
    available: '146.38',
    balance: '146.38',
    normalized: [{ available: '186.32', balance: '186.32', currency: 'USD' }],
  },
  {
    id: 'd41d8cd9-8f00-4b20-a204-e9800998ecf8',
    label: 'Gold',
    currency: 'XAU',
    available: '1.25000000',
    balance: '1.25000000',
    normalized: [{ available: '3125.00', balance: '3125.00', currency: 'USD' }],
  },
  {
    id: '5f2e1c3a-7788-4a99-b0c1-d2e3f4a5b6c7',
    label: 'Tesla',
    currency: 'TSLA',
    available: '3.000000',
    balance: '3.000000',
    normalized: [{ available: '742.50', balance: '742.50', currency: 'USD' }],
  },
  {
    id: '9a8b7c6d-5e4f-4321-8765-43210fedcba9',
    label: 'Cash',
    currency: 'USD',
    available: '412.90',
    balance: '412.90',
    normalized: [{ available: '412.90', balance: '412.90', currency: 'USD' }],
  },
  {
    id: 'aaaa1111-bbbb-4ccc-dddd-eeeeffff0000',
    label: 'BAT card',
    currency: 'BAT',
    // Emptied months ago. Uphold keeps the card; we drop it without comment.
    available: '0.00',
    balance: '0.00',
    normalized: [{ available: '0.00', balance: '0.00', currency: 'USD' }],
  },
  {
    id: 'ffff0000-9999-4888-7777-666655554444',
    label: 'Mystery',
    // Not in the asset catalogue and carrying no USD valuation — the only
    // combination this adapter refuses to guess at.
    currency: 'ZZZ',
    available: '10.00',
    balance: '10.00',
    normalized: [],
  },
];
