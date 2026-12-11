const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (v, d = 0) => (v == null ? '–' : (v * 100).toFixed(d) + '%');
const usd = v => (v == null ? '–' : v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? '$' + (v / 1e3).toFixed(1) + 'k' : '$' + Number(v).toFixed(v < 1 ? 4 : 2));
const short = a => a.slice(0, 4) + '…' + a.slice(-4);
const ALIVE_RESERVE = 1000, ALIVE_VOLUME = 100, MIN_TRADERS = 5, CURVE_MIN_FDV = 10000;
const MIN_N = 20; // cohorts smaller than this are listed in tables but not drawn on the curve
const LAUNCHPAD_COLORS = { 'pump-fun': 'var(--series-1)', 'raydium-launchlab': 'var(--series-2)', 'meteora-dbc': 'var(--series-3)' };
const STATUS_META = {
  alive: { label: 'Alive', cls: 'sw-alive', color: 'var(--alive)' },
  graduated_alive: { label: 'Alive (graduated)', cls: 'sw-alive', color: 'var(--alive)' },
  graduated_dead: { label: 'Graduated, then died', cls: 'sw-graddead', color: 'var(--graddead)' },
  zombie: { label: 'Dust activity', cls: 'sw-dust', color: 'var(--dust)' },
  dead: { label: 'Dead', cls: 'sw-dead', color: 'var(--dead)' },
};

const cg = (path, params = {}) => {
  const u = new URL('/api/cg' + path, location.origin);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return fetch(u).then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j?.errors?.[0]?.title || j?.error || r.statusText); return j; });
};

// ---------- tooltip ----------
const tip = $('#tooltip');
function showTip(html, x, y) {
  tip.innerHTML = html; tip.hidden = false;
  const r = tip.getBoundingClientRect();
  const left = Math.min(x + 14, innerWidth - r.width - 8);
  const top = Math.min(y + 14, innerHeight - r.height - 8);
  tip.style.left = left + 'px'; tip.style.top = top + 'px';
}
const hideTip = () => { tip.hidden = true; };

// ---------- state ----------
let SNAP = null;
let showDirect = false;
let selectedAge = 7;
let curveMetric = 'survival_rate'; // or 'activity_rate'
const CURVE_METRICS = { survival_rate: 'Alive', activity_rate: 'Still trading' };

async function init() {
  try {
    SNAP = await fetch('/api/snapshot').then(r => { if (!r.ok) throw new Error('No snapshot yet. Run `npm run snapshot`.'); return r.json(); });
  } catch (e) {
    $('#hero-line').textContent = e.message;
    return;
  }
  renderHero();
  renderCurves();
  renderAgeChips();
  renderOutcomes();
  renderPredictors();
  renderMethodMeta();
  loadPulse();
  document.querySelectorAll('[data-table-for]').forEach(btn => btn.addEventListener('click', () => {
    const t = $('#' + btn.dataset.tableFor + '-table');
    t.hidden = !t.hidden; btn.textContent = t.hidden ? 'Table' : 'Hide table';
  }));
  $('#toggle-direct').addEventListener('change', e => { showDirect = e.target.checked; renderCurves(); });
  $('#pulse-refresh').addEventListener('click', loadPulse);
}

const cohort = (venue, age) => SNAP.cohorts.find(c => c.venue === venue && c.ageDays === age);
const launchpads = () => SNAP.venues.filter(v => v.kind === 'launchpad');
const directs = () => SNAP.venues.filter(v => v.kind === 'direct');

