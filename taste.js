const TASTE_STORAGE = "whisper.taste.v2";
const TASTE_STORAGE_LEGACY = "whisper.taste.v1";
const RATE_MAX = 10;
const RATE_NEUTRAL = 5;
const W_COLLAB = 1.2;
const W_THEME = 1.05;
const W_VIBE = 1.45;
const W_POP = 0.35;
const HARD_AVOID = 2.4;
const PREDICT_MIN_RATINGS = 5;
const PREDICT_RIDGE_LAMBDA = 2.5;
const PREDICT_GENRES = [
  "Action",
  "Adventure",
  "Drama",
  "Comedy",
  "Crime",
  "Mystery",
  "Fantasy",
  "Sci-Fi",
  "Horror",
  "Thriller",
  "Psychological",
  "Romance",
  "Sports",
  "Reality",
  "Documentary",
  "War",
  "Family",
];
// Keep in sync with sync_tmdb_tv.py VIBE_NAMES.
const VIBE_NAMES = {
  Dark: true,
  Psychological: true,
  Sports: true,
  SliceOfLife: true,
  BattleShonen: true,
  Isekai: true,
  Romance: true,
  ComedyForward: true,
  MysteryThriller: true,
  PrestigeCrime: true,
  Wholesome: true,
  Gore: true,
  SlowBurn: true,
  SupernaturalHorror: true,
};
const LEGACY_SCORE = {
  loved: 10,
  liked: 8,
  meh: 5,
  disliked: 2,
};

let mediaBundle = { items: [], kinds: ["tv"] };
let collabEdges = {};
let itemByKey = {};
let itemByMalId = {};
let userState = { ratings: {}, watchlist: {}, avoid: {} };
let libraryFacet = "All"; // All | Anime | Live
let libraryGenre = "All";
let librarySearch = "";
let queueFacet = "All";
let queueGenre = "All";
let queueSearch = "";
let hateFacet = "All";
let hateGenre = "All";
let hateSearch = "";
let listFilter = "all";
let hideRated = false;
let ratingRefreshTimer = 0;
let recEngine = "classic";
const FACET_OPTIONS = ["All", "Anime", "Live"];
const ENGINE_STORAGE = "whisper.taste.engine";
const REC_ENGINES = [
  {
    id: "classic",
    label: "Classic",
    blurb: "Default blend of collab edges, vibes, and themes.",
  },
  {
    id: "vibe",
    label: "Vibe-first",
    blurb: "Leans on tone/vibe profile; softer collab influence.",
  },
  {
    id: "collab",
    label: "Also-liked",
    blurb: "Follows TMDB neighbor graph hardest; themes secondary.",
  },
  {
    id: "themes",
    label: "Themes",
    blurb: "Keyword/genre overlap first — thriller, psych, horror, etc.",
  },
  {
    id: "ridge",
    label: "Predicted",
    blurb: "Ranks by your personal rating regression model.",
  },
];

function engineById(id) {
  for (let i = 0; i < REC_ENGINES.length; i += 1) {
    if (REC_ENGINES[i].id === id) return REC_ENGINES[i];
  }
  return REC_ENGINES[0];
}

function loadRecEngine() {
  try {
    const raw = localStorage.getItem(ENGINE_STORAGE) || "classic";
    return engineById(raw).id;
  } catch (err) {
    return "classic";
  }
}

function saveRecEngine(id) {
  recEngine = engineById(id).id;
  try {
    localStorage.setItem(ENGINE_STORAGE, recEngine);
  } catch (err) {
    /* ignore */
  }
}

function engineWeightConfig(id) {
  const engine = id || recEngine;
  if (engine === "vibe") {
    return {
      wCollab: 0.45,
      wTheme: 0.55,
      wVibe: 2.55,
      wPop: 0.18,
      gate: "vibe",
      vibeMul: 4.2,
    };
  }
  if (engine === "collab") {
    return {
      wCollab: 2.35,
      wTheme: 0.35,
      wVibe: 0.35,
      wPop: 0.22,
      gate: "collab",
      vibeMul: 2.2,
    };
  }
  if (engine === "themes") {
    return {
      wCollab: 0.4,
      wTheme: 2.05,
      wVibe: 0.85,
      wPop: 0.18,
      gate: "theme",
      vibeMul: 2.6,
    };
  }
  return {
    wCollab: W_COLLAB,
    wTheme: W_THEME,
    wVibe: W_VIBE,
    wPop: W_POP,
    gate: "classic",
    vibeMul: 3.2,
  };
}

function mediaKey(item) {
  return item.kind + ":" + item.id;
}

function parseKey(key) {
  const i = String(key).indexOf(":");
  if (i < 0) return { kind: "tv", id: Number(key) || key };
  return { kind: key.slice(0, i), id: Number(key.slice(i + 1)) || key.slice(i + 1) };
}

function isAnimeItem(item) {
  if (!item) return false;
  if (item.anime) return true;
  const genres = item.genres || [];
  for (let i = 0; i < genres.length; i += 1) {
    if (String(genres[i]).toLowerCase() === "anime") return true;
  }
  return false;
}

function matchesFacet(item, facet) {
  if (!facet || facet === "All") return true;
  const anime = isAnimeItem(item);
  if (facet === "Anime") return anime;
  if (facet === "Live") return !anime;
  return true;
}

function titleKey(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function clampRate(n) {
  n = Math.round(Number(n));
  if (!isFinite(n)) return null;
  return Math.max(0, Math.min(RATE_MAX, n));
}

function normalizeRating(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (typeof entry.score === "number" && entry.score >= 0 && entry.score <= RATE_MAX) {
    const out = {
      score: clampRate(entry.score),
      at: entry.at || Date.now(),
    };
    if (entry.title) out.title = entry.title;
    if (entry.kind) out.kind = entry.kind;
    return out;
  }
  if (entry.key && LEGACY_SCORE[entry.key] != null) {
    return {
      score: LEGACY_SCORE[entry.key],
      at: entry.at || Date.now(),
    };
  }
  return null;
}

function normalizeFlagEntry(entry) {
  if (entry === true) return { at: Date.now() };
  if (!entry || typeof entry !== "object") return null;
  return { at: entry.at || Date.now() };
}

function normalizeWatchEntry(entry) {
  return normalizeFlagEntry(entry);
}

function emptyUserState() {
  return { ratings: {}, watchlist: {}, avoid: {} };
}

function loadState() {
  try {
    let raw = JSON.parse(localStorage.getItem(TASTE_STORAGE) || "null");
    if (!raw) raw = JSON.parse(localStorage.getItem(TASTE_STORAGE_LEGACY) || "null");
    const next = emptyUserState();
    if (raw && raw.ratings && typeof raw.ratings === "object") {
      const keys = Object.keys(raw.ratings);
      for (let i = 0; i < keys.length; i += 1) {
        const norm = normalizeRating(raw.ratings[keys[i]]);
        if (norm) next.ratings[keys[i]] = norm;
      }
    }
    if (raw && raw.watchlist && typeof raw.watchlist === "object") {
      const keys = Object.keys(raw.watchlist);
      for (let i = 0; i < keys.length; i += 1) {
        const norm = normalizeWatchEntry(raw.watchlist[keys[i]]);
        if (norm && !next.ratings[keys[i]]) next.watchlist[keys[i]] = norm;
      }
    }
    if (raw && raw.avoid && typeof raw.avoid === "object") {
      const keys = Object.keys(raw.avoid);
      for (let i = 0; i < keys.length; i += 1) {
        const norm = normalizeFlagEntry(raw.avoid[keys[i]]);
        if (norm) next.avoid[keys[i]] = norm;
      }
    }
    userState = next;
  } catch (err) {
    userState = emptyUserState();
  }
}

function saveState() {
  if (sharedListUid()) return;
  localStorage.setItem(TASTE_STORAGE, JSON.stringify(userState));
  if (window.TasteAuth) window.TasteAuth.schedulePush();
}

function ratingOf(key) {
  return userState.ratings[key] || null;
}

function onWatchlist(key) {
  return !!(userState.watchlist && userState.watchlist[key]);
}

function isAvoided(key) {
  return !!(userState.avoid && userState.avoid[key]);
}

function setWatchlisted(key, want) {
  if (!userState.watchlist) userState.watchlist = {};
  if (want) {
    if (ratingOf(key) || isAvoided(key)) return;
    userState.watchlist[key] = { at: Date.now() };
  } else {
    delete userState.watchlist[key];
  }
  saveState();
}

function toggleWatchlist(key) {
  setWatchlisted(key, !onWatchlist(key));
}

function setAvoided(key, want) {
  if (!userState.avoid) userState.avoid = {};
  if (want) {
    userState.avoid[key] = { at: Date.now() };
    if (userState.watchlist) delete userState.watchlist[key];
  } else {
    delete userState.avoid[key];
  }
  saveState();
}

// Map 0–10 onto a signed weight: 0 → -2, 5 → 0, 10 → +2.
function ratingWeight(score) {
  return ((clampRate(score) - RATE_NEUTRAL) / RATE_NEUTRAL) * 2;
}

// Boost recent + extreme ratings so a few strong seeds beat stale mild likes.
function seedWeight(rating) {
  let w = Math.abs(ratingWeight(rating.score));
  if (!w) return 0;
  const extreme = Math.abs(clampRate(rating.score) - RATE_NEUTRAL) / RATE_NEUTRAL;
  w *= 0.75 + extreme * 0.55;
  const ageMs = Date.now() - (rating.at || 0);
  const ageDays = ageMs > 0 ? ageMs / 86400000 : 0;
  const recency = Math.max(0.65, 1.15 - ageDays / 180);
  return w * recency;
}

function itemVibes(item) {
  if (!item) return [];
  if (item.vibes && item.vibes.length) {
    return item.vibes.filter(function (n) {
      return VIBE_NAMES[n];
    });
  }
  const out = [];
  const tags = item.tags || [];
  for (let i = 0; i < tags.length; i += 1) {
    const name = tags[i].n;
    if (VIBE_NAMES[name]) out.push(name);
  }
  return out;
}

function vibeVector(item) {
  const bag = {};
  const vibes = itemVibes(item);
  for (let i = 0; i < vibes.length; i += 1) bag[vibes[i]] = 1;
  const tags = item.tags || [];
  for (let i = 0; i < tags.length; i += 1) {
    const name = tags[i].n;
    if (!VIBE_NAMES[name]) continue;
    const rank = (tags[i].r || 80) / 100;
    bag[name] = Math.max(bag[name] || 0, rank);
  }
  return bag;
}

function normalizeBag(bag) {
  let n = 0;
  const keys = Object.keys(bag);
  for (let i = 0; i < keys.length; i += 1) n += bag[keys[i]] * bag[keys[i]];
  if (!n) return bag;
  const inv = 1 / Math.sqrt(n);
  for (let i = 0; i < keys.length; i += 1) bag[keys[i]] *= inv;
  return bag;
}

function bagDot(a, b) {
  let dot = 0;
  const keys = Object.keys(a);
  for (let i = 0; i < keys.length; i += 1) {
    if (b[keys[i]]) dot += a[keys[i]] * b[keys[i]];
  }
  return dot;
}

function userVibeProfile() {
  const pos = {};
  const neg = {};
  const rows = ratedEntries();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row.item) continue;
    const signed = ratingWeight(row.rating.score);
    if (!signed) continue;
    const sw = seedWeight(row.rating);
    const vec = vibeVector(row.item);
    const target = signed > 0 ? pos : neg;
    const keys = Object.keys(vec);
    for (let k = 0; k < keys.length; k += 1) {
      target[keys[k]] = (target[keys[k]] || 0) + vec[keys[k]] * sw;
    }
  }
  return { pos: normalizeBag(pos), neg: normalizeBag(neg) };
}

function vibeOverlapProfile(profileBag, item) {
  return bagDot(profileBag, vibeVector(item));
}

function topVibes(item, limit) {
  return itemVibes(item).slice(0, limit || 2);
}

function franchiseKey(item) {
  const title = String((item && item.title) || "")
    .toLowerCase()
    .replace(/[:\-–—].*$/, "")
    .replace(/\b(season|part|series|cour)\s*\d+\b/g, "")
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 18);
  return title || mediaKey(item);
}

function dominantSeedMedium() {
  let anime = 0;
  let live = 0;
  const pos = positives();
  for (let i = 0; i < pos.length; i += 1) {
    const w = seedWeight(pos[i].rating);
    if (isAnimeItem(pos[i].item)) anime += w;
    else live += w;
  }
  if (anime <= 0 && live <= 0) return null;
  if (anime >= live * 1.25) return "anime";
  if (live >= anime * 1.25) return "live";
  return null;
}

