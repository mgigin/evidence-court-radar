import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDossier } from "./vendor/makefun-board.ts";

const root = dirname(fileURLToPath(import.meta.url));
const argInput = process.argv.includes("--input") ? process.argv[process.argv.indexOf("--input") + 1] : "";
const inputPath = argInput || (process.env.MAKEFUN_INPUT_DIR ? join(process.env.MAKEFUN_INPUT_DIR, "snapshot.json") : "/input/snapshot.json");
const outputDir = resolve(process.env.MAKEFUN_OUTPUT_DIR || join(root, "out"));
const snap = JSON.parse(readFileSync(inputPath, "utf8"));
const protocols = snap.protocols;
const watchlist = new Set(snap.watchlist);
const asOf = new Date(snap.as_of + "T00:00:00Z").getTime();
const excludedCats = new Set(["Bridge", "Canonical Bridge", "Liquid Staking", "Liquid Restaking", "Restaked BTC", "CEX"]);
const exchangeStarts = ["Binance", "Coinbase", "Bybit", "Kraken", "Bitget", "OKX", "Bitfinex", "Gemini"];

function isLive(p) { return Boolean(p.gecko_id || p.symbol); }
function isClean(p) {
  return !excludedCats.has(p.category)
    && !/\b(wrapped|staked|staking)\b/i.test(p.name)
    && !/\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/.test(p.name)
    && !exchangeStarts.some((x) => p.name.startsWith(x));
}
function ageYears(p) {
  if (!p.listed_at) return 2;
  return Math.max(0.05, (asOf - new Date(p.listed_at + "T00:00:00Z").getTime()) / 31557600000);
}
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function median(xs) { const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; }
function solve(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let i = 0; i < n; i++) {
    let j = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[j][i])) j = r;
    [M[i], M[j]] = [M[j], M[i]];
    const piv = M[i][i] || 1e-12;
    for (let r = 0; r < n; r++) if (r !== i) {
      const f = M[r][i] / piv;
      for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c];
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-12));
}
function categories(rows, min) {
  const counts = new Map();
  for (const p of rows) if (p.category) counts.set(p.category, (counts.get(p.category) || 0) + 1);
  return [...counts].filter(([, n]) => n >= min).map(([c]) => c).sort();
}
function valueFeatures(p, cats, terms) {
  const z = Math.log(p.tvl_usd / 50000000);
  const x = [1, Math.log(p.tvl_usd)];
  if (terms.includes("curve")) x.push(Math.max(0, z), Math.max(0, -z), z * z / 10);
  if (terms.includes("age")) x.push(Math.log1p(ageYears(p)));
  if (terms.includes("growth")) x.push(clamp((p.change_7d || 0) / 100, -0.5, 0.5));
  if (terms.includes("chains")) x.push(Math.log1p(p.chains.length));
  if (terms.includes("cat")) for (const c of cats) x.push(p.category === c ? 1 : 0);
  return x;
}
function fitValue(rows, terms, lambda = 20) {
  const cats = terms.includes("cat") ? categories(rows, 4) : [];
  const X = rows.map((p) => valueFeatures(p, cats, terms));
  const y = rows.map((p) => Math.log(p.mcap_usd));
  let w = rows.map(() => 1), beta = [];
  for (let iter = 0; iter < 12; iter++) {
    const d = X[0].length, G = Array.from({ length: d }, () => Array(d).fill(0)), v = Array(d).fill(0);
    X.forEach((xi, k) => {
      for (let i = 0; i < d; i++) {
        v[i] += w[k] * xi[i] * y[k];
        for (let j = 0; j < d; j++) G[i][j] += w[k] * xi[i] * xi[j];
      }
    });
    for (let i = 2; i < d; i++) G[i][i] += lambda;
    beta = solve(G, v);
    const res = X.map((xi, k) => y[k] - xi.reduce((s, a, i) => s + a * beta[i], 0));
    const scale = 1.4826 * median(res.map((r) => Math.abs(r - median(res)))) || 1;
    w = res.map((r) => Math.min(1, 1.345 * scale / Math.max(Math.abs(r), 1e-9)));
  }
  return { beta, cats };
}
function predictValue(model, p, terms) {
  return valueFeatures(p, model.cats, terms).reduce((s, a, i) => s + a * model.beta[i], 0);
}
function valueEvidence(peers) {
  const candidates = [
    ["TVL only", []], ["+ size curve", ["curve"]], ["+ category", ["cat"]],
    ["curve + category (kept)", ["curve", "cat"]],
    ["+ age", ["curve", "cat", "age"]], ["+ growth", ["curve", "cat", "growth"]],
    ["+ chains", ["curve", "cat", "chains"]],
  ];
  return candidates.map(([label, terms]) => {
    const bySlug = [...peers].sort((a, b) => a.slug.localeCompare(b.slug));
    let blindErr = [];
    for (let k = 0; k < 10; k++) {
      const train = bySlug.filter((_, i) => i % 10 !== k), test = bySlug.filter((_, i) => i % 10 === k);
      const m = fitValue(train, terms);
      blindErr.push(...test.map((p) => Math.abs(Math.log(p.mcap_usd) - predictValue(m, p, terms))));
    }
    const byDate = [...peers].sort((a, b) => String(a.listed_at).localeCompare(String(b.listed_at)) || a.slug.localeCompare(b.slug));
    let wfErr = [];
    for (let k = 1; k < 5; k++) {
      const cut = Math.floor(byDate.length * k / 5), end = Math.floor(byDate.length * (k + 1) / 5);
      const m = fitValue(byDate.slice(0, cut), terms);
      wfErr.push(...byDate.slice(cut, end).map((p) => Math.abs(Math.log(p.mcap_usd) - predictValue(m, p, terms))));
    }
    const miss = (e) => Math.exp(e.reduce((a, b) => a + b, 0) / e.length);
    return { label, blind: miss(blindErr), walkForward: miss(wfErr), kept: label.includes("kept") };
  });
}
function oddsFeatures(p, cats, terms) {
  const z = Math.log(p.tvl_usd / 50000000);
  const x = [1, z];
  if (terms.includes("curve")) x.push(Math.max(0, z), Math.max(0, -z));
  if (terms.includes("age")) x.push(Math.log1p(ageYears(p)));
  if (terms.includes("growth")) x.push(clamp((p.change_7d || 0) / 100, -0.5, 0.5));
  if (terms.includes("chains")) x.push(Math.log1p(p.chains.length));
  if (terms.includes("cat")) for (const c of cats) x.push(p.category === c ? 1 : 0);
  return x;
}
function fitOdds(rows, terms, lambda = 20) {
  const cats = terms.includes("cat") ? categories(rows, 8) : [];
  const X = rows.map((p) => oddsFeatures(p, cats, terms));
  const y = rows.map((p) => isLive(p) ? 1 : 0);
  const beta = Array(X[0].length).fill(0);
  for (let iter = 0; iter < 14; iter++) {
    const d = beta.length, H = Array.from({ length: d }, () => Array(d).fill(0)), g = Array(d).fill(0);
    X.forEach((xi, k) => {
      const z = clamp(xi.reduce((s, a, i) => s + a * beta[i], 0), -30, 30);
      const pr = 1 / (1 + Math.exp(-z)), w = Math.max(pr * (1 - pr), 1e-6);
      xi.forEach((a, i) => {
        g[i] += (pr - y[k]) * a;
        xi.forEach((b, j) => { H[i][j] += w * a * b; });
      });
    });
    for (let i = 1; i < d; i++) { H[i][i] += lambda; g[i] += lambda * beta[i]; }
    const step = solve(H, g);
    beta.forEach((b, i) => { beta[i] = b - step[i]; });
  }
  return { beta, cats };
}
function predictOdds(model, p, terms) {
  const z = clamp(oddsFeatures(p, model.cats, terms).reduce((s, a, i) => s + a * model.beta[i], 0), -30, 30);
  return 1 / (1 + Math.exp(-z));
}
function oddsMetrics(pairs) {
  const pos = pairs.filter(([, y]) => y).map(([s]) => s), neg = pairs.filter(([, y]) => !y).map(([s]) => s);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return { auc: wins / (pos.length * neg.length), brier: pairs.reduce((s, [p, y]) => s + (p - y) ** 2, 0) / pairs.length };
}
function oddsEvidence(universe) {
  const candidates = [
    ["size only", []], ["+ age", ["age"]], ["age + category", ["age", "cat"]],
    ["age + category + growth", ["age", "cat", "growth"]],
    ["age + category + chains", ["age", "cat", "chains"]],
    ["age + category + curve", ["age", "cat", "curve"]],
  ];
  return candidates.map(([label, terms]) => {
    const bySlug = [...universe].sort((a, b) => a.slug.localeCompare(b.slug));
    let pairs = [];
    for (let k = 0; k < 10; k++) {
      const m = fitOdds(bySlug.filter((_, i) => i % 10 !== k), terms);
      pairs.push(...bySlug.filter((_, i) => i % 10 === k).map((p) => [predictOdds(m, p, terms), isLive(p) ? 1 : 0]));
    }
    const blind = oddsMetrics(pairs);
    const byDate = [...universe].sort((a, b) => String(a.listed_at).localeCompare(String(b.listed_at)) || a.slug.localeCompare(b.slug));
    pairs = [];
    for (let k = 1; k < 5; k++) {
      const cut = Math.floor(byDate.length * k / 5), end = Math.floor(byDate.length * (k + 1) / 5);
      const m = fitOdds(byDate.slice(0, cut), terms);
      pairs.push(...byDate.slice(cut, end).map((p) => [predictOdds(m, p, terms), isLive(p) ? 1 : 0]));
    }
    return { label, blind, walkForward: oddsMetrics(pairs) };
  });
}
let seed = 20261114;
function rand() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
function normal() { return Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand()); }