// ---------- hero ----------
// "5 in 100", "1 in 200", or "none of 48" — whichever reads most naturally for the rate.
function frac(c) {
  const r = c.survival_rate;
  if (!r) return c.n >= 100 ? `under 1 in ${c.n}` : `none of ${c.n} sampled`;
  if (r < 0.01) return `1 in ${Math.round(1 / r)}`;
  return `${Math.max(1, Math.round(r * 100))} in 100`;
}
function headline() {
  return launchpads().map((v, i) => {
    const c = cohort(v.id, 7);
    return c && c.n ? { v, i, c, p: frac(c) } : null;
  }).filter(Boolean);
}
function renderHero() {
  const parts = headline();
  if (!parts.length) { $('#hero-line').textContent = 'The snapshot has no launchpad cohorts.'; return; }
  const top = parts[0], rest = parts.slice(1);
  const only = top.c.survival_rate && top.c.survival_rate < 0.02 ? 'only ' : '';
  const html = `A week after launch, ${only}<span class="num s${top.i + 1}">${esc(top.p)}</span> ${esc(top.v.name)} tokens ${top.c.survival_rate && top.c.survival_rate < 0.01 ? 'is' : 'are'} still alive.` +
    (rest.length ? ` ${rest.map(r => `${esc(r.v.name)}: <span class="num s${r.i + 1}">${esc(r.p)}</span>`).join(', ')}.` : '');
  $('#hero-line').innerHTML = html;
  const m30 = launchpads().map(v => ({ v, c: cohort(v.id, 30) })).filter(x => x.c && x.c.n >= MIN_N);
  const d1 = launchpads().map(v => ({ v, c: cohort(v.id, 1) })).filter(x => x.c && x.c.n);
  const sub = [];
  if (d1.length) sub.push(`After one day: ${d1.map(x => `${x.v.name} ${pct(x.c.survival_rate)}`).join(', ')}.`);
  if (m30.length) sub.push(`After 30 days: ${m30.map(x => `${x.v.name} ${pct(x.c.survival_rate)} (n=${x.c.n})`).join(', ')}.`);
  for (const c of SNAP.cohorts.filter(c => c.kind === 'launchpad' && c.ageDays === 1 && c.n >= MIN_N && c.instant_graduations / c.n >= 0.25)) {
    sub.push(`${c.venueName}: ${pct(c.instant_graduations / c.n)} of launches "graduate" within a minute of creation, yet ${pct(1 - c.survival_rate, 1)} are dead a day later.`);
  }
  sub.push(`Snapshot taken ${new Date(SNAP.generated_at).toUTCString().replace(':00 GMT', ' UTC')}.`);
  $('#hero-sub').textContent = sub.join(' ');

  const text = `Still alive? Of Solana tokens launched 7 days ago, ${parts.map(p => `${p.p} on ${p.v.name}`).join(', ')} are still alive today (real trades, real liquidity). Data: Coingecko API. ${location.origin}`;
  $('#share-btn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text); $('#share-hint').textContent = 'Copied.'; } catch { $('#share-hint').textContent = text; }
  });
  $('#share-x').href = 'https://x.com/intent/post?text=' + encodeURIComponent(text);
}

