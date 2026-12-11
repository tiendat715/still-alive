// Builds data/snapshot.json: a cross-sectional survival study of Solana token launches.
// For each launch venue and each age bucket we sample pools created in a 24h window
// that many days ago, then check whether those tokens are still alive today.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

const KEY = process.env.COINGECKO_API_KEY;
if (!KEY) { console.error('COINGECKO_API_KEY missing (see .env.example)'); process.exit(1); }

const BASE = 'https://pro-api.coingecko.com/api/v3';
const OUT = path.resolve('data/snapshot.json');
const RAW_DIR = path.resolve('data/raw');
const PAGES = Number(process.env.SNAPSHOT_PAGES || 10);       // 20 pools per page
const ENRICH = process.env.SNAPSHOT_ENRICH !== '0';          // per-token info (gt_score, dev holding, socials)
const CONCURRENCY = Number(process.env.SNAPSHOT_CONCURRENCY || 4);
const FROM_RAW = process.argv.includes('--from-raw');          // reclassify the latest data/raw dump; only ~100 cheap calls
// "Alive" needs real demand and real liquidity. Demand: $100 traded by 5+ wallets in 24h (dust pools keep bot pings
// with cents of volume). Liquidity: $1k in a DEX pool; a bonding curve reports a virtual reserve (~$1-2k from the first
// second on Pump.fun), so a token still on its curve must instead be worth $10k+, well above the ~$5k a fresh curve starts at.
const ALIVE_RESERVE_USD = 1000;
const ALIVE_VOLUME_USD = 100;
const MIN_TRADERS = 5;
const CURVE_MIN_FDV_USD = 10000;
const INSTANT_GRADUATION_MS = 60_000;

const VENUES = [
  { id: 'pump-fun', name: 'Pump.fun', kind: 'launchpad' },
  { id: 'raydium-launchlab', name: 'Raydium LaunchLab', kind: 'launchpad' },
  { id: 'meteora-dbc', name: 'Meteora DBC', kind: 'launchpad' },
  { id: 'raydium', name: 'Raydium AMM', kind: 'direct' },
  { id: 'meteora-damm-v2', name: 'Meteora DAMM v2', kind: 'direct' },
  { id: 'orca', name: 'Orca', kind: 'direct' },
];
const AGES_DAYS = [1, 3, 7, 14, 30, 60];

let calls = 0;
async function cg(pathname, params = {}) {
  const url = new URL(BASE + pathname);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  for (let attempt = 0; attempt < 6; attempt++) {
    calls++;
    const res = await fetch(url, { headers: { 'x-cg-pro-api-key': KEY, accept: 'application/json' } });
    if (res.status === 429 || res.status >= 500) {
      const wait = 1500 * (attempt + 1);
      console.log(`  ${res.status} on ${pathname} -> retry in ${wait}ms`);
      await new Promise(r => setTimeout(r, wait));
      continue;
    }
    if (!res.ok) throw new Error(`${res.status} ${pathname} ${await res.text()}`);
    return res.json();
  }
  throw new Error(`gave up on ${pathname}`);
}

async function pmap(items, fn, limit = CONCURRENCY) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx], idx); }
  }));
  return out;
}