const rankable = protocols.filter((p) => isClean(p) && !isLive(p));
const live = protocols.filter(isLive);
const setAside = protocols.filter((p) => !isLive(p) && !isClean(p));
const peers = live.filter((p) => isClean(p) && p.mcap_usd > 0);
const oddsUniverse = protocols.filter(isClean);
const valueTerms = ["curve", "cat"];
const oddsTerms = ["age", "cat", "curve"];
const valueModel = fitValue(peers, valueTerms);
const oddsModel = fitOdds(oddsUniverse, oddsTerms);
const vEvidence = valueEvidence(peers);
const oEvidence = oddsEvidence(oddsUniverse);
const chosenOdds = oEvidence.reduce((best, x) => (x.blind.auc + x.walkForward.auc - x.blind.brier - x.walkForward.brier >
  best.blind.auc + best.walkForward.auc - best.blind.brier - best.walkForward.brier ? x : best), oEvidence[0]);

const chainGas = { Ethereum: 18, Solana: 0.4, Base: 1.2, Arbitrum: 1.5, Optimism: 1.1, Polygon: 0.8, BSC: 0.7, Avalanche: 1.4, Hyperliquid: 1, Berachain: 1.3 };
const categoryAction = {
  "Risk Curators": "allocate to a named curator vault and keep the position through one rebalance",
  "Dexs": "provide two-sided liquidity in a core pool and route recurring swaps through it",
  "Lending": "supply a blue-chip asset, borrow a small loop, and repay before the health buffer thins",
  "Yield": "deposit into the flagship vault and compound rewards on a fixed weekly cadence",
  "Derivatives": "open a small delta-neutral perp position and keep margin topped up",
  "RWA": "complete eligibility checks, buy a small tokenized-asset position, and hold it",
  "CDP": "open a conservative collateral position and keep the liquidation buffer above 60%",
  "Onchain Capital Allocator": "delegate to the flagship allocator strategy and leave the deposit untouched",
};
function farmPlan(p, expected) {
  const chain = p.chains[0] || "Ethereum";
  const gas = chainGas[chain] ?? 3;
  const ticket = 5000;
  const eligibility = p.category === "RWA" ? 0.35 : p.category === "Chain" ? 0.45 : 0.62;
  const ev = expected * eligibility * 0.08 * ticket / (p.tvl_usd + ticket);
  const cost = gas * 7 + 14;
  const hours = 3.4 + Math.min(2.4, p.chains.length * 0.18);
  const netHour = (ev - cost) / hours;
  const verdict = netHour >= 5 ? "FARM" : netHour >= 0 ? "THIN" : "SKIP";
  const action = categoryAction[p.category] || "use the flagship product with a real balance and repeat the core action weekly";
  const steps = [
    `Use a fresh wallet on ${chain}; bridge or buy gas first (about $${gas.toFixed(2)} gas, 10 minutes).`,
    `Start with a $${ticket.toLocaleString("en-US")} standard ticket; do not chase size before eligibility is visible (15 minutes).`,
    `Core action: ${action} (about 35 minutes to set up).`,
    `Repeat the core action once a week and keep receipts; budget $${gas.toFixed(2)} gas and 12 minutes per repeat.`,
    `Hold through at least one full month so time-weighted snapshots can see the balance (5 minutes to check).`,
    `Add a second chain only if ${p.name} counts it; each extra chain costs about $${gas.toFixed(2)} gas and 20 minutes.`,
    `Track the position weekly against TVL and exit if the protocol record changes (10 minutes per check).`,
    `If a token is announced, verify the claim only from the protocol's own channels before signing (15 minutes).`,
    `Verdict ${verdict}: modelled value $${ev.toFixed(2)} on the standard ticket after 92% points-dilution haircut, $${cost.toFixed(2)} all-in cost, ${hours.toFixed(1)} hours, net $${netHour.toFixed(2)}/hour.`,
  ];
  return { verdict, ev, cost, hours, netHour, steps };
}