// ---------- survival curves ----------
function renderCurves() {
  const ages = SNAP.params.ages_days;
  const series = [
    ...launchpads().map((v, i) => ({ id: v.id, name: v.name, color: `var(--series-${i + 1})`, context: false })),
    ...(showDirect ? directs().map(v => ({ id: v.id, name: v.name, color: 'var(--context)', context: true })) : []),
  ].map(s => ({ ...s, points: ages.map(a => { const c = cohort(s.id, a); const n = c ? c.n : 0; return { age: a, rate: n >= MIN_N ? c[curveMetric] : null, raw: n ? c[curveMetric] : null, n }; }) }));
  const chips = $('#metric-chips');
  chips.innerHTML = Object.entries(CURVE_METRICS).map(([k, l]) => `<button class="chip" role="tab" aria-selected="${k === curveMetric}" data-metric="${k}">${l}</button>`).join('');
  chips.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => { curveMetric = b.dataset.metric; renderCurves(); }));
  $('#curves-title').textContent = curveMetric === 'survival_rate' ? 'Share of launches still alive, by days since launch' : 'Share of launches with any trade in the last 24 hours, by days since launch';

  const W = 960, H = 360, L = 48, R = 150, T = 16, B = 40;
  const maxRate = Math.max(0.05, ...series.flatMap(s => s.points.map(p => p.rate || 0)));
  const step = maxRate > 0.5 ? 0.25 : maxRate > 0.2 ? 0.1 : 0.05;
  const yMax = Math.min(1, Math.ceil((maxRate * 1.08) / step) * step);
  const x = i => L + (i / (ages.length - 1)) * (W - L - R);
  const y = r => T + (1 - r / yMax) * (H - T - B);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Survival curves by venue">`;
  for (let g = 0; g <= yMax + 1e-9; g += step) {
    svg += `<line class="grid-line" x1="${L}" x2="${W - R}" y1="${y(g)}" y2="${y(g)}"/>`;
    svg += `<text x="${L - 8}" y="${y(g) + 4}" text-anchor="end" class="tabular">${Math.round(g * 100)}%</text>`;
  }
  svg += `<line class="axis-line" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>`;
  ages.forEach((a, i) => { svg += `<text x="${x(i)}" y="${H - B + 20}" text-anchor="middle">${a}d</text>`; });
  svg += `<text x="${(L + W - R) / 2}" y="${H - 4}" text-anchor="middle">days since the pool was created</text>`;
  const labelYs = [];
  for (const s of series) {
    const pts = s.points.map((p, i) => (p.rate == null ? null : [x(i), y(p.rate)]));
    let d = '', pen = false;
    pts.forEach(p => { if (!p) { pen = false; return; } d += (pen ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); pen = true; });
    svg += `<path class="series-line${s.context ? ' context' : ''}" d="${d}" stroke="${s.color}"/>`;
    pts.forEach((p, i) => { if (p) svg += `<circle class="marker" cx="${p[0]}" cy="${p[1]}" r="${s.context ? 3 : 4}" fill="${s.color}"/>`; });
    const last = [...pts].reverse().find(Boolean);
    if (last) {
      let ly = last[1];
      while (labelYs.some(v => Math.abs(v - ly) < 16)) ly += 16;
      labelYs.push(ly);
      svg += `<text class="direct-label" x="${W - R + 10}" y="${ly + 4}" fill="${s.context ? 'var(--ink-2)' : 'var(--ink)'}">${esc(s.name)}</text>`;
    }
  }
  ages.forEach((a, i) => { svg += `<rect class="hit" data-i="${i}" x="${x(i) - (W - L - R) / (ages.length - 1) / 2}" y="${T}" width="${(W - L - R) / (ages.length - 1)}" height="${H - T - B}"/>`; });
  svg += `<line class="crosshair" id="curves-xh" x1="0" x2="0" y1="${T}" y2="${y(0)}" visibility="hidden"/></svg>`;
  const el = $('#curves-chart');
  el.innerHTML = svg + `<div class="legend">${series.map(s => `<span><i class="swatch line${s.context ? ' dashed' : ''}" style="${s.context ? '' : 'background:' + s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
  const xh = $('#curves-xh');
  el.querySelectorAll('.hit').forEach(r => {
    r.addEventListener('mousemove', e => {
      const i = Number(r.dataset.i);
      xh.setAttribute('x1', x(i)); xh.setAttribute('x2', x(i)); xh.setAttribute('visibility', 'visible');
      showTip(`<div class="tt-title">${ages[i]} days after launch</div>` + series.map(s => { const p = s.points[i]; return `<div class="tt-row"><span><i class="swatch" style="background:${s.color}"></i>${esc(s.name)}</span><span>${!p.n ? 'no sample' : p.rate == null ? pct(p.raw, 1) + ' · n=' + p.n + ' (too few)' : pct(p.rate, 1) + ' · n=' + p.n}</span></div>`; }).join(''), e.clientX, e.clientY);
    });
    r.addEventListener('mouseleave', () => { xh.setAttribute('visibility', 'hidden'); hideTip(); });
  });
  $('#curves-chart-table').innerHTML = `<table><thead><tr><th>Venue</th>${ages.map(a => `<th class="num">${a}d</th>`).join('')}</tr></thead><tbody>` +
    series.map(s => `<tr><td>${esc(s.name)}</td>${s.points.map(p => `<td class="num${p.rate == null ? ' muted' : ''}">${!p.n ? '–' : pct(p.raw, 1) + ' <span class="muted">(' + p.n + ')</span>'}</td>`).join('')}</tr>`).join('') + '</tbody></table>' +
    `<p class="muted" style="font-size:.85rem">Sample size in brackets. Cohorts under ${MIN_N} tokens are greyed and not drawn on the chart.</p>`;
}

