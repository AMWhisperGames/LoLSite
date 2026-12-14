#!/usr/bin/env python3
"""Merge anime + TV catalogs into Whisper Taste media bundles.

  python sync_tmdb_tv.py
  python sync_media.py

Reads:
  media.json      — existing AniList anime catalog (optional if --anime-json set)
  media_tv.json   — TV intermediate from sync_tmdb_tv.py
  media_collab.js — existing anime collab (parsed) OR rebuilds from anime-only edges in media.json

Writes:
  media.js / media.json / media_collab.js
"""

from __future__ import annotations

import argparse
import json
import re
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def write_js(path: Path, global_name: str, payload: dict) -> None:
    path.write_text(
        f"window.{global_name} = {json.dumps(payload, separators=(',', ':'))};\n",
        encoding="utf-8",
    )


def load_collab_js(path: Path) -> dict[str, dict[str, float]]:
    if not path.exists():
        return {}
    text = path.read_text(encoding="utf-8")
    m = re.search(r"window\.RIFT_MEDIA_COLLAB\s*=\s*(\{.*\})\s*;\s*$", text, re.S)
    if not m:
        return {}
    payload = json.loads(m.group(1))
    edges = payload.get("edges") or {}
    out: dict[str, dict[str, float]] = {}
    for src, row in edges.items():
        if isinstance(row, dict):
            out[src] = {str(dst): float(w) for dst, w in row.items()}
    return out


def compact_collab(collab: dict[str, dict[str, float]], per_src: int = 24) -> dict[str, dict[str, float]]:
    out: dict[str, dict[str, float]] = {}
    for src, edges in collab.items():
        ranked = sorted(edges.items(), key=lambda kv: -kv[1])[:per_src]
        if ranked:
            out[src] = {dst: round(float(w), 2) for dst, w in ranked}
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="Merge anime + TV into Taste media bundles.")
    parser.add_argument("--anime-json", type=Path, default=None)
    parser.add_argument("--tv-json", type=Path, default=ROOT / "media_tv.json")
    parser.add_argument("--collab-js", type=Path, default=ROOT / "media_collab.js")
    parser.add_argument("--out-js", type=Path, default=ROOT / "media.js")
    parser.add_argument("--out-json", type=Path, default=ROOT / "media.json")
    parser.add_argument("--out-collab", type=Path, default=ROOT / "media_collab.js")
    args = parser.parse_args()

    anime_path = args.anime_json
    if anime_path is None:
        preferred = ROOT / "media_anime.json"
        anime_path = preferred if preferred.exists() else ROOT / "media.json"
    if not anime_path.exists():
        raise SystemExit(f"Missing anime catalog: {anime_path}")
    if not args.tv_json.exists():
        raise SystemExit(f"Missing TV catalog: {args.tv_json} (run sync_tmdb_tv.py first)")

    anime = json.loads(anime_path.read_text(encoding="utf-8"))
    tv = json.loads(args.tv_json.read_text(encoding="utf-8"))

    anime_items = [it for it in (anime.get("items") or []) if (it.get("kind") or "anime") == "anime"]
    # Snapshot anime-only for future merges if we only have a merged media.json.
    if anime_path.name != "media_anime.json" and anime_items:
        (ROOT / "media_anime.json").write_text(
            json.dumps(
                {
                    "source": anime.get("source") or "AniList",
                    "kinds": ["anime"],
                    "count": len(anime_items),
                    "synced": anime.get("synced") or datetime.now().isoformat(timespec="seconds"),
                    "items": anime_items,
                },
                separators=(",", ":"),
            ),
            encoding="utf-8",
        )

    tv_items = list(tv.get("items") or [])
    for it in tv_items:
        it["kind"] = "tv"

    # Unique by id, then prefer one row per title (keep higher popularity).
    seen_tv: set[int] = set()
    by_title: dict[str, dict] = {}
    for it in tv_items:
        tid = int(it["id"])
        if tid in seen_tv:
            continue
        seen_tv.add(tid)
        key = re.sub(r"[^a-z0-9]+", "", (it.get("title") or "").lower())
        prev = by_title.get(key)
        if not prev or (it.get("popularity") or 0) > (prev.get("popularity") or 0):
            by_title[key] = it
    unique_tv = list(by_title.values())

    items = anime_items + unique_tv
    items.sort(key=lambda row: (-(row.get("popularity") or 0), -(row.get("score") or 0), row.get("title") or ""))

    collab = load_collab_js(args.collab_js)
    # Drop any stale non-anime edges if re-merging; keep anime edges.
    collab = {k: v for k, v in collab.items() if k.startswith("anime:")}
    for src, edges in (tv.get("edges") or {}).items():
        if not isinstance(edges, dict):
            continue
        collab.setdefault(src, {})
        for dst, w in edges.items():
            collab[src][dst] = max(float(collab[src].get(dst, 0.0)), float(w))

    compact = compact_collab(collab)
    synced = datetime.now().isoformat(timespec="seconds")
    sources = []
    if anime.get("source"):
        sources.append(str(anime["source"]))
    if tv.get("source"):
        sources.append(str(tv["source"]))

    payload = {
        "source": " + ".join(sources) if sources else "AniList + TV",
        "kinds": ["anime", "tv"],
        "count": len(items),
        "synced": synced,
        "items": items,
    }
    args.out_json.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    write_js(args.out_js, "RIFT_MEDIA", payload)

    collab_payload = {
        "source": "AniList + TV recommendations",
        "synced": synced,
        "pairs": sum(len(v) for v in compact.values()),
        "edges": compact,
    }
    write_js(args.out_collab, "RIFT_MEDIA_COLLAB", collab_payload)

    print(
        f"Merged {len(anime_items)} anime + {len(unique_tv)} TV = {len(items)} items; "
        f"{collab_payload['pairs']} collab pairs",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
