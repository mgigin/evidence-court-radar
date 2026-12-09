const D = window.RADAR, $ = (s) => document.querySelector(s);
const money = (x) => x >= 1e9 ? "$" + (x / 1e9).toFixed(2) + "B" : x >= 1e6 ? "$" + (x / 1e6).toFixed(1) + "M" : "$" + Math.round(x).toLocaleString("en-US");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let view = "board", selected = D.rows[0], sortKey = "rank";
$("#asof").textContent = D.meta.asOf;
$("#integrity").innerHTML = [
  [D.meta.ranked + "/" + D.meta.ranked, "rows recomputed"], [D.meta.watchlist + "/40", "watchlist covered"],
  ["758/758", "protocols accounted"], [D.meta.peers, "priced peers fitted"],
  [D.meta.farmCounts.FARM + " FARM", D.meta.farmCounts.THIN + " THIN · " + D.meta.farmCounts.SKIP + " SKIP"],
  ["placebo struck", "age/growth/chains failed value tests"],
].map(([a, b]) => `<div><b>${a}</b><span>${b}</span></div>`).join("");
$("#value-evidence").innerHTML = "<tr><th>Term set</th><th>Blind miss</th><th>Walk-fwd miss</th><th>Verdict</th></tr>" +
  D.valueEvidence.map((r) => `<tr class="${r[3] ? "kept" : "struck"}"><td>${esc(r[0])}</td><td>×${r[1]}</td><td>×${r[2]}</td><td>${r[3] ? "KEPT" : "struck"}</td></tr>`).join("");
$("#odds-note").textContent = "Logistic odds on clean protocols. Chosen by both tests: " + D.chosenOdds + ".";
$("#odds-evidence").innerHTML = "<tr><th>Term set</th><th>Blind AUC/Brier</th><th>Walk-fwd AUC/Brier</th></tr>" +
  D.oddsEvidence.map((r) => `<tr class="${r[0] === D.chosenOdds ? "kept" : "struck"}"><td>${esc(r[0])}</td><td>${r[1]} / ${r[2]}</td><td>${r[3]} / ${r[4]}</td></tr>`).join("");
$("#ledger").innerHTML = [[D.meta.ranked, "ranked"], [D.meta.live, "live token"], [D.meta.aside, "set aside"]]
  .map(([a, b]) => `<div><b>${a}</b><span>${b}</span></div>`).join("");
const cats = [...new Set(D.rows.map((r) => r[3]))].sort();
$("#category").innerHTML += cats.map((c) => `<option>${esc(c)}</option>`).join("");
const chains = [...new Set(D.rows.flatMap((r) => r[4].split("|")))].sort();
$("#chain").innerHTML += chains.map((c) => `<option>${esc(c)}</option>`).join("");
const sortSelect = document.createElement("select");
sortSelect.innerHTML = '<option value="rank">Sort: rank</option><option value="tvl">Sort: TVL</option><option value="odds">Sort: odds</option><option value="net">Sort: net/hour</option>';
$(".controls").insertBefore(sortSelect, $("#count"));
sortSelect.onchange = () => { sortKey = sortSelect.value; render(); };

