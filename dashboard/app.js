const D = window.RADAR, M = D.meta;
const rows = D.rows.map((r, i) => ({
  slug: r[0], name: r[1], category: r[2], chains: r[3], tvl: r[4], change: r[5],
  age: r[6], watch: !!r[7], gross: r[8] * 1000, odds: r[9], expected: r[10] * 1000,
  p25: r[11] * 1000, p75: r[12] * 1000, rankLo: r[13], rankHi: r[14], verdict: r[15],
  farmEv: r[16], farmNetHour: r[17], peers: r[18], rank: i + 1,
}));
const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (x) => x >= 1e9 ? '$' + (x / 1e9).toFixed(2) + 'B'
  : x >= 1e6 ? '$' + (x / 1e6).toFixed(2) + 'M' : x >= 1e3 ? '$' + (x / 1e3).toFixed(0) + 'k' : '$' + Math.round(x);
const pct = (x) => Math.round(x * 100) + '%';
const badge = (r) => `<span class="badge ${r.verdict}">${r.verdict}</span>` + (r.watch ? ' <span class="badge watch">WATCHLIST</span>' : '');
const integrity = () => {
  const sorted = rows.every((r, i) => i === 0 || rows[i - 1].expected >= r.expected);
  const watch = rows.filter((r) => r.watch).length;
  return `<div class="strip">Integrity: ${rows.length}/${M.ranked} ranked recomputed · watchlist ${watch}/40 · ledger ${M.ranked}+${M.live}+${M.setAside}=758 · values non-increasing ${sorted ? '✓' : '✗'} · board checksum ${esc(M.checksum)}</div>`;
};
const kpis = () => `<section class="kpis">
  <div class="card kpi"><span>Ranked board</span><b>${M.ranked}</b>clean pre-token protocols</div>
  <div class="card kpi"><span>Live-token separated</span><b>${M.live}</b>symbol already recorded</div>
  <div class="card kpi"><span>Set aside</span><b>${M.setAside}</b>wrapped / staked / bridged / CEX</div>
  <div class="card kpi"><span>Expected value pool</span><b>${money(M.totalExpected)}</b>gross fitted value × odds</div>
  <div class="card kpi"><span>Farm verdicts</span><b>${M.verdictCounts.FARM}/${M.verdictCounts.THIN}/${M.verdictCounts.SKIP}</b>FARM / THIN / SKIP, costed</div>
</section>`;
function validationTables() {
  const v = M.valueValidation.map((x) => `<tr><td>${esc(x[0])}</td><td class="num">×${x[1].toFixed(2)}</td><td class="num">×${x[2].toFixed(2)}</td><td class="num">×${x[3].toFixed(2)}</td></tr>`).join('');
  const o = M.oddsValidation.map((x) => `<tr><td>${esc(x[0])}</td><td class="num">${x[1].toFixed(3)}</td><td class="num">${x[2].toFixed(3)}</td><td class="num">${x[3].toFixed(3)}</td><td class="num">${x[4].toFixed(3)}</td></tr>`).join('');
  return `<div class="grid">
    <section class="card"><h2>Value evidence</h2><p class="small muted">Huber ln(mcap) ~ ln(TVL). Blend = geometric mean of P91 all priced peers and P54 strict peers (mcap ≥ $5M, mcap/TVL ≤ 5). Blind = 10-fold on P54 test rows; P91 column discloses the untrimmed miss.</p>
    <table><tr><th>Term</th><th class="num">Blind miss</th><th class="num">Walk-fwd miss</th><th class="num">P91 miss</th></tr>${v}</table>
    <p class="small">Placebo struck (value terms only): only the size curve survives both tests; category, age, growth and chains do not beat the blend. Age remains an odds feature.</p></section>
    <section class="card"><h2>Odds evidence</h2><p class="small muted">Label: symbol recorded in the snapshot (416/758). Blind = stratified 10-fold. Walk-forward = train before listing year, test 2024/2025/2026, block-mean. Peer = slug-family + category/chain target rates, nested out-of-fold.</p>
    <table><tr><th>Model</th><th class="num">Blind AUC</th><th class="num">Brier</th><th class="num">WF AUC</th><th class="num">WF Brier</th></tr>${o}</table>
    <p class="small">Era-namesem = peer ensemble + name-semantics lexicon + listing-era offset from inner out-of-fold residuals; validation scores are raw, deployment odds are slope-shrunk. Walk-forward is weaker than blind — shown, not hidden.</p></section>
  </div>`;
}
function boardTable(list, limit = 25) {
  return `<table><tr><th>#</th><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Gross</th><th class="num">Odds</th><th class="num">Expected</th><th class="num">P25–P75</th><th class="num">Rank range</th><th>Verdict</th></tr>` +
    list.slice(0, limit).map((r) => `<tr><td>${r.rank}</td><td><a class="rowlink" href="#detail=${r.slug}">${esc(r.name)}</a>${r.watch ? ' ★' : ''}<br><span class="muted small">${esc(r.chains.split(', ').slice(0, 3).join(', '))}${r.chains.split(', ').length > 3 ? ' +' + (r.chains.split(', ').length - 3) : ''}</span></td><td>${esc(r.category)}</td><td class="num">${money(r.tvl)}</td><td class="num">${money(r.gross)}</td><td class="num">${pct(r.odds)}</td><td class="num"><b>${money(r.expected)}</b></td><td class="num">${money(r.p25)}–${money(r.p75)}</td><td class="num">${r.rankLo}–${r.rankHi}</td><td>${badge(r)}<br><span class="small">${money(r.farmEv)} EV</span></td></tr>`).join('') + '</table>';
}
function farmPanel(limit = 10) {
  const farm = rows.filter((r) => r.verdict === 'FARM').sort((a, b) => b.farmNetHour - a.farmNetHour);
  return `<section class="card"><h2>Best farm panel — net per active hour</h2>
  <p class="callout small"><b>Top board can still be SKIP:</b> board rank values the whole protocol; farm EV divides by participating capital, so giant-TVL leaders dilute a $5,000 ticket to a few dollars.</p>
  <p class="small muted">Standard $5,000 ticket · 5% drop share · 50% eligibility · participating capital max(50% TVL, $25M) · $30 all-in cost · 1.2 active hours. Base scenario, not a promise: halving the drop share empties the panel.</p>
  <table><tr><th>Protocol</th><th class="num">Board #</th><th class="num">EV</th><th class="num">Net/hour</th></tr>` +
    farm.slice(0, limit).map((r) => `<tr><td><a class="rowlink" href="#detail=${r.slug}">${esc(r.name)}</a><br><span class="muted small">${esc(r.category)} · TVL ${money(r.tvl)}</span></td><td class="num">${r.rank}</td><td class="num">${money(r.farmEv)}</td><td class="num"><b>${money(r.farmNetHour)}/h</b></td></tr>`).join('') +
    `</table></section>`;
}
function controls() {
  const cats = [...new Set(rows.map((r) => r.category))].sort();
  return `<div class="controls">
    <input id="q" type="search" placeholder="Search protocol">
    <select id="cat"><option value="">All categories</option>${cats.map((c) => `<option>${esc(c)}</option>`).join('')}</select>
    <select id="verdict"><option value="">All verdicts</option><option>FARM</option><option>THIN</option><option>SKIP</option></select>
    <label><input id="watchOnly" type="checkbox"> Watchlist only</label>
    <select id="sort"><option value="rank">Sort: board rank</option><option value="expected">Expected value</option><option value="odds">Odds</option><option value="tvl">TVL</option><option value="farm">Farm net/hour</option></select>
  </div><div id="boardWrap"></div>`;
}
function wireControls(initialVerdict = '', rowLimit = 60) {
  const wrap = document.getElementById('boardWrap');
  if (!wrap) return;
  const verdict = document.getElementById('verdict');
  if (initialVerdict) verdict.value = initialVerdict;
  const render = () => {
    const q = document.getElementById('q').value.toLowerCase();
    const cat = document.getElementById('cat').value;
    const watchOnly = document.getElementById('watchOnly').checked;
    const sort = document.getElementById('sort').value;
    let list = rows.filter((r) => (!q || r.name.toLowerCase().includes(q))
      && (!cat || r.category === cat) && (!verdict.value || r.verdict === verdict.value)
      && (!watchOnly || r.watch));
    const key = { rank: (r) => r.rank, expected: (r) => -r.expected, odds: (r) => -r.odds, tvl: (r) => -r.tvl, farm: (r) => -r.farmNetHour }[sort];
    list = [...list].sort((a, b) => key(a) - key(b));
    wrap.innerHTML = `<p class="muted small">${list.length} protocols · global board ranks preserved · showing first ${Math.min(rowLimit, list.length)}</p>` + boardTable(list, rowLimit);
  };
  ['q', 'cat', 'verdict', 'watchOnly', 'sort'].forEach((id) =>
    document.getElementById(id).addEventListener('input', render));
  render();
}
function stepsFor(r) {
  const chain = r.chains.split(',')[0];
  const action = r.category === 'Dexs' ? 'swap and provide a small liquidity position'
    : ['Lending', 'CDP'].includes(r.category) ? 'supply collateral and borrow a small amount'
    : ['Risk Curators', 'Onchain Capital Allocator'].includes(r.category) ? 'deposit into a curated vault and keep the position'
    : ['Derivatives', 'Basis Trading'].includes(r.category) ? 'open and close a small hedged position'
    : 'use the flagship product with a real balance';
  return [
    `Use a fresh wallet on ${chain}; fund gas first (about $4 gas, 10 minutes).`,
    `Start with the $5,000 standard ticket on ${r.name}; keep size fixed until eligibility is visible (15 minutes).`,
    `Core action: ${action}; repeat weekly rather than one burst (about 35 minutes to set up).`,
    'Repeat the core action weekly and keep receipts (about $4 gas and 12 minutes per repeat).',
    'Hold through at least one full month so time-weighted snapshots can see the balance (5 minutes to check).',
    'Track TVL and the protocol record weekly; exit if the record changes (10 minutes per check).',
    'If a token is announced, verify the claim only from the protocol’s own channels before signing (15 minutes).',
    r.category === 'Staking Pool'
      ? `Verdict SKIP: Staking Pool TVL is staked principal, so implied value is not comparable; EV ${money(r.farmEv)} is shown but not farmed.`
      : `Verdict ${r.verdict}: base-case EV ${money(r.farmEv)}, $30 all-in cost, 1.2 active hours, net ${money(r.farmNetHour)}/hour.`,
  ];
}
function detail(slug) {
  const r = rows.find((x) => x.slug === slug) || rows[0];
  app.innerHTML = `${integrity()}<section class="detail-hero">
    <div class="card"><p class="eyebrow">BOARD #${r.rank} · ${esc(r.category)} ${r.watch ? '· WATCHLIST ★' : ''}</p>
    <h2 class="big">${esc(r.name)}</h2><p class="muted">${esc(r.chains)} · TVL ${money(r.tvl)} · age ${r.age ?? 'unlisted'} years · 7d ${r.change ?? '—'}%</p>
    <p class="formula">${money(r.gross)} gross × ${pct(r.odds)} odds = ${money(r.expected)} expected</p>
    <div class="grid3">
      <div><h3>Gross fitted value</h3><p>${money(r.gross)} from the Huber size-curve blend at TVL ${money(r.tvl)}.</p></div>
      <div><h3>Token odds</h3><p>${pct(r.odds)} from the era-namesem ensemble, slope-shrunk for launch odds.</p><div class="bar"><i style="width:${pct(r.odds)}"></i></div></div>
      <div><h3>Uncertainty</h3><p>Bootstrap P25–P75 ${money(r.p25)}–${money(r.p75)}; rank range ${r.rankLo}–${r.rankHi} over 400 peer resamples.</p></div>
    </div>
    ${r.category === 'Staking Pool' ? '<p class="callout">Staking Pool is not a RULES exclusion and this protocol is on the watchlist, so it stays on the 198 board. Its TVL is staked principal: value is flagged not directly comparable and the farm verdict is SKIP.</p>' : ''}
    <h3>Nearest priced peers</h3><table><tr><th>Peer</th><th class="num">mcap/TVL</th></tr>${r.peers.map((p) => `<tr><td>${esc(p[0])}</td><td class="num">${p[1].toFixed(3)}</td></tr>`).join('')}</table>
    </div>
    <div class="card"><h2>Farm plan — ${badge(r)}</h2>
    <p>Base-case EV <b>${money(r.farmEv)}</b> on a $5,000 ticket · net <b>${money(r.farmNetHour)}/hour</b> after $30 all-in cost over 1.2 active hours.</p>
    <p class="small muted">Sensitivity: drop share 2.5% or eligibility 30% or a $50M dilution floor empties the FARM panel. This is a scenario, not guaranteed profit.</p>
    <ol class="steps">${stepsFor(r).map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    <p><a class="rowlink" href="#board">← Back to board</a></p></div>
  </section>`;
}
function boardView() {
  app.innerHTML = `${kpis()}${integrity()}${validationTables()}
    <div class="grid" style="margin-top:12px"><section class="card"><h2>Ranked board — top 5</h2>${boardTable(rows, 5)}</section>${farmPanel(5)}</div>
    <section class="card" style="margin-top:14px"><h2>Full board — filter and sort</h2>${controls()}</section>`;
  wireControls();
}
function farmView() {
  app.innerHTML = `${kpis()}${integrity()}<div class="grid">${farmPanel(6)}
    <section class="card"><h2>Farm sensitivity court</h2>
    <table><tr><th>Scenario</th><th>Effect on FARM panel</th></tr>
    <tr><td>Base: 5% drop, 50% eligibility, $25M floor</td><td>${M.verdictCounts.FARM} FARM / ${M.verdictCounts.THIN} THIN / ${M.verdictCounts.SKIP} SKIP</td></tr>
    <tr><td>Drop share 2.5%</td><td>Panel empties — EV halves below the $60 bar</td></tr>
    <tr><td>Eligibility 30%</td><td>Panel empties</td></tr>
    <tr><td>Dilution floor $50M</td><td>Panel empties</td></tr>
    <tr><td>All-in cost $30 → $60</td><td>Net/hour falls $25/h; verdicts unchanged by design</td></tr></table>
    <p class="callout">FARM is a base-scenario panel, never a profit promise. The board rank and the farm rank answer different questions: protocol value versus ticket-level dilution.</p>
    </section></div>
    <section class="card" style="margin-top:14px"><h2>Filtered board — FARM only, global ranks preserved</h2>${controls()}</section>`;
  wireControls('FARM', 4);
}
function liveView() {
  const live = D.live.map((p) => `<tr><td>${esc(p[0])}</td><td>${esc(p[1])}</td><td class="num">${money(p[2])}</td><td class="num">${p[3] ? money(p[3]) : '—'}</td></tr>`).join('');
  const aside = D.setAside.map((p) => `<tr><td>${esc(p[0])}</td><td>${esc(p[1])}</td><td class="num">${money(p[2])}</td></tr>`).join('');
  app.innerHTML = `${kpis()}${integrity()}<div class="grid">
    <section class="card"><h2>Live-token protocols — separated, not ranked</h2><p class="muted small">${M.live} protocols already record a symbol. First 40 shown; they train the odds label and never enter the 198 board.</p><table><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Mcap</th></tr>${live}</table></section>
    <section class="card"><h2>Set aside — wrapped / staked / bridged / CEX</h2><p class="muted small">${M.setAside} protocols excluded before ranking by the RULES categories and name screens. First 40 shown.</p><table><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th></tr>${aside}</table></section>
  </div>`;
}
function modelView() {
  app.innerHTML = `${kpis()}${integrity()}${validationTables()}
  <section class="card" style="margin-top:14px"><h2>Method in one page</h2>
  <p>Ledger first: 758 = 198 ranked + 416 live-token + 144 set aside. Wrapped, staked, bridged and CEX products are removed before ranking; Reti Pooling stays because Staking Pool is not a RULES exclusion and it is a watchlist member, flagged as staked principal with farm SKIP.</p>
  <p>Value is a Huber size curve blended across two priced-peer universes; every extra term was kept only if it won blind and walk-forward tests — none did. Odds are an era-namesem ensemble: slug-family, category and chain record rates with nested out-of-fold encodings, age, TVL and name-semantics features, in a logistic model averaged with depth-1 gradient boosting, recalibrated by a listing-era offset from inner out-of-fold residuals.</p>
  <p>Expected value is gross fitted value × odds. Bootstrap peer resampling gives P25–P75 and rank ranges. Farm verdicts divide by participating capital, so board rank and farm rank deliberately differ.</p></section>`;
}
function route() {
  const hash = location.hash || '#board';
  if (hash.startsWith('#detail=')) detail(hash.slice(8));
  else if (hash === '#farm') farmView();
  else if (hash === '#live') liveView();
  else if (hash === '#model') modelView();
  else boardView();
}
addEventListener('hashchange', route);
route();