const PREDICT_TYPES = ["Scripted", "Reality", "Documentary", "News", "Talk", "Talk Show", "Miniseries"];
const PREDICT_RATINGS = ["TV-Y", "TV-Y7", "TV-G", "TV-PG", "TV-14", "TV-MA", "NR"];

function predictFeatureNames() {
  return Object.keys(VIBE_NAMES).concat(
    ["__anime", "__live", "__pop", "__quality", "__votes", "__era", "__ended"],
    PREDICT_GENRES,
    PREDICT_TYPES.map(function (t) {
      return "type:" + t;
    }),
    PREDICT_RATINGS.map(function (r) {
      return "rate:" + r;
    })
  );
}

function predictFeatureVector(item) {
  const names = predictFeatureNames();
  const vec = new Array(names.length);
  for (let i = 0; i < names.length; i += 1) vec[i] = 0;
  const index = {};
  for (let i = 0; i < names.length; i += 1) index[names[i]] = i;

  const vibes = vibeVector(item);
  const vibeKeys = Object.keys(vibes);
  for (let i = 0; i < vibeKeys.length; i += 1) {
    const k = vibeKeys[i];
    if (index[k] != null) vec[index[k]] = vibes[k];
  }

  if (isAnimeItem(item)) vec[index.__anime] = 1;
  else vec[index.__live] = 1;

  vec[index.__pop] = Math.min(1.5, Math.log1p(item.popularity || 0) / 12);
  vec[index.__quality] = Math.max(0, Math.min(1, (item.score || 50) / 100));
  vec[index.__votes] = Math.min(1.5, Math.log1p(item.vote_count || 0) / 8);
  const year = item.year || 0;
  vec[index.__era] = year ? Math.max(0, Math.min(1, (year - 1970) / 55)) : 0.5;
  const status = String(item.status || "").toLowerCase();
  if (status.indexOf("ended") >= 0 || status.indexOf("cancel") >= 0) vec[index.__ended] = 1;

  const genres = expandGenres(item.genres || []);
  for (let i = 0; i < genres.length; i += 1) {
    if (index[genres[i]] != null) vec[index[genres[i]]] = 1;
  }
  const typeKey = "type:" + (item.type || "");
  if (index[typeKey] != null) vec[index[typeKey]] = 1;
  const rateKey = "rate:" + (item.rating || "");
  if (index[rateKey] != null) vec[index[rateKey]] = 1;
  return vec;
}

function solveLinearSystem(a, b) {
  // Gaussian elimination with partial pivoting. Mutates a and b.
  const n = b.length;
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    }
    if (Math.abs(a[pivot][col]) < 1e-10) return null;
    if (pivot !== col) {
      const tmpRow = a[col];
      a[col] = a[pivot];
      a[pivot] = tmpRow;
      const tmpB = b[col];
      b[col] = b[pivot];
      b[pivot] = tmpB;
    }
    const diag = a[col][col];
    for (let c = col; c < n; c += 1) a[col][c] /= diag;
    b[col] /= diag;
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = a[r][col];
      if (!factor) continue;
      for (let c = col; c < n; c += 1) a[r][c] -= factor * a[col][c];
      b[r] -= factor * b[col];
    }
  }
  return b;
}

function vectorNorm(vec) {
  let n = 0;
  for (let i = 0; i < vec.length; i += 1) n += vec[i] * vec[i];
  return Math.sqrt(n);
}

function vectorCosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  const na = vectorNorm(a);
  const nb = vectorNorm(b);
  if (!na || !nb) return 0;
  return dot / (na * nb);
}

function fitRatingRegression() {
  const rows = ratedEntries().filter(function (row) {
    return row.item && clampRate(row.rating.score) != null;
  });
  if (rows.length < PREDICT_MIN_RATINGS) {
    return { ready: false, n: rows.length, need: PREDICT_MIN_RATINGS };
  }

  const p = predictFeatureNames().length;
  const dim = p + 1; // intercept
  const xtx = [];
  for (let i = 0; i < dim; i += 1) {
    xtx[i] = [];
    for (let j = 0; j < dim; j += 1) xtx[i][j] = 0;
  }
  const xty = new Array(dim);
  for (let i = 0; i < dim; i += 1) xty[i] = 0;
  const trainX = [];

  for (let r = 0; r < rows.length; r += 1) {
    const x = predictFeatureVector(rows[r].item);
    trainX.push(x);
    const y = clampRate(rows[r].rating.score);
    // intercept feature
    xty[0] += y;
    xtx[0][0] += 1;
    for (let j = 0; j < p; j += 1) {
      xtx[0][j + 1] += x[j];
      xtx[j + 1][0] += x[j];
      xty[j + 1] += x[j] * y;
      for (let k = 0; k < p; k += 1) {
        xtx[j + 1][k + 1] += x[j] * x[k];
      }
    }
  }

  // Ridge on non-intercept coefficients.
  for (let i = 1; i < dim; i += 1) xtx[i][i] += PREDICT_RIDGE_LAMBDA;

  const beta = solveLinearSystem(xtx, xty.slice());
  if (!beta) {
    return { ready: false, n: rows.length, need: PREDICT_MIN_RATINGS };
  }

  let sse = 0;
  for (let r = 0; r < rows.length; r += 1) {
    const pred = predictFromBeta(beta, rows[r].item);
    const err = pred - clampRate(rows[r].rating.score);
    sse += err * err;
  }
  const rmse = Math.sqrt(sse / rows.length);
  return { ready: true, n: rows.length, beta: beta, rmse: rmse, trainX: trainX };
}

function predictFromBeta(beta, item) {
  const x = predictFeatureVector(item);
  let y = beta[0];
  for (let i = 0; i < x.length; i += 1) y += beta[i + 1] * x[i];
  return Math.max(0, Math.min(RATE_MAX, y));
}

function predictionSupport(item, trainX) {
  if (!trainX || !trainX.length) return 0;
  const x = predictFeatureVector(item);
  let best = 0;
  let sumTop = 0;
  const sims = [];
  for (let i = 0; i < trainX.length; i += 1) {
    const c = vectorCosine(x, trainX[i]);
    sims.push(c);
    if (c > best) best = c;
  }
  sims.sort(function (a, b) {
    return b - a;
  });
  const k = Math.min(5, sims.length);
  for (let i = 0; i < k; i += 1) sumTop += sims[i];
  const meanTop = sumTop / k;
  return 0.55 * best + 0.45 * meanTop;
}

function predictionConfidence(model, item) {
  // Blend sample size, in-sample fit, and feature neighborhood support → 0..100.
  const nFactor = Math.min(1, Math.log1p(model.n) / Math.log1p(36));
  const fitFactor = Math.max(0, 1 - model.rmse / 3.2);
  const support = predictionSupport(item, model.trainX);
  const raw = 0.38 * nFactor + 0.34 * fitFactor + 0.28 * support;
  const pct = Math.round(Math.max(0.05, Math.min(0.98, raw)) * 100);
  let label = "Low";
  if (pct >= 70) label = "High";
  else if (pct >= 45) label = "Medium";
  return { pct: pct, label: label, support: support };
}

function predictUserRating(item) {
  const model = fitRatingRegression();
  if (!model.ready) return model;
  const pred = predictFromBeta(model.beta, item);
  const confidence = predictionConfidence(model, item);
  return {
    ready: true,
    n: model.n,
    rmse: model.rmse,
    pred: pred,
    predRounded: Math.round(pred * 10) / 10,
    confidence: confidence.pct,
    confidenceLabel: confidence.label,
  };
}

function setRating(key, value) {
  if (value == null || value === "") {
    delete userState.ratings[key];
  } else {
    const score = clampRate(value);
    if (score == null) return;
    const item = itemByKey[key];
    userState.ratings[key] = {
      score: score,
      at: Date.now(),
      title: item ? item.title : undefined,
      kind: item ? item.kind : parseKey(key).kind,
    };
    if (userState.watchlist) delete userState.watchlist[key];
    if (userState.avoid) delete userState.avoid[key];
  }
  saveState();
}

function findItemByTitle(title, preferKind) {
  const exact = (title || "").toLowerCase();
  const compact = titleKey(title);
  if (!exact && !compact) return null;
  const items = mediaBundle.items || [];
  let fallback = null;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const itemExact = (item.title || "").toLowerCase();
    const itemCompact = titleKey(item.title);
    const hit =
      (exact && itemExact === exact) ||
      (compact && itemCompact && itemCompact === compact) ||
      (compact && itemCompact && (itemCompact.indexOf(compact) === 0 || compact.indexOf(itemCompact) === 0) && Math.min(compact.length, itemCompact.length) >= 8);
    if (!hit) continue;
    if (preferKind && item.kind === preferKind) return item;
    if (!fallback) fallback = item;
  }
  return fallback;
}

function rematerializeRatings() {
  // Catalog ID churn + anime→unified TV migration. Reattach by saved title.
  const keys = Object.keys(userState.ratings || {});
  let changed = false;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (itemByKey[key]) continue;
    const entry = userState.ratings[key];
    if (!entry || !entry.title) continue;
    const preferKind = entry.kind === "anime" ? "tv" : entry.kind || parseKey(key).kind;
    const hit = findItemByTitle(entry.title, preferKind === "anime" ? "tv" : preferKind);
    if (!hit) continue;
    const nextKey = mediaKey(hit);
    if (nextKey === key) continue;
    if (!userState.ratings[nextKey] || (entry.at || 0) >= (userState.ratings[nextKey].at || 0)) {
      userState.ratings[nextKey] = {
        score: entry.score,
        at: entry.at || Date.now(),
        title: hit.title,
        kind: hit.kind,
      };
    }
    delete userState.ratings[key];
    changed = true;
  }
  if (changed) saveState();
}

function recoverOrphanTvRatings() {
  // Best-effort: resolve orphan tv:* keys via TVMaze show lookup, then title-match TMDB catalog.
  const orphans = Object.keys(userState.ratings || {}).filter(function (key) {
    if (itemByKey[key]) return false;
    const parsed = parseKey(key);
    return parsed.kind === "tv" && typeof parsed.id === "number";
  });
  if (!orphans.length) return Promise.resolve(false);
  return Promise.all(
    orphans.map(function (key) {
      const id = parseKey(key).id;
      return fetch("https://api.tvmaze.com/shows/" + id)
        .then(function (res) {
          if (!res.ok) return null;
          return res.json();
        })
        .then(function (data) {
          if (!data || !data.name) return null;
          const hit = findItemByTitle(data.name, "tv");
          if (!hit) return null;
          return { key: key, hit: hit, entry: userState.ratings[key] };
        })
        .catch(function () {
          return null;
        });
    })
  ).then(function (rows) {
    let changed = false;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row || !row.entry) continue;
      const nextKey = mediaKey(row.hit);
      if (!userState.ratings[nextKey] || (row.entry.at || 0) >= (userState.ratings[nextKey].at || 0)) {
        userState.ratings[nextKey] = {
          score: row.entry.score,
          at: row.entry.at || Date.now(),
          title: row.hit.title,
          kind: "tv",
        };
      }
      delete userState.ratings[row.key];
      changed = true;
    }
    if (changed) saveState();
    return changed;
  });
}

function watchlistEntries() {
  const list = userState.watchlist || {};
  return Object.keys(list)
    .map(function (key) {
      return { key: key, entry: list[key], item: itemByKey[key] };
    })
    .filter(function (row) {
      return row.item && !ratingOf(row.key) && !isAvoided(row.key);
    });
}

function indexCatalog() {
  itemByKey = {};
  itemByMalId = {};
  const items = mediaBundle.items || [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    itemByKey[mediaKey(item)] = item;
    if (item.mal_id) itemByMalId[String(item.mal_id)] = item;
  }
}

function showApp() {
  const boot = document.getElementById("boot");
  const app = document.getElementById("app");
  if (boot) {
    boot.classList.add("is-hidden");
    boot.hidden = true;
  }
  if (app) app.hidden = false;
}

function bootFail(message) {
  const status = document.getElementById("boot-status");
  if (status) status.textContent = message;
}

function ratedEntries() {
  return Object.keys(userState.ratings).map(function (key) {
    return { key: key, rating: userState.ratings[key], item: itemByKey[key] };
  });
}

function positives() {
  return ratedEntries().filter(function (row) {
    return row.item && ratingWeight(row.rating.score) > 0;
  });
}

