/**
 * Evaluate HotS Clash/Control/Tempo style prediction on local replays.
 *
 *   node heroes/eval_comp_styles.js
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname);
const DEFAULT_DIR = path.join(
  "C:",
  "Users",
  "jjslo",
  "Code",
  "HotsDraftSite",
  "data",
  "replays",
  "matches"
);

function loadApi() {
  const root = {};
  const code = fs.readFileSync(path.join(ROOT, "comp-styles.js"), "utf8");
  vm.runInNewContext(code, { window: root, globalThis: root });
  const api = root.HotsCompStyles;
  api.loadTables(
    JSON.parse(fs.readFileSync(path.join(ROOT, "herovalues.json"), "utf8")),
    JSON.parse(fs.readFileSync(path.join(ROOT, "hotsroles.json"), "utf8"))
  );
  return api;
}

function teamOk(team) {
  return Array.isArray(team) && team.length === 5 && team.every(Boolean);
}

function loadMatches(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .map((n) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dir, n), "utf8"));
      } catch (e) {
        return null;
      }
    })
    .filter(Boolean);
}

function pairKey(a, b) {
  return a + ">" + b;
}

function pct(x) {
  if (x == null || Number.isNaN(x)) return "n/a";
  return (100 * x).toFixed(1) + "%";
}

function main() {
  const dir = DEFAULT_DIR;
  const api = loadApi();
  const matches = loadMatches(dir)
    .filter((m) => teamOk(m.teams && m.teams[0]) && teamOk(m.teams && m.teams[1]) && (m.winner === 0 || m.winner === 1))
    .sort((a, b) => (a.replayID || 0) - (b.replayID || 0));

  const cut = Math.floor(matches.length * 0.8);
  const train = matches.slice(0, cut);
  const test = matches.slice(cut);

  const majorCounts = {};
  let usable = 0;
  let decided = 0;
  let correct = 0;
  let sameMajor = 0;
  let brier = 0;

  for (const m of matches) {
    const pred = api.predictFeature(m.teams[0], m.teams[1]);
    usable += 1;
    majorCounts[pred.blue.major] = (majorCounts[pred.blue.major] || 0) + 1;
    majorCounts[pred.red.major] = (majorCounts[pred.red.major] || 0) + 1;
    if (pred.blue.major === pred.red.major) sameMajor += 1;
    const p0 = 1 / (1 + Math.exp(-(pred.elo || 0) / 400));
    const y0 = m.winner === 0 ? 1 : 0;
    brier += (p0 - y0) * (p0 - y0);
    if (Math.abs(pred.elo || 0) < 0.5) continue;
    decided += 1;
    if (pred.elo > 0 === (m.winner === 0)) correct += 1;
  }

  // Holdout prior
  let priorDec = 0;
  let priorHit = 0;
  for (const m of test) {
    const pred = api.predictFeature(m.teams[0], m.teams[1]);
    if (Math.abs(pred.elo || 0) < 0.5) continue;
    priorDec += 1;
    if (pred.elo > 0 === (m.winner === 0)) priorHit += 1;
  }

  // Holdout empirical major H2H
  const h2h = {};
  for (const m of train) {
    const b = api.classify(m.teams[0]);
    const r = api.classify(m.teams[1]);
    if (b.major === r.major) continue;
    const ab = pairKey(b.major, r.major);
    const ba = pairKey(r.major, b.major);
    if (!h2h[ab]) h2h[ab] = { w: 0, n: 0 };
    if (!h2h[ba]) h2h[ba] = { w: 0, n: 0 };
    h2h[ab].n += 1;
    h2h[ba].n += 1;
    if (m.winner === 0) h2h[ab].w += 1;
    else h2h[ba].w += 1;
  }
  let empDec = 0;
  let empHit = 0;
  for (const m of test) {
    const b = api.classify(m.teams[0]);
    const r = api.classify(m.teams[1]);
    if (b.major === r.major) continue;
    const rec = h2h[pairKey(b.major, r.major)] || { w: 0, n: 0 };
    const wr = (rec.w + 10) / (rec.n + 20);
    const edge = wr - 0.5;
    if (Math.abs(edge) < 0.015) continue;
    empDec += 1;
    if (edge > 0 === (m.winner === 0)) empHit += 1;
  }

  console.log("Corpus:", dir);
  console.log("Usable", usable, "· same-major", sameMajor, "· decided", decided);
  console.log("All-sample style+axis accuracy:", pct(correct / decided), `(${correct}/${decided})`);
  console.log("Holdout style+axis:", pct(priorHit / priorDec), `(${priorHit}/${priorDec})`);
  console.log("Holdout empirical major H2H:", pct(empHit / empDec), `(${empHit}/${empDec})`);
  console.log("Brier:", (brier / usable).toFixed(4));
  console.log("Major frequency:", majorCounts);
  console.log("Train H2H (n>=20):");
  Object.keys(h2h)
    .map((k) => ({ k, n: h2h[k].n, wr: h2h[k].w / h2h[k].n }))
    .filter((r) => r.n >= 20)
    .sort((a, b) => b.n - a.n)
    .forEach((r) => console.log(" ", r.k, pct(r.wr), `n=${r.n}`));

  const archetypes = [
    { label: "clash", team: ["Diablo", "Jaina", "Kael'thas", "Uther", "Sonya"] },
    { label: "control", team: ["Auriel", "Valla", "Tyrael", "Johanna", "Medivh"] },
    { label: "control", team: ["Chromie", "Junkrat", "Azmodan", "Malfurion", "Blaze"] },
    { label: "tempo", team: ["Dehaka", "Falstad", "Brightwing", "The Lost Vikings", "Abathur"] },
  ];
  let archHit = 0;
  console.log("Archetype label check:");
  for (const row of archetypes) {
    const c = api.classify(row.team);
    const ok = c.major === row.label;
    if (ok) archHit += 1;
    console.log(" ", row.label, "→", c.label, ok ? "OK" : "MISS");
  }
  console.log("Archetype accuracy:", pct(archHit / archetypes.length), `(${archHit}/${archetypes.length})`);
}

main();
