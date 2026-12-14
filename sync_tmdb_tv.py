#!/usr/bin/env python3
"""Pull a unified TV/anime catalog + collab edges for Whisper Taste.

One TMDB show graph (live-action + anime). Prefers TMDB when TMDB_API_KEY is
set; otherwise falls back to TVMaze (no key).

  set TMDB_API_KEY=...
  python sync_tmdb_tv.py
  python sync_tmdb_tv.py --max 1200

Writes:
  media_tv.json          — intermediate items + edges
  media.js / media.json  — site catalog (kind=tv, anime flag)
  media_collab.js        — collab edges
"""

from __future__ import annotations

import argparse
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent
UA = (
    "Mozilla/5.0 (compatible; WhisperTaste/1.0; +https://amwhisper.xyz) "
    "AppleWebKit/537.36"
)
TMDB = "https://api.themoviedb.org/3"
TMDB_IMG = "https://image.tmdb.org/t/p"
TVMAZE = "https://api.tvmaze.com"

# TMDB genre ids used for CW-style / genre TV discovery.
TMDB_DISCOVER_GENRES = [
    10759,  # Action & Adventure
    10765,  # Sci-Fi & Fantasy
    18,  # Drama
    80,  # Crime
    9648,  # Mystery
    10768,  # War & Politics
    35,  # Comedy
    10764,  # Reality
    99,  # Documentary
    10751,  # Family
    10762,  # Kids
    16,  # Animation (includes anime)
]

