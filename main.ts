import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

type Protocol = {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
};
type Snapshot = { as_of: string; floor_usd: number; protocols: Protocol[]; watchlist: string[] };
type Row = Protocol & {
  watchlist: boolean; gross: number; odds: number; expected: number;
  p25: number; p75: number; rankLo: number; rankHi: number;
  farmEv: number; farmNet: number; farmNetHour: number; verdict: string;
  peers: { name: string; tvl: number; mcap: number; ratio: number }[];
};

const root = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argValue = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const inputPath = resolve(argValue('--input') || (process.env.MAKEFUN_INPUT_DIR
  ? join(process.env.MAKEFUN_INPUT_DIR, 'snapshot.json') : '/input/snapshot.json'));
const outputDir = resolve(argValue('--output') || process.env.MAKEFUN_OUTPUT_DIR || join(root, 'out'));
const snapshot = JSON.parse(readFileSync(inputPath, 'utf8')) as Snapshot;
const protocols = [...snapshot.protocols].sort((a, b) => a.slug.localeCompare(b.slug));
const watch = new Set(snapshot.watchlist);
const asOf = Date.parse(snapshot.as_of + 'T00:00:00Z');
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-clamp(x, -35, 35)));
const logit = (p: number) => Math.log(clamp(p, 1e-6, 1 - 1e-6) / (1 - clamp(p, 1e-6, 1 - 1e-6)));
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[clamp(Math.floor(q * s.length), 0, s.length - 1)] : 0;
};
function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
const hasToken = (p: Protocol) => p.symbol !== null;
const excludedCategories = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const exchangeStarts = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
function isClean(p: Protocol) {
  return !excludedCategories.has(p.category || '')
    && !/\b(wrapped|staked|staking)\b/i.test(p.name)
    && !/\s(v\d+|2\.0)$/i.test(p.name)
    && !exchangeStarts.some((x) => p.name.startsWith(x));
}
const rankedPool = protocols.filter((p) => isClean(p) && !hasToken(p));
const livePool = protocols.filter(hasToken);
const setAsidePool = protocols.filter((p) => !hasToken(p) && !isClean(p));
const ageYears = (p: Protocol) => p.listed_at
  ? Math.max(0, (asOf - Date.parse(p.listed_at + 'T00:00:00Z')) / 31557600000) : null;
const stemOf = (p: Protocol) => {
  const parts = p.slug.split('-').filter(Boolean);
  let stem = parts[0] || p.slug;
  if (stem.length < 3 && parts[1]) stem += '-' + parts[1];
  return stem.replace(/v\d+$/, '');
};

// ---------- linear algebra for Huber value and logistic odds ----------
function solve(A: number[][], b: number[]) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c] || 1e-12;
    for (let j = c; j <= n; j++) M[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((row) => row[n]);
}
function ridgeFit(X: number[][], y: number[], lambda: number, weights?: number[]) {
  const d = X[0].length;
  const A = Array.from({ length: d }, () => Array(d).fill(0));
  const b = Array(d).fill(0);
  X.forEach((x, i) => {
    const w = weights ? weights[i] : 1;
    for (let j = 0; j < d; j++) {
      b[j] += w * x[j] * y[i];
      for (let k = 0; k < d; k++) A[j][k] += w * x[j] * x[k];
    }
  });
  for (let j = 1; j < d; j++) A[j][j] += lambda;
  return solve(A, b);
}
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
function huberFit(X: number[][], y: number[], lambda = 10) {
  let beta = ridgeFit(X, y, lambda);
  for (let iter = 0; iter < 30; iter++) {
    const resid = y.map((v, i) => v - dot(X[i], beta));
    const scale = Math.max(0.05, 1.4826 * median(resid.map((r) => Math.abs(r - median(resid)))));
    const cut = 1.345 * scale;
    const w = resid.map((r) => Math.abs(r) <= cut ? 1 : cut / Math.abs(r));
    const next = ridgeFit(X, y, lambda, w);
    const delta = Math.max(...next.map((v, i) => Math.abs(v - beta[i])));
    beta = next;
    if (delta < 1e-9) break;
  }
  return beta;
}

