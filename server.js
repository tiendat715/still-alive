import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';

const KEY = process.env.COINGECKO_API_KEY;
if (!KEY) console.warn('COINGECKO_API_KEY missing (copy .env.example to .env): serving the committed snapshot only, live features disabled');
const PORT = Number(process.env.PORT || 3000);
const RPC = process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';
const CG = 'https://pro-api.coingecko.com/api/v3';
const SNAPSHOT = path.resolve('data/snapshot.json');

// Only these Coingecko paths can be reached through the proxy, and only these RPC methods through the relay.
const ALLOWED = [/^\/onchain\//, /^\/simple\/price$/, /^\/coins\//, /^\/search\/trending$/];
const RPC_METHODS = new Set(['getTokenAccountsByOwner', 'getBalance', 'getHealth']);
const cache = new Map();
const TTL_MS = 60_000;
const RATE_LIMIT = 120; // requests per minute per client across proxy + relay
const hits = new Map();

function limited(req, res) {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const stamps = (hits.get(ip) || []).filter(t => t > now - 60_000);
  if (stamps.length >= RATE_LIMIT) { res.status(429).json({ error: 'slow down: 120 requests per minute' }); return true; }
  stamps.push(now); hits.set(ip, stamps);
  return false;
}

const app = express();
app.use(express.json({ limit: '200kb' }));
app.use(express.static('public'));

app.get('/api/config', (_req, res) => res.json({ rpc: RPC, live: !!KEY }));

app.get('/api/snapshot', (_req, res) => {
  if (!fs.existsSync(SNAPSHOT)) return res.status(404).json({ error: 'no snapshot yet: run `npm run snapshot`' });
  res.sendFile(SNAPSHOT);
});

app.get('/api/cg/*', async (req, res) => {
  if (!KEY) return res.status(503).json({ error: 'live data needs COINGECKO_API_KEY in .env' });
  const sub = '/' + req.params[0];
  if (!ALLOWED.some(rx => rx.test(sub))) return res.status(403).json({ error: 'path not allowed' });
  const url = new URL(CG + sub);
  for (const [k, v] of Object.entries(req.query)) url.searchParams.set(k, String(v));
  const key = url.toString();
  const hit = cache.get(key);
  if (hit && hit.t > Date.now() - TTL_MS) return res.json(hit.body);
  if (limited(req, res)) return;
  try {
    const r = await fetch(url, { headers: { 'x-cg-pro-api-key': KEY, accept: 'application/json' } });
    const text = await r.text();
    let body;
    try { body = JSON.parse(text); } catch { body = { error: `upstream ${r.status}: ${text.slice(0, 200)}` }; }
    if (r.ok) cache.set(key, { t: Date.now(), body });
    else console.warn(`coingecko ${r.status} ${sub}`);
    res.status(r.ok ? 200 : r.status).json(body);
  } catch (e) {
    console.warn(`coingecko fetch failed ${sub}: ${e.message}`);
    res.status(502).json({ error: String(e) });
  }
});

// Solana JSON-RPC relay (read-only methods) so the browser never needs a CORS-enabled RPC.
app.post('/api/rpc', async (req, res) => {
  if (!RPC_METHODS.has(req.body?.method)) return res.status(403).json({ error: 'method not allowed' });
  if (limited(req, res)) return;
  try {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req.body) });
    res.status(r.status).json(await r.json());
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.listen(PORT, () => console.log(`still-alive on http://localhost:${PORT}${KEY ? '' : ' (snapshot only)'}`));
