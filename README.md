# hawkfolio

*Your view from above.* Hawkfolio is a unified portfolio tracker for crypto, stocks and NFTs. It aims to make wealth easy to read by showing everything you own in one place, with charts and plain-language summaries instead of raw tables.

> Status: personal project, work in progress. Nothing here is financial, tax or legal advice.

## Screenshots

Captured from a local run with invented demo data only (no real wallets, exchange accounts, balances or API keys).

![Net worth overview](docs/screenshots/dashboard.png)

| Allocation | Asset detail |
| --- | --- |
| ![Allocation rings](docs/screenshots/allocation.png) | ![Asset detail](docs/screenshots/asset.png) |

| Add a holding | Wallets (watch-only) |
| --- | --- |
| ![Add a holding](docs/screenshots/add-holding.png) | ![Wallets](docs/screenshots/wallets.png) |

## Features

- One net-worth view across wallets, exchanges and manual holdings
- Wallet reading for XRP Ledger, Ethereum, Flare, XPR Network and Bitcoin (addresses and xpub/ypub/zpub keys), read-only
- DeFi positions (liquidity pools, staking, lending, farming) with plain-language notes and action items
- NFT gallery across chains
- Exchange connections (Coinbase and Uphold, read-only OAuth) with an optional mock mode for demos
- Cost basis, profit and loss, a history timeline and CSV export
- Allocation views, milestones and optional email alerts
- Multi-currency display
- Accounts with email sign-up, two-factor authentication and encrypted stored credentials

## Tech stack

- [Modelence](https://modelence.com) full-stack TypeScript framework (server, auth, database access)
- React 19, React Router, TanStack Query
- Tailwind CSS v4
- MongoDB (through Modelence)
- Vitest for tests

## Setup

Requirements: Node.js 20 or newer and a Modelence project (which supplies the database and runtime settings).

```bash
cd app
npm ci
cp .env.example .env     # then fill in your own values
npm run dev              # local development server
npm run build            # production build
npm test                 # unit tests
```

The application code lives in `app/`.

## Configuration

Nothing is required to be filled in to read public chain data, but features that call third-party services need their own keys. See `app/.env.example` for the full list of settings, all blank. The settings are defined in `app/src/server/portfolio/index.ts`. Secrets are set per environment in your Modelence project, never in code. Stored exchange credentials are encrypted with a key you generate yourself.

## Tests

`npm test` (run inside `app/`) runs the Vitest suite, which uses fixtures and mocks and makes no live calls. `npx tsc --noEmit` type-checks the project.

## Notes

- **Modelence version:** `package.json` allows `^0.22.0` and the lockfile pins 0.22.0. Newer Modelence CLI versions exist, so check compatibility before upgrading.
- **Screenshots:** taken from a local run with demo data; see `docs/screenshots/README.md` for how they were made.

## License

All rights reserved. The source is published for viewing only: you may read it, but you may not copy, modify, distribute or use it without prior written permission. See [LICENSE](LICENSE).