function negatives() {
  return ratedEntries().filter(function (row) {
    return row.item && ratingWeight(row.rating.score) < 0;
  });
}

const GENRE_ALIASES = {
  "Action & Adventure": ["Action", "Adventure"],
  "Sci-Fi & Fantasy": ["Sci-Fi", "Fantasy"],
  "Science Fiction": ["Sci-Fi"],
  "Science-Fiction": ["Sci-Fi"],
  Suspense: ["Thriller"],
  "Martial Arts": ["Action"],
  Police: ["Crime"],
  Mystery: ["Mystery"],
};

const BRIDGE_TAGS = {
  Superhero: 1.15,
  Supernatural: 1.15,
  Psychological: 1.35,
  Procedural: 1.05,
};

// Taste-defining keywords get extra pull in theme overlap.
const THEME_TAG_BOOST = {
  Thriller: 1.55,
  Horror: 1.55,
  Psychological: 1.6,
  Suspense: 1.45,
  Mystery: 1.25,
  Dystopia: 1.35,
  Survival: 1.3,
  Revenge: 1.25,
  Murder: 1.2,
  "Serial Killer": 1.5,
  "Dark Fantasy": 1.3,
  "Mind Games": 1.45,
  Paranoia: 1.35,
  Conspiracy: 1.3,
  Occult: 1.25,
  Angst: 1.15,
  Tragedy: 1.2,
  "Coming Of Age": 1.1,
  Isekai: 1.35,
  Sports: 1.4,
};

// Common TMDB genres glue almost every anime together; keep them quiet.
const GENRE_WEIGHT = {
  Anime: 0.22,
  Animation: 0.2,
  Action: 0.45,
  Adventure: 0.45,
  Drama: 0.5,
  Comedy: 0.5,
  Fantasy: 0.55,
  "Sci-Fi": 0.55,
  Mystery: 0.95,
  Crime: 0.95,
  Horror: 1.15,
  Thriller: 1.15,
  Psychological: 1.2,
  Romance: 0.8,
  Sports: 1.1,
  Family: 0.55,
  Kids: 0.45,
  Reality: 0.85,
  Documentary: 0.85,
  War: 0.95,
};

function expandGenres(genres) {
  const out = [];
  const seen = {};
  for (let i = 0; i < (genres || []).length; i += 1) {
    const raw = genres[i];
    const mapped = GENRE_ALIASES[raw] || [raw];
    for (let j = 0; j < mapped.length; j += 1) {
      const name = mapped[j];
      if (!name || seen[name]) continue;
      seen[name] = true;
      out.push(name);
    }
  }
  return out;
}

function featureSet(item) {
  const bag = {};
  const genres = expandGenres(item.genres || []);
  for (let i = 0; i < genres.length; i += 1) {
    const name = genres[i];
    bag["g:" + name] = GENRE_WEIGHT[name] != null ? GENRE_WEIGHT[name] : 1.05;
  }
  const tags = item.tags || [];
  for (let i = 0; i < tags.length; i += 1) {
    const name = tags[i].n;
    const rank = tags[i].r || 50;
    let weight = Math.min(1.55, rank / 100 + 0.2);
    if (BRIDGE_TAGS[name]) weight *= BRIDGE_TAGS[name];
    if (THEME_TAG_BOOST[name]) weight *= THEME_TAG_BOOST[name];
    // High-rank thematic keywords should dominate soft genres.
    if (rank >= 88) weight *= 1.35;
    else if (rank >= 78) weight *= 1.15;
    bag["t:" + name] = Math.max(bag["t:" + name] || 0, weight);
  }
  const studios = item.companies && item.companies.length ? item.companies : item.studios || [];
  for (let i = 0; i < studios.length; i += 1) bag["s:" + studios[i]] = 0.7;
  if (item.network) bag["s:" + item.network] = 0.45;
  const creators = item.creators || [];
  for (let i = 0; i < creators.length; i += 1) bag["c:" + creators[i]] = 0.85;
  const cast = item.cast || [];
  for (let i = 0; i < Math.min(4, cast.length); i += 1) bag["a:" + cast[i]] = 0.4;
  if (item.format) bag["f:" + item.format] = 0.1;
  if (item.type) bag["f:" + item.type] = 0.55;
  if (item.rating) bag["r:" + item.rating] = 0.5;
  // Soft medium marker only — not enough alone to make every anime match.
  if (isAnimeItem(item)) bag["t:Anime"] = Math.max(bag["t:Anime"] || 0, 0.2);
  return bag;
}

function themeOverlap(a, b) {
  const fa = featureSet(a);
  const fb = featureSet(b);
  let dot = 0;
  let na = 0;
  let nb = 0;
  const keys = Object.keys(fa);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    na += fa[k] * fa[k];
    if (fb[k]) dot += fa[k] * fb[k];
  }
  const bKeys = Object.keys(fb);
  for (let i = 0; i < bKeys.length; i += 1) nb += fb[bKeys[i]] * fb[bKeys[i]];
  if (!na || !nb) return 0;
  let score = dot / (Math.sqrt(na) * Math.sqrt(nb));
  // Same-medium pairs need stronger overlap than "both anime / both TV".
  const bothAnime = isAnimeItem(a) && isAnimeItem(b);
  const bothLive = !isAnimeItem(a) && !isAnimeItem(b);
  if (bothAnime || bothLive) {
    const distinctive = Object.keys(fa).some(function (k) {
      if (!fb[k]) return false;
      if (k === "t:Anime" || k === "g:Anime" || k === "g:Animation") return false;
      if (k === "g:Action" || k === "g:Adventure" || k === "g:Drama" || k === "g:Comedy")
        return false;
      if (k.indexOf("f:") === 0) return false;
      return true;
    });
    if (!distinctive) score *= 0.35;
  } else {
    // Cross medium: only bridge on specific tags / niche genres.
    score *= 0.55;
  }
  return score;
}

function sharedThemes(a, b, limit) {
  const fa = featureSet(a);
  const fb = featureSet(b);
  const hits = [];
  const keys = Object.keys(fa);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (!fb[k]) continue;
    hits.push({ key: k.slice(2), weight: fa[k] * fb[k] });
  }
  hits.sort(function (x, y) {
    return y.weight - x.weight;
  });
  return hits.slice(0, limit || 4).map(function (h) {
    return h.key;
  });
}

function collabWeight(srcKey, dstKey) {
  const row = collabEdges[srcKey];
  if (!row) return 0;
  let w = row[dstKey] || 0;
  if (!w) return 0;
  const src = itemByKey[srcKey];
  const dst = itemByKey[dstKey];
  if (src && dst && isAnimeItem(src) !== isAnimeItem(dst)) {
    w *= 0.4;
  }
  return w;
}

function similarForItem(item, limit) {
  const key = mediaKey(item);
  const bag = {};
  const edges = collabEdges[key] || {};
  const edgeKeys = Object.keys(edges);
  for (let i = 0; i < edgeKeys.length; i += 1) {
    const dst = edgeKeys[i];
    if (dst === key || !itemByKey[dst]) continue;
    bag[dst] = (bag[dst] || 0) + Math.log1p(collabWeight(key, dst)) * 2.6;
  }
  const related = item.related || [];
  for (let i = 0; i < related.length; i += 1) {
    const dst = (item.kind || "tv") + ":" + related[i].id;
    if (dst === key || !itemByKey[dst]) continue;
    bag[dst] = (bag[dst] || 0) + 1.35;
  }
  const items = mediaBundle.items || [];
  const themeFloor = isAnimeItem(item) ? 0.28 : 0.22;
  const srcVibe = vibeVector(item);
  for (let i = 0; i < items.length; i += 1) {
    const other = items[i];
    const dst = mediaKey(other);
    if (dst === key) continue;
    const vw = bagDot(srcVibe, vibeVector(other));
    const tw = themeOverlap(item, other);
    if (tw < themeFloor && vw < 0.2) continue;
    const pop = Math.log1p(other.popularity || 0) / 14;
    bag[dst] = (bag[dst] || 0) + tw * 2.2 + vw * 3.4 + pop * 0.15;
  }
  return Object.keys(bag)
    .map(function (dst) {
      return { item: itemByKey[dst], score: bag[dst], collab: !!edges[dst] };
    })
    .filter(function (row) {
      return row.item && !isAvoided(mediaKey(row.item));
    })
    .sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return (b.item.popularity || 0) - (a.item.popularity || 0);
    })
    .slice(0, limit || 16);
}

function similarCarousel(item) {
  const hits = similarForItem(item, 16);
  if (!hits.length) return null;

  const section = document.createElement("section");
  section.className = "taste-similar";
  const head = document.createElement("div");
  head.className = "taste-similar-head";
  const title = document.createElement("h3");
  title.textContent = "Users also liked";
  const sub = document.createElement("p");
  sub.className = "muted";
  sub.textContent = "Similar titles from shared fans and overlapping themes.";
  head.append(title, sub);

  const trackWrap = document.createElement("div");
  trackWrap.className = "taste-carousel-wrap";
  const track = document.createElement("div");
  track.className = "taste-carousel";
  track.setAttribute("role", "list");

  for (let i = 0; i < hits.length; i += 1) {
    const hit = hits[i];
    const other = hit.item;
    const a = document.createElement("a");
    a.className = "taste-carousel-card";
    a.href =
      "taste-item.html?kind=" +
      encodeURIComponent(other.kind) +
      "&id=" +
      encodeURIComponent(other.id);
    a.setAttribute("role", "listitem");
    if (other.image) {
      const img = document.createElement("img");
      img.src = other.image;
      img.alt = other.title;
      img.loading = "lazy";
      a.append(img);
    }
    const label = document.createElement("strong");
    label.textContent = other.title;
    const meta = document.createElement("span");
    meta.className = "muted";
    meta.textContent = hit.collab
      ? "Also liked"
      : other.year
        ? String(other.year)
        : (other.format || "").replace(/_/g, " ");
    a.append(label, meta);
    track.append(a);
  }

  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "taste-carousel-nav prev";
  prev.setAttribute("aria-label", "Scroll similar titles left");
  prev.textContent = "‹";
  const next = document.createElement("button");
  next.type = "button";
  next.className = "taste-carousel-nav next";
  next.setAttribute("aria-label", "Scroll similar titles right");
  next.textContent = "›";

  function scrollByDir(dir) {
    const amount = Math.max(220, Math.floor(track.clientWidth * 0.75));
    track.scrollBy({ left: dir * amount, behavior: "smooth" });
  }
  prev.addEventListener("click", function () {
    scrollByDir(-1);
  });
  next.addEventListener("click", function () {
    scrollByDir(1);
  });

  trackWrap.append(prev, track, next);
  section.append(head, trackWrap);
  return section;
}