// ---------- outcomes ----------
function renderAgeChips() {
  const el = $('#age-chips');
  el.innerHTML = SNAP.params.ages_days.map(a => `<button class="chip" role="tab" aria-selected="${a === selectedAge}" data-age="${a}">${a}d</button>`).join('');
  el.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => {
    selectedAge = Number(b.dataset.age);
    el.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-selected', c === b));
    renderOutcomes();
  }));
}
function renderOutcomes() {
  const venues = [...launchpads(), ...directs()];
  const rows = venues.map(v => ({ v, c: cohort(v.id, selectedAge) })).filter(x => x.c && x.c.n);
  const parts = c => [
    { key: 'alive', n: c.alive + c.graduated_alive, cls: 'sw-alive', label: 'Alive' },
    { key: 'graddead', n: c.graduated_dead, cls: 'sw-graddead', label: 'Graduated, then died' },
    { key: 'dust', n: c.zombie, cls: 'sw-dust', label: 'Dust activity' },
    { key: 'dead', n: c.dead, cls: 'sw-dead', label: 'Dead' },
  ];
  $('#outcomes-note').textContent = `Tokens whose pool was created ${selectedAge} day${selectedAge > 1 ? 's' : ''} ago, judged today. Graduated means the bonding curve completed and liquidity moved to a DEX pool.`;
  $('#outcomes-chart').innerHTML = rows.map(({ v, c }) => {
    const ps = parts(c);
    return `<div class="stack-row"><div class="name">${esc(v.name)}<span class="n">${v.kind === 'direct' ? 'direct DEX pools · ' : ''}n=${c.n}${c.graduation_rate ? ' · ' + pct(c.graduation_rate) + ' graduated' : ''}${c.instant_graduations ? ' (' + pct(c.instant_graduations / c.n) + ' within 60s of creation)' : ''}</span></div>` +
      `<div class="stack-bar" role="img" aria-label="${ps.map(p => p.label + ' ' + p.n).join(', ')}">${ps.filter(p => p.n).map(p => `<div class="${p.cls}" style="width:${(p.n / c.n * 100).toFixed(2)}%" data-tip="${esc(p.label)}: ${p.n} of ${c.n} (${pct(p.n / c.n, 1)})"></div>`).join('')}</div>` +
      `<div class="pct">${pct(c.survival_rate, 1)}<small>alive</small></div></div>`;
  }).join('') + `<div class="legend">${parts({ alive: 0, graduated_alive: 0, graduated_dead: 0, zombie: 0, dead: 0 }).map(p => `<span><i class="swatch ${p.cls}"></i>${p.label}</span>`).join('')}</div>`;
  $('#outcomes-chart').querySelectorAll('[data-tip]').forEach(d => {
    d.addEventListener('mousemove', e => showTip(esc(d.dataset.tip), e.clientX, e.clientY));
    d.addEventListener('mouseleave', hideTip);
  });
  $('#outcomes-chart-table').innerHTML = `<table><thead><tr><th>Venue</th><th class="num">n</th><th class="num">Alive</th><th class="num">Graduated, died</th><th class="num">Dust</th><th class="num">Dead</th><th class="num">Median liquidity of survivors</th></tr></thead><tbody>` +
    rows.map(({ v, c }) => `<tr><td>${esc(v.name)}</td><td class="num">${c.n}</td><td class="num">${c.alive + c.graduated_alive}</td><td class="num">${c.graduated_dead}</td><td class="num">${c.zombie}</td><td class="num">${c.dead}</td><td class="num">${usd(c.median_reserve_survivors)}</td></tr>`).join('') + '</tbody></table>';

  const tops = rows.filter(r => r.v.kind === 'launchpad' && r.c.top.length);
  $('#survivors').innerHTML = tops.length ? `<h3>Biggest survivors at ${selectedAge} days</h3><table><thead><tr><th>Token</th><th>Venue</th><th class="num">Liquidity</th><th class="num">FDV</th></tr></thead><tbody>` +
    tops.flatMap(({ v, c }) => c.top.slice(0, 3).map(t => `<tr><td>${t.image ? `<img src="${esc(t.image)}" alt="" loading="lazy">` : ''}<a href="https://www.geckoterminal.com/solana/pools/${esc(t.pool)}" target="_blank" rel="noopener">${esc(t.name)}</a></td><td>${esc(v.name)}</td><td class="num">${usd(t.reserve)}</td><td class="num">${usd(t.fdv)}</td></tr>`)).join('') + '</tbody></table>' : '';
}