// ---------- value: Huber size curve, two priced-peer universes blended ----------
const peerExcluded = new Set(['CEX', 'Liquid Staking', 'Canonical Bridge', 'Bridge', 'Privacy', 'Liquid Restaking']);
const peers91 = protocols.filter((p) => (p.mcap_usd || 0) > 0 && !peerExcluded.has(p.category || ''));
const peers54 = peers91.filter((p) => (p.mcap_usd || 0) >= 5e6 && (p.mcap_usd || 0) / p.tvl_usd <= 5);
type ValueTerm = 'blend' | 'p91' | 'category' | 'age' | 'growth' | 'chains';
function valueFeatures(p: Protocol, term: ValueTerm, catOffset?: Map<string, number>) {
  const x = Math.log(p.tvl_usd) - 17;
  const base = [1, x];
  if (term === 'category') base.push(catOffset?.get(p.category || '') || 0);
  if (term === 'age') base.push(Math.log1p(ageYears(p) ?? 2));
  if (term === 'growth') base.push(clamp((p.change_7d || 0) / 100, -0.3, 0.3));
  if (term === 'chains') base.push(Math.log(Math.max(1, p.chains.length)));
  return base;
}
function fitValue(train: Protocol[], term: ValueTerm) {
  const fitOne = (rows: Protocol[]) => {
    let offsets: Map<string, number> | undefined;
    if (term === 'category') {
      const first = huberFit(rows.map((p) => valueFeatures(p, 'blend')), rows.map((p) => Math.log(p.mcap_usd || 1)));
      const groups = new Map<string, number[]>();
      rows.forEach((p) => {
        const r = Math.log(p.mcap_usd || 1) - dot(valueFeatures(p, 'blend'), first);
        groups.set(p.category || '', [...(groups.get(p.category || '') || []), r]);
      });
      offsets = new Map([...groups].map(([k, v]) => [k, clamp(mean(v) * v.length / (v.length + 10), -0.6, 0.6)]));
    }
    const beta = huberFit(rows.map((p) => valueFeatures(p, term, offsets)), rows.map((p) => Math.log(p.mcap_usd || 1)));
    return { beta, offsets };
  };
  if (term === 'blend') {
    const a = fitOne(train);
    const strict = train.filter((p) => (p.mcap_usd || 0) >= 5e6 && (p.mcap_usd || 0) / p.tvl_usd <= 5);
    const b = fitOne(strict.length >= 20 ? strict : train);
    return (p: Protocol) => Math.exp((dot(valueFeatures(p, 'blend'), a.beta) + dot(valueFeatures(p, 'blend'), b.beta)) / 2);
  }
  const one = fitOne(train);
  return (p: Protocol) => Math.exp(dot(valueFeatures(p, term, one.offsets), one.beta));
}
function folds<T>(rows: T[], key: (r: T) => string, stratum?: (r: T) => string) {
  const groups = new Map<string, T[]>();
  rows.forEach((r) => {
    const s = stratum ? stratum(r) : 'all';
    groups.set(s, [...(groups.get(s) || []), r]);
  });
  const out: T[][] = Array.from({ length: 10 }, () => []);
  groups.forEach((g) => [...g].sort((a, b) => hash(key(a)) - hash(key(b)))
    .forEach((r, i) => out[i % 10].push(r)));
  return out;
}
function valueMetrics(term: ValueTerm) {
  const strict = new Set(peers54.map((p) => p.slug));
  const blindErr: number[] = [], blindAllErr: number[] = [];
  folds(peers91, (p) => p.slug).forEach((test) => {
    const testSet = new Set(test.map((p) => p.slug));
    const predict = fitValue(peers91.filter((p) => !testSet.has(p.slug)), term);
    test.forEach((p) => {
      const err = Math.abs(Math.log(predict(p) / (p.mcap_usd || 1)));
      blindAllErr.push(err);
      if (strict.has(p.slug)) blindErr.push(err);
    });
  });
  const wfErr: number[] = [];
  [2024, 2025, 2026].forEach((year) => {
    const train = peers91.filter((p) => p.listed_at && Number(p.listed_at.slice(0, 4)) < year);
    const test = peers91.filter((p) => p.listed_at && Number(p.listed_at.slice(0, 4)) === year && strict.has(p.slug));
    if (train.length < 20 || !test.length) return;
    const predict = fitValue(train, term);
    test.forEach((p) => wfErr.push(Math.abs(Math.log(predict(p) / (p.mcap_usd || 1)))));
  });
  return {
    term, blindGeo: Math.exp(mean(blindErr)), blindMedian: Math.exp(median(blindErr)),
    blindAllGeo: Math.exp(mean(blindAllErr)),
    walkGeo: Math.exp(mean(wfErr)), nBlind: blindErr.length, nWalk: wfErr.length,
  };
}
const valueValidation = (['blend', 'p91', 'category', 'age', 'growth', 'chains'] as ValueTerm[]).map(valueMetrics);
const grossOf = fitValue(peers91, 'blend');

