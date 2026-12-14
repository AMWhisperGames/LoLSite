#!/usr/bin/env python3
"""Pull AniList anime catalog + recommendation edges for Whisper Taste.

  python sync_anime.py
  python sync_anime.py --pages 20

Writes:
  media.js / media.json   — catalog items (kind=anime)
  media_collab.js         — item-item collaborative edges from AniList recs
"""

from __future__ import annotations

import argparse
import json
import time
import urllib.error
import urllib.request
from collections import defaultdict
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ANILIST = "https://graphql.anilist.co"
UA = (
    "Mozilla/5.0 (compatible; WhisperTaste/1.0; +https://amwhisper.xyz) "
    "AppleWebKit/537.36"
)

QUERY = """
query ($page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    pageInfo { hasNextPage currentPage }
    media(type: ANIME, sort: POPULARITY_DESC, isAdult: false) {
      id
      idMal
      title { romaji english native }
      coverImage { large medium }
      bannerImage
      description(asHtml: false)
      genres
      tags { name rank isMediaSpoiler }
      averageScore
      meanScore
      popularity
      favourites
      format
      status
      episodes
      duration
      seasonYear
      season
      startDate { year }
      studios(isMain: true) { nodes { name } }
      relations {
        edges {
          relationType
          node { id type }
        }
      }
      recommendations(page: 1, perPage: 15, sort: RATING_DESC) {
        nodes {
          rating
          mediaRecommendation { id type }
        }
      }
    }
  }
}
"""


def gql(query: str, variables: dict) -> dict:
    body = json.dumps({"query": query, "variables": variables}).encode("utf-8")
    req = urllib.request.Request(
        ANILIST,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": UA,
        },
        method="POST",
    )
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=45) as res:
                payload = json.loads(res.read().decode("utf-8"))
            if payload.get("errors"):
                raise RuntimeError(payload["errors"])
            return payload["data"]
        except urllib.error.HTTPError as exc:
            if exc.code == 429:
                wait = 15 + attempt * 10
                print(f"  rate limited, sleep {wait}s", flush=True)
                time.sleep(wait)
                continue
            raise
    raise RuntimeError("AniList rate limit persisted")


def clean_text(raw: str | None) -> str:
    if not raw:
        return ""
    text = raw.replace("<br>", "\n").replace("<br/>", "\n").replace("<br />", "\n")
    # strip remaining simple tags
    out = []
    skip = False
    for ch in text:
        if ch == "<":
            skip = True
            continue
        if ch == ">":
            skip = False
            continue
        if not skip:
            out.append(ch)
    return "".join(out).strip()


def pack_item(media: dict) -> dict:
    title = media.get("title") or {}
    name = title.get("english") or title.get("romaji") or title.get("native") or "Unknown"
    tags = []
    for tag in media.get("tags") or []:
        if tag.get("isMediaSpoiler"):
            continue
        rank = tag.get("rank") or 0
        if rank < 40:
            continue
        tags.append({"n": tag["name"], "r": rank})
    tags.sort(key=lambda t: -t["r"])
    studios = []
    studio_block = media.get("studios") or {}
    for node in studio_block.get("nodes") or []:
        if node.get("name"):
            studios.append(node["name"])
    related = []
    for edge in ((media.get("relations") or {}).get("edges") or []):
        node = edge.get("node") or {}
        if node.get("type") != "ANIME" or not node.get("id"):
            continue
        related.append(
            {
                "id": node["id"],
                "rel": edge.get("relationType") or "",
            }
        )
    year = media.get("seasonYear")
    if not year:
        start = media.get("startDate") or {}
        year = start.get("year")
    packed = {
        "id": media["id"],
        "kind": "anime",
        "title": name,
        "title_romaji": title.get("romaji") or "",
        "title_native": title.get("native") or "",
        "image": (media.get("coverImage") or {}).get("large")
        or (media.get("coverImage") or {}).get("medium")
        or "",
        "banner": media.get("bannerImage") or "",
        "synopsis": clean_text(media.get("description"))[:600],
        "genres": list(media.get("genres") or []),
        "tags": tags[:18],
        "score": media.get("averageScore") or media.get("meanScore") or 0,
        "popularity": media.get("popularity") or 0,
        "favourites": media.get("favourites") or 0,
        "format": media.get("format") or "",
        "status": media.get("status") or "",
        "episodes": media.get("episodes") or 0,
        "year": year or 0,
        "season": media.get("season") or "",
        "studios": studios,
        "related": related[:12],
    }
    if media.get("idMal"):
        packed["mal_id"] = int(media["idMal"])
    return packed