// ---------- predictors ----------
// Computed in the browser from the token list so the outcome can be switched: "alive" is rare, "still trading" has more signal.
let predictorOutcome = 'trading';
const OUTCOMES = {
  trading: { label: 'Still trading', desc: 'any trade in the last 24 hours', test: t => t.tx24 > 0 },
  alive: { label: 'Alive', desc: 'the full alive rule', test: t => t.status === 'alive' || t.status === 'graduated_alive' },
};
function table(rows, keyFn, labels, test) {
  const g = {};
  for (const r of rows) { const k = keyFn(r); if (k == null) continue; g[k] ??= { n: 0, hit: 0 }; g[k].n++; if (test(r)) g[k].hit++; }
  return labels.filter(l => g[l]).map(l => ({ label: l, n: g[l].n, rate: g[l].hit / g[l].n }));
}
function renderPredictors() {
  const base = SNAP.tokens.filter(t => SNAP.venues.find(v => v.id === t.venue)?.kind === 'launchpad' && t.ageDays >= 3 && t.social != null);
  if (!base.length) { $('#predictors').hidden = true; return; }
  const O = OUTCOMES[predictorOutcome];
  const panels = [
    { title: 'Socials listed at launch', rows: table(base, t => (t.social ? 'has socials' : 'no socials'), ['has socials', 'no socials'], O.test) },
    { title: 'Developer holding', rows: table(base, t => (t.devHold == null ? null : t.devHold === 0 ? '0%' : t.devHold < 5 ? '0-5%' : t.devHold < 20 ? '5-20%' : '>20%'), ['0%', '0-5%', '5-20%', '>20%'], O.test) },
    { title: 'GeckoTerminal score', rows: table(base, t => (t.gtScore == null ? null : t.gtScore < 20 ? '<20' : t.gtScore < 40 ? '20-40' : t.gtScore < 60 ? '40-60' : '60+'), ['<20', '20-40', '40-60', '60+'], O.test) },
    { title: 'Mint authority', rows: table(base, t => (t.mintAuth == null ? null : t.mintAuth === 'no' ? 'revoked' : 'active'), ['revoked', 'active'], O.test) },
  ].filter(p => p.rows.length > 1);
  const soc = Object.fromEntries(panels[0]?.rows.map(r => [r.label, r]) || []);
  const lead = soc['has socials'] && soc['no socials'] && soc['no socials'].rate > 0
    ? `Tokens that listed a website, X or Telegram at launch were ${(soc['has socials'].rate / soc['no socials'].rate).toFixed(1)}× as likely to be ${O.label.toLowerCase()} as those that did not. `
    : '';
  $('#predictors-note').innerHTML = `${esc(lead)}Share of launchpad tokens aged 3 days or more (n=${base.length}) that are <b>${O.label.toLowerCase()}</b> today (${O.desc}), split by what Coingecko knew about the token. Small groups are noisy: n is printed on every bar.`;
  const max = Math.max(0.01, ...panels.flatMap(p => p.rows.map(r => r.rate)));
  $('#predictor-grid').innerHTML = panels.map(p => `<div class="predictor"><h3>${p.title}</h3>` +
    p.rows.map(r => `<div class="bar-row"><span class="label">${esc(r.label)}</span><div class="track"><div class="fill" style="width:${(r.rate / max * 100).toFixed(1)}%"></div></div><span class="val">${pct(r.rate, 1)}<small>n=${r.n}</small></span></div>`).join('') + '</div>').join('');
  const chips = $('#outcome-chips');
  chips.innerHTML = Object.entries(OUTCOMES).map(([k, o]) => `<button class="chip" role="tab" aria-selected="${k === predictorOutcome}" data-outcome="${k}">${o.label}</button>`).join('');
  chips.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => { predictorOutcome = b.dataset.outcome; renderPredictors(); }));
}

function renderMethodMeta() {
  const n = SNAP.tokens.length;
  $('#method-meta').textContent = `This snapshot: ${n.toLocaleString()} tokens across ${SNAP.cohorts.filter(c => c.n).length} cohorts, ${SNAP.api_calls.toLocaleString()} Coingecko API calls, generated ${new Date(SNAP.generated_at).toUTCString()}.`;
}

// ---------- live pulse ----------
async function loadPulse() {
  const el = $('#pulse-tiles');
  el.innerHTML = launchpads().map(v => `<div class="tile"><div class="t-name">${esc(v.name)}</div><div class="t-big">…</div><div class="t-sub">loading</div></div>`).join('');
  const tiles = await Promise.all(launchpads().map(async v => {
    try {
      const r = await cg('/onchain/pools/megafilter', { networks: 'solana', dexes: v.id, sort: 'pool_created_at_desc', page: 1 });
      const pools = r.data || [];
      if (!pools.length) return { v, empty: true };
      const times = pools.map(p => Date.parse(p.attributes.pool_created_at)).sort((a, b) => a - b);
      const spanH = Math.max((Date.now() - times[0]) / 36e5, 1 / 60);
      const perHour = pools.length / spanH;
      const withBuyer = pools.filter(p => (p.attributes.transactions?.h1?.buys || 0) > 0).length;
      const withLiq = pools.filter(p => Number(p.attributes.reserve_in_usd) >= ALIVE_RESERVE).length;
      const newest = pools.map(p => ({ name: p.attributes.name, pool: p.attributes.address, fdv: Number(p.attributes.fdv_usd), buys: p.attributes.transactions?.h1?.buys || 0 })).slice(0, 3);
      return { v, perHour, withBuyer, withLiq, n: pools.length, newest, since: times[0] };
    } catch (e) { return { v, error: e.message }; }
  }));
  el.innerHTML = tiles.map(t => {
    if (t.error) return `<div class="tile"><div class="t-name">${esc(t.v.name)}</div><p class="error">${esc(t.error)}</p></div>`;
    if (t.empty) return `<div class="tile"><div class="t-name">${esc(t.v.name)}</div><div class="t-big">0</div><div class="t-sub">no new pools indexed</div></div>`;
    const rate = t.perHour >= 100 ? Math.round(t.perHour).toLocaleString() : t.perHour.toFixed(1);
    return `<div class="tile"><div class="t-name">${esc(t.v.name)}</div><div class="t-big">${rate}<span class="t-sub"> launches / hour</span></div>` +
      `<div class="t-sub">${t.withBuyer} of the ${t.n} newest got a buyer · ${t.withLiq} hold ≥ $1k</div>` +
      `<ul class="t-list">${t.newest.map(p => `<li><a href="https://www.geckoterminal.com/solana/pools/${esc(p.pool)}" target="_blank" rel="noopener">${esc(p.name)}</a><b>${p.fdv >= 1 ? usd(p.fdv) + ' FDV' : 'no price yet'}</b></li>`).join('')}</ul></div>`;
  }).join('');
}