# Prestige / major shows that fall off "popular now" charts.
MUST_INCLUDE_IDS = [
    67744,  # Mindhunter
    213241,  # Lockwood & Co.
    70523,  # Dark (Netflix)
    245684,  # Culinary Class Wars
    66732,  # Stranger Things
    1396,  # Breaking Bad
    1399,  # Game of Thrones
    1405,  # Dexter
    1408,  # House
    1412,  # Arrow
    1416,  # Grey's Anatomy
    1622,  # Supernatural
    19885,  # Sherlock
    46648,  # True Detective
    60625,  # Rick and Morty
    60735,  # The Flash
    63174,  # Lucifer
    67178,  # Legion
    69740,  # The Good Place
    71446,  # Money Heist
    76479,  # The Boys
    82856,  # The Mandalorian
    84958,  # Loki
    87108,  # Chernobyl
    87739,  # The Witcher
    94997,  # House of the Dragon
    95557,  # Invincible
    100088,  # The Last of Us
    117376,  # Wednesday
    124364,  # From
    1431,  # Criminal Minds
    1438,  # The Wire
    4607,  # Lost
    456,  # The Simpsons
    1668,  # Friends
    2316,  # The Office (US)
    1402,  # The Walking Dead
    1418,  # The Big Bang Theory
    2190,  # South Park
    2710,  # It's Always Sunny in Philadelphia
    1398,  # The Sopranos
    62560,  # Mr. Robot
    73586,  # Yellowstone
    94605,  # Arcane
    93405,  # Squid Game
    110316,  # Alice in Borderland
    129552,  # The Night Agent
    126308,  # Shōgun (2024)
    106379,  # Fallout
    # Anime (TMDB TV) — pinned so popular titles survive the max-title cut.
    83097,  # The Promised Neverland
    131041,  # Blue Lock
    127532,  # Solo Leveling
    203737,  # Oshi no Ko
    240411,  # Dandadan
    88803,  # Vinland Saga
    67075,  # Mob Psycho 100
    112613,  # Ranking of Kings
    60863,  # Haikyuu
    65930,  # My Hero Academia
    61374,  # Tokyo Ghoul
    42509,  # Steins;Gate
    30991,  # Cowboy Bebop
    890,  # Neon Genesis Evangelion
    72636,  # Made in Abyss
    105248,  # Cyberpunk: Edgerunners
    119100,  # Bocchi the Rock!
    154494,  # Lycoris Recoil
    83121,  # Kaguya-sama: Love is War
    110070,  # Horimiya
    63926,  # One Punch Man
    86031,  # Dr. Stone
    88046,  # Fire Force
    73223,  # Black Clover
    220542,  # The Apothecary Diaries
    207784,  # Delicious in Dungeon
    207468,  # Kaiju No. 8
    223500,  # Wind Breaker
    204832,  # Mashle
    205050,  # Shangri-La Frontier
    72517,  # Classroom of the Elite
    65942,  # Re:Zero
    65844,  # KonoSuba
    64196,  # Overlord
    82684,  # That Time I Got Reincarnated as a Slime
    45782,  # Sword Art Online
    45845,  # Fate/Zero
    31724,  # Code Geass
    13916,  # Death Note
    31911,  # Fullmetal Alchemist: Brotherhood
    46298,  # Hunter x Hunter
    30984,  # Bleach
    46260,  # Naruto
    37854,  # One Piece
    1429,  # Attack on Titan
    85937,  # Demon Slayer
    95479,  # Jujutsu Kaisen
    114410,  # Chainsaw Man
    120089,  # Spy x Family
    209867,  # Frieren
    45790,  # JoJo's Bizarre Adventure
    105009,  # Tokyo Revengers
    61459,  # Parasyte
    30981,  # Monster
    91997,  # Pluto
    65249,  # Erased
    61663,  # Your Lie in April
    24835,  # Clannad
    42942,  # Angel Beats!
    39434,  # Anohana
    75214,  # Violet Evergarden
    43865,  # Psycho-Pass
    1095,  # Ghost in the Shell: Stand Alone Complex
    1063,  # Samurai Champloo
    26453,  # Trigun
    60728,  # Kill la Kill
    21729,  # Gurren Lagann
    39218,  # Puella Magi Madoka Magica
    116727,  # Odd Taxi
    100281,  # Moriarty the Patriot
    123542,  # Link Click
    208891,  # Heavenly Delusion
    83095,  # The Rising of the Shield Hero
    94664,  # Mushoku Tensei
    117465,  # Hell's Paradise
    50712,  # Black Butler
    46261,  # Fairy Tail
    37305,  # Soul Eater
    42410,  # Durarara
    34121,  # Baccano
    60808,  # No Game No Life
    45997,  # The Devil is a Part-Timer!
    62110,  # Assassination Classroom
    56351,  # The World God Only Knows
    42916,  # Toradora
    62640,  # Nisekoi
    84669,  # Quintessential Quintuplets
    96316,  # Rent-a-Girlfriend
    123876,  # Komi Can't Communicate
    73833,  # The Ancient Magus Bride
    85991,  # Fruits Basket
    56568,  # Nana
    139130,  # Skip and Loafer
    209077,  # Undead Unluck
    217766,  # Zom 100
    207332,  # Sakamoto Days
    204635,  # Orb: On the Movements of the Earth
]
MUST_INCLUDE_QUERIES = [
    "Culinary Class Wars",
    "Mindhunter",
    "Lockwood & Co.",
    "The OA",
    "Hannibal",
    "Fargo",
    "The Wire",
    "Better Call Saul",
    "Ozark",
    "Narcos",
    "Black Mirror",
    "Westworld",
    "The Expanse",
    "Mr. Robot",
    "Twin Peaks",
    "Colony",
    "Altered Carbon",
    "Sense8",
    "The Umbrella Academy",
    "Shadow and Bone",
    "Succession",
    "The Bear",
    "Severance",
    "Slow Horses",
    "Only Murders in the Building",
    "The Crown",
    "Peaky Blinders",
    "Fleabag",
    "Ted Lasso",
    "The White Lotus",
    "Reservation Dogs",
    "Beef",
    "Shogun",
    "Fallout",
    "Andor",
    "The Leftovers",
    "Station Eleven",
    "Maid",
    "Physical 100",
    "Alone",
    "The Great British Bake Off",
    "Top Chef",
    "Survivor",
    "The Traitors",
    "Love Island",
    "MasterChef",
    "Hell's Kitchen",
    "Taskmaster",
    "Is It Cake",
    "Next in Fashion",
    "Queer Eye",
    # Anime seeds (search fallback if an id drifts).
    "The Promised Neverland",
    "Blue Lock",
    "Solo Leveling",
    "Oshi no Ko",
    "Dandadan",
    "Vinland Saga",
    "Mob Psycho 100",
    "Haikyuu",
    "My Hero Academia",
    "Tokyo Ghoul",
    "Steins;Gate",
    "Cowboy Bebop",
    "Neon Genesis Evangelion",
    "Made in Abyss",
    "Cyberpunk: Edgerunners",
    "One Punch Man",
    "Re:Zero",
    "Hunter x Hunter",
    "JoJo's Bizarre Adventure",
    "Jujutsu Kaisen",
    "Demon Slayer",
    "Attack on Titan",
    "Frieren",
    "Spy x Family",
    "Chainsaw Man",
    "Death Note",
    "Fullmetal Alchemist: Brotherhood",
    "Naruto",
    "One Piece",
    "Bleach",
    "Code Geass",
    "Violet Evergarden",
    "Erased",
    "Parasyte",
    "Monster",
]