function scoreCandidate(item, vibeProfile, engineId) {
  const key = mediaKey(item);
  if (ratingOf(key) || isAvoided(key)) return null;

  const pos = positives();
  const neg = negatives();
  if (!pos.length && !neg.length) return null;

  const cfg = engineWeightConfig(engineId || recEngine);
  const profile = vibeProfile || userVibeProfile();
  let collabPos = 0;
  let collabNeg = 0;
  let themePos = 0;
  let themeNeg = 0;
  let hard = 0;
  const whyPos = [];
  const whyNeg = [];

  const vibePos = vibeOverlapProfile(profile.pos, item);
  const vibeNeg = vibeOverlapProfile(profile.neg, item);
  const vibeNet = vibePos - vibeNeg * 0.85;
  if (vibePos >= 0.22) {
    whyPos.push({
      kind: "vibe",
      vibes: topVibes(item, 2),
      weight: vibePos * 4,
    });
  }
  if (vibeNeg >= 0.28) {
    whyNeg.push({
      kind: "vibe",
      vibes: topVibes(item, 2),
      weight: vibeNeg * 3,
    });
  }

  for (let i = 0; i < pos.length; i += 1) {
    const seed = pos[i];
    const w = seedWeight(seed.rating);
    const cw = collabWeight(seed.key, key);
    if (cw) {
      const part = Math.log1p(cw) * w * 1.45;
      collabPos += part;
      whyPos.push({
        kind: "collab",
        seed: seed.item.title,
        weight: part,
      });
    }
    const tw = themeOverlap(seed.item, item);
    const themeFloor =
      isAnimeItem(seed.item) && isAnimeItem(item)
        ? cfg.gate === "theme"
          ? 0.12
          : 0.18
        : cfg.gate === "theme"
          ? 0.07
          : 0.1;
    if (tw > themeFloor) {
      let part = tw * w * (cfg.gate === "theme" ? 4.4 : 3.5);
      // Gate genre-only false friends when vibe does not agree.
      const seedVibe = bagDot(vibeVector(seed.item), vibeVector(item));
      if (cfg.gate !== "theme") {
        if (seedVibe < 0.15 && vibePos < 0.18) part *= 0.28;
        else if (seedVibe < 0.25 && vibePos < 0.25) part *= 0.55;
      }
      themePos += part;
      if (part > 0.08) {
        whyPos.push({
          kind: "theme",
          seed: seed.item.title,
          themes: sharedThemes(seed.item, item),
          weight: part,
        });
      }
    }
  }

  for (let i = 0; i < neg.length; i += 1) {
    const seed = neg[i];
    const w = seedWeight(seed.rating);
    const cw = collabWeight(seed.key, key);
    if (cw) {
      const part = Math.log1p(cw) * w;
      collabNeg += part;
      whyNeg.push({ kind: "collab", seed: seed.item.title, weight: part });
      if (part >= HARD_AVOID) hard += 1;
    }
    const tw = themeOverlap(seed.item, item);
    const themeFloorNeg =
      isAnimeItem(seed.item) && isAnimeItem(item) ? 0.2 : 0.12;
    if (tw > themeFloorNeg) {
      let part = tw * w * 3.5;
      const seedVibe = bagDot(vibeVector(seed.item), vibeVector(item));
      if (seedVibe < 0.15 && vibeNeg < 0.2) part *= 0.35;
      themeNeg += part;
      whyNeg.push({
        kind: "theme",
        seed: seed.item.title,
        themes: sharedThemes(seed.item, item),
        weight: part,
      });
    }
    const related = seed.item.related || [];
    const seedKind = seed.item.kind || "tv";
    for (let r = 0; r < related.length; r += 1) {
      if (related[r].id === item.id && seedKind === (item.kind || "tv")) {
        hard += 2;
        whyNeg.push({ kind: "related", seed: seed.item.title, weight: 3 });
      }
    }
  }

  const collabNet = collabPos - collabNeg;
  const themeNet = themePos - themeNeg;
  const signal = Math.max(0, collabNet) + Math.max(0, vibeNet) * 2.2 + Math.max(0, themeNet) * 0.35;
  let popMul = cfg.wPop;
  // Soft anti-sludge: popularity alone should not surface titles.
  if (signal < 0.35) popMul *= 0.25;
  else if (signal < 0.8) popMul *= 0.55;

  const showType = String(item.type || "");
  let typePenalty = 0;
  if (/^(News|Talk|Talk Show)$/i.test(showType) && signal < 1.2) typePenalty = 1.6;
  else if (/^Reality$/i.test(showType) && signal < 0.9) typePenalty = 0.85;

  const voteTrust = Math.min(1.15, 0.55 + Math.log1p(item.vote_count || 0) / 10);
  const pop =
    popMul *
    Math.log1p((item.popularity || 0) / 5000) *
    ((item.score || 50) / 100) *
    voteTrust;

  // Engine-specific survival gates.
  if (cfg.gate === "collab") {
    if (collabNet < 0.18) return null;
  } else if (cfg.gate === "vibe") {
    if (vibeNet < 0.12 && collabNet < 0.2) return null;
  } else if (cfg.gate === "theme") {
    if (themeNet < 0.28 && vibeNet < 0.14) return null;
  } else if (collabNet < 0.12 && vibeNet < 0.16 && themeNet < 0.55) {
    return null;
  }

  const score =
    cfg.wCollab * collabNet +
    cfg.wTheme * themeNet +
    cfg.wVibe * vibeNet * cfg.vibeMul +
    pop -
    hard * 2.5 -
    typePenalty;

  whyPos.sort(function (a, b) {
    return b.weight - a.weight;
  });
  whyNeg.sort(function (a, b) {
    return b.weight - a.weight;
  });

  return {
    item: item,
    key: key,
    score: score,
    collab: collabNet,
    theme: themeNet,
    vibe: vibeNet,
    engine: cfg.gate === "classic" ? "classic" : engineId || recEngine,
    whyPos: whyPos.slice(0, 3),
    whyNeg: whyNeg.slice(0, 2),
    hard: hard > 0,
  };
}

function mmrSelect(scored, limit) {
  const picked = [];
  const left = scored.slice();
  const vibeCounts = {};
  const franchiseSeen = {};
  const mediumWant = dominantSeedMedium();

  while (picked.length < limit && left.length) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < left.length; i += 1) {
      const row = left[i];
      let s = row.score;
      const vibes = itemVibes(row.item);
      for (let v = 0; v < vibes.length; v += 1) {
        const c = vibeCounts[vibes[v]] || 0;
        if (c) s -= 0.55 * c;
      }
      const fk = franchiseKey(row.item);
      if (franchiseSeen[fk]) s -= 1.4;
      if (mediumWant === "anime" && !isAnimeItem(row.item)) {
        if ((row.collab || 0) < 0.4 && (row.vibe || 0) < 0.28) s -= 0.55;
      } else if (mediumWant === "live" && isAnimeItem(row.item)) {
        if ((row.collab || 0) < 0.4 && (row.vibe || 0) < 0.28) s -= 0.55;
      }
      if (s > bestScore) {
        bestScore = s;
        bestIdx = i;
      }
    }
    const chosen = left.splice(bestIdx, 1)[0];
    picked.push(chosen);
    const vibes = itemVibes(chosen.item);
    for (let v = 0; v < vibes.length; v += 1) {
      vibeCounts[vibes[v]] = (vibeCounts[vibes[v]] || 0) + 1;
    }
    franchiseSeen[franchiseKey(chosen.item)] = true;
  }
  return picked;
}

function recommendationsRidge(limit) {
  const model = fitRatingRegression();
  if (!model.ready) {
    // Fall back to classic until the user has enough ratings.
    return recommendationsForEngine("classic", limit);
  }
  const items = mediaBundle.items || [];
  const scored = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const key = mediaKey(item);
    if (ratingOf(key) || isAvoided(key)) continue;
    const pred = predictFromBeta(model.beta, item);
    if (pred < 5.6) continue;
    const confidence = predictionConfidence(model, item);
    if (confidence.pct < 28) continue;
    const showType = String(item.type || "");
    let typePenalty = 0;
    if (/^(News|Talk|Talk Show)$/i.test(showType)) typePenalty = 0.8;
    else if (/^Reality$/i.test(showType)) typePenalty = 0.35;
    const score = pred + confidence.pct / 50 - typePenalty;
    scored.push({
      item: item,
      key: key,
      score: score,
      collab: 0,
      theme: 0,
      vibe: 0,
      pred: pred,
      predRounded: Math.round(pred * 10) / 10,
      confidence: confidence.pct,
      engine: "ridge",
      whyPos: [
        {
          kind: "ridge",
          weight: pred,
          pred: Math.round(pred * 10) / 10,
          confidence: confidence.pct,
        },
      ],
      whyNeg: [],
      hard: false,
    });
  }
  scored.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    return (b.pred || 0) - (a.pred || 0);
  });
  return mmrSelect(scored.slice(0, Math.max((limit || 24) * 3, 60)), limit || 24);
}

function recommendationsForEngine(engineId, limit) {
  const engine = engineById(engineId).id;
  if (engine === "ridge") return recommendationsRidge(limit);
  const items = mediaBundle.items || [];
  const vibeProfile = userVibeProfile();
  const scored = [];
  for (let i = 0; i < items.length; i += 1) {
    const row = scoreCandidate(items[i], vibeProfile, engine);
    if (!row || row.hard) continue;
    if (row.score <= 0.15) continue;
    scored.push(row);
  }
  scored.sort(function (a, b) {
    return b.score - a.score;
  });
  const pool = scored.slice(0, Math.max((limit || 24) * 4, 48));
  return mmrSelect(pool, limit || 24);
}

function recommendations(limit) {
  return recommendationsForEngine(recEngine, limit);
}

function scoreHateCandidate(item, vibeProfile, model, pos, neg) {
  const key = mediaKey(item);
  if (ratingOf(key) || isAvoided(key)) return null;
  if (!pos.length && !neg.length) return null;

  // Keep anti-recs focused on recognizable titles rather than 0-vote stubs.
  if ((item.vote_count || 0) < 8 && (item.popularity || 0) < 5000) return null;

  const profile = vibeProfile || userVibeProfile();
  let collabNeg = 0;
  let relatedNeg = 0;
  let themeNeg = 0;
  let collabPos = 0;
  let themePos = 0;
  const whyHate = [];

  const vibeNeg = vibeOverlapProfile(profile.neg, item);
  const vibePos = vibeOverlapProfile(profile.pos, item);

  if (vibeNeg >= 0.2) {
    whyHate.push({
      kind: "vibe",
      vibes: topVibes(item, 2),
      weight: vibeNeg * 4.2,
    });
  }

  for (let i = 0; i < neg.length; i += 1) {
    const seed = neg[i];
    const w = seedWeight(seed.rating);
    const cw = collabWeight(seed.key, key);
    if (cw) {
      const part = Math.log1p(cw) * w * 1.5;
      collabNeg += part;
      whyHate.push({
        kind: "collab",
        seed: seed.item.title,
        weight: part * 1.4,
      });
    }
    const related = seed.item.related || [];
    const seedKind = seed.item.kind || "tv";
    for (let r = 0; r < related.length; r += 1) {
      if (related[r].id === item.id && seedKind === (item.kind || "tv")) {
        const part = 3.0 * Math.max(0.8, w);
        relatedNeg += part;
        whyHate.push({
          kind: "related",
          seed: seed.item.title,
          weight: part * 1.6,
        });
      }
    }
    const tw = themeOverlap(seed.item, item);
    const floor = isAnimeItem(seed.item) && isAnimeItem(item) ? 0.16 : 0.1;
    if (tw > floor) {
      const part = tw * w * 3.1;
      themeNeg += part;
      if (part > 0.12) {
        whyHate.push({
          kind: "theme",
          seed: seed.item.title,
          themes: sharedThemes(seed.item, item, 2),
          weight: part,
        });
      }
    }
  }

  for (let i = 0; i < pos.length; i += 1) {
    const seed = pos[i];
    const w = seedWeight(seed.rating);
    const cw = collabWeight(seed.key, key);
    if (cw) collabPos += Math.log1p(cw) * w * 1.4;
    const tw = themeOverlap(seed.item, item);
    if (tw > 0.12) themePos += tw * w * 2.6;
  }

  let pred = null;
  let predRounded = null;
  let confidence = null;
  let ridgeHate = 0;
  let ridgeLikePenalty = 0;
  if (model && model.ready) {
    pred = predictFromBeta(model.beta, item);
    predRounded = Math.round(pred * 10) / 10;
    const conf = predictionConfidence(model, item);
    confidence = conf.pct;
    const trust = 0.45 + 0.55 * (confidence / 100);
    if (pred < 5.8) {
      ridgeHate = (5.8 - pred) * trust * 1.05;
      whyHate.push({
        kind: "ridge",
        pred: predRounded,
        confidence: confidence,
        weight: ridgeHate * 1.15,
      });
    } else if (pred > 6.3) {
      ridgeLikePenalty = (pred - 6.3) * trust * 1.15;
    }
  }

  // If the user has few/no explicit negatives, surface clear opposites of their liked profile.
  let oppositeBonus = 0;
  if (!neg.length && collabPos < 0.05 && vibePos < 0.08 && themePos < 0.25) {
    oppositeBonus = 1.15;
    const vibes = topVibes(item, 2);
    whyHate.push({
      kind: "opposite",
      vibes: vibes,
      weight: 0.9,
    });
  }

  const notoriety =
    0.32 * Math.min(1.5, Math.log1p((item.popularity || 0) / 3000)) +
    0.2 * Math.min(1.2, Math.log1p(item.vote_count || 0) / 7);

  const rawSignal = collabNeg + relatedNeg + themeNeg * 0.5 + vibeNeg * 2.4 + ridgeHate + oppositeBonus;
  if (rawSignal < 0.35) return null;

  const hateScore =
    1.45 * collabNeg +
    relatedNeg +
    0.8 * themeNeg +
    3.2 * vibeNeg +
    ridgeHate +
    oppositeBonus +
    notoriety -
    (1.5 * collabPos + 3.6 * vibePos + 0.55 * themePos + ridgeLikePenalty);

  if (hateScore <= 0.25) return null;

  whyHate.sort(function (a, b) {
    return b.weight - a.weight;
  });

  return {
    item: item,
    key: key,
    score: hateScore,
    pred: pred,
    predRounded: predRounded,
    confidence: confidence,
    whyHate: whyHate.slice(0, 3),
  };
}