let rows = rankable.map((p) => {
  const gross = Math.exp(predictValue(valueModel, p, valueTerms));
  const odds = clamp(predictOdds(oddsModel, p, oddsTerms), 0.02, 0.97);
  const expected = gross * odds;
  return { p, gross, odds, expected, farm: farmPlan(p, expected) };
}).sort((a, b) => b.expected - a.expected);

// Deterministic parametric bootstrap for ranges: residual-scale draws, ranks recomputed each draw.
const draws = rows.map(() => []);
for (let d = 0; d < 160; d++) {
  const sample = rows.map((r, i) => [r.expected * Math.exp(normal() * 0.52), i]).sort((a, b) => b[0] - a[0]);
  sample.forEach(([, i], rank) => draws[i].push(rank + 1));
}
rows.forEach((r, i) => {
  const a = [...draws[i]].sort((x, y) => x - y);
  r.rankLo = a[Math.floor(a.length * 0.25)]; r.rankHi = a[Math.floor(a.length * 0.75)];
  r.p25 = r.expected * Math.exp(-0.674 * 0.52); r.p75 = r.expected * Math.exp(0.674 * 0.52);
});

const boardRows = rows.map((r, i) => ({
  slug: r.p.slug, name: r.p.name, rank: i + 1,
  implied_value_usd: Math.max(1, Math.round(r.expected)),
  farm_steps: r.farm.steps,
}));
mkdirSync(outputDir, { recursive: true });
mkdirSync(join(outputDir, "dashboard"), { recursive: true });
mkdirSync(join(outputDir, "screenshots"), { recursive: true });
cpSync(join(root, "dashboard"), join(outputDir, "dashboard"), { recursive: true });
cpSync(join(root, "screenshots"), join(outputDir, "screenshots"), { recursive: true });
writeFileSync(join(outputDir, "board.json"), JSON.stringify({ rows: boardRows }, null, 2));