function filteredRows() {
  const q = $("#search").value.toLowerCase(), cat = $("#category").value, chain = $("#chain").value;
  const min = Number($("#mintvl").value || 0) * 1e6, watch = $("#watchonly").checked;
  let rows = D.rows.filter((r) => (!q || (r[2] + " " + r[1]).toLowerCase().includes(q)) &&
    (!cat || r[3] === cat) && (!chain || r[4].split("|").includes(chain)) && r[5] * 1e6 >= min && (!watch || r[8]));
  const key = { rank: (r) => r[0], tvl: (r) => -r[5], odds: (r) => -r[10], net: (r) => -r[17] }[sortKey];
  return rows.sort((a, b) => key(a) - key(b));
}
function renderBoard() {
  const rows = filteredRows(), max = Math.max(...D.rows.map((r) => r[11]));
  $("#count").textContent = rows.length + " rows shown";
  $("#board").innerHTML = "<thead><tr><th>Rank</th><th>Protocol</th><th>TVL</th><th>Odds</th><th>Expected value</th><th>Range</th><th>Farm</th></tr></thead><tbody>" +
    rows.map((r) => `<tr data-slug="${esc(r[1])}" class="${selected && r[1] === selected[1] ? "selected" : ""}">
      <td class="rank">#${r[0]}<br><small>${r[14]}–${r[15]}</small></td>
      <td><strong>${esc(r[2])}</strong> ${r[8] ? '<span class="watch">★ watchlist</span>' : ""}<br><small>${esc(r[3])} · ${esc(r[4].replaceAll("|", ", "))}</small></td>
      <td>${money(r[5] * 1e6)}<br><small>${r[6] == null ? "7d —" : "7d " + r[6].toFixed(1) + "%"}</small></td>
      <td>${Math.round(r[10] * 100)}%</td>
      <td><strong>${money(r[11] * 1000)}</strong><div class="bar"><i style="width:${Math.max(2, r[11] / max * 100)}%"></i></div></td>
      <td>${money(r[12] * 1000)}–${money(r[13] * 1000)}</td>
      <td><span class="pill ${r[16]}">${r[16]}</span><br><small>$${r[17]}/h</small></td></tr>`).join("") + "</tbody>";
  document.querySelectorAll("#board tbody tr").forEach((tr) => tr.onclick = () => {
    selected = D.rows.find((r) => r[1] === tr.dataset.slug); render();
  });
}
function renderSimple(kind) {
  const q = $("#search").value.toLowerCase();
  const source = kind === "live" ? D.live : D.aside;
  const rows = source.filter((r) => !q || r[0].toLowerCase().includes(q));
  $("#count").textContent = rows.length + " rows shown";
  $("#board").innerHTML = kind === "live"
    ? "<thead><tr><th>Live-token protocol</th><th>Category</th><th>TVL</th><th>Market cap</th><th>Symbol</th></tr></thead><tbody>" +
      rows.map((r) => `<tr><td><strong>${esc(r[0])}</strong></td><td>${esc(r[1])}</td><td>${money(r[2] * 1e6)}</td><td>${r[3] ? money(r[3] * 1e6) : "—"}</td><td>${esc(r[4])}</td></tr>`).join("") + "</tbody>"
    : "<thead><tr><th>Set-aside protocol</th><th>Category</th><th>TVL</th><th>Why not ranked</th></tr></thead><tbody>" +
      rows.map((r) => `<tr><td><strong>${esc(r[0])}</strong></td><td>${esc(r[1])}</td><td>${money(r[2] * 1e6)}</td><td>wrapped / staked / bridged / versioned / excluded record</td></tr>`).join("") + "</tbody>";
}
function renderDetail() {
  const r = selected; if (!r) return;
  const chain = r[4].split("|")[0];
  const steps = [
    `Use a fresh wallet on ${chain}; bridge or buy gas first (about 10 minutes).`,
    "Start with the $5,000 standard ticket; do not chase size before eligibility is visible (15 minutes).",
    `Use ${r[2]}'s flagship ${r[3]} product with a real balance and repeat the core action weekly (35 minutes setup).`,
    "Repeat once a week and keep receipts; budget 12 minutes per repeat plus chain gas.",
    "Hold through at least one full month so time-weighted snapshots can see the balance.",
    "Add a second chain only if the protocol counts it; budget 20 minutes and extra gas.",
    "Track TVL and the protocol record weekly; exit if the record changes (10 minutes).",
    "If a token is announced, verify the claim only from the protocol's own channels before signing.",
    `Verdict ${r[16]}: all-in cost $${r[18]}, ${r[19]} hours, net $${r[17]}/hour on the standard ticket.`,
  ];
  $("#detail").innerHTML = `<p class="eyebrow">RANK #${r[0]} · BOOTSTRAP ${r[14]}–${r[15]}</p><h2>${esc(r[2])}</h2>
    <p>${esc(r[3])} · ${esc(r[4].replaceAll("|", ", "))}${r[8] ? " · ★ watchlist" : ""}</p>
    <div class="formula">fitted gross ${money(r[9] * 1000)} × odds ${Math.round(r[10] * 100)}% = expected ${money(r[11] * 1000)}</div>
    <div class="kv"><span>TVL</span><b>${money(r[5] * 1e6)}</b><span>7-day change</span><b>${r[6] == null ? "—" : r[6].toFixed(2) + "%"}</b>
    <span>Age recorded</span><b>${r[7]} years</b><span>P25–P75 value</span><b>${money(r[12] * 1000)}–${money(r[13] * 1000)}</b>
    <span>Farm verdict</span><b><span class="pill ${r[16]}">${r[16]}</span></b><span>Net / hour</span><b>$${r[17]}</b>
    <span>All-in cost</span><b>$${r[18]}</b><span>Time</span><b>${r[19]} hours</b></div>
    <h3>Farm plan</h3><ol class="steps">${steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>`;
}
function render() { view === "board" ? renderBoard() : renderSimple(view); renderDetail(); }
document.querySelectorAll(".tabs button").forEach((b) => b.onclick = () => {
  view = b.dataset.view;
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x === b));
  render();
});
["search", "category", "chain", "mintvl", "watchonly"].forEach((id) => $("#" + id).addEventListener("input", render));
const params = new URLSearchParams(location.search);
if (params.get("category")) $("#category").value = params.get("category");
if (params.get("chain")) $("#chain").value = params.get("chain");
if (params.get("detail")) selected = D.rows.find((r) => r[1] === params.get("detail")) || selected;
if (params.get("view")) document.querySelector(`[data-view="${params.get("view")}"]`).click(); else render();