function hateReasonLine(row) {
  const bits = [];
  const seen = {};
  for (let i = 0; i < (row.whyHate || []).length; i += 1) {
    const why = row.whyHate[i];
    let text = "";
    if (why.kind === "related" && why.seed) {
      text = "Related to " + why.seed;
    } else if (why.kind === "collab" && why.seed) {
      text = "Fans of " + why.seed + " watch this";
    } else if (why.kind === "ridge" && why.pred != null) {
      text = "Predicted " + why.pred.toFixed(1) + "/10";
    } else if (why.kind === "vibe" && why.vibes && why.vibes.length) {
      text = why.vibes.slice(0, 2).join(", ") + " vibes";
    } else if (why.kind === "theme" && why.themes && why.themes.length && why.seed) {
      text = "Shares " + why.themes.slice(0, 2).join(", ") + " with " + why.seed;
    } else if (why.kind === "opposite") {
      text =
        why.vibes && why.vibes.length
          ? "Opposite of your vibes (" + why.vibes.slice(0, 2).join(", ") + ")"
          : "Opposite of your usual taste";
    }
    if (text && !seen[text]) {
      seen[text] = true;
      bits.push(text);
    }
    if (bits.length >= 2) break;
  }
  return bits.length ? bits.join(" · ") : "Strong clash with your taste";
}

function antiRecommendations(limit, filterFn) {
  const pos = positives();
  const neg = negatives();
  if (!pos.length && !neg.length) return [];
  const vibeProfile = userVibeProfile();
  const model = fitRatingRegression();
  const items = mediaBundle.items || [];
  const scored = [];
  for (let i = 0; i < items.length; i += 1) {
    if (filterFn && !filterFn(items[i])) continue;
    const row = scoreHateCandidate(items[i], vibeProfile, model, pos, neg);
    if (row) scored.push(row);
  }
  scored.sort(function (a, b) {
    return b.score - a.score;
  });
  const pool = scored.slice(0, Math.max((limit || 36) * 4, 80));
  return mmrSelect(pool, limit || 36);
}

function moldBreakerReason(row) {
  const bits = [];
  if (row.predRounded != null) bits.push("model " + row.predRounded.toFixed(1) + "/10");
  if (row.confidence != null) bits.push(row.confidence + "% conf");
  if (row.safeScore != null && row.safeScore < 0.8) bits.push("off the usual path");
  if (row.crossMedium) bits.push("cross-medium");
  if (row.underRadar) bits.push("under the radar");
  return bits.length ? bits.join(" · ") : "Unexpected match for your taste";
}

function moldBreakers(limit, excludeKeys) {
  const blocked = excludeKeys || {};
  const model = fitRatingRegression();
  if (!model.ready) return [];
  const vibeProfile = userVibeProfile();
  const mediumWant = dominantSeedMedium();
  const items = mediaBundle.items || [];

  // Cheap first pass: personal prediction only, then inspect the top pool.
  const predPool = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const key = mediaKey(item);
    if (blocked[key] || ratingOf(key) || isAvoided(key)) continue;
    const pred = predictFromBeta(model.beta, item);
    if (pred < 6.4) continue;
    const confidence = predictionConfidence(model, item);
    if (confidence.pct < 32) continue;
    predPool.push({
      item: item,
      key: key,
      pred: pred,
      predRounded: Math.round(pred * 10) / 10,
      confidence: confidence.pct,
    });
  }
  predPool.sort(function (a, b) {
    return b.pred - a.pred;
  });
  const shortlist = predPool.slice(0, 120);
  const scored = [];

  for (let i = 0; i < shortlist.length; i += 1) {
    const row = shortlist[i];
    const safe = scoreCandidate(row.item, vibeProfile);
    if (safe && safe.hard) continue;
    const safeScore = safe ? safe.score : 0;
    const collab = safe ? safe.collab || 0 : 0;
    const theme = safe ? safe.theme || 0 : 0;
    const vibe = safe ? safe.vibe || 0 : 0;

    // Skip titles the main recommender already loves.
    if (safe && safeScore >= 3.2 && (collab >= 0.85 || vibe >= 0.45)) continue;

    // Prefer a gap: model likes it more than the usual path implies.
    const gap = row.pred / 10 - Math.max(0, safeScore) / 6;
    const unconventional =
      !safe ||
      safeScore < 2.2 ||
      gap >= 0.35 ||
      (collab < 0.55 && theme < 1.4);
    if (!unconventional) continue;

    const crossMedium =
      (mediumWant === "anime" && !isAnimeItem(row.item)) ||
      (mediumWant === "live" && isAnimeItem(row.item));
    const underRadar = (row.item.popularity || 0) < 14000;
    const popNorm = Math.min(1, Math.log1p(row.item.popularity || 0) / 12);
    const mold =
      row.pred * 1.2 +
      row.confidence / 90 +
      gap * 1.4 -
      Math.max(0, safeScore) * 0.35 +
      (crossMedium ? 0.55 : 0) +
      (underRadar ? 0.4 : 0) -
      popNorm * 0.2;

    scored.push({
      item: row.item,
      key: row.key,
      score: mold,
      pred: row.pred,
      predRounded: row.predRounded,
      confidence: row.confidence,
      safeScore: safeScore,
      crossMedium: crossMedium,
      underRadar: underRadar,
    });
  }

  scored.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    return (b.pred || 0) - (a.pred || 0);
  });

  const picked = [];
  const vibeCounts = {};
  const franchiseSeen = {};
  for (let i = 0; i < scored.length && picked.length < (limit || 12); i += 1) {
    const row = scored[i];
    const fk = franchiseKey(row.item);
    if (franchiseSeen[fk]) continue;
    const vibes = itemVibes(row.item);
    let crowded = false;
    for (let v = 0; v < vibes.length; v += 1) {
      if ((vibeCounts[vibes[v]] || 0) >= 3) crowded = true;
    }
    if (crowded) continue;
    picked.push(row);
    franchiseSeen[fk] = true;
    for (let v = 0; v < vibes.length; v += 1) {
      vibeCounts[vibes[v]] = (vibeCounts[vibes[v]] || 0) + 1;
    }
  }
  return picked;
}

function formatScore(n) {
  const abs = Math.abs(n).toFixed(1);
  return (n >= 0 ? "+" : "−") + abs;
}

function reasonLine(row) {
  const bits = [];
  for (let i = 0; i < (row.whyPos || []).length; i += 1) {
    const why = row.whyPos[i];
    if (why.kind === "ridge") {
      bits.push(
        "predicted " +
          (why.pred != null ? why.pred.toFixed(1) : "?") +
          "/10" +
          (why.confidence != null ? " · " + why.confidence + "% conf" : "")
      );
    } else if (why.kind === "vibe" && why.vibes && why.vibes.length) {
      bits.push(why.vibes.slice(0, 2).join(", "));
    } else if (why.kind === "collab") bits.push(why.seed);
    else if (why.themes && why.themes.length) bits.push(why.themes.slice(0, 2).join(", "));
    else if (why.seed) bits.push(why.seed);
  }
  if (!bits.length) {
    for (let i = 0; i < (row.whyNeg || []).length; i += 1) {
      bits.push("vs " + row.whyNeg[i].seed);
    }
  }
  if (!bits.length) return "";
  const prefix = row.engine && row.engine !== "classic" ? engineById(row.engine).label + " · " : "";
  return prefix + "Because of " + bits.slice(0, 2).join(" · ");
}

function renderStats() {
  const el = document.getElementById("taste-stats");
  if (!el) return;
  const rows = ratedEntries().filter(function (r) {
    return r.item;
  });
  const pos = rows.filter(function (r) {
    return ratingWeight(r.rating.score) > 0;
  }).length;
  const neg = rows.filter(function (r) {
    return ratingWeight(r.rating.score) < 0;
  }).length;
  const watching = watchlistEntries().length;
  el.textContent =
    rows.length +
    " rated · " +
    pos +
    " + / " +
    neg +
    " − · " +
    watching +
    " watch · " +
    (mediaBundle.count || (mediaBundle.items || []).length) +
    " in catalog";
}

function afterRatingCommit(onChange) {
  renderStats();
  if (!onChange) return;
  clearTimeout(ratingRefreshTimer);
  ratingRefreshTimer = setTimeout(function () {
    onChange();
  }, 120);
}

function ratingButtons(key, onChange) {
  const wrap = document.createElement("div");
  wrap.className = "taste-rate";
  let committed = ratingOf(key);
  let committedScore = committed ? committed.score : null;
  let pendingScore = committedScore;

  const value = document.createElement("input");
  value.type = "number";
  value.className = "taste-rate-value";
  value.min = "0";
  value.max = String(RATE_MAX);
  value.step = "1";
  value.inputMode = "numeric";
  value.placeholder = "—";
  value.setAttribute("aria-label", "Rating number 0 to 10");
  if (committedScore != null) value.value = String(committedScore);

  const range = document.createElement("input");
  range.type = "range";
  range.className = "taste-rate-slider";
  range.min = "0";
  range.max = String(RATE_MAX);
  range.step = "1";
  range.value = String(committedScore == null ? RATE_NEUTRAL : committedScore);
  range.setAttribute("aria-label", "Rating slider 0 to 10");

  const confirm = document.createElement("button");
  confirm.type = "button";
  confirm.className = "taste-rate-confirm";
  confirm.textContent = "✓";
  confirm.title = "Confirm score";
  confirm.setAttribute("aria-label", "Confirm score");
  confirm.hidden = true;

  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "taste-rate-clear";
  clear.textContent = "Clear";
  clear.hidden = committedScore == null;

  function dirty() {
    return pendingScore !== committedScore;
  }

  function paint(liveScore, isUnset) {
    const n = liveScore == null ? RATE_NEUTRAL : liveScore;
    range.classList.toggle("is-unset", !!isUnset);
    range.classList.toggle("pos", !isUnset && n > RATE_NEUTRAL);
    range.classList.toggle("neg", !isUnset && n < RATE_NEUTRAL);
    range.value = String(n);
    if (isUnset) value.value = "";
    else value.value = String(n);
    confirm.hidden = !dirty();
    wrap.classList.toggle("is-pending", dirty());
    clear.hidden = committedScore == null && pendingScore == null;
  }

  function setPending(score) {
    pendingScore = score == null ? null : clampRate(score);
    if (pendingScore == null && score != null) {
      paint(committedScore, committedScore == null);
      return;
    }
    paint(pendingScore, pendingScore == null);
  }

  function commitPending() {
    if (!dirty()) return;
    setRating(key, pendingScore);
    committed = ratingOf(key);
    committedScore = committed ? committed.score : null;
    pendingScore = committedScore;
    paint(committedScore, committedScore == null);
    afterRatingCommit(onChange);
  }

  function stop(event) {
    event.stopPropagation();
  }

  value.addEventListener("pointerdown", stop);
  value.addEventListener("mousedown", stop);
  value.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    value.select();
  });
  value.addEventListener("keydown", function (event) {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      const raw = String(value.value || "").trim();
      if (!raw) setPending(null);
      else setPending(clampRate(raw));
      commitPending();
    }
  });
  value.addEventListener("input", function (event) {
    event.stopPropagation();
    const raw = String(value.value || "").trim();
    if (!raw) {
      setPending(null);
      return;
    }
    const score = clampRate(raw);
    if (score == null) return;
    setPending(score);
  });
  value.addEventListener("change", function (event) {
    event.preventDefault();
    event.stopPropagation();
    const raw = String(value.value || "").trim();
    if (!raw) {
      setPending(null);
      return;
    }
    const score = clampRate(raw);
    if (score == null) {
      paint(pendingScore, pendingScore == null);
      return;
    }
    setPending(score);
  });

  range.addEventListener("pointerdown", stop);
  range.addEventListener("mousedown", stop);
  range.addEventListener("touchstart", stop, { passive: true });
  range.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
  });
  range.addEventListener("input", function (event) {
    event.stopPropagation();
    setPending(Number(range.value));
  });
  range.addEventListener("change", function (event) {
    event.preventDefault();
    event.stopPropagation();
    setPending(Number(range.value));
  });

  confirm.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    commitPending();
  });

  clear.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    if (committedScore == null && pendingScore == null) return;
    pendingScore = null;
    setRating(key, null);
    committed = null;
    committedScore = null;
    paint(null, true);
    afterRatingCommit(onChange);
  });

  paint(committedScore, committedScore == null);
  wrap.append(value, range, confirm, clear);
  return wrap;
}

