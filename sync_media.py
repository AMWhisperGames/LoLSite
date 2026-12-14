#!/usr/bin/env python3
"""Promote the unified TMDB/TVMaze show catalog into Taste site bundles.

Anime and live-action share one graph from sync_tmdb_tv.py. This script no
longer merges a separate AniList anime catalog.

  python sync_tmdb_tv.py
  python sync_media.py          # optional republish from media_tv.json

Reads:
  media_tv.json

Writes:
  media.js / media.json / media_collab.js
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def write_js(path: Path, global_name: str, payload: dict) -> None:
    path.write_text(
        f"window.{global_name} = {json.dumps(payload, separators=(',', ':'))};\n",
        encoding="utf-8",
    )


def compact_collab(collab: dict, per_src: int = 36) -> dict:
    out = {}
    for src, edges in (collab or {}).items():
        if not isinstance(edges, dict):
            continue
        ranked = sorted(edges.items(), key=lambda kv: -float(kv[1]))[:per_src]
        if ranked:
            out[src] = {str(dst): round(float(w), 2) for dst, w in ranked}
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="Publish unified Taste media bundles.")
    parser.add_argument("--tv-json", type=Path, default=ROOT / "media_tv.json")
    parser.add_argument("--out-js", type=Path, default=ROOT / "media.js")
    parser.add_argument("--out-json", type=Path, default=ROOT / "media.json")
    parser.add_argument("--out-collab", type=Path, default=ROOT / "media_collab.js")
    args = parser.parse_args()

    if not args.tv_json.exists():
        raise SystemExit(f"Missing {args.tv_json} — run sync_tmdb_tv.py first")

    tv = json.loads(args.tv_json.read_text(encoding="utf-8"))
    items = []
    for it in tv.get("items") or []:
        row = dict(it)
        row["kind"] = "tv"
        if row.get("anime") and "Anime" not in (row.get("genres") or []):
            row["genres"] = ["Anime"] + list(row.get("genres") or [])
        items.append(row)
    items.sort(
        key=lambda row: (
            -(row.get("popularity") or 0),
            -(row.get("score") or 0),
            row.get("title") or "",
        )
    )

    compact = compact_collab(tv.get("edges") or {})
    synced = datetime.now().isoformat(timespec="seconds")
    anime_n = sum(1 for it in items if it.get("anime"))
    source = str(tv.get("source") or "TMDB")

    site = {
        "source": source,
        "kinds": ["tv"],
        "count": len(items),
        "anime": anime_n,
        "synced": synced,
        "items": items,
    }
    args.out_json.write_text(json.dumps(site, separators=(",", ":")), encoding="utf-8")
    write_js(args.out_js, "RIFT_MEDIA", site)
    write_js(
        args.out_collab,
        "RIFT_MEDIA_COLLAB",
        {
            "source": f"{source} recommendations",
            "synced": synced,
            "pairs": sum(len(v) for v in compact.values()),
            "edges": compact,
        },
    )
    print(
        f"Published {len(items)} shows ({anime_n} anime) -> {args.out_js.name}; "
        f"{sum(len(v) for v in compact.values())} collab pairs",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