def pack_collab(media: dict) -> dict[str, float]:
    edges: dict[str, float] = {}
    src = f"anime:{media['id']}"
    for node in ((media.get("recommendations") or {}).get("nodes") or []):
        rec = node.get("mediaRecommendation") or {}
        if rec.get("type") != "ANIME" or not rec.get("id"):
            continue
        rating = max(0, int(node.get("rating") or 0))
        if rating <= 0:
            continue
        key = f"anime:{rec['id']}"
        # AniList recommendation rating is already a collab-ish vote tally.
        edges[key] = edges.get(key, 0) + float(rating)
    return edges


def fetch_catalog(pages: int, per_page: int) -> tuple[list[dict], dict[str, dict[str, float]]]:
    items: list[dict] = []
    collab: dict[str, dict[str, float]] = defaultdict(dict)
    seen: set[int] = set()
    for page in range(1, pages + 1):
        print(f"AniList page {page}/{pages}…", flush=True)
        data = gql(QUERY, {"page": page, "perPage": per_page})
        block = data["Page"]
        for media in block["media"]:
            mid = media["id"]
            if mid in seen:
                continue
            seen.add(mid)
            items.append(pack_item(media))
            src = f"anime:{mid}"
            for dst, weight in pack_collab(media).items():
                collab[src][dst] = collab[src].get(dst, 0) + weight
                # Symmetric soft edge so either side of a liked pair can surface.
                collab[dst][src] = collab[dst].get(src, 0) + weight * 0.65
        if not block["pageInfo"]["hasNextPage"]:
            break
        time.sleep(0.85)
    items.sort(key=lambda row: (-row["popularity"], -row["score"], row["title"]))
    return items, {k: v for k, v in collab.items() if v}


def write_js(path: Path, global_name: str, payload: dict | list) -> None:
    path.write_text(
        f"window.{global_name} = {json.dumps(payload, separators=(',', ':'))};\n",
        encoding="utf-8",
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync AniList catalog for Whisper Taste.")
    parser.add_argument("--pages", type=int, default=16, help="Pages of popular anime (50 each).")
    parser.add_argument("--per-page", type=int, default=50)
    parser.add_argument("--out-js", type=Path, default=ROOT / "media.js")
    parser.add_argument("--out-json", type=Path, default=ROOT / "media.json")
    parser.add_argument(
        "--out-anime-json",
        type=Path,
        default=ROOT / "media_anime.json",
        help="Anime-only snapshot used by sync_media.py merges.",
    )
    parser.add_argument("--out-collab", type=Path, default=ROOT / "media_collab.js")
    args = parser.parse_args()

    items, collab = fetch_catalog(max(1, args.pages), max(1, min(50, args.per_page)))
    payload = {
        "source": "AniList",
        "kinds": ["anime"],
        "count": len(items),
        "synced": datetime.now().isoformat(timespec="seconds"),
        "items": items,
    }
    raw = json.dumps(payload, separators=(",", ":"))
    args.out_json.write_text(raw, encoding="utf-8")
    args.out_anime_json.write_text(raw, encoding="utf-8")
    write_js(args.out_js, "RIFT_MEDIA", payload)

    # Keep only top neighbors per source to bound file size.
    compact: dict[str, dict[str, float]] = {}
    for src, edges in collab.items():
        ranked = sorted(edges.items(), key=lambda kv: -kv[1])[:24]
        if ranked:
            compact[src] = {dst: round(w, 2) for dst, w in ranked}

    collab_payload = {
        "source": "AniList recommendations",
        "synced": payload["synced"],
        "pairs": sum(len(v) for v in compact.values()),
        "edges": compact,
    }
    write_js(args.out_collab, "RIFT_MEDIA_COLLAB", collab_payload)

    print(f"Wrote {len(items)} anime -> {args.out_js.name}")
    print(f"Wrote {collab_payload['pairs']} collab edges -> {args.out_collab.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