function watchButton(key, onChange) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "taste-action-btn taste-watch-btn";
  function paint() {
    const on = onWatchlist(key);
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = on ? "On Watch List" : "Add To Watch List";
    btn.title = on ? "Remove From Watch List" : "Add To Watch List";
    btn.disabled = !!isAvoided(key);
    btn.hidden = !!ratingOf(key);
  }
  btn.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    if (ratingOf(key) || isAvoided(key)) return;
    toggleWatchlist(key);
    paint();
    if (onChange) onChange();
    else renderActiveView();
  });
  paint();
  return btn;
}

function avoidButton(key, onChange) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "taste-action-btn taste-avoid-btn";
  function paint() {
    const on = isAvoided(key);
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = on ? "Not Recommending" : "Do Not Recommend";
    btn.title = on ? "Allow Recommendations Again" : "Never Recommend This Title";
  }
  btn.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    if (isAvoided(key)) {
      setAvoided(key, false);
      paint();
      if (onChange) onChange();
      else renderActiveView();
      return;
    }
    const title = (itemByKey[key] && itemByKey[key].title) || "this title";
    const ok = window.confirm(
      "Are you sure?\n\n“" + title + "” will be hidden from recommendations."
    );
    if (!ok) return;
    setAvoided(key, true);
    paint();
    if (onChange) onChange();
    else renderActiveView();
  });
  paint();
  return btn;
}

function actionButtons(key, onChange) {
  const row = document.createElement("div");
  row.className = "taste-action-row";
  row.append(watchButton(key, onChange), avoidButton(key, onChange));
  return row;
}

function scoreTone(score) {
  const n = clampRate(score);
  if (n == null) return "unset";
  if (n >= 9) return "elite";
  if (n >= 8) return "high";
  if (n >= 6) return "good";
  if (n >= 5) return "mid";
  if (n >= 3) return "low";
  return "bad";
}

function scoreMeter(score) {
  const n = clampRate(score);
  const wrap = document.createElement("div");
  wrap.className = "taste-score-meter is-" + scoreTone(n);
  wrap.setAttribute("aria-label", "Rated " + n + " out of 10");

  const top = document.createElement("div");
  top.className = "taste-score-meter-top";
  const value = document.createElement("strong");
  value.textContent = String(n);
  const outOf = document.createElement("span");
  outOf.textContent = "/10";
  top.append(value, outOf);

  const track = document.createElement("div");
  track.className = "taste-score-meter-track";
  const fill = document.createElement("div");
  fill.className = "taste-score-meter-fill";
  fill.style.width = (n / RATE_MAX) * 100 + "%";
  track.append(fill);

  wrap.append(top, track);
  return wrap;
}

function cardFor(item, extra) {
  const key = mediaKey(item);
  const a = document.createElement("a");
  a.className = "taste-card";
  a.href = "taste-item.html?kind=" + encodeURIComponent(item.kind) + "&id=" + encodeURIComponent(item.id);
  if (onWatchlist(key) && !ratingOf(key) && !isAvoided(key)) a.classList.add("is-watchlisted");
  if (isAvoided(key)) a.classList.add("is-avoided");

  const media = document.createElement("div");
  media.className = "taste-card-media";
  if (item.image) {
    const img = document.createElement("img");
    img.src = item.image;
    img.alt = item.title;
    img.loading = "lazy";
    media.append(img);
  } else {
    media.classList.add("is-empty");
  }
  if (extra && extra.score != null) {
    const badge = document.createElement("span");
    badge.className = extra.scoreTone ? "taste-score is-" + extra.scoreTone : "taste-score";
    badge.textContent = formatScore(extra.score);
    media.append(badge);
  }
  a.append(media);

  const body = document.createElement("div");
  body.className = "taste-card-body";
  const title = document.createElement("strong");
  title.textContent = item.title;
  const meta = document.createElement("p");
  meta.className = "muted taste-card-meta";
  const bits = [];
  if (isAnimeItem(item)) bits.push("Anime");
  else bits.push("TV");
  if (item.year) bits.push(String(item.year));
  if (item.format) bits.push(item.format.replace(/_/g, " "));
  if (item.network) bits.push(item.network);
  if (item.score) bits.push(item.score + "%");
  meta.textContent = bits.join(" · ");
  body.append(title, meta);
  if (extra && extra.scoreDisplay != null) {
    body.append(scoreMeter(extra.scoreDisplay));
  }
  if (extra && extra.reason) {
    const reason = document.createElement("p");
    reason.className = "taste-reason";
    reason.textContent = extra.reason;
    body.append(reason);
  }

  const footer = document.createElement("div");
  footer.className = "taste-card-footer";
  const onChange = extra && extra.onRate ? extra.onRate : renderActiveView;
  if (!(extra && extra.hideRate)) {
    footer.append(ratingButtons(key, onChange));
  }
  if (!(extra && (extra.hideWatch || extra.hideAvoid))) {
    footer.append(actionButtons(key, extra && extra.onWatch ? extra.onWatch : onChange));
  } else if (!(extra && extra.hideWatch) && extra && extra.hideAvoid) {
    footer.append(watchButton(key, extra && extra.onWatch ? extra.onWatch : onChange));
  } else if (!(extra && extra.hideAvoid) && extra && extra.hideWatch) {
    footer.append(avoidButton(key, onChange));
  }
  if (footer.childNodes.length) body.append(footer);
  a.append(body);
  return a;
}

function titleMatches(item, q) {
  if (!q) return true;
  const hay =
    (item.title || "").toLowerCase() +
    " " +
    (item.title_romaji || "").toLowerCase() +
    " " +
    (item.title_native || "").toLowerCase() +
    " " +
    (item.genres || []).join(" ").toLowerCase();
  return hay.indexOf(q) !== -1;
}

function renderQueue() {
  renderStats();
  renderQueueFilters();
  const recRoot = document.getElementById("taste-recs");
  const seedRoot = document.getElementById("taste-seeds");
  const seedSection = document.getElementById("taste-seeds-section");
  const moldRoot = document.getElementById("taste-mold");
  const moldSection = document.getElementById("taste-mold-section");
  const hint = document.getElementById("taste-empty-hint");
  if (!recRoot || !seedRoot) return;

  const pos = positives();
  seedRoot.innerHTML = "";
  let seedCount = 0;
  for (let i = 0; i < pos.length && seedCount < 24; i += 1) {
    if (!matchesQueueFilters(pos[i].item)) continue;
    seedRoot.append(
      cardFor(pos[i].item, {
        onRate: renderQueue,
      })
    );
    seedCount += 1;
  }
  if (seedSection) seedSection.hidden = !pos.length;

  if (moldRoot) moldRoot.innerHTML = "";
  if (moldSection) moldSection.hidden = true;

  recRoot.innerHTML = "";
  const filteredEmpty = document.createElement("p");
  filteredEmpty.className = "muted";
  filteredEmpty.textContent = "No recommendations match these filters.";

  if (queueSearch.trim()) {
    if (hint) hint.hidden = true;
    const hits = [];
    const items = mediaBundle.items || [];
    for (let i = 0; i < items.length; i += 1) {
      if (!matchesQueueFilters(items[i])) continue;
      hits.push(items[i]);
      if (hits.length >= 48) break;
    }
    if (!hits.length) recRoot.append(filteredEmpty);
    for (let i = 0; i < hits.length; i += 1) {
      recRoot.append(cardFor(hits[i], { onRate: renderQueue }));
    }
    return;
  }

  const recs = recommendations(queueFacet === "All" ? 48 : 36)
    .filter(function (row) {
      return matchesQueueFilters(row.item);
    })
    .slice(0, 36);
  if (!pos.length && !negatives().length) {
    if (hint) hint.hidden = false;
    const popular = [];
    const pool = mediaBundle.items || [];
    let animeN = 0;
    let liveN = 0;
    for (let i = 0; i < pool.length && popular.length < 36; i += 1) {
      const item = pool[i];
      if (!matchesQueueFilters(item)) continue;
      const key = mediaKey(item);
      if (isAvoided(key) || ratingOf(key)) continue;
      if (queueFacet === "All") {
        if (isAnimeItem(item)) {
          if (animeN >= 18) continue;
          animeN += 1;
        } else {
          if (liveN >= 18) continue;
          liveN += 1;
        }
      }
      popular.push(item);
    }
    if (!popular.length) recRoot.append(filteredEmpty);
    for (let i = 0; i < popular.length; i += 1) {
      recRoot.append(cardFor(popular[i], { onRate: renderQueue }));
    }
    return;
  }
  if (hint) hint.hidden = true;
  if (!recs.length) {
    recRoot.append(filteredEmpty);
  } else {
    for (let i = 0; i < recs.length; i += 1) {
      recRoot.append(
        cardFor(recs[i].item, {
          score: recs[i].score,
          reason: reasonLine(recs[i]),
          onRate: renderQueue,
        })
      );
    }
  }

  if (!moldRoot || !moldSection) return;
  // Always reveal the section once the user has ratings, so it isn't invisible when empty.
  moldSection.hidden = false;
  const exclude = {};
  for (let i = 0; i < recs.length; i += 1) exclude[recs[i].key] = true;
  let molds = [];
  try {
    molds = moldBreakers(24, exclude).filter(function (row) {
      return matchesQueueFilters(row.item);
    }).slice(0, 12);
  } catch (err) {
    console.warn("moldBreakers failed", err);
    molds = [];
  }
  if (!molds.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent =
      "No mold breakers right now — try rating a few more outside your usual lane.";
    moldRoot.append(empty);
    return;
  }
  for (let i = 0; i < molds.length; i += 1) {
    moldRoot.append(
      cardFor(molds[i].item, {
        scoreDisplay: molds[i].predRounded,
        reason: moldBreakerReason(molds[i]),
        onRate: renderQueue,
      })
    );
  }
}

function allGenres(facetFilter) {
  const facet = facetFilter == null ? libraryFacet : facetFilter;
  const bag = {};
  const items = mediaBundle.items || [];
  for (let i = 0; i < items.length; i += 1) {
    if (!matchesFacet(items[i], facet)) continue;
    const genres = expandGenres(items[i].genres || []);
    for (let g = 0; g < genres.length; g += 1) bag[genres[g]] = true;
  }
  return Object.keys(bag).sort();
}

function matchesQueueFilters(item) {
  if (!item) return false;
  if (!matchesFacet(item, queueFacet)) return false;
  if (queueGenre !== "All" && expandGenres(item.genres || []).indexOf(queueGenre) === -1) return false;
  if (!titleMatches(item, queueSearch.trim().toLowerCase())) return false;
  return true;
}

function renderEngineFilters() {
  const root = document.getElementById("taste-engine-chips");
  const blurb = document.getElementById("taste-engine-blurb");
  if (!root) return;
  root.setAttribute("aria-label", "Recommendation engine");
  root.innerHTML = "";
  for (let i = 0; i < REC_ENGINES.length; i += 1) {
    const engine = REC_ENGINES[i];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = engine.label;
    btn.title = engine.blurb;
    btn.classList.toggle("active", engine.id === recEngine);
    btn.addEventListener("click", function () {
      if (recEngine === engine.id) return;
      saveRecEngine(engine.id);
      renderQueue();
    });
    root.append(btn);
  }
  if (blurb) blurb.textContent = engineById(recEngine).blurb;
}

function renderQueueFilters() {
  renderEngineFilters();
  const kindRoot = document.getElementById("taste-queue-kind-chips");
  if (kindRoot) {
    kindRoot.setAttribute("aria-label", "Catalog");
    kindRoot.innerHTML = "";
    for (let i = 0; i < FACET_OPTIONS.length; i += 1) {
      const name = FACET_OPTIONS[i];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = facetLabel(name);
      btn.classList.toggle("active", name === queueFacet);
      btn.addEventListener("click", function () {
        queueFacet = name;
        queueGenre = "All";
        renderQueue();
      });
      kindRoot.append(btn);
    }
  }
  renderChips(
    document.getElementById("taste-queue-genre-chips"),
    ["All"].concat(allGenres(queueFacet).slice(0, 18)),
    queueGenre,
    function (name) {
      queueGenre = name;
      renderQueue();
    }
  );
}

function matchesHateFilters(item) {
  if (!item) return false;
  if (!matchesFacet(item, hateFacet)) return false;
  if (hateGenre !== "All" && expandGenres(item.genres || []).indexOf(hateGenre) === -1) return false;
  if (!titleMatches(item, hateSearch.trim().toLowerCase())) return false;
  return true;
}