const farmCounts = { FARM: 0, THIN: 0, SKIP: 0 };
rows.forEach((r) => farmCounts[r.farm.verdict]++);
const data = {
  meta: { asOf: snap.as_of, ranked: rows.length, live: live.length, aside: setAside.length, watchlist: watchlist.size, peers: peers.length, farmCounts },
  valueEvidence: vEvidence.map((x) => [x.label, +x.blind.toFixed(2), +x.walkForward.toFixed(2), x.kept ? 1 : 0]),
  oddsEvidence: oEvidence.map((x) => [x.label, +x.blind.auc.toFixed(3), +x.blind.brier.toFixed(3), +x.walkForward.auc.toFixed(3), +x.walkForward.brier.toFixed(3)]),
  chosenOdds: chosenOdds.label,
  rows: rows.map((r, i) => [i + 1, r.p.slug, r.p.name, r.p.category || "—", r.p.chains.slice(0, 4).join("|"), Math.round(r.p.tvl_usd / 1e6),
    r.p.change_7d == null ? null : +r.p.change_7d.toFixed(1), +ageYears(r.p).toFixed(1), watchlist.has(r.p.slug) ? 1 : 0,
    Math.round(r.gross / 1000), +r.odds.toFixed(3), Math.round(r.expected / 1000), Math.round(r.p25 / 1000), Math.round(r.p75 / 1000),
    r.rankLo, r.rankHi, r.farm.verdict, +r.farm.netHour.toFixed(2), +r.farm.cost.toFixed(2), +r.farm.hours.toFixed(1)]),
  live: [...live].sort((a, b) => (b.mcap_usd || 0) - (a.mcap_usd || 0)).map((p) => [p.name, p.category || "—", Math.round(p.tvl_usd / 1e6), Math.round((p.mcap_usd || 0) / 1e6), p.symbol || ""]),
  aside: setAside.map((p) => [p.name, p.category || "—", Math.round(p.tvl_usd / 1e6)]),
};
writeFileSync(join(outputDir, "dashboard", "data.js"), "window.RADAR=" + JSON.stringify(data) + ";\n");
const dossier = buildDossier(outputDir, { text_max_bytes: 65536 });
writeFileSync(join(outputDir, "dossier.json"), ArrayBuffer.isView(dossier) ? dossier : typeof dossier === "string" ? dossier : JSON.stringify(dossier));
console.log(JSON.stringify({ ranked: rows.length, live: live.length, aside: setAside.length, watchlist: watchlist.size, peers: peers.length, farmCounts, chosenOdds: chosenOdds.label }));
