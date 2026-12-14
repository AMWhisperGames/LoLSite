#!/usr/bin/env python3
"""Attach AniList idMal onto existing media.js / media.json items."""

from __future__ import annotations

import json
import time
import urllib.request
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent
UA = "Mozilla/5.0 (compatible; WhisperTaste/1.0; +https://amwhisper.xyz)"
QUERY = """
query ($ids: [Int]) {
  Page(page: 1, perPage: 50) {
    media(id_in: $ids, type: ANIME) {
      id
      idMal
    }
  }
}
"""


def gql(ids_chunk: list[int]) -> list[dict]:
    body = json.dumps({"query": QUERY, "variables": {"ids": ids_chunk}}).encode("utf-8")
    req = urllib.request.Request(
        "https://graphql.anilist.co",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": UA,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=45) as res:
        payload = json.loads(res.read().decode("utf-8"))
    if payload.get("errors"):
        raise RuntimeError(payload["errors"])
    return payload["data"]["Page"]["media"]


def main() -> int:
    media_path = ROOT / "media.json"
    media = json.loads(media_path.read_text(encoding="utf-8"))
    ids = [int(it["id"]) for it in media["items"]]
    print(f"items {len(ids)}", flush=True)
    mal_map: dict[int, int] = {}
    for i in range(0, len(ids), 50):
        chunk = ids[i : i + 50]
        print(f"chunk {i // 50 + 1}", flush=True)
        rows = None
        for attempt in range(5):
            try:
                rows = gql(chunk)
                break
            except Exception as exc:
                wait = 10 + attempt * 5
                print(f"  retry after {wait}s: {exc}", flush=True)
                time.sleep(wait)
        if rows is None:
            raise SystemExit("AniList idMal patch failed")
        for row in rows:
            if row.get("idMal"):
                mal_map[int(row["id"])] = int(row["idMal"])
        time.sleep(0.7)

    for it in media["items"]:
        mid = mal_map.get(int(it["id"]))
        if mid:
            it["mal_id"] = mid
        elif "mal_id" in it:
            del it["mal_id"]

    media["synced"] = datetime.now().isoformat(timespec="seconds")
    media_path.write_text(json.dumps(media, separators=(",", ":")), encoding="utf-8")
    (ROOT / "media.js").write_text(
        "window.RIFT_MEDIA = " + json.dumps(media, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )
    print(f"done with mal_ids {sum(1 for it in media['items'] if it.get('mal_id'))}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