// ---------- token lookup ----------
// Same rule as scripts/snapshot.js. Unknown wallet counts (token-level data) do not fail the demand test.
function classifyMetrics(m) {
  const wallets = m.traders24 ?? m.tx24 ?? MIN_TRADERS;
  const demand = (m.vol24 || 0) >= ALIVE_VOLUME && wallets >= MIN_TRADERS;
  const liquidity = m.onCurve ? (m.fdv || 0) >= CURVE_MIN_FDV : (m.reserve || 0) >= ALIVE_RESERVE;
  if (demand && liquidity) return 'alive';
  if ((m.tx24 || 0) > 0 || (m.vol24 || 0) > 0) return 'zombie';
  return 'dead';
}
function statusPill(status) {
  const m = STATUS_META[status] || STATUS_META.dead;
  return `<span class="status"><i class="dot" style="background:${m.color}"></i>${m.label}</span>`;
}
function sparkline(ohlcv, w = 420, h = 90) {
  const rows = [...ohlcv].sort((a, b) => a[0] - b[0]);
  if (rows.length < 2) return '';
  const closes = rows.map(r => r[4]);
  const min = Math.min(...closes), max = Math.max(...closes);
  const x = i => 4 + (i / (rows.length - 1)) * (w - 8);
  const y = v => 4 + (1 - (max === min ? 0.5 : (v - min) / (max - min))) * (h - 8);
  const d = closes.map((c, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(c).toFixed(1)).join('');
  const chg = closes[0] ? (closes.at(-1) / closes[0] - 1) : null;
  return `<div class="spark"><svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="Price since launch"><path d="${d}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round"/></svg>` +
    `<div class="muted" style="font-size:.85rem">Close price, ${rows.length} candles since ${new Date(rows[0][0] * 1000).toISOString().slice(0, 10)}${chg == null ? '' : ' · ' + (chg >= 0 ? '+' : '') + (chg * 100).toFixed(0) + '% from first close'}</div></div>`;
}
$('#lookup-form').addEventListener('submit', async e => {
  e.preventDefault();
  const mint = $('#lookup-input').value.trim();
  const out = $('#lookup-result');
  out.innerHTML = '<p class="muted">Looking it up…</p>';
  try {
    const [info, poolsRes] = await Promise.all([
      cg(`/onchain/networks/solana/tokens/${mint}/info`),
      cg(`/onchain/networks/solana/tokens/${mint}/pools`, { sort: 'h24_volume_usd_liquidity_desc' }),
    ]);
    const a = info.data.attributes;
    const pools = (poolsRes.data || []).map(p => ({ addr: p.attributes.address, dex: p.relationships.dex.data.id, name: p.attributes.name, created: p.attributes.pool_created_at, reserve: Number(p.attributes.reserve_in_usd) || 0, vol24: Number(p.attributes.volume_usd?.h24) || 0, tx24: (p.attributes.transactions?.h24?.buys || 0) + (p.attributes.transactions?.h24?.sells || 0), traders24: p.attributes.transactions?.h24?.unique_traders ?? null, fdv: Number(p.attributes.fdv_usd) }));
    if (!pools.length) { out.innerHTML = `<p class="error">Coingecko knows the token but has no pools for it.</p>`; return; }
    const deepest = [...pools].sort((x, y) => y.reserve - x.reserve)[0];
    const busiest = [...pools].sort((x, y) => y.vol24 - x.vol24)[0];
    const first = [...pools].sort((x, y) => Date.parse(x.created) - Date.parse(y.created))[0];
    const graduated = !!a.launchpad_details?.completed;
    const onCurve = !!a.launchpad_details && !graduated;
    let status = classifyMetrics({ reserve: deepest.reserve, vol24: busiest.vol24, tx24: busiest.tx24, traders24: busiest.traders24, fdv: deepest.fdv, onCurve });
    if (graduated) status = status === 'alive' ? 'graduated_alive' : 'graduated_dead';
    const ageDays = (Date.now() - Date.parse(first.created)) / 864e5;
    const venue = SNAP.venues.find(v => v.id === first.dex);
    const nearestAge = SNAP.params.ages_days.reduce((b, x) => Math.abs(x - ageDays) < Math.abs(b - ageDays) ? x : b);
    const peers = venue ? SNAP.tokens.filter(t => t.venue === venue.id && t.ageDays === nearestAge) : [];
    const peerAlive = peers.filter(t => t.status === 'alive' || t.status === 'graduated_alive');
    const rank = peers.length ? peers.filter(t => (t.reserve || 0) < deepest.reserve).length / peers.length : null;
    const tf = ageDays < 3 ? 'hour' : 'day';
    let spark = '';
    try {
      const o = await cg(`/onchain/networks/solana/pools/${deepest.addr}/ohlcv/${tf}`, { limit: tf === 'hour' ? 72 : 90 });
      spark = sparkline(o.data.attributes.ohlcv_list);
    } catch { /* no candles yet */ }
    out.innerHTML = `<div class="verdict">${a.image_url ? `<img src="${esc(a.image_url)}" alt="">` : ''}<div><div class="v-name">${esc(a.name)} <span class="muted">${esc(a.symbol)}</span></div><div class="v-sub">oldest listed pool on ${esc(venue ? venue.name : first.dex)} · ${ageDays * 24 < 1 ? Math.max(1, Math.round(ageDays * 1440)) + ' minutes' : ageDays < 1 ? Math.round(ageDays * 24) + ' hours' : Math.round(ageDays) + ' days'} ago${graduated ? ' · graduated' : a.launchpad_details ? ' · ' + a.launchpad_details.graduation_percentage + '% to graduation' : ''}</div></div>${statusPill(status)}</div>` +
      `<div class="facts"><div><span>Liquidity (deepest pool)</span>${usd(deepest.reserve)}</div><div><span>24h volume</span>${usd(deepest.vol24)}</div><div><span>24h trades</span>${deepest.tx24}</div><div><span>FDV</span>${usd(deepest.fdv)}</div>` +
      `<div><span>GT score</span>${a.gt_score == null ? '–' : Math.round(a.gt_score)}</div><div><span>Developer holding</span>${a.developer_holding_percentage == null ? '–' : a.developer_holding_percentage + '%'}</div><div><span>Mint / freeze authority</span>${esc(a.mint_authority || '?')} / ${esc(a.freeze_authority || '?')}</div><div><span>Holders</span>${a.holders?.count ?? '–'}</div></div>` +
      (peers.length ? `<p>In this snapshot, ${pct(peerAlive.length / peers.length)} of ${peers.length} ${esc(venue.name)} tokens launched about ${nearestAge} day${nearestAge > 1 ? 's' : ''} ago are alive. This token's liquidity is higher than ${pct(rank)} of them.</p>` : '') +
      spark +
      `<p class="muted" style="font-size:.85rem">Pools: ${pools.slice(0, 4).map(p => `<a href="https://www.geckoterminal.com/solana/pools/${esc(p.addr)}" target="_blank" rel="noopener">${esc(p.dex)}</a> ${usd(p.reserve)}`).join(' · ')} · <a href="https://solscan.io/token/${esc(mint)}" target="_blank" rel="noopener">Solscan</a></p>`;
  } catch (err) {
    out.innerHTML = `<p class="error">Could not look that up: ${esc(err.message)}. Check the mint address.</p>`;
  }
});

// ---------- wallet ----------
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
async function rpc(method, params) {
  const r = await fetch('/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
async function checkWallet(owner) {
  const out = $('#wallet-result');
  out.innerHTML = '<p class="muted">Reading token accounts…</p>';
  try {
    const accounts = [];
    for (const programId of [TOKEN_PROGRAM, TOKEN_2022]) {
      let r;
      try { r = await rpc('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed' }]); }
      catch (e) { if (programId === TOKEN_PROGRAM) throw e; continue; }
      for (const acc of r.value) {
        const info = acc.account.data.parsed.info;
        const amt = Number(info.tokenAmount.uiAmount);
        if (amt > 0) accounts.push({ mint: info.mint, amount: amt });
      }
    }
    if (!accounts.length) { out.innerHTML = '<p class="muted">No token balances in this wallet.</p>'; return; }
    const mints = accounts.map(a => a.mint).slice(0, 150);
    const found = new Map();
    for (let i = 0; i < mints.length; i += 30) {
      const r = await cg(`/onchain/networks/solana/tokens/multi/${mints.slice(i, i + 30).join(',')}`);
      for (const t of r.data || []) found.set(t.attributes.address, t.attributes);
    }
    const rows = accounts.map(acc => {
      const t = found.get(acc.mint);
      if (!t) return { ...acc, known: false, status: 'dead', value: 0 };
      const reserve = Number(t.total_reserve_in_usd) || 0, vol24 = Number(t.volume_usd?.h24) || 0;
      let status = classifyMetrics({ reserve, vol24, fdv: Number(t.fdv_usd) || 0, onCurve: !!t.launchpad_details && !t.launchpad_details.completed });
      if (t.launchpad_details?.completed) status = status === 'alive' ? 'graduated_alive' : 'graduated_dead';
      return { ...acc, known: true, name: t.name, symbol: t.symbol, image: t.image_url, price: Number(t.price_usd) || 0, reserve, vol24, status, value: acc.amount * (Number(t.price_usd) || 0), graduated: !!t.launchpad_details?.completed };
    }).sort((a, b) => b.value - a.value);
    const alive = rows.filter(r => r.status === 'alive' || r.status === 'graduated_alive');
    const total = rows.reduce((s, r) => s + r.value, 0);
    const aliveValue = alive.reduce((s, r) => s + r.value, 0);
    const counts = { alive: alive.length, graddead: rows.filter(r => r.status === 'graduated_dead').length, dust: rows.filter(r => r.status === 'zombie').length, dead: rows.filter(r => r.status === 'dead').length };
    out.innerHTML = `<div class="stack-row"><div class="name">${short(owner)}<span class="n">${rows.length} tokens · ${usd(total)} at current prices</span></div>` +
      `<div class="stack-bar">${[['alive', 'sw-alive'], ['graddead', 'sw-graddead'], ['dust', 'sw-dust'], ['dead', 'sw-dead']].filter(([k]) => counts[k]).map(([k, cls]) => `<div class="${cls}" style="width:${(counts[k] / rows.length * 100).toFixed(2)}%" title="${k}: ${counts[k]}"></div>`).join('')}</div>` +
      `<div class="pct">${pct(alive.length / rows.length)}<small>alive · ${pct(total ? aliveValue / total : 0)} of value</small></div></div>` +
      `<table><thead><tr><th>Token</th><th class="num">Balance</th><th class="num">Value</th><th class="num">Liquidity</th><th>Status</th></tr></thead><tbody>` +
      rows.slice(0, 60).map(r => `<tr><td>${r.image ? `<img src="${esc(r.image)}" alt="" style="width:18px;height:18px;border-radius:50%;vertical-align:middle;margin-right:6px">` : ''}${r.known ? `<a href="https://www.geckoterminal.com/solana/tokens/${esc(r.mint)}" target="_blank" rel="noopener">${esc(r.symbol || r.name)}</a>` : `<span class="muted">${short(r.mint)}</span>`}</td><td class="num">${r.amount.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td><td class="num">${r.known ? usd(r.value) : '–'}</td><td class="num">${r.known ? usd(r.reserve) : '–'}</td><td>${r.known ? statusPill(r.status) : '<span class="muted">not on Coingecko</span>'}</td></tr>`).join('') +
      `</tbody></table>${rows.length > 60 ? `<p class="muted">Showing the 60 most valuable of ${rows.length}.</p>` : ''}`;
  } catch (err) {
    out.innerHTML = `<p class="error">Could not read that wallet: ${esc(err.message)}</p>`;
  }
}
$('#wallet-form').addEventListener('submit', e => { e.preventDefault(); const v = $('#wallet-input').value.trim(); if (v) checkWallet(v); });
$('#wallet-connect').addEventListener('click', async () => {
  const provider = window.phantom?.solana || window.solana;
  if (!provider?.isPhantom) { $('#wallet-result').innerHTML = '<p class="error">Phantom is not installed. Paste an address instead.</p>'; return; }
  try {
    const r = await provider.connect();
    const addr = r.publicKey.toString();
    $('#wallet-input').value = addr;
    checkWallet(addr);
  } catch (err) { $('#wallet-result').innerHTML = `<p class="error">${esc(err.message)}</p>`; }
});

init();