function renderHateFilters() {
  const kindRoot = document.getElementById("taste-hate-kind-chips");
  if (kindRoot) {
    kindRoot.setAttribute("aria-label", "Catalog");
    kindRoot.innerHTML = "";
    for (let i = 0; i < FACET_OPTIONS.length; i += 1) {
      const name = FACET_OPTIONS[i];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = facetLabel(name);
      btn.classList.toggle("active", name === hateFacet);
      btn.addEventListener("click", function () {
        hateFacet = name;
        hateGenre = "All";
        renderHate();
      });
      kindRoot.append(btn);
    }
  }
  renderChips(
    document.getElementById("taste-hate-genre-chips"),
    ["All"].concat(allGenres(hateFacet).slice(0, 18)),
    hateGenre,
    function (name) {
      hateGenre = name;
      renderHate();
    }
  );
}

function renderHate() {
  renderStats();
  renderHateFilters();
  const root = document.getElementById("taste-hate");
  const seedRoot = document.getElementById("taste-hate-seeds");
  const seedSection = document.getElementById("taste-hate-seeds-section");
  const hint = document.getElementById("taste-hate-hint");
  if (!root) return;

  const pos = positives();
  const neg = negatives().sort(function (a, b) {
    return a.rating.score - b.rating.score;
  });

  if (seedRoot) {
    seedRoot.innerHTML = "";
    let seedCount = 0;
    for (let i = 0; i < neg.length && seedCount < 24; i += 1) {
      if (!matchesHateFilters(neg[i].item)) continue;
      seedRoot.append(
        cardFor(neg[i].item, {
          scoreDisplay: neg[i].rating.score,
          onRate: renderHate,
        })
      );
      seedCount += 1;
    }
    if (seedSection) seedSection.hidden = !seedCount;
  }

  root.innerHTML = "";
  const filteredEmpty = document.createElement("p");
  filteredEmpty.className = "muted";
  filteredEmpty.textContent = "No anti-recommendations match these filters.";

  if (!pos.length && !neg.length) {
    if (hint) {
      hint.textContent =
        "Rate a few shows in Library first (especially ones you hated) so we know what to warn you away from.";
    }
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Nothing to hate yet — rate some shows in Library first.";
    root.append(empty);
    return;
  }

  if (hint) {
    hint.textContent = neg.length
      ? "Your taste profile flipped upside-down — built from your lowest ratings, disliked vibes, and personal rating model."
      : "No low ratings yet — guessing your worst matches from the opposite of what you like.";
  }

  const hates = antiRecommendations(36, matchesHateFilters);

  if (!hates.length) {
    root.append(filteredEmpty);
    return;
  }

  for (let i = 0; i < hates.length; i += 1) {
    const extra = {
      score: -hates[i].score,
      scoreTone: "hate",
      reason: hateReasonLine(hates[i]),
      onRate: renderHate,
    };
    if (hates[i].predRounded != null) extra.scoreDisplay = hates[i].predRounded;
    root.append(cardFor(hates[i].item, extra));
  }
}

function facetLabel(facet) {
  if (facet === "All") return "All";
  if (facet === "Anime") return "Anime";
  if (facet === "Live") return "Live action";
  return facet;
}

function kindLabel(kind) {
  if (kind === "All") return "All";
  if (kind === "tv") return "TV";
  if (kind === "anime") return "Anime";
  return kind;
}

function renderChips(root, options, active, onPick) {
  if (!root) return;
  root.innerHTML = "";
  for (let i = 0; i < options.length; i += 1) {
    const name = options[i];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = name;
    btn.classList.toggle("active", name === active);
    btn.addEventListener("click", function () {
      onPick(name);
    });
    root.append(btn);
  }
}

function filteredLibrary() {
  const q = librarySearch.trim().toLowerCase();
  const items = mediaBundle.items || [];
  const out = [];
  const mix = libraryFacet === "All";
  const perFacetCap = mix ? 120 : 220;
  const totalCap = mix ? 240 : 220;
  let animeN = 0;
  let liveN = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!matchesFacet(item, libraryFacet)) continue;
    if (libraryGenre !== "All" && expandGenres(item.genres || []).indexOf(libraryGenre) === -1) continue;
    if (!titleMatches(item, q)) continue;
    if (hideRated && ratingOf(mediaKey(item))) continue;
    if (mix) {
      if (isAnimeItem(item)) {
        if (animeN >= perFacetCap) continue;
        animeN += 1;
      } else {
        if (liveN >= perFacetCap) continue;
        liveN += 1;
      }
    }
    out.push(item);
    if (out.length >= totalCap) break;
  }
  return out;
}

function syncHideRatedButton() {
  const btn = document.getElementById("taste-hide-rated");
  if (!btn) return;
  btn.classList.toggle("active", hideRated);
  btn.setAttribute("aria-pressed", hideRated ? "true" : "false");
  btn.textContent = hideRated ? "Showing unrated" : "Hide rated";
}

function bindHideRated() {
  const btn = document.getElementById("taste-hide-rated");
  if (!btn || btn.dataset.bound === "1") return;
  btn.dataset.bound = "1";
  btn.addEventListener("click", function () {
    hideRated = !hideRated;
    try {
      localStorage.setItem("whisper.taste.hideRated", hideRated ? "1" : "0");
    } catch (err) {}
    renderLibrary();
  });
}

function renderLibrary() {
  renderStats();
  bindHideRated();
  syncHideRatedButton();
  const kindRoot = document.getElementById("taste-kind-chips");
  if (kindRoot) {
    kindRoot.setAttribute("aria-label", "Catalog");
    kindRoot.innerHTML = "";
    for (let i = 0; i < FACET_OPTIONS.length; i += 1) {
      const name = FACET_OPTIONS[i];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = facetLabel(name);
      btn.classList.toggle("active", name === libraryFacet);
      btn.addEventListener("click", function () {
        libraryFacet = name;
        libraryGenre = "All";
        renderLibrary();
      });
      kindRoot.append(btn);
    }
  }
  renderChips(
    document.getElementById("taste-genre-chips"),
    ["All"].concat(allGenres().slice(0, 18)),
    libraryGenre,
    function (name) {
      libraryGenre = name;
      renderLibrary();
    }
  );
  const root = document.getElementById("taste-library");
  if (!root) return;
  root.innerHTML = "";
  const rows = filteredLibrary();
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = hideRated
      ? "No unrated titles match these filters."
      : "No titles match these filters.";
    root.append(empty);
    return;
  }
  for (let i = 0; i < rows.length; i += 1) {
    root.append(cardFor(rows[i], { onRate: renderLibrary }));
  }
}

function sharedListUid() {
  const params = new URLSearchParams(location.search);
  return params.get("u") || "";
}

function setMalStatus(message, kind) {
  const el = document.getElementById("taste-mal-status");
  if (!el) return;
  el.textContent = message || "";
  el.classList.remove("is-error", "is-ok");
  if (kind === "error") el.classList.add("is-error");
  if (kind === "ok") el.classList.add("is-ok");
}

function parseMalUsername(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const urlMatch = text.match(/myanimelist\.net\/animelist\/([^/?#\s]+)/i);
  if (urlMatch) return decodeURIComponent(urlMatch[1]);
  const profileMatch = text.match(/myanimelist\.net\/profile\/([^/?#\s]+)/i);
  if (profileMatch) return decodeURIComponent(profileMatch[1]);
  if (/^[A-Za-z0-9_]{2,16}$/.test(text)) return text;
  return "";
}

function malEntryScore(entry) {
  if (!entry) return null;
  const score = clampRate(entry.score);
  if (score == null || score <= 0) return null;
  return score;
}

function applyMalEntries(entries) {
  let imported = 0;
  let skipped = 0;
  let unmatched = 0;
  const now = Date.now();
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const score = malEntryScore(entry);
    if (score == null) {
      skipped += 1;
      continue;
    }
    const item = entry.malId ? itemByMalId[String(entry.malId)] : null;
    if (!item) {
      unmatched += 1;
      continue;
    }
    userState.ratings[mediaKey(item)] = { score: score, at: now };
    imported += 1;
  }
  if (imported) saveState();
  return { imported: imported, skipped: skipped, unmatched: unmatched, total: entries.length };
}

function parseMalXml(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("Could not parse MAL XML export.");
  const nodes = doc.querySelectorAll("anime");
  const out = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const malId = Number(
      (node.querySelector("series_animedb_id") || node.querySelector("anime_id") || {}).textContent || 0
    );
    const score = Number((node.querySelector("my_score") || {}).textContent || 0);
    if (!malId) continue;
    out.push({ malId: malId, score: score });
  }
  return out;
}

function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

function normalizeJikanListItem(row) {
  if (!row || typeof row !== "object") return null;
  const anime = row.anime || row.entry || row;
  const malId = Number(anime.mal_id || anime.malId || row.mal_id || 0);
  const score = Number(row.score != null ? row.score : anime.score);
  if (!malId) return null;
  return { malId: malId, score: isFinite(score) ? score : 0 };
}

async function fetchMalListViaJikan(username) {
  const statuses = ["watching", "completed", "onhold", "dropped", "plantowatch"];
  const seen = {};
  const entries = [];
  for (let s = 0; s < statuses.length; s += 1) {
    let page = 1;
    let hasNext = true;
    while (hasNext) {
      const url =
        "https://api.jikan.moe/v4/users/" +
        encodeURIComponent(username) +
        "/animelist?status=" +
        statuses[s] +
        "&limit=300&page=" +
        page;
      const res = await fetch(url);
      if (res.status === 404) throw new Error("MAL user not found or list is private.");
      if (res.status === 429) {
        await sleep(1400);
        continue;
      }
      if (!res.ok) {
        throw new Error(
          "MyAnimeList lookup failed (" + res.status + "). Try an XML export instead."
        );
      }
      const payload = await res.json();
      const rows = Array.isArray(payload.data) ? payload.data : [];
      for (let i = 0; i < rows.length; i += 1) {
        const parsed = normalizeJikanListItem(rows[i]);
        if (!parsed || seen[parsed.malId]) continue;
        seen[parsed.malId] = true;
        entries.push(parsed);
      }
      hasNext = !!(payload.pagination && payload.pagination.has_next_page);
      page += 1;
      if (hasNext) await sleep(400);
      if (page > 40) break;
    }
    if (s < statuses.length - 1) await sleep(350);
  }
  return entries;
}

async function readMalExportFile(file) {
  const name = (file && file.name) || "";
  const buf = await file.arrayBuffer();
  let text = "";
  if (/\.gz$/i.test(name) || file.type === "application/gzip") {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("This browser cannot read .gz exports. Upload the unzipped .xml file.");
    }
    const stream = new Response(buf).body.pipeThrough(new DecompressionStream("gzip"));
    text = await new Response(stream).text();
  } else {
    text = new TextDecoder("utf-8").decode(buf);
  }
  return parseMalXml(text);
}

function bindMalImport() {
  const panel = document.getElementById("taste-mal-import");
  const form = document.getElementById("taste-mal-form");
  const fileInput = document.getElementById("taste-mal-file");
  if (!panel || !form || form.dataset.bound === "1") return;
  form.dataset.bound = "1";

  form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    if (sharedListUid()) return;
    const username = parseMalUsername(document.getElementById("taste-mal-user").value);
    if (!username) {
      setMalStatus("Enter a MAL username or list URL.", "error");
      return;
    }
    const submit = document.getElementById("taste-mal-submit");
    if (submit) submit.disabled = true;
    setMalStatus("Fetching @" + username + " from MyAnimeList…");
    fetchMalListViaJikan(username)
      .then(function (entries) {
        if (!entries.length) throw new Error("No anime found on that public list.");
        const result = applyMalEntries(entries);
        setMalStatus(
          "Imported " +
            result.imported +
            " scores · " +
            result.unmatched +
            " outside catalog · " +
            result.skipped +
            " unscored.",
          result.imported ? "ok" : "error"
        );
        renderList();
      })
      .catch(function (err) {
        setMalStatus(
          (err && err.message) ||
            "Could not reach MyAnimeList. Upload an XML export instead.",
          "error"
        );
      })
      .finally(function () {
        if (submit) submit.disabled = false;
      });
  });

  if (fileInput) {
    fileInput.addEventListener("change", function () {
      if (sharedListUid()) return;
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      setMalStatus("Reading " + file.name + "…");
      readMalExportFile(file)
        .then(function (entries) {
          if (!entries.length) throw new Error("No anime rows found in that export.");
          const result = applyMalEntries(entries);
          setMalStatus(
            "Imported " +
              result.imported +
              " scores · " +
              result.unmatched +
              " outside catalog · " +
              result.skipped +
              " unscored.",
            result.imported ? "ok" : "error"
          );
          renderList();
        })
        .catch(function (err) {
          setMalStatus((err && err.message) || "Could not read that export.", "error");
        })
        .finally(function () {
          fileInput.value = "";
        });
    });
  }
}

function renderList() {
  renderStats();
  const sharedUid = sharedListUid();
  const readOnly = !!sharedUid;
  const importPanel = document.getElementById("taste-mal-import");
  if (importPanel) importPanel.hidden = readOnly;
  renderChips(
    document.getElementById("taste-list-chips"),
    ["all", "8–10", "5–7", "0–4"],
    listFilter,
    function (name) {
      listFilter = name;
      renderList();
    }
  );
  const root = document.getElementById("taste-list");
  const title = document.querySelector(".phase-title");
  const kicker = document.querySelector(".phase-kicker");
  if (!root) return;
  root.innerHTML = "";

  if (readOnly && window.__tasteSharedPending) {
    const loading = document.createElement("p");
    loading.className = "muted";
    loading.textContent = "Loading shared list…";
    root.append(loading);
    return;
  }

  let rows = ratedEntries().filter(function (row) {
    return row.item;
  });
  if (listFilter === "8–10") {
    rows = rows.filter(function (row) {
      return row.rating.score >= 8;
    });
  } else if (listFilter === "5–7") {
    rows = rows.filter(function (row) {
      return row.rating.score >= 5 && row.rating.score <= 7;
    });
  } else if (listFilter === "0–4") {
    rows = rows.filter(function (row) {
      return row.rating.score <= 4;
    });
  }
  rows.sort(function (a, b) {
    if (b.rating.score !== a.rating.score) return b.rating.score - a.rating.score;
    return (b.rating.at || 0) - (a.rating.at || 0);
  });
  if (readOnly) {
    if (kicker) kicker.textContent = "Shared list";
    if (title) title.textContent = window.__tasteSharedName || "Someone's list";
  }
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = readOnly ? "This shared list is empty or private." : "No titles in this list yet.";
    root.append(empty);
    return;
  }
  for (let i = 0; i < rows.length; i += 1) {
    if (readOnly) {
      root.append(
        cardFor(rows[i].item, {
          scoreDisplay: rows[i].rating.score,
          hideRate: true,
          hideWatch: true,
          hideAvoid: true,
        })
      );
    } else {
      root.append(
        cardFor(rows[i].item, {
          scoreDisplay: rows[i].rating.score,
          onRate: renderList,
          hideWatch: true,
          hideAvoid: true,
        })
      );
    }
  }
}