GENRE_MAP = {
    "Action & Adventure": ["Action", "Adventure"],
    "Sci-Fi & Fantasy": ["Sci-Fi", "Fantasy"],
    "Science-Fiction": ["Sci-Fi"],
    "Science Fiction": ["Sci-Fi"],
    "TV Movie": [],
    "War & Politics": ["War"],
    "Children": ["Kids"],
    "Family": ["Family"],
    "Soap": ["Drama"],
}

SUPER_TAG_RULES = [
    (
        "Superhero",
        88,
        re.compile(
            r"\b(superhero|vigilante|metahuman|speedster|arrowverse|batman|superman|"
            r"the flash|green arrow|\barrow\b|daredevil|punisher|defenders|x-?men|mutant|"
            r"spider-?man|avengers|justice league|legends of tomorrow|supergirl|"
            r"batman|lucifer|gotham|smallville|titans|doom patrol)\b",
            re.I,
        ),
    ),
    (
        "Supernatural",
        86,
        re.compile(
            r"\b(supernatural|vampire|werewolf|demon|angel|witch|hunter|ghost|"
            r"zombie|occult|haunted|monster of the week)\b",
            re.I,
        ),
    ),
    (
        "Procedural",
        72,
        re.compile(r"\b(procedural|case.?of.?the.?week|crime lab|detective unit)\b", re.I),
    ),
    (
        "Psychological",
        80,
        re.compile(r"\b(psychological|mind games|serial killer|thriller)\b", re.I),
    ),
]


