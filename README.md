# Still alive?

**How many Solana tokens are still alive 1, 7, 30 and 60 days after launch — by launchpad, and what the survivors had in common.**

A dashboard built for the [Long Tail hackathon](https://superteam.fun/earn/hackathon/long-tail) (Analytics, Data & Media track). Data provided by [Coingecko](https://www.coingecko.com/en/api/).

![Survival curves by launchpad](docs/hero-and-curves.png)

![Where the launches ended up](docs/outcomes.png)

![What the survivors had at launch](docs/predictors.png)

![Check a wallet's bags](docs/wallet.png)

## What it shows

1. **Survival curves** — share of launches still alive at 1, 3, 7, 14, 30 and 60 days, for Pump.fun, Raydium LaunchLab and Meteora DBC, with pools opened directly on Raydium / Meteora DAMM v2 / Orca as context.
2. **Outcomes** — for any age, how a cohort split into alive, graduated-but-dead, dust activity and dead, plus the biggest survivors.
3. **What predicts survival** — survival rate by socials at launch, developer holding, GeckoTerminal score and mint authority.
4. **Live launch pulse** — launches per hour on each launchpad right now and how many got a single buyer.
5. **Check a token** — paste a mint: current status under the same rule, its launch venue, price path since launch, and where it sits in its cohort.
6. **Check a wallet** — paste an address or connect Phantom: every token the wallet holds, classified alive or dead, with the share of the bag that is still tradable.
7. **One-line summary** — a copyable sentence with the headline numbers for posting.

## Run it

Requires Node 20+ and a Coingecko API key (Analyst plan or higher: the onchain megafilter endpoint is used).

```bash
git clone https://github.com/tiendat715/still-alive
cd still-alive
npm install
cp .env.example .env        # put your COINGECKO_API_KEY in .env
npm start                   # http://localhost:3000
```

A snapshot (`data/snapshot.json`) ships in the repo so the dashboard renders immediately. To rebuild it with fresh data (about 10 minutes, ~3,000 API calls at the default 10 pages per cohort):

```bash
npm run snapshot
# options: SNAPSHOT_PAGES=5 (fewer pools per cohort), SNAPSHOT_ENRICH=0 (skip per-token info, much faster)
node scripts/snapshot.js --from-raw   # re-judge the last sample with today's prices/volumes: ~100 calls, under a minute
```

## How Coingecko API is used

Everything in the dashboard comes from Coingecko's onchain (GeckoTerminal) endpoints on the `solana` network:

| Endpoint | Used for |
|---|---|
| `GET /onchain/pools/megafilter` | Sampling pools by DEX and by pool age (`pool_created_hour_min/max`), the backbone of every cohort; live launch pulse |
| `GET /onchain/networks/solana/tokens/multi/{addresses}` | Launchpad details (graduated, migrated pool), price, FDV, total reserve for up to 30 tokens per call; wallet checker |
| `GET /onchain/networks/solana/tokens/{address}/info` | GT score, mint/freeze authority, developer holding, socials, holder count — the "what predicts survival" panel and token lookup |
| `GET /onchain/networks/solana/pools/multi/{addresses}` | Liquidity, volume and trades of the pools graduates migrated to |
| `GET /onchain/networks/solana/tokens/{address}/pools` | All pools of a token in the lookup |
| `GET /onchain/networks/solana/pools/{address}/ohlcv/{timeframe}` | Price path since launch in the lookup |

The browser never sees the API key: `server.js` proxies a whitelist of `/onchain/*` paths with a 60-second cache and a per-client rate limit. Without a key the server still serves the committed snapshot; only the live panels need one.

## How Solana is used

- Every number is about Solana onchain markets: pools, DEXes and launchpads on the `solana` network.
- The wallet checker connects a Phantom wallet (or takes a pasted address), reads token accounts over Solana JSON-RPC (`getTokenAccountsByOwner`, Token and Token-2022 programs), and classifies up to 150 mints held. The RPC is relayed by `server.js` (read-only methods only) and configurable with `SOLANA_RPC`.
- Token and pool links open on GeckoTerminal and Solscan.

## Method

- **Cohorts.** For each venue and each age the snapshot asks the megafilter for pools created in the 24-hour window that many days ago, newest first, up to 200 pools. Several pools of the same token keep only the deepest. Recent windows return full samples that include dead pools. Older windows thin out (Pump.fun returns under 100 pools at 60 days against thousands launched that day), and the pools still indexed are likelier to have seen activity, so survival from 14 days on should be read as an upper bound.
- **Alive.** Real demand and real liquidity, judged today. Demand: at least $100 traded by at least 5 distinct wallets in the last 24 hours (dust pools keep bot pings with cents of volume). Liquidity: at least $1,000 in a DEX pool; a bonding curve reports a *virtual* reserve (about $1–2k on Pump.fun from the first second), so a token still on its curve must instead be worth at least $10,000, well above the ~$5k a fresh curve starts at. Graduated tokens are judged on the pool they migrated to; volume is the larger of that pool's and the token's total.
- **Instant graduations.** A graduation completed within 60 seconds of pool creation is flagged: on Meteora DBC most "graduations" are bundled migrations at launch, not demand, which is why that launchpad shows a high graduation rate and a near-zero survival rate.
- **Direct DEX pools.** Launchpad graduates are removed from the Raydium / DAMM v2 / Orca cohorts, so a migration is not counted as a launch. Those cohorts are not all new tokens, which is why they are shown as context, not as launchpads.
- **Snapshot, not panel.** Each age is a different sample of tokens taken on the same day, so the curves are cross-sectional. Sample sizes are printed everywhere.

## Layout

```
server.js            Express: static site, Coingecko proxy, Solana RPC relay
scripts/snapshot.js  Builds data/snapshot.json (cohorts, outcomes, predictors, token list)
public/              index.html, app.js, style.css — no build step, hand-drawn SVG charts
data/snapshot.json   Latest snapshot, committed
```

## License

MIT