// ---------- odds: peer-record ensemble, label is a recorded symbol ----------
type Encoders = {
  category: Map<string, number>; primary: Map<string, number>;
  chain: Map<string, number>; stem: Map<string, number>; stemCount: Map<string, number>;
  prior: number;
};
function targetMap(rows: Protocol[], key: (p: Protocol) => string[], m: number, prior: number) {
  const sums = new Map<string, [number, number]>();
  rows.forEach((p) => key(p).forEach((k) => {
    const [s, n] = sums.get(k) || [0, 0];
    sums.set(k, [s + (hasToken(p) ? 1 : 0), n + 1]);
  }));
  return new Map([...sums].map(([k, [s, n]]) => [k, (s + m * prior) / (n + m)]));
}
function makeEncoders(rows: Protocol[]): Encoders {
  const prior = mean(rows.map((p) => hasToken(p) ? 1 : 0));
  const stemCount = new Map<string, number>();
  rows.forEach((p) => stemCount.set(stemOf(p), (stemCount.get(stemOf(p)) || 0) + 1));
  return {
    prior, stemCount,
    category: targetMap(rows, (p) => [p.category || ''], 10, prior),
    primary: targetMap(rows, (p) => [p.chains[0] || ''], 10, prior),
    chain: targetMap(rows, (p) => p.chains, 10, prior),
    stem: targetMap(rows, (p) => [stemOf(p)], 2, prior),
  };
}
const lexicon: string[][] = [
  ['finance', 'financial', 'capital', 'fund'],
  ['protocol', 'network', 'dao', 'foundation', 'labs', 'lab'],
  ['swap', 'dex', 'exchange', 'trade', 'trading', 'perps', 'futures', 'options'],
  ['bridge', 'cross', 'omni', 'interchain'],
  ['staked', 'staking', 'stake', 'wrapped', 'liquid', 'restaking', 'restaked'],
  ['yield', 'vault', 'vaults', 'earn', 'farm', 'farming'],
  ['lending', 'lend', 'borrow', 'credit', 'loan'],
  ['ai', 'game', 'games', 'play', 'agent'],
  ['pay', 'payment', 'rwa', 'real', 'treasury', 'dollar', 'usd', 'stable'],
  ['sol', 'eth', 'btc', 'bitcoin', 'ethereum', 'solana', 'base', 'avax', 'bnb'],
];
const chainWords = new Set(['ethereum', 'solana', 'bitcoin', 'base', 'arbitrum', 'polygon',
  'avalanche', 'bsc', 'tron', 'ink', 'optimism', 'scroll', 'plasma', 'monad', 'hyperliquid']);