def http_json(url: str, headers: dict | None = None) -> dict | list:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": UA,
            "Accept": "application/json",
            **(headers or {}),
        },
    )
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=45) as res:
                return json.loads(res.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code == 429:
                wait = 8 + attempt * 6
                print(f"  rate limited, sleep {wait}s", flush=True)
                time.sleep(wait)
                continue
            raise
    raise RuntimeError(f"request failed: {url}")


def clean_text(raw: str | None) -> str:
    if not raw:
        return ""
    text = raw.replace("<br>", "\n").replace("<br/>", "\n").replace("<br />", "\n")
    out: list[str] = []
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


def normalize_genres(raw: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for g in raw:
        mapped = GENRE_MAP.get(g)
        names = mapped if mapped is not None else [g]
        for name in names:
            name = (name or "").strip()
            if not name or name in seen:
                continue
            seen.add(name)
            out.append(name)
    return out


def super_tags(title: str, synopsis: str, genres: list[str]) -> list[dict]:
    hay = f"{title}\n{synopsis}\n{' '.join(genres)}"
    tags: list[dict] = []
    for name, rank, pattern in SUPER_TAG_RULES:
        if pattern.search(hay) or name in genres:
            tags.append({"n": name, "r": rank})
    # Genre-driven helpers for anime bridge.
    if "Horror" in genres and not any(t["n"] == "Supernatural" for t in tags):
        tags.append({"n": "Supernatural", "r": 70})
    if "Action" in genres and "Fantasy" in genres and not any(t["n"] == "Superhero" for t in tags):
        if re.search(r"\b(hero|power|suit|mask)\b", hay, re.I):
            tags.append({"n": "Superhero", "r": 74})
    tags.sort(key=lambda t: -t["r"])
    return tags[:8]


def is_anime_show(
    *,
    genres: list[str],
    origin_country: list[str] | None = None,
    keywords: list[str] | None = None,
    original_language: str = "",
) -> bool:
    genres_l = {g.lower() for g in genres}
    if "anime" in genres_l:
        return True
    origin = origin_country or []
    keyed = " ".join(keywords or []).lower()
    if "anime" in keyed:
        return True
    animated = "animation" in genres_l
    jp = "JP" in origin or (original_language or "").lower() == "ja"
    return animated and jp


# Generic TMDB keywords that add little taste signal.
KEYWORD_SKIP = {
    "based on novel or book",
    "based on comic",
    "based on manga",
    "based on anime",
    "based on video game",
    "anime",
    "animation",
    "tv series",
    "television",
    "drama",
    "comedy",
    "action",
    "adventure",
    "fantasy",
    "science fiction",
    "sci-fi",
    "mystery",
    "thriller",
    "horror",
    "romance",
    "family",
    "kids",
    "adult animation",
}


def keyword_tags(keywords: list[str] | None) -> list[dict]:
    tags: list[dict] = []
    seen: set[str] = set()
    for raw in keywords or []:
        name = (raw or "").strip()
        if not name:
            continue
        key = name.lower()
        if key in KEYWORD_SKIP or key in seen:
            continue
        if len(name) > 40:
            continue
        seen.add(key)
        # Distinctive keywords beat generic genre glue in theme scoring.
        tags.append({"n": name.title() if name.islower() else name, "r": 78})
        if len(tags) >= 10:
            break
    return tags


def pack_tv_item(
    *,
    tv_id: int,
    title: str,
    synopsis: str,
    genres: list[str],
    image: str,
    banner: str,
    score: float,
    popularity: float,
    year: int,
    episodes: int,
    network: str,
    status: str,
    related: list[dict],
    anime: bool = False,
    origin_country: list[str] | None = None,
    original_language: str = "",
    keywords: list[str] | None = None,
) -> dict:
    genres_n = normalize_genres(genres)
    if anime and "Anime" not in genres_n:
        genres_n = ["Anime"] + genres_n
    tags = super_tags(title, synopsis, genres_n)
    # Prefer distinctive keywords; keep super-tags first.
    have = {t["n"].lower() for t in tags}
    for kt in keyword_tags(keywords):
        if kt["n"].lower() in have:
            continue
        tags.append(kt)
        have.add(kt["n"].lower())
    tags = tags[:12]
    studios = [network] if network else []
    packed = {
        "id": int(tv_id),
        "kind": "tv",
        "anime": bool(anime),
        "title": title,
        "title_romaji": "",
        "title_native": "",
        "image": image or "",
        "banner": banner or "",
        "synopsis": clean_text(synopsis)[:600],
        "genres": genres_n,
        "tags": tags,
        "score": int(round(score)) if score else 0,
        "popularity": int(round(popularity)) if popularity else 0,
        "favourites": 0,
        "format": "TV",
        "status": status or "",
        "episodes": int(episodes or 0),
        "year": int(year or 0),
        "season": "",
        "studios": studios,
        "related": related[:12],
    }
    if network:
        packed["network"] = network
    if origin_country:
        packed["origin"] = list(origin_country)[:4]
    if original_language:
        packed["lang"] = original_language
    return packed


# --- TMDB path -----------------------------------------------------------------


def tmdb_get(path: str, api_key: str, params: dict | None = None) -> dict:
    # v4 read tokens are JWTs; v3 keys are short hex strings.
    headers = {}
    q = dict(params or {})
    if api_key.count(".") >= 2 or api_key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {api_key}"
    else:
        q["api_key"] = api_key
    url = f"{TMDB}{path}?{urllib.parse.urlencode(q)}" if q else f"{TMDB}{path}"
    return http_json(url, headers=headers)  # type: ignore[return-value]


def tmdb_collect_ids(api_key: str, max_titles: int) -> list[int]:
    ids: list[int] = []
    seen: set[int] = set()
    pinned: list[int] = []

    def add_id(tid: int, *, pin: bool = False) -> None:
        if not tid or tid in seen:
            return
        seen.add(tid)
        if pin:
            pinned.append(tid)
        else:
            ids.append(tid)

    def add_page(results: list[dict], *, pin: bool = False) -> None:
        for row in results:
            tid = int(row.get("id") or 0)
            if not tid:
                continue
            add_id(tid, pin=pin)

    # 1) Must-include prestige / commonly missed titles.
    for tid in MUST_INCLUDE_IDS:
        add_id(int(tid), pin=True)
    for query in MUST_INCLUDE_QUERIES:
        print(f"TMDB search seed “{query}”…", flush=True)
        data = tmdb_get(
            "/search/tv",
            api_key,
            {"query": query, "language": "en-US", "include_adult": "false"},
        )
        results = data.get("results") or []
        if results:
            add_id(int(results[0]["id"]), pin=True)
        time.sleep(0.2)

    # 2) Currently popular + trending + on the air.
    for page in range(1, 26):
        if len(seen) >= max_titles * 2:
            break
        print(f"TMDB popular page {page}…", flush=True)
        data = tmdb_get("/tv/popular", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.22)

    for page in range(1, 6):
        print(f"TMDB trending week page {page}…", flush=True)
        data = tmdb_get("/trending/tv/week", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.22)

    for page in range(1, 8):
        print(f"TMDB on_the_air page {page}…", flush=True)
        data = tmdb_get("/tv/on_the_air", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.22)

    # 3) All-time / highly voted (keeps finished prestige shows).
    for page in range(1, 16):
        if len(seen) >= max_titles * 2:
            break
        print(f"TMDB top_rated page {page}…", flush=True)
        data = tmdb_get("/tv/top_rated", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.22)

    # Reality / competition often non-English (e.g. Culinary Class Wars).
    open_lang_genres = {10764, 99}  # Reality, Documentary

    for genre_id in TMDB_DISCOVER_GENRES:
        for sort_by in ("popularity.desc", "vote_count.desc"):
            pages = 6 if genre_id in (18, 35, 10764, 80) else 4
            for page in range(1, pages + 1):
                if len(seen) >= max_titles * 2:
                    break
                print(f"TMDB discover genre={genre_id} sort={sort_by} page {page}…", flush=True)
                params = {
                    "page": page,
                    "language": "en-US",
                    "sort_by": sort_by,
                    "with_genres": str(genre_id),
                    "include_null_first_air_dates": "false",
                    "vote_count.gte": "40" if sort_by == "vote_count.desc" else "10",
                }
                if genre_id not in open_lang_genres:
                    params["with_original_language"] = "en"
                data = tmdb_get("/discover/tv", api_key, params)
                add_page(data.get("results") or [])
                time.sleep(0.2)

    # Japanese animation / anime (same collab graph as live-action TV).
    for sort_by in ("popularity.desc", "vote_count.desc", "first_air_date.desc"):
        pages = 20 if sort_by != "first_air_date.desc" else 12
        for page in range(1, pages + 1):
            if len(seen) >= max_titles * 3:
                break
            print(f"TMDB discover anime sort={sort_by} page {page}…", flush=True)
            params = {
                "page": page,
                "language": "en-US",
                "sort_by": sort_by,
                "with_genres": "16",
                "with_original_language": "ja",
                "include_null_first_air_dates": "false",
            }
            if sort_by == "vote_count.desc":
                params["vote_count.gte"] = "25"
            elif sort_by == "popularity.desc":
                params["vote_count.gte"] = "8"
            else:
                params["vote_count.gte"] = "15"
                params["first_air_date.gte"] = "2015-01-01"
            data = tmdb_get("/discover/tv", api_key, params)
            add_page(data.get("results") or [])
            time.sleep(0.2)

    # Pinned titles always kept even if over max.
    room = max(0, max_titles - len(pinned))
    merged = pinned + ids[:room]
    print(f"Collected {len(merged)} ids ({len(pinned)} pinned, pool {len(seen)})", flush=True)
    return merged


def tmdb_pack_show(api_key: str, tv_id: int) -> tuple[dict, dict[str, float]]:
    detail = tmdb_get(
        f"/tv/{tv_id}",
        api_key,
        {
            "language": "en-US",
            "append_to_response": "keywords,recommendations,similar",
        },
    )
    genres = [g.get("name") or "" for g in (detail.get("genres") or [])]
    networks = detail.get("networks") or []
    network = (networks[0].get("name") if networks else "") or ""
    poster = detail.get("poster_path") or ""
    backdrop = detail.get("backdrop_path") or ""
    year = 0
    first = detail.get("first_air_date") or ""
    if len(first) >= 4 and first[:4].isdigit():
        year = int(first[:4])
    vote = float(detail.get("vote_average") or 0) * 10.0  # align to 0–100 like AniList
    pop = float(detail.get("popularity") or 0) * 40.0

    keywords = []
    for row in ((detail.get("keywords") or {}).get("results") or []):
        if row.get("name"):
            keywords.append(row["name"])
    synopsis = detail.get("overview") or ""
    if keywords:
        synopsis = synopsis + "\n" + ", ".join(keywords[:12])

    related: list[dict] = []
    edges: dict[str, float] = {}
    src = f"tv:{tv_id}"

    def consume(block: dict, weight_base: float) -> None:
        for row in (block.get("results") or [])[:15]:
            oid = int(row.get("id") or 0)
            if not oid or oid == tv_id:
                continue
            key = f"tv:{oid}"
            vote_count = float(row.get("vote_count") or 1)
            w = weight_base * (1.0 + min(3.0, vote_count / 400.0))
            edges[key] = edges.get(key, 0.0) + w
            if len(related) < 12:
                related.append({"id": oid, "rel": "RECOMMENDATION"})

    consume(detail.get("recommendations") or {}, 8.0)
    consume(detail.get("similar") or {}, 5.0)

    origin = list(detail.get("origin_country") or [])
    original_language = str(detail.get("original_language") or "")
    anime = is_anime_show(
        genres=genres,
        origin_country=origin,
        keywords=keywords,
        original_language=original_language,
    )
    item = pack_tv_item(
        tv_id=tv_id,
        title=detail.get("name") or detail.get("original_name") or f"TV {tv_id}",
        synopsis=synopsis,
        genres=genres,
        image=f"{TMDB_IMG}/w500{poster}" if poster else "",
        banner=f"{TMDB_IMG}/w780{backdrop}" if backdrop else "",
        score=vote,
        popularity=pop,
        year=year,
        episodes=int(detail.get("number_of_episodes") or 0),
        network=network,
        status=detail.get("status") or "",
        related=related,
        anime=anime,
        origin_country=origin,
        original_language=original_language,
        keywords=keywords,
    )
    return item, edges


def prune_collab_to_catalog(
    items: list[dict],
    collab: dict[str, dict[str, float]],
) -> dict[str, dict[str, float]]:
    """Keep only in-catalog edges and soften noisy anime↔live links."""
    catalog = {f"tv:{it['id']}" for it in items}
    anime_keys = {f"tv:{it['id']}" for it in items if it.get("anime")}
    pruned: dict[str, dict[str, float]] = defaultdict(dict)
    dropped = 0
    cross_softened = 0
    for src, edges in collab.items():
        if src not in catalog:
            continue
        src_anime = src in anime_keys
        for dst, weight in edges.items():
            if dst not in catalog or dst == src:
                dropped += 1
                continue
            w = float(weight)
            dst_anime = dst in anime_keys
            # TMDB often bridges animation↔live-action weakly; keep bridge but quieter.
            if src_anime != dst_anime:
                w *= 0.28
                cross_softened += 1
            if w <= 0.05:
                continue
            pruned[src][dst] = pruned[src].get(dst, 0.0) + w
    # related[] should also stay inside the catalog.
    for item in items:
        key = f"tv:{item['id']}"
        keep = []
        for rel in item.get("related") or []:
            rid = rel.get("id")
            if rid is None:
                continue
            dst = f"tv:{rid}"
            if dst in catalog and dst != key:
                keep.append(rel)
        item["related"] = keep[:12]
    print(
        f"Pruned collab: dropped {dropped} off-catalog edges, "
        f"softened {cross_softened} anime↔live links",
        flush=True,
    )
    return {k: v for k, v in pruned.items() if v}


def sync_tmdb(api_key: str, max_titles: int) -> tuple[list[dict], dict[str, dict[str, float]]]:
    ids = tmdb_collect_ids(api_key, max_titles)
    items: list[dict] = []
    collab: dict[str, dict[str, float]] = defaultdict(dict)
    for i, tv_id in enumerate(ids, start=1):
        print(f"TMDB details {i}/{len(ids)} id={tv_id}…", flush=True)
        try:
            item, edges = tmdb_pack_show(api_key, tv_id)
        except Exception as exc:
            print(f"  skip {tv_id}: {exc}", flush=True)
            time.sleep(0.4)
            continue
        items.append(item)
        src = f"tv:{tv_id}"
        for dst, weight in edges.items():
            collab[src][dst] = collab[src].get(dst, 0.0) + weight
            collab[dst][src] = collab[dst].get(src, 0.0) + weight * 0.65
        time.sleep(0.22)
    items.sort(key=lambda row: (-row["popularity"], -row["score"], row["title"]))
    return items, prune_collab_to_catalog(items, collab)


# --- TVMaze fallback -----------------------------------------------------------


def sync_tvmaze(max_titles: int) -> tuple[list[dict], dict[str, dict[str, float]]]:
    items: list[dict] = []
    seen: set[int] = set()
    page = 0
    while len(items) < max_titles and page < 12:
        print(f"TVMaze shows page {page}…", flush=True)
        try:
            rows = http_json(f"{TVMAZE}/shows?page={page}")
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                break
            raise
        if not isinstance(rows, list) or not rows:
            break
        for row in rows:
            if len(items) >= max_titles:
                break
            if not isinstance(row, dict):
                continue
            lang = (row.get("language") or "").lower()
            if lang not in ("english", "japanese"):
                continue
            if (row.get("type") or "") not in ("Scripted", "Animation"):
                continue
            genres = list(row.get("genres") or [])
            anime = "Anime" in genres or (
                (row.get("type") or "") == "Animation" and lang == "japanese"
            )
            tid = int(row.get("id") or 0)
            if not tid or tid in seen:
                continue
            # Prefer TMDB external id when TVMaze exposes it.
            externals = row.get("externals") or {}
            tmdb_id = externals.get("themoviedb") or externals.get("tmdb")
            use_id = int(tmdb_id) if tmdb_id else tid
            if use_id in seen:
                continue
            seen.add(use_id)
            seen.add(tid)
            image = ((row.get("image") or {}).get("original") or (row.get("image") or {}).get("medium") or "")
            network = ((row.get("network") or {}).get("name") if row.get("network") else "") or (
                (row.get("webChannel") or {}).get("name") if row.get("webChannel") else ""
            ) or ""
            year = 0
            premiered = row.get("premiered") or ""
            if len(premiered) >= 4 and premiered[:4].isdigit():
                year = int(premiered[:4])
            rating = float(((row.get("rating") or {}).get("average")) or 0) * 10.0
            weight = float(row.get("weight") or 0)
            items.append(
                pack_tv_item(
                    tv_id=use_id,
                    title=row.get("name") or f"TV {use_id}",
                    synopsis=row.get("summary") or "",
                    genres=genres,
                    image=image,
                    banner=image,
                    score=rating,
                    popularity=weight * 80.0,
                    year=year,
                    episodes=0,
                    network=network,
                    status=row.get("status") or "",
                    related=[],
                    anime=anime,
                    original_language="ja" if lang == "japanese" else "en",
                )
            )
        page += 1
        time.sleep(0.35)

    # Soft collab from shared network + genres inside the packed set.
    collab: dict[str, dict[str, float]] = defaultdict(dict)
    by_network: dict[str, list[dict]] = defaultdict(list)
    for item in items:
        net = (item.get("network") or (item.get("studios") or [""])[0] or "").strip()
        if net:
            by_network[net].append(item)
    for net, group in by_network.items():
        if len(group) < 2:
            continue
        for i, a in enumerate(group):
            ga = set(a.get("genres") or [])
            for b in group[i + 1 : i + 12]:
                gb = set(b.get("genres") or [])
                overlap = len(ga & gb)
                if overlap <= 0 and net not in ("Netflix", "Amazon", "Hulu"):
                    # Same niche network still counts lightly.
                    w = 2.0
                else:
                    w = 2.0 + overlap * 2.5
                ka, kb = f"tv:{a['id']}", f"tv:{b['id']}"
                collab[ka][kb] = collab[ka].get(kb, 0.0) + w
                collab[kb][ka] = collab[kb].get(ka, 0.0) + w * 0.65
                if len(a["related"]) < 12:
                    a["related"].append({"id": b["id"], "rel": "RECOMMENDATION"})
                if len(b["related"]) < 12:
                    b["related"].append({"id": a["id"], "rel": "RECOMMENDATION"})

    items.sort(key=lambda row: (-row["popularity"], -row["score"], row["title"]))
    return items, {k: v for k, v in collab.items() if v}


def compact_collab(
    collab: dict[str, dict[str, float]],
    per_src: int = 36,
) -> dict[str, dict[str, float]]:
    out: dict[str, dict[str, float]] = {}
    for src, edges in collab.items():
        ranked = sorted(edges.items(), key=lambda kv: -kv[1])[:per_src]
        if ranked:
            out[src] = {dst: round(w, 2) for dst, w in ranked}
    return out


def write_js(path: Path, global_name: str, payload: dict) -> None:
    path.write_text(
        f"window.{global_name} = {json.dumps(payload, separators=(',', ':'))};\n",
        encoding="utf-8",
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync unified TV+anime catalog for Whisper Taste.")
    parser.add_argument("--max", type=int, default=1400, help="Max titles to keep.")
    parser.add_argument("--out", type=Path, default=ROOT / "media_tv.json")
    parser.add_argument("--out-js", type=Path, default=ROOT / "media.js")
    parser.add_argument("--out-json", type=Path, default=ROOT / "media.json")
    parser.add_argument("--out-collab", type=Path, default=ROOT / "media_collab.js")
    parser.add_argument(
        "--source",
        choices=["auto", "tmdb", "tvmaze"],
        default="auto",
        help="Catalog source (auto uses TMDB when TMDB_API_KEY is set).",
    )
    args = parser.parse_args()

    api_key = (os.environ.get("TMDB_API_KEY") or "").strip()
    if not api_key:
        key_file = ROOT / "tmdb_api_key.txt"
        if key_file.exists():
            api_key = key_file.read_text(encoding="utf-8").strip().splitlines()[0].strip()
    source = args.source
    if source == "auto":
        source = "tmdb" if api_key else "tvmaze"

    if source == "tmdb":
        if not api_key:
            raise SystemExit("TMDB_API_KEY is required for --source tmdb")
        print("Source: TMDB (live-action + anime)", flush=True)
        items, collab = sync_tmdb(api_key, max(50, args.max))
        source_label = "TMDB"
    else:
        print("Source: TVMaze (set TMDB_API_KEY for TMDB instead)", flush=True)
        items, collab = sync_tvmaze(max(50, args.max))
        source_label = "TVMaze"

    compact = compact_collab(collab)
    synced = datetime.now().isoformat(timespec="seconds")
    anime_n = sum(1 for it in items if it.get("anime"))
    payload = {
        "source": source_label,
        "kind": "tv",
        "kinds": ["tv"],
        "count": len(items),
        "anime": anime_n,
        "synced": synced,
        "items": items,
        "edges": compact,
        "pairs": sum(len(v) for v in compact.values()),
    }
    args.out.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")

    site = {
        "source": source_label,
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
            "source": f"{source_label} recommendations",
            "synced": synced,
            "pairs": payload["pairs"],
            "edges": compact,
        },
    )
    print(
        f"Wrote {len(items)} shows ({anime_n} anime) -> {args.out_js.name}; "
        f"{payload['pairs']} collab pairs",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