function renderItem() {
  const params = new URLSearchParams(location.search);
  const kind = params.get("kind") || "anime";
  const id = Number(params.get("id"));
  const key = kind + ":" + id;
  const item = itemByKey[key];
  const root = document.getElementById("taste-item-root");
  const titleEl = document.getElementById("item-title");
  const kicker = document.getElementById("item-kicker");
  if (!root) return;
  if (!item) {
    root.textContent = "Title not in catalog.";
    return;
  }
  if (titleEl) titleEl.textContent = item.title;
  if (kicker) {
    kicker.textContent =
      (isAnimeItem(item) ? "Anime" : "TV") +
      (item.year ? " · " + item.year : "") +
      (item.network ? " · " + item.network : "");
  }
  document.title = item.title + " — Whisper Taste";

  const scored = scoreCandidate(item);
  const predicted = predictUserRating(item);
  root.innerHTML = "";
  const panel = document.createElement("section");
  panel.className = "taste-detail";
  if (item.image) {
    const img = document.createElement("img");
    img.src = item.image;
    img.alt = item.title;
    panel.append(img);
  }
  const copy = document.createElement("div");
  const meta = document.createElement("p");
  meta.className = "muted";
  meta.textContent = [
    item.type || (item.format && item.format.replace(/_/g, " ")),
    item.rating,
    item.year && String(item.year) + (item.last_year && item.last_year !== item.year ? "–" + item.last_year : ""),
    item.episodes && item.episodes + " ep",
    item.score && item.score + "%" + (item.vote_count ? " (" + item.vote_count + " votes)" : ""),
    (item.companies || item.studios || []).slice(0, 2).join(", "),
    (item.genres || []).slice(0, 3).join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
  const synopsis = document.createElement("p");
  synopsis.textContent = item.synopsis || "No synopsis.";
  copy.append(meta, synopsis);

  const predictBox = document.createElement("div");
  predictBox.className = "taste-predict";
  if (predicted && predicted.ready) {
    const yours = ratingOf(key);
    const head = document.createElement("p");
    head.className = "taste-predict-score";
    head.innerHTML =
      "<strong>Predicted for you</strong> " +
      "<span>" +
      predicted.predRounded.toFixed(1) +
      "</span> / 10";
    const confRow = document.createElement("div");
    confRow.className = "taste-predict-confidence";
    confRow.setAttribute("data-level", String(predicted.confidenceLabel || "Low").toLowerCase());
    const confLabel = document.createElement("span");
    confLabel.textContent =
      (predicted.confidenceLabel || "Low") + " confidence · " + predicted.confidence + "%";
    const confBar = document.createElement("div");
    confBar.className = "taste-predict-confidence-bar";
    const confFill = document.createElement("i");
    confFill.style.width = Math.max(4, Math.min(100, predicted.confidence)) + "%";
    confBar.append(confFill);
    confRow.append(confLabel, confBar);
    const sub = document.createElement("p");
    sub.className = "muted taste-predict-meta";
    let metaBits =
      "Ridge model on your " +
      predicted.n +
      " ratings · fit RMSE " +
      predicted.rmse.toFixed(1);
    if (yours) metaBits += " · your rating " + clampRate(yours.score);
    sub.textContent = metaBits;
    predictBox.append(head, confRow, sub);
  } else {
    const need = (predicted && predicted.need) || PREDICT_MIN_RATINGS;
    const have = (predicted && predicted.n) || 0;
    const left = Math.max(0, need - have);
    const hint = document.createElement("p");
    hint.className = "muted taste-predict-meta";
    hint.textContent =
      "Rate " + left + " more title" + (left === 1 ? "" : "s") + " to unlock a personal rating prediction.";
    predictBox.append(hint);
  }
  copy.append(predictBox);

  copy.append(ratingButtons(key, renderItem), actionButtons(key, renderItem));
  if (scored) {
    const explain = document.createElement("div");
    explain.className = "taste-explain";
    explain.innerHTML =
      "<p><strong>Match " +
      formatScore(scored.score) +
      "</strong> · collab " +
      formatScore(scored.collab) +
      " · themes " +
      formatScore(scored.theme) +
      (scored.vibe != null ? " · vibe " + formatScore(scored.vibe) : "") +
      "</p>";
    const ul = document.createElement("ul");
    const reasons = (scored.whyPos || []).concat(scored.whyNeg || []);
    for (let i = 0; i < reasons.length; i += 1) {
      const li = document.createElement("li");
      const why = reasons[i];
      if (why.kind === "collab") li.textContent = "Similar fans also connected this with " + why.seed;
      else if (why.kind === "theme")
        li.textContent =
          "Themes with " + why.seed + (why.themes && why.themes.length ? ": " + why.themes.join(", ") : "");
      else if (why.kind === "vibe")
        li.textContent =
          "Vibe match" + (why.vibes && why.vibes.length ? ": " + why.vibes.join(", ") : "");
      else if (why.kind === "related") li.textContent = "Related to disliked title " + why.seed;
      else li.textContent = why.seed || "";
      ul.append(li);
    }
    explain.append(ul);
    copy.append(explain);
  }
  panel.append(copy);
  const similar = similarCarousel(item);
  if (similar) panel.append(similar);
  root.append(panel);
}

function renderWatch() {
  renderStats();
  const root = document.getElementById("taste-watch");
  if (!root) return;
  root.innerHTML = "";
  const rows = watchlistEntries().sort(function (a, b) {
    return (b.entry.at || 0) - (a.entry.at || 0);
  });
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Nothing queued yet. Add titles from Library or Recommendations.";
    root.append(empty);
    return;
  }
  for (let i = 0; i < rows.length; i += 1) {
    root.append(
      cardFor(rows[i].item, {
        reason: "On your watch list",
        onRate: renderWatch,
        onWatch: renderWatch,
      })
    );
  }
}

function renderActiveView() {
  const page = document.body.dataset.tastePage;
  if (page === "queue") renderQueue();
  else if (page === "hate") renderHate();
  else if (page === "library") renderLibrary();
  else if (page === "list") renderList();
  else if (page === "watch") renderWatch();
  else if (page === "item") renderItem();
}

function bindSearch() {
  const input = document.getElementById("taste-search");
  if (!input || input.dataset.bound === "1") return;
  input.dataset.bound = "1";
  input.addEventListener("input", function () {
    const page = document.body.dataset.tastePage;
    if (page === "library") {
      librarySearch = input.value;
      renderLibrary();
      return;
    }
    if (page === "queue") {
      queueSearch = input.value;
      renderQueue();
      return;
    }
    if (page === "hate") {
      hateSearch = input.value;
      renderHate();
    }
  });
}

function bootAuth() {
  if (!window.TasteAuth) return;
  window.TasteAuth.mount({
    getState: function () {
      return userState;
    },
    setState: function (next) {
      if (sharedListUid()) return;
      if (!next || !next.ratings) return;
      const watchlist = {};
      const srcWatch = next.watchlist || {};
      Object.keys(srcWatch).forEach(function (key) {
        const norm = normalizeWatchEntry(srcWatch[key]);
        if (norm && !next.ratings[key]) watchlist[key] = norm;
      });
      const avoid = {};
      const srcAvoid = next.avoid || {};
      Object.keys(srcAvoid).forEach(function (key) {
        const norm = normalizeFlagEntry(srcAvoid[key]);
        if (norm) avoid[key] = norm;
      });
      userState = { ratings: next.ratings, watchlist: watchlist, avoid: avoid };
      try {
        localStorage.setItem(TASTE_STORAGE, JSON.stringify(userState));
      } catch (err) {}
      if (window.TasteAuth) window.TasteAuth.schedulePush();
    },
    onChange: function () {
      if (sharedListUid()) return;
      renderActiveView();
    },
  });
}

function bootSharedList() {
  const uid = sharedListUid();
  if (!uid || !window.TasteAuth) return Promise.resolve();
  window.__tasteSharedPending = true;
  return window.TasteAuth.loadSharedUser(uid)
    .then(function (data) {
      window.__tasteSharedPending = false;
      if (!data) {
        window.__tasteSharedName = "";
        userState = emptyUserState();
        return;
      }
      window.__tasteSharedName = data.displayName || "Shared list";
      const ratings = {};
      const src = data.ratings || {};
      Object.keys(src).forEach(function (key) {
        const norm = normalizeRating(src[key]);
        if (norm) ratings[key] = norm;
      });
      userState = { ratings: ratings, watchlist: {}, avoid: {} };
    })
    .catch(function () {
      window.__tasteSharedPending = false;
    });
}

function bootTaste(page) {
  document.body.dataset.tastePage = page;
  loadState();
  mediaBundle = window.RIFT_MEDIA || { items: [], kinds: ["tv"], count: 0 };
  collabEdges = (window.RIFT_MEDIA_COLLAB && window.RIFT_MEDIA_COLLAB.edges) || {};
  if (!(mediaBundle.items && mediaBundle.items.length)) {
    bootFail("Missing media.js catalog. Run sync_tmdb_tv.py");
    return;
  }
  indexCatalog();
  rematerializeRatings();
  libraryFacet = "All";
  queueFacet = "All";
  queueGenre = "All";
  hateFacet = "All";
  hateGenre = "All";
  recEngine = loadRecEngine();
  try {
    hideRated = localStorage.getItem("whisper.taste.hideRated") === "1";
  } catch (err) {
    hideRated = false;
  }
  bindSearch();
  if (page === "list") bindMalImport();
  bootAuth();
  showApp();
  const shared = page === "list" ? bootSharedList() : Promise.resolve();
  Promise.resolve(shared)
    .then(function () {
      return recoverOrphanTvRatings();
    })
    .then(function () {
      renderActiveView();
    });
}

window.bootTaste = bootTaste;
