/* HotS composition styles — Clash / Control / Tempo.
 *
 * Replaces the old 5-way Skyzo hard cycle. Labels stay intuitive; scoring is
 * driven by team axis totals from herovalues + hotsroles (no Fight-default
 * hero bag). On recent Storm League 2.57 samples:
 *   Control and Tempo both beat Clash; Control ≈ Tempo.
 *
 * Majors:
 *   Clash   — force engages / 5v5 commits
 *   Control — poke, siege, or shell; refuse the fair engage
 *   Tempo   — map pressure, flex, offlane, unfair numbers
 *
 * Subs (flavor):
 *   Clash:   Brawl, Lock
 *   Control: Artillery, Shell
 *   Tempo:   Split, Rotate
 */
(function (root) {
  "use strict";

  var MAJORS = {
    clash: {
      id: "clash",
      label: "Clash",
      short: "Force engages and win the committed 5v5.",
      color: "#5b8def",
    },
    control: {
      id: "control",
      label: "Control",
      short: "Poke, siege, or shell — make them walk into you.",
      color: "#6fbf8a",
    },
    tempo: {
      id: "tempo",
      label: "Tempo",
      short: "Win the map: offlane, rotates, globals, unfair numbers.",
      color: "#c9844a",
    },
  };

  var SUBS = {
    brawl: {
      id: "brawl",
      major: "clash",
      label: "Brawl",
      short: "Layered engage and AoE ultimates for a fair-looking slugfest.",
    },
    lock: {
      id: "lock",
      major: "clash",
      label: "Lock",
      short: "Hard lockdown into burst — a pick that still wants the all-in.",
    },
    artillery: {
      id: "artillery",
      major: "control",
      label: "Artillery",
      short: "Long-range damage and siege; punish anyone who walks up.",
    },
    shell: {
      id: "shell",
      major: "control",
      label: "Shell",
      short: "Peel and sustain a core so the fight comes to you.",
    },
    split: {
      id: "split",
      major: "tempo",
      label: "Split",
      short: "Multi-lane soak and 1v1 pressure; pull the map apart.",
    },
    rotate: {
      id: "rotate",
      major: "tempo",
      label: "Rotate",
      short: "Flexible movers that show up first to every fight.",
    },
  };

  var MAJOR_ORDER = ["clash", "control", "tempo"];
  var SUB_ORDER = ["brawl", "lock", "artillery", "shell", "split", "rotate"];
  var SECONDARY_SHARE = 0.28;

  /* Holdout-fit linear coeffs on (team0 - team1) axis diffs → team0 win logit.
     Small on purpose; style soft edge carries most of the label story. */
  var AXIS_WEIGHTS = {
    Engage: -0.013,
    Tank: -0.021,
    Peel: -0.026,
    PokeProxy: -0.002,
    Flex: 0.009,
    Offlane: 0.017,
    Sustain: 0.021,
    Anchor: 0.078,
  };
  var STYLE_SOFT_MULT = 28;
  var AXIS_ELO_MULT = 220;

  var valuesByHero = null;
  var rolesByHero = null;

  function num(row, key) {
    if (!row) return 0;
    var v = row[key];
    return typeof v === "number" ? v : 0;
  }

  function teamAxes(names) {
    var out = {
      "Wave Clear": 0,
      Engage: 0,
      Peel: 0,
      TeamSustain: 0,
      SelfSustain: 0,
      Jungler: 0,
      Anchor: 0,
      Race: 0,
      Healer: 0,
      Tank: 0,
      RangedDPS: 0,
      Flex: 0,
      Offlane: 0,
    };
    var list = names || [];
    for (var i = 0; i < list.length; i += 1) {
      var name = list[i];
      if (!name) continue;
      var v = (valuesByHero && valuesByHero[name]) || {};
      var r = (rolesByHero && rolesByHero[name]) || {};
      out["Wave Clear"] += num(v, "Wave Clear");
      out.Engage += num(v, "Engage");
      out.Peel += num(v, "Peel");
      out.TeamSustain += num(v, "TeamSustain");
      out.SelfSustain += num(v, "SelfSustain");
      out.Jungler += num(v, "Jungler");
      out.Anchor += num(v, "Anchor");
      out.Race += num(v, "Race");
      out.Healer += num(r, "Healer");
      out.Tank += num(r, "Tank");
      out.RangedDPS += num(r, "RangedDPS");
      out.Flex += num(r, "Flex");
      out.Offlane += num(r, "Offlane");
    }
    return out;
  }

  function styleScores(axes) {
    var clash =
      axes.Engage * 1.2 +
      axes.Tank * 0.4 +
      Math.max(0, axes.Engage - axes.Peel) * 0.45 +
      Math.max(0, axes.Engage - axes.TeamSustain - axes.Offlane) * 0.35 -
      axes.TeamSustain * 0.1 -
      axes.Offlane * 0.15;
    var control =
      axes["Wave Clear"] * 0.4 +
      axes.RangedDPS * 1.0 +
      axes.TeamSustain * 0.8 +
      axes.Peel * 0.6 +
      axes.Anchor * 1.15 +
      axes.Healer * 0.45 -
      axes.Engage * 0.7;
    var tempo =
      axes.Offlane * 1.05 +
      axes.Flex * 0.9 +
      axes.Jungler * 1.15 +
      axes.Race * 0.9 +
      axes.SelfSustain * 0.35 -
      axes.Tank * 0.2;
    return {
      clash: Math.max(0.01, clash),
      control: Math.max(0.01, control),
      tempo: Math.max(0.01, tempo),
    };
  }

  function pickSub(majorId, axes) {
    if (majorId === "clash") {
      var lockSignal = axes.Engage - axes.TeamSustain - axes.Offlane * 0.5;
      return lockSignal >= 4 ? "lock" : "brawl";
    }
    if (majorId === "control") {
      var shellSignal = axes.Peel + axes.TeamSustain + axes.Anchor * 2 + axes.Healer;
      var artySignal = axes.RangedDPS + axes["Wave Clear"] * 0.6;
      return shellSignal >= artySignal ? "shell" : "artillery";
    }
    var splitSignal = axes.Offlane + axes.Jungler + axes.Race;
    var rotateSignal = axes.Flex + axes.SelfSustain;
    return splitSignal >= rotateSignal ? "split" : "rotate";
  }

  function softMajors(scores) {
    var total = scores.clash + scores.control + scores.tempo;
    if (!total) return { clash: 1 / 3, control: 1 / 3, tempo: 1 / 3 };
    return {
      clash: scores.clash / total,
      control: scores.control / total,
      tempo: scores.tempo / total,
    };
  }

  function topMajor(scores) {
    var best = MAJOR_ORDER[0];
    var bestVal = -1;
    for (var i = 0; i < MAJOR_ORDER.length; i += 1) {
      var id = MAJOR_ORDER[i];
      if ((scores[id] || 0) > bestVal) {
        best = id;
        bestVal = scores[id] || 0;
      }
    }
    return { id: best, score: bestVal };
  }

  function pickSecondary(soft, primaryId) {
    var best = null;
    var bestShare = 0;
    for (var i = 0; i < MAJOR_ORDER.length; i += 1) {
      var id = MAJOR_ORDER[i];
      if (id === primaryId) continue;
      var share = soft[id] || 0;
      if (share >= SECONDARY_SHARE && share > bestShare) {
        best = id;
        bestShare = share;
      }
    }
    return best;
  }

  function classify(heroNames) {
    var axes = teamAxes(heroNames);
    var scores = styleScores(axes);
    var soft = softMajors(scores);
    var major = topMajor(scores);
    var subId = pickSub(major.id, axes);
    var total = scores.clash + scores.control + scores.tempo;
    var confidence = total > 0 ? major.score / total : 0;
    var secondaryId = pickSecondary(soft, major.id);
    var secondary = null;
    var label = MAJORS[major.id].label + " · " + SUBS[subId].label;
    var short = SUBS[subId].short;
    if (secondaryId) {
      var secSub = pickSub(secondaryId, axes);
      secondary = {
        major: secondaryId,
        sub: secSub,
        majorMeta: MAJORS[secondaryId],
        subMeta: SUBS[secSub],
        label: MAJORS[secondaryId].label + " · " + SUBS[secSub].label,
        short: SUBS[secSub].short,
        share: soft[secondaryId],
      };
      label = SUBS[subId].label + " / " + SUBS[secSub].label;
      short = SUBS[subId].short + " Fail-safe: " + SUBS[secSub].short;
    }
    return {
      major: major.id,
      sub: subId,
      secondary: secondary,
      dual: !!secondary,
      scores: scores,
      soft: soft,
      axes: axes,
      confidence: confidence,
      majorMeta: MAJORS[major.id],
      subMeta: SUBS[subId],
      label: label,
      short: short,
    };
  }

  /* Data-shaped prior: Control & Tempo beat Clash; Control ≈ Tempo. */
  function cycleScore(aSoft, bSoft) {
    var edge = 0;
    edge += ((aSoft.control || 0) - (bSoft.control || 0)) * 0.9;
    edge += ((aSoft.tempo || 0) - (bSoft.tempo || 0)) * 0.7;
    edge -= ((aSoft.clash || 0) - (bSoft.clash || 0)) * 1.1;
    return edge;
  }

  function axisDiffFeature(aAxes, bAxes) {
    function poke(t) {
      return t["Wave Clear"] + t.RangedDPS - t.Engage;
    }
    return {
      Engage: aAxes.Engage - bAxes.Engage,
      Tank: aAxes.Tank - bAxes.Tank,
      Peel: aAxes.Peel - bAxes.Peel,
      PokeProxy: poke(aAxes) - poke(bAxes),
      Flex: aAxes.Flex - bAxes.Flex,
      Offlane: aAxes.Offlane - bAxes.Offlane,
      Sustain: aAxes.TeamSustain - bAxes.TeamSustain,
      Anchor: aAxes.Anchor - bAxes.Anchor,
    };
  }

  function axisLogit(diff) {
    var z = 0;
    var keys = Object.keys(AXIS_WEIGHTS);
    for (var i = 0; i < keys.length; i += 1) {
      z += (AXIS_WEIGHTS[keys[i]] || 0) * (diff[keys[i]] || 0);
    }
    return z;
  }

  function matchup(a, b) {
    var edge = cycleScore(a.soft, b.soft);
    if (Math.abs(edge) < 0.03) return "Neutral style matchup.";
    var favor = edge > 0 ? a.label : b.label;
    var other = edge > 0 ? b.label : a.label;
    return favor + " is favored into " + other + " on style.";
  }

  function predictFeature(blueNames, redNames) {
    var blue = classify(blueNames || []);
    var red = classify(redNames || []);
    var soft = cycleScore(blue.soft, red.soft);
    var diff = axisDiffFeature(blue.axes, red.axes);
    var axis = axisLogit(diff);
    var elo = soft * STYLE_SOFT_MULT + axis * AXIS_ELO_MULT;
    return {
      blue: blue,
      red: red,
      soft: soft,
      axis: axis,
      feature: soft + axis,
      elo: elo,
      note: matchup(blue, red),
    };
  }

  function indexRows(rows, nameKey) {
    var out = {};
    if (!Array.isArray(rows)) return out;
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      if (!row || !row[nameKey]) continue;
      out[row[nameKey]] = row;
    }
    return out;
  }

  function loadTables(valuesRows, roleRows) {
    valuesByHero = indexRows(valuesRows, "Hero Name");
    rolesByHero = indexRows(roleRows, "Hero Name");
  }

  function heroProfile(name) {
    return classify([name, name, name, name, name]);
  }

  function chipHtml(style, opts) {
    opts = opts || {};
    if (!style || !style.majorMeta) return "";
    var color = style.majorMeta.color || "#888";
    var label = style.label || style.majorMeta.label;
    var title = style.short || "";
    var cls = opts.compact ? "comp-style-chip compact" : "comp-style-chip";
    return (
      '<span class="' +
      cls +
      '" title="' +
      String(title).replace(/"/g, "&quot;") +
      '" style="--comp-color:' +
      color +
      '">' +
      label +
      "</span>"
    );
  }

  root.HotsCompStyles = {
    MAJORS: MAJORS,
    SUBS: SUBS,
    MAJOR_ORDER: MAJOR_ORDER,
    SUB_ORDER: SUB_ORDER,
    loadTables: loadTables,
    classify: classify,
    predictFeature: predictFeature,
    cycleScore: cycleScore,
    matchup: matchup,
    teamAxes: teamAxes,
    heroProfile: heroProfile,
    chipHtml: chipHtml,
  };
})(typeof window !== "undefined" ? window : globalThis);