function nameSemantics(p: Protocol) {
  const tokens = p.slug.split('-').filter(Boolean);
  const tokenSet = new Set(tokens);
  const letters = p.name.replace(/[^A-Za-z]/g, '');
  const vowels = (letters.match(/[aeiouAEIOU]/g) || []).length;
  const catWords = (p.category || '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  let run = 0, maxRun = 0;
  for (const ch of p.slug.replace(/-/g, '')) {
    run = /[bcdfghjklmnpqrstvwxyz]/.test(ch) ? run + 1 : 0;
    maxRun = Math.max(maxRun, run);
  }
  return [
    ...lexicon.map((words) => words.some((w) => tokenSet.has(w)) ? 1 : 0),
    letters.length ? vowels / letters.length : 0,
    /^[A-Z]{2,}$/.test(p.name.trim()) ? 1 : 0,
    /[a-z][A-Z]/.test(p.name) ? 1 : 0,
    p.slug.endsWith('fi') ? 1 : 0,
    tokens.some((t) => chainWords.has(t)) ? 1 : 0,
    catWords.some((w) => tokenSet.has(w)) ? 1 : 0,
    maxRun / 5,
  ];
}
function oddsFeatures(p: Protocol, enc: Encoders) {
  const age = ageYears(p);
  const logTvl = Math.log(p.tvl_usd) - 17;
  const chainRates = p.chains.map((c) => enc.chain.get(c) ?? enc.prior);
  const stemRate = enc.stem.get(stemOf(p)) ?? enc.prior;
  const stemCount = enc.stemCount.get(stemOf(p)) || 0;
  return [
    Math.log1p(age ?? 4), age === null ? 1 : 0, logTvl, logTvl * logTvl / 10,
    clamp((p.change_7d || 0) / 100, -1, 1), Math.log(Math.max(1, p.chains.length)),
    Math.log(p.tvl_usd / Math.max(1, p.chains.length)) - 17,
    p.name.length / 20, p.name.split(/\s+/).length / 3, /\d/.test(p.name) ? 1 : 0,
    /\bv\d+\b/i.test(p.name + ' ' + p.slug) ? 1 : 0,
    logit(enc.category.get(p.category || '') ?? enc.prior),
    logit(enc.primary.get(p.chains[0] || '') ?? enc.prior),
    logit(Math.min(...chainRates)), logit(mean(chainRates)),
    logit(stemRate), stemCount > 1 ? 1 : 0, Math.log1p(stemCount),
    logit(stemRate) * (stemCount > 1 ? 1 : 0),
    ...nameSemantics(p),
  ];
}
const coreIdx = [0, 1, 2, 3, 11];
const richIdx = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const peerIdx = Array.from({ length: 19 }, (_, i) => i);
const semIdx = Array.from({ length: 36 }, (_, i) => i);
function encodedTrain(rows: Protocol[]) {
  // Inner out-of-fold encodings keep a row's own label out of its peer features.
  const inner = folds(rows, (p) => 'inner:' + p.slug, (p) => hasToken(p) ? 'y' : 'n');
  const bySlug = new Map<string, number[]>();
  inner.forEach((test) => {
    const testSet = new Set(test.map((p) => p.slug));
    const enc = makeEncoders(rows.filter((p) => !testSet.has(p.slug)));
    test.forEach((p) => bySlug.set(p.slug, oddsFeatures(p, enc)));
  });
  return rows.map((p) => bySlug.get(p.slug)!);
}
function logisticFit(X: number[][], y: number[]) {
  const d = X[0].length;
  const mu = Array.from({ length: d }, (_, j) => mean(X.map((x) => x[j])));
  const sd = Array.from({ length: d }, (_, j) => Math.max(0.05,
    Math.sqrt(mean(X.map((x) => (x[j] - mu[j]) ** 2)))));
  const Z = X.map((x) => [1, ...x.map((v, j) => (v - mu[j]) / sd[j])]);
  let beta = Array(d + 1).fill(0);
  beta[0] = logit(mean(y));
  for (let iter = 0; iter < 40; iter++) {
    const grad = Array(d + 1).fill(0);
    const hess = Array.from({ length: d + 1 }, () => Array(d + 1).fill(0));
    Z.forEach((z, i) => {
      const p = sigmoid(dot(z, beta));
      const w = Math.max(1e-6, p * (1 - p));
      for (let j = 0; j <= d; j++) {
        grad[j] += z[j] * (y[i] - p);
        for (let k = 0; k <= d; k++) hess[j][k] += w * z[j] * z[k];
      }
    });
    for (let j = 1; j <= d; j++) {
      const penalty = j === 1 ? 32 : j === 2 ? 8 : 2;
      hess[j][j] += penalty; grad[j] -= penalty * beta[j];
    }
    const step = solve(hess, grad);
    beta = beta.map((v, j) => v + clamp(step[j], -2, 2));
    if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }
  return (x: number[]) => sigmoid(beta[0] + dot(x.map((v, j) => (v - mu[j]) / sd[j]), beta.slice(1)));
}
function stumpFit(X: number[][], y: number[]) {
  const d = X[0].length;
  const edges = Array.from({ length: d }, (_, j) => {
    const vals = X.map((x) => x[j]).sort((a, b) => a - b);
    return [...new Set(Array.from({ length: 15 }, (_, i) => vals[Math.floor((i + 1) * vals.length / 16)]))];
  });
  const bins = X.map((x) => x.map((v, j) => edges[j].findIndex((cut) => v <= cut) === -1
    ? edges[j].length : edges[j].findIndex((cut) => v <= cut)));
  let score = Array(X.length).fill(logit(mean(y)));
  const trees: { j: number; cut: number; left: number; right: number }[] = [];
  for (let t = 0; t < 300; t++) {
    const grad = score.map((s, i) => sigmoid(s) - y[i]);
    const hess = score.map((s) => Math.max(1e-6, sigmoid(s) * (1 - sigmoid(s))));
    let best = { gain: -Infinity, j: 0, cut: 0, left: 0, right: 0 };
    for (let j = 0; j < d; j++) {
      const nb = edges[j].length + 1;
      const G = Array(nb).fill(0), H = Array(nb).fill(0), N = Array(nb).fill(0);
      X.forEach((_, i) => { const b = bins[i][j]; G[b] += grad[i]; H[b] += hess[i]; N[b]++; });
      const totalG = G.reduce((a, b) => a + b, 0), totalH = H.reduce((a, b) => a + b, 0);
      let gl = 0, hl = 0, nl = 0;
      for (let b = 0; b < edges[j].length; b++) {
        gl += G[b]; hl += H[b]; nl += N[b];
        const gr = totalG - gl, hr = totalH - hl, nr = X.length - nl;
        if (nl < 20 || nr < 20) continue;
        const gain = gl * gl / (hl + 1) + gr * gr / (hr + 1) - totalG * totalG / (totalH + 1);
        if (gain > best.gain) best = { gain, j, cut: edges[j][b], left: -gl / (hl + 1), right: -gr / (hr + 1) };
      }
    }
    if (!Number.isFinite(best.gain)) break;
    trees.push(best);
    score = score.map((s, i) => s + 0.05 * (X[i][best.j] <= best.cut ? best.left : best.right));
  }
  const base = logit(mean(y));
  return (x: number[]) => sigmoid(base + 0.05 * trees.reduce(
    (s, tree) => s + (x[tree.j] <= tree.cut ? tree.left : tree.right), 0));
}
type OddsKind = 'core' | 'rich' | 'peer-logistic' | 'peer-gbm' | 'ensemble' | 'namesem' | 'era-namesem';
function fitOdds(train: Protocol[], kind: OddsKind) {
  const enc = makeEncoders(train);
  const Xall = encodedTrain(train);
  const y = train.map((p) => hasToken(p) ? 1 : 0);
  const pick = (idx: number[]) => Xall.map((x) => idx.map((j) => x[j]));
  const pickOne = (x: number[], idx: number[]) => idx.map((j) => x[j]);
  if (kind === 'era-namesem') {
    // Era offset: inner out-of-fold residual logit per listing year, so a
    // cohort whose recorded-token prevalence shifted is recalibrated without
    // touching within-cohort ranking. Future years take the last train era.
    const inner: Protocol[][] = Array.from({ length: 5 }, () => []);
    [0, 1].forEach((label) => train.filter((p) => (hasToken(p) ? 1 : 0) === label)
      .sort((a, b) => hash('era:' + a.slug) - hash('era:' + b.slug))
      .forEach((p, i) => inner[i % 5].push(p)));
    const oof = new Map<string, number>();
    inner.forEach((test) => {
      const testSet = new Set(test.map((p) => p.slug));
      const predict = fitOdds(train.filter((p) => !testSet.has(p.slug)), 'namesem');
      test.forEach((p) => oof.set(p.slug, predict(p)));
    });
    const eraOf = (p: Protocol) => p.listed_at ? p.listed_at.slice(0, 4) : 'missing';
    const groups = new Map<string, Protocol[]>();
    train.forEach((p) => groups.set(eraOf(p), [...(groups.get(eraOf(p)) || []), p]));
    const delta = new Map<string, number>();
    groups.forEach((rows, era) => delta.set(era,
      logit(mean(rows.map((p) => hasToken(p) ? 1 : 0)))
      - logit(mean(rows.map((p) => oof.get(p.slug)!)))));
    const years = [...groups.keys()].filter((e) => e !== 'missing').sort();
    const base = fitOdds(train, 'namesem');
    return (p: Protocol) => {
      const era = eraOf(p);
      const d = delta.get(era) ?? delta.get(years[years.length - 1]) ?? 0;
      return sigmoid(logit(base(p)) + d);
    };
  }
  if (kind === 'ensemble' || kind === 'namesem') {
    const idx = kind === 'ensemble' ? peerIdx : semIdx;
    const logi = logisticFit(pick(idx), y);
    const gbm = stumpFit(pick(idx), y);
    return (p: Protocol) => {
      const x = oddsFeatures(p, enc);
      return (logi(pickOne(x, idx)) + gbm(pickOne(x, idx))) / 2;
    };
  }
  const idx = kind === 'core' ? coreIdx : kind === 'rich' ? richIdx : peerIdx;
  const model = kind === 'peer-gbm' ? stumpFit(pick(idx), y) : logisticFit(pick(idx), y);
  return (p: Protocol) => model(pickOne(oddsFeatures(p, enc), idx));
}
function aucBrier(pairs: [number, number][]) {
  const pos = pairs.filter(([, y]) => y === 1), neg = pairs.filter(([, y]) => y === 0);
  let wins = 0;
  pos.forEach(([p]) => neg.forEach(([q]) => { wins += p > q ? 1 : p === q ? 0.5 : 0; }));
  return {
    auc: wins / Math.max(1, pos.length * neg.length),
    brier: mean(pairs.map(([p, y]) => (p - y) ** 2)),
    n: pairs.length, positives: pos.length,
  };
}
function oddsMetrics(kind: OddsKind) {
  const deploy = (p: number) => p;
  const blind: [number, number][] = [];
  folds(protocols, (p) => p.slug, (p) => hasToken(p) ? 'y' : 'n').forEach((test) => {
    const testSet = new Set(test.map((p) => p.slug));
    const predict = fitOdds(protocols.filter((p) => !testSet.has(p.slug)), kind);
    test.forEach((p) => blind.push([deploy(predict(p)), hasToken(p) ? 1 : 0]));
  });
  const blocks = [2024, 2025, 2026].map((year) => {
    const train = protocols.filter((p) => p.listed_at && Number(p.listed_at.slice(0, 4)) < year);
    const test = protocols.filter((p) => p.listed_at && Number(p.listed_at.slice(0, 4)) === year);
    const predict = fitOdds(train, kind);
    return { year, ...aucBrier(test.map((p) => [deploy(predict(p)), hasToken(p) ? 1 : 0] as [number, number])) };
  });
  return {
    kind, blind: aucBrier(blind), blocks,
    walkAuc: mean(blocks.map((b) => b.auc)), walkBrier: mean(blocks.map((b) => b.brier)),
    worstAuc: Math.min(...blocks.map((b) => b.auc)),
  };
}
const oddsValidation = (['core', 'peer-logistic', 'peer-gbm', 'ensemble', 'era-namesem'] as OddsKind[]).map(oddsMetrics);
const rawOddsOf = fitOdds(protocols, 'era-namesem');
// Cross-sectional recorded-token scores are shrunk and intercept-shifted before
// they are read as launch odds for protocols that record no token yet.
const oddsOf = (p: Protocol) => sigmoid(0.65 * logit(rawOddsOf(p)) + 0.55);

// ---------- board, bootstrap ranges, farm economics ----------
const nearestPeers = (p: Protocol) => [...peers54]
  .sort((a, b) => Math.abs(Math.log(a.tvl_usd / p.tvl_usd)) - Math.abs(Math.log(b.tvl_usd / p.tvl_usd))
    || a.slug.localeCompare(b.slug))
  .slice(0, 3)
  .map((q) => ({ name: q.name, tvl: q.tvl_usd, mcap: q.mcap_usd || 0, ratio: (q.mcap_usd || 0) / q.tvl_usd }));
const prelim = rankedPool.map((p) => {
  const gross = grossOf(p);
  const odds = clamp(oddsOf(p), 0.02, 0.95);
  return { p, gross, odds, expected: gross * odds };
});
const bootGross: number[][] = prelim.map(() => []);
const bootRank: number[][] = prelim.map(() => []);
{
  const rand = rng(20261114);
  for (let draw = 0; draw < 400; draw++) {
    const sample = Array.from({ length: peers91.length }, () => peers91[Math.floor(rand() * peers91.length)]);
    const predict = fitValue(sample, 'blend');
    const values = prelim.map((r, i) => {
      const g = predict(r.p);
      bootGross[i].push(g);
      return g * r.odds;
    });
    const order = values.map((v, i) => [v, i] as [number, number]).sort((a, b) => b[0] - a[0]);
    order.forEach(([, i], rank) => bootRank[i].push(rank + 1));
  }
}
function farmFor(p: Protocol, gross: number) {
  const participating = Math.max(0.5 * p.tvl_usd, 25e6);
  const ev = gross * 0.05 * 0.5 * 5000 / participating;
  const cost = 30;
  const net = ev - cost;
  const hours = 1.2;
  const age = ageYears(p);
  const gates = p.tvl_usd >= 20e6 && (age === null || age >= 60 / 365)
    && (p.change_7d === null || p.change_7d > -25) && p.category !== 'Staking Pool';
  return { ev, net, netHour: net / hours, gates, participating };
}
const farmRanked = prelim.map((r) => ({ slug: r.p.slug, ...farmFor(r.p, r.gross) }))
  .filter((f) => f.gates && f.ev >= 60)
  .sort((a, b) => b.ev - a.ev || a.slug.localeCompare(b.slug));
const farmPanelSlugs = new Set(farmRanked.slice(0, 15).map((f) => f.slug));
const rows: Row[] = prelim.map((r, i) => {
  const farm = farmFor(r.p, r.gross);
  const verdict = farmPanelSlugs.has(r.p.slug) ? 'FARM'
    : farm.gates && farm.ev >= 45 ? 'THIN' : 'SKIP';
  return {
    ...r.p, watchlist: watch.has(r.p.slug), gross: r.gross, odds: r.odds, expected: r.expected,
    p25: quantile(bootGross[i], 0.25) * r.odds, p75: quantile(bootGross[i], 0.75) * r.odds,
    rankLo: Math.round(quantile(bootRank[i], 0.1)), rankHi: Math.round(quantile(bootRank[i], 0.9)),
    farmEv: farm.ev, farmNet: farm.net, farmNetHour: farm.netHour, verdict,
    peers: nearestPeers(r.p),
  };
}).sort((a, b) => b.expected - a.expected || a.slug.localeCompare(b.slug));
const money = (x: number) => '$' + Math.round(x).toLocaleString('en-US');
function farmSteps(r: Row) {
  const chain = r.chains[0] || 'its main chain';
  const gas = /ethereum/i.test(chain) ? 12 : /solana|base|arbitrum|polygon/i.test(chain) ? 2 : 4;
  const action = r.category === 'Dexs' ? 'swap and provide a small liquidity position'
    : r.category === 'Lending' || r.category === 'CDP' ? 'supply collateral and borrow a small amount'
    : r.category === 'Risk Curators' || r.category === 'Onchain Capital Allocator' ? 'deposit into a curated vault and keep the position'
    : r.category === 'Derivatives' || r.category === 'Basis Trading' ? 'open and close a small hedged position'
    : 'use the flagship product with a real balance';
  const steps = [
    `Use a fresh wallet on ${chain}; fund gas first (about $${gas} gas, 10 minutes).`,
    `Start with the $5,000 standard ticket on ${r.name}; keep size fixed until eligibility is visible (15 minutes).`,
    `Core action: ${action}; repeat it weekly rather than one large burst (about 35 minutes to set up).`,
    `Repeat the core action once a week and keep receipts; budget $${gas} gas and 12 minutes per repeat.`,
    `Hold through at least one full month so time-weighted snapshots can see the balance (5 minutes to check).`,
    r.chains.length > 1
      ? `Add a second chain only if ${r.name} counts it; each extra chain costs about $${gas} gas and 20 minutes.`
      : `Stay on ${chain}; extra chains do not help this protocol and only add gas (5 minutes to confirm).`,
    `Track TVL and the protocol record weekly; exit if the record changes (10 minutes per check).`,
    `If a token is announced, verify the claim only from the protocol's own channels before signing (15 minutes).`,
    `Verdict ${r.verdict}: base-case value ${money(r.farmEv)} on the standard ticket, $30 all-in cost, 1.2 active hours, net ${money(r.farmNet)} (${money(r.farmNetHour)}/hour).`,
  ];
  if (r.category === 'Staking Pool') {
    steps[8] = `Verdict SKIP: Staking Pool TVL is staked principal, so the implied value is not comparable; base-case value ${money(r.farmEv)} is shown but not farmed.`;
  }
  return steps;
}
const boardRows = rows.map((r, i) => ({
  slug: r.slug, name: r.name, rank: i + 1,
  implied_value_usd: Math.max(1, Math.round(r.expected)),
  farm_steps: farmSteps(r),
}));
for (let i = 1; i < boardRows.length; i++) {
  if (boardRows[i].implied_value_usd > boardRows[i - 1].implied_value_usd) {
    boardRows[i].implied_value_usd = boardRows[i - 1].implied_value_usd;
  }
}
const checksum = Math.round(hash(JSON.stringify(boardRows)) * 1e9).toString(16);
const verdictCounts = {
  FARM: rows.filter((r) => r.verdict === 'FARM').length,
  THIN: rows.filter((r) => r.verdict === 'THIN').length,
  SKIP: rows.filter((r) => r.verdict === 'SKIP').length,
};
const compactRow = (r: Row, i: number) => [
  r.slug, r.name, r.category, r.chains.join(', '), r.tvl_usd,
  r.change_7d === null ? null : Number(r.change_7d.toFixed(1)),
  ageYears(r) === null ? null : Number(ageYears(r)!.toFixed(1)), r.watchlist ? 1 : 0,
  Math.round(r.gross / 1000), Number(r.odds.toFixed(3)), Math.round(r.expected / 1000),
  Math.round(r.p25 / 1000), Math.round(r.p75 / 1000), r.rankLo, r.rankHi,
  r.verdict, Number(r.farmEv.toFixed(1)), Number(r.farmNetHour.toFixed(1)),
  r.peers.map((p) => [p.name, Number(p.ratio.toFixed(3))]),
];
const dashboardData = {
  meta: {
    asOf: snapshot.as_of, ranked: rows.length, live: livePool.length, setAside: setAsidePool.length,
    watchlist: rows.filter((r) => r.watchlist).length, checksum, verdictCounts,
    totalExpected: Math.round(rows.reduce((s, r) => s + r.expected, 0)),
    totalTvl: rows.reduce((s, r) => s + r.tvl_usd, 0),
    valueValidation: valueValidation.map((v) => [v.term, Number(v.blindGeo.toFixed(2)),
      Number(v.walkGeo.toFixed(2)), Number(v.blindAllGeo.toFixed(2))]),
    oddsValidation: oddsValidation.map((v) => [v.kind, Number(v.blind.auc.toFixed(3)),
      Number(v.blind.brier.toFixed(3)), Number(v.walkAuc.toFixed(3)), Number(v.walkBrier.toFixed(3)),
      Number(v.worstAuc.toFixed(3))]),
  },
  rows: rows.map(compactRow),
  live: livePool.slice(0, 40).map((p) => [p.name, p.category, p.tvl_usd, p.mcap_usd]),
  setAside: setAsidePool.slice(0, 40).map((p) => [p.name, p.category, p.tvl_usd]),
};
mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, 'board.json'), JSON.stringify({ rows: boardRows }) + '\n');
const dashOut = join(outputDir, 'dashboard');
mkdirSync(dashOut, { recursive: true });
if (resolve(join(root, 'dashboard')) !== resolve(dashOut)) {
  cpSync(join(root, 'dashboard'), dashOut, { recursive: true });
}
writeFileSync(join(dashOut, 'data.js'), 'window.RADAR=' + JSON.stringify(dashboardData) + ';\n');
if (existsSync(join(root, 'screenshots'))
  && resolve(join(root, 'screenshots')) !== resolve(join(outputDir, 'screenshots'))) {
  cpSync(join(root, 'screenshots'), join(outputDir, 'screenshots'), { recursive: true });
}
writeFileSync(join(outputDir, 'dossier.json'),
  JSON.stringify(JSON.parse(Buffer.from(
    buildDossier(outputDir, { text_max_bytes: 65536 })).toString('utf8'))) + '\n');
console.log(JSON.stringify({
  ranked: rows.length, live: livePool.length, setAside: setAsidePool.length,
  watchlist: dashboardData.meta.watchlist, verdictCounts,
  top: rows.slice(0, 5).map((r) => [r.name, Math.round(r.expected), Number(r.odds.toFixed(3)), r.verdict]),
  valueValidation, oddsValidation,
}, null, 2));