const num = v => (v == null ? null : Number(v));
const median = arr => {
  const a = arr.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

function poolRow(p) {
  const a = p.attributes;
  const tx = a.transactions?.h24 || {};
  return {
    pool: a.address,
    token: p.relationships.base_token.data.id.replace('solana_', ''),
    quote: p.relationships.quote_token.data.id.replace('solana_', ''),
    dex: p.relationships.dex.data.id,
    name: a.name,
    created: a.pool_created_at,
    reserve: num(a.reserve_in_usd),
    fdv: num(a.fdv_usd),
    vol24: num(a.volume_usd?.h24),
    tx24: (tx.buys || 0) + (tx.sells || 0),
    traders24: tx.unique_traders ?? null,
    chg24: num(a.price_change_percentage?.h24),
  };
}

async function samplePools(venue, ageDays) {
  const rows = [];
  for (let page = 1; page <= PAGES; page++) {
    const r = await cg('/onchain/pools/megafilter', {
      networks: 'solana', dexes: venue.id, sort: 'pool_created_at_desc',
      pool_created_hour_min: ageDays * 24, pool_created_hour_max: ageDays * 24 + 24, page,
    });
    const data = r.data || [];
    rows.push(...data.map(poolRow));
    if (data.length < 20) break;
  }
  // one row per token (a token can have several pools in the window; keep the deepest)
  const byToken = new Map();
  for (const row of rows) {
    const prev = byToken.get(row.token);
    if (!prev || (row.reserve || 0) > (prev.reserve || 0)) byToken.set(row.token, row);
  }
  return [...byToken.values()];
}

async function enrichTokens(rows, withInfo) {
  const addrs = [...new Set(rows.map(r => r.token))];
  const launch = new Map();
  for (const group of chunk(addrs, 30)) {
    const r = await cg(`/onchain/networks/solana/tokens/multi/${group.join(',')}`);
    for (const t of r.data || []) {
      const a = t.attributes;
      launch.set(a.address, {
        launchpad: a.launchpad_details || null,
        price: num(a.price_usd), tokenFdv: num(a.fdv_usd), tokenReserve: num(a.total_reserve_in_usd), tokenVol24: num(a.volume_usd?.h24),
        topPool: t.relationships?.top_pools?.data?.[0]?.id?.replace('solana_', '') || null,
      });
    }
  }
  const info = new Map();
  if (withInfo) {
    await pmap(addrs, async addr => {
      try {
        const r = await cg(`/onchain/networks/solana/tokens/${addr}/info`);
        const a = r.data.attributes;
        info.set(addr, {
          symbol: a.symbol, image: a.image_url || null,
          gtScore: num(a.gt_score), mintAuth: a.mint_authority, freezeAuth: a.freeze_authority,
          honeypot: a.is_honeypot, devHold: num(a.developer_holding_percentage),
          holders: a.holders?.count ?? null,
          social: !!(a.twitter_handle || a.telegram_handle || (a.websites && a.websites.length)),
          twitter: a.twitter_handle || null, telegram: a.telegram_handle || null,
          website: a.websites?.[0] || null,
        });
      } catch (e) { info.set(addr, null); }
    });
  }
  return { launch, info };
}

async function migratedPoolMetrics(addresses) {
  const out = new Map();
  for (const group of chunk([...new Set(addresses)], 30)) {
    const r = await cg(`/onchain/networks/solana/pools/multi/${group.join(',')}`);
    for (const p of r.data || []) {
      const a = p.attributes; const tx = a.transactions?.h24 || {};
      out.set(a.address, {
        pool: a.address, dex: p.relationships.dex.data.id, reserve: num(a.reserve_in_usd), fdv: num(a.fdv_usd),
        vol24: num(a.volume_usd?.h24), tx24: (tx.buys || 0) + (tx.sells || 0), traders24: tx.unique_traders ?? null,
        locked: num(a.locked_liquidity_percentage),
      });
    }
  }
  return out;
}

function liveMetrics(row) {
  const m = row.migrated || row;
  return {
    reserve: Math.max(m.reserve || 0, row.tokenReserve || 0),
    vol24: Math.max(m.vol24 || 0, row.tokenVol24 || 0),
    tx24: m.tx24 || 0,
    traders24: m.traders24 ?? null,
    fdv: m.fdv ?? row.fdv,
    pool: m.pool || row.pool,
    onCurve: row.venueKind === 'launchpad' && !row.graduated,
  };
}

function isAlive(m) {
  const wallets = m.traders24 != null ? m.traders24 : m.tx24;
  const demand = m.vol24 >= ALIVE_VOLUME_USD && wallets >= MIN_TRADERS;
  const liquidity = m.onCurve ? (m.fdv || 0) >= CURVE_MIN_FDV_USD : m.reserve >= ALIVE_RESERVE_USD;
  return demand && liquidity;
}

function classify(row) {
  const m = liveMetrics(row);
  const alive = isAlive(m);
  if (row.graduated) return alive ? 'graduated_alive' : 'graduated_dead';
  if (alive) return 'alive';
  if (m.tx24 > 0 || m.vol24 > 0) return 'zombie';
  return 'dead';
}

function summarize(rows, excluded = 0) {
  const n = rows.length;
  const count = s => rows.filter(r => r.status === s).length;
  const survivors = rows.filter(r => r.status === 'alive' || r.status === 'graduated_alive');
  const liveReserve = r => liveMetrics(r).reserve;
  const buckets = { '<1k': 0, '1k-10k': 0, '10k-100k': 0, '100k-1M': 0, '>1M': 0 };
  for (const r of rows) {
    const v = liveReserve(r);
    buckets[v < 1e3 ? '<1k' : v < 1e4 ? '1k-10k' : v < 1e5 ? '10k-100k' : v < 1e6 ? '100k-1M' : '>1M']++;
  }
  return {
    n, migrations_excluded: excluded,
    alive: count('alive'), graduated_alive: count('graduated_alive'), graduated_dead: count('graduated_dead'),
    zombie: count('zombie'), dead: count('dead'),
    survival_rate: n ? survivors.length / n : null,
    activity_rate: n ? rows.filter(r => liveMetrics(r).tx24 > 0).length / n : null,
    graduation_rate: n ? rows.filter(r => r.graduated).length / n : null,
    instant_graduations: rows.filter(r => r.instant).length,
    median_reserve_survivors: median(survivors.map(liveReserve)),
    median_fdv_survivors: median(survivors.map(r => liveMetrics(r).fdv)),
    total_reserve_survivors: survivors.reduce((s, r) => s + liveReserve(r), 0),
    reserve_buckets: buckets,
    top: survivors.sort((a, b) => liveReserve(b) - liveReserve(a)).slice(0, 5)
      .map(r => ({ name: r.name, symbol: r.symbol || null, image: r.image || null, token: r.token, pool: liveMetrics(r).pool, reserve: liveReserve(r), fdv: liveMetrics(r).fdv })),
  };
}

function predictorTable(rows, keyFn, labels) {
  const groups = {};
  for (const r of rows) {
    const k = keyFn(r);
    if (k == null) continue;
    groups[k] ??= { n: 0, survived: 0 };
    groups[k].n++;
    if (r.status === 'alive' || r.status === 'graduated_alive') groups[k].survived++;
  }
  return labels.filter(l => groups[l]).map(l => ({ label: l, n: groups[l].n, survival_rate: groups[l].survived / groups[l].n }));
}

function loadRaw() {
  const files = fs.readdirSync(RAW_DIR).filter(f => f.startsWith('rows-')).sort();
  if (!files.length) throw new Error('no data/raw/rows-*.json to recompute from');
  const rows = JSON.parse(fs.readFileSync(path.join(RAW_DIR, files.at(-1))));
  console.log(`recomputing from ${files.at(-1)} (${rows.length} rows)`);
  const cohorts = [];
  for (const venue of VENUES) for (const age of AGES_DAYS) {
    cohorts.push({ venue: venue.id, venueName: venue.name, kind: venue.kind, ageDays: age, rows: rows.filter(r => r.venue === venue.id && r.ageDays === age) });
  }
  return { cohorts, allRows: rows };
}

async function main() {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const t0 = Date.now();
  let cohorts = [], allRows = [];

  if (FROM_RAW) {
    ({ cohorts, allRows } = loadRaw());
  } else {
    for (const venue of VENUES) {
      for (const age of AGES_DAYS) {
        process.stdout.write(`[${venue.id} ${age}d] sampling... `);
        const rows = await samplePools(venue, age);
        console.log(`${rows.length} tokens`);
        for (const r of rows) { r.venue = venue.id; r.venueKind = venue.kind; r.ageDays = age; }
        cohorts.push({ venue: venue.id, venueName: venue.name, kind: venue.kind, ageDays: age, rows });
        allRows.push(...rows);
      }
    }
  }

  const withInfo = ENRICH && !FROM_RAW;
  console.log(`enriching ${allRows.length} tokens (token info: ${withInfo})...`);
  const { launch, info } = await enrichTokens(allRows, withInfo);
  for (const r of allRows) {
    const l = launch.get(r.token);
    r.graduated = !!l?.launchpad?.completed;
    r.graduatedAt = l?.launchpad?.completed_at || null;
    r.gradPct = l?.launchpad?.graduation_percentage ?? null;
    r.migratedPool = l?.launchpad?.migrated_destination_pool_address || null;
    r.tokenReserve = l?.tokenReserve ?? null;
    r.tokenVol24 = l?.tokenVol24 ?? null;
    r.instant = !!(r.graduatedAt && r.created && Date.parse(r.graduatedAt) - Date.parse(r.created) < INSTANT_GRADUATION_MS);
    Object.assign(r, info.get(r.token) || {});
  }
  const migrated = await migratedPoolMetrics(allRows.filter(r => r.migratedPool).map(r => r.migratedPool));
  for (const r of allRows) { r.migrated = r.migratedPool ? migrated.get(r.migratedPool) || null : null; r.status = classify(r); }

  // A "direct" DEX cohort must not contain launchpad graduates: their Raydium/DAMM pool is a migration, not a launch.
  for (const c of cohorts) {
    if (c.kind !== 'direct') continue;
    const keep = c.rows.filter(r => !r.graduated);
    c.excluded = c.rows.length - keep.length;
    c.rows = keep;
  }
  const studyRows = cohorts.flatMap(c => c.rows);

  const launchpadRows = studyRows.filter(r => r.venueKind === 'launchpad' && r.ageDays >= 3);
  const snapshot = {
    generated_at: new Date().toISOString(),
    params: { pages: PAGES, alive_reserve_usd: ALIVE_RESERVE_USD, alive_volume_usd: ALIVE_VOLUME_USD, min_traders: MIN_TRADERS, curve_min_fdv_usd: CURVE_MIN_FDV_USD, instant_graduation_s: INSTANT_GRADUATION_MS / 1000, ages_days: AGES_DAYS, enriched: ENRICH },
    venues: VENUES,
    cohorts: cohorts.map(c => ({ venue: c.venue, venueName: c.venueName, kind: c.kind, ageDays: c.ageDays, ...summarize(c.rows, c.excluded || 0) })),
    predictors: ENRICH ? {
      basis: `launchpad tokens aged ≥3 days (n=${launchpadRows.length})`,
      social: predictorTable(launchpadRows, r => (r.social == null ? null : r.social ? 'has socials' : 'no socials'), ['has socials', 'no socials']),
      dev_holding: predictorTable(launchpadRows, r => (r.devHold == null ? null : r.devHold === 0 ? '0%' : r.devHold < 5 ? '0-5%' : r.devHold < 20 ? '5-20%' : '>20%'), ['0%', '0-5%', '5-20%', '>20%']),
      gt_score: predictorTable(launchpadRows, r => (r.gtScore == null ? null : r.gtScore < 20 ? '<20' : r.gtScore < 40 ? '20-40' : r.gtScore < 60 ? '40-60' : '60+'), ['<20', '20-40', '40-60', '60+']),
      mint_authority: predictorTable(launchpadRows, r => (r.mintAuth == null ? null : r.mintAuth === 'no' ? 'revoked' : 'active'), ['revoked', 'active']),
    } : null,
    tokens: studyRows.map(r => {
      const m = liveMetrics(r);
      return {
        token: r.token, pool: m.pool, venue: r.venue, ageDays: r.ageDays, name: r.name, symbol: r.symbol || null, image: r.image || null,
        created: r.created, status: r.status, reserve: m.reserve, fdv: m.fdv, vol24: m.vol24, tx24: m.tx24, traders24: m.traders24,
        graduated: r.graduated, instant: r.instant, gradPct: r.gradPct, migratedPool: r.migratedPool,
        gtScore: r.gtScore ?? null, devHold: r.devHold ?? null, social: r.social ?? null, mintAuth: r.mintAuth ?? null, holders: r.holders ?? null,
      };
    }),
    api_calls: calls,
  };
  fs.writeFileSync(OUT, JSON.stringify(snapshot));
  if (!FROM_RAW) fs.writeFileSync(path.join(RAW_DIR, `rows-${Date.now()}.json`), JSON.stringify(allRows));
  console.log(`done: ${studyRows.length} tokens in study (${allRows.length} sampled), ${calls} API calls, ${((Date.now() - t0) / 1000).toFixed(0)}s -> ${OUT}`);
  for (const c of snapshot.cohorts) console.log(`  ${c.venueName.padEnd(18)} ${String(c.ageDays).padStart(2)}d n=${String(c.n).padStart(3)} survival=${c.survival_rate == null ? '-' : (c.survival_rate * 100).toFixed(1) + '%'} graduated=${(c.graduation_rate * 100).toFixed(1)}% instant=${c.instant_graduations}`);
}

main().catch(e => { console.error(e); process.exit(1); });
