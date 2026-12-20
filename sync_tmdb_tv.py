#!/usr/bin/env python3
"""Pull a unified TV/anime/movie catalog + collab edges for Whisper Taste.

One TMDB graph (live-action TV + anime + movies). Prefers TMDB when
TMDB_API_KEY is set; otherwise falls back to TVMaze (no key, TV only).

  set TMDB_API_KEY=...
  python sync_tmdb_tv.py
  python sync_tmdb_tv.py --max 2000 --max-movies 1000

Writes:
  media_tv.json          — intermediate items + edges
  media.js / media.json  — site catalog (kind=tv|movie, anime flag)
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

TMDB_MOVIE_DISCOVER_GENRES = [
    28,  # Action
    12,  # Adventure
    16,  # Animation
    35,  # Comedy
    80,  # Crime
    99,  # Documentary
    18,  # Drama
    14,  # Fantasy
    27,  # Horror
    9648,  # Mystery
    10749,  # Romance
    878,  # Science Fiction
    53,  # Thriller
    10752,  # War
]

MUST_INCLUDE_MOVIE_IDS = [
    27205,  # Inception
    157336,  # Interstellar
    496243,  # Parasite
    550,  # Fight Club
    13,  # Forrest Gump
    680,  # Pulp Fiction
    278,  # The Shawshank Redemption
    238,  # The Godfather
    603,  # The Matrix
    78,  # Blade Runner
    335984,  # Blade Runner 2049
    329865,  # Arrival
    264660,  # Ex Machina
    152601,  # Her
    77,  # Memento
    807,  # Se7en
    745,  # The Sixth Sense
    274,  # A Clockwork Orange
    694,  # The Shining
    348,  # Alien
    679,  # Aliens
    62,  # 2001: A Space Odyssey
    419430,  # Get Out
    493922,  # Hereditary
    530385,  # Midsommar
    244786,  # Whiplash
    120467,  # The Grand Budapest Hotel
    76341,  # Mad Max: Fury Road
    245891,  # John Wick
    438631,  # Dune
    693134,  # Dune: Part Two
    872585,  # Oppenheimer
    475557,  # Joker
    414906,  # The Batman
    155,  # The Dark Knight
    120,  # The Lord of the Rings: The Fellowship of the Ring
    129,  # Spirited Away
    128,  # Princess Mononoke
    4935,  # Howl's Moving Castle
    8392,  # My Neighbor Totoro
    372058,  # Your Name.
    378064,  # A Silent Voice
    10681,  # WALL·E
    14160,  # Up
    150540,  # Inside Out
    354912,  # Coco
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
    # Conspiracy / cult / power-doc cluster (The Family and neighbors).
    91505,  # The Family (2019 Netflix)
    87571,  # The Cult of The Family
    77601,  # Wild Wild Country
    202880,  # Keep Sweet: Pray and Obey
    68901,  # Leah Remini: Scientology and the Aftermath
    26101,  # The Keepers
    119761,  # Q: Into the Storm
    230043,  # How to Become a Cult Leader
    220229,  # Waco: American Apocalypse
    236406,  # Escaping Twin Flames
    233811,  # Desperately Seeking Soulmate: Escaping Twin Flames Universe
    49920,  # The Vow
    111647,  # Seduced: Inside the NXIVM Cult
    131295,  # LuLaRich
    113678,  # Heaven's Gate: The Cult of Cults
    83737,  # Jonestown: Terror in the Jungle
    226751,  # Shiny Happy People
    208720,  # Sins of Our Mother
    253384,  # Dancing for the Devil: The 7M TikTok Cult
    79775,  # Cults and Extreme Belief
    316898,  # Trust Me: The False Prophet
    103506,  # Jeffrey Epstein: Filthy Rich
    98762,  # Who Killed Malcolm X?
    73581,  # Wormwood
    23747,  # Conspiracy Theory with Jesse Ventura
    86259,  # Hellier
    101359,  # The Secret of Skinwalker Ranch
    79649,  # Project Blue Book
    32608,  # Ancient Aliens
    105177,  # Unsolved Mysteries (2020)
    64464,  # 11.22.63
    # Overgeared (2026) + related VRMMO / progression / crafting cluster.
    324502,  # Overgeared
    205050,  # Shangri-La Frontier
    60846,  # Log Horizon
    127532,  # Solo Leveling
    45782,  # Sword Art Online
    96402,  # BOFURI: I Don't Want to Get Hurt, so I'll Max Out My ...
    83095,  # The Rising of the Shield Hero
    82684,  # That Time I Got Reincarnated as a Slime
    62745,  # Is It Wrong to Try to Pick Up Girls in a Dungeon?
    64196,  # Overlord
    119495,  # The Eminence in Shadow
    65942,  # Re:ZERO -Starting Life in Another World-
    60808,  # No Game No Life
    65369,  # Grimgar of Fantasy and Ash
    93256,  # Cautious Hero: The Hero Is Overpowered but Overly Cau...
    65844,  # KONOSUBA - God's blessing on this wonderful world!
    123525,  # The Faraway Paladin
    99618,  # So I'm a Spider, So What?
    86034,  # Arifureta: From Commonplace to World's Strongest
    197848,  # The Unwanted Undead Adventurer
    82591,  # Goblin Slayer
    207784,  # Delicious in Dungeon
    313346,  # The Laid-Off Cheat-Granting Mage Enjoys a Second Leas...
    333800,  # .hack SIGN
    43167,  # Accel World
    94649,  # Infinite Dendrogram
    45125,  # Btooom!
    60654,  # Magi
    200750,  # The Legendary Hero Is Dead!
    91768,  # Ascendance of a Bookworm
    86031,  # Dr. STONE
    209867,  # Frieren: Beyond Journey's End
    88803,  # Vinland Saga
    46298,  # Hunter x Hunter
    31911,  # Fullmetal Alchemist: Brotherhood
    46260,  # Naruto
    30984,  # Bleach
    37854,  # One Piece
    65930,  # My Hero Academia
    95479,  # JUJUTSU KAISEN
    85937,  # Demon Slayer: Kimetsu no Yaiba
    1429,  # Attack on Titan
    114410,  # Chainsaw Man
    207468,  # Kaiju No. 8
    204832,  # MASHLE: MAGIC AND MUSCLES
    73223,  # Black Clover
    46261,  # Fairy Tail
    220542,  # The Apothecary Diaries
    72517,  # Classroom of the Elite
    94664,  # Mushoku Tensei: Jobless Reincarnation
    258580,  # The Most Notorious 'Talker' Runs the World's Greatest...
    293489,  # The Ogre's Bride
    296437,  # The Frontier Lord Begins with Zero Subjects
    97421,  # Dirty Pair Flash
    62913,  # 3x3 Eyes
    298994,  # The Villager of Level 999
    46390,  # Ghost Sweeper Mikami
    229609,  # My Daughter Left the Nest and Returned an S-Rank Adve...
    214310,  # The Weakest Tamer Began a Journey to Pick Up Trash
    61445,  # Rage of Bahamut
    15130,  # Monster Rancher
    37264,  # Birdy the Mighty: Decode
    26318,  # Slayers
    27647,  # Read or Die the TV
    92592,  # BNA
    31700,  # Jyu-Oh-Sei
    71360,  # Yu-Gi-Oh! VRAINS
    37858,  # Fate/stay night
    20695,  # Yu-Gi-Oh! 5D's
    35508,  # Reign: The Conqueror
    130996,  # The Tatami Time Machine Blues
    37392,  # Arcadia of My Youth: Endless Orbit SSX
    154524,  # Urusei Yatsura
    303460,  # The Strongest Job Is Apparently Not a Hero or a Sage,...
    42676,  # s-CRY-ed
    36089,  # The Legend of the Legendary Heroes
    62430,  # The Heroic Legend of Arslan
    288589,  # Easygoing Territory Defense by the Optimistic Lord
    249882,  # ZENSHU
    42501,  # Bodacious Space Pirates
    43231,  # Kinnikuman
    12971,  # Dragon Ball Z
    45854,  # Yu-Gi-Oh! Zexal
    138190,  # The Orbital Children
    209604,  # Tearmoon Empire
    210181,  # Synduality Noir
    60842,  # Mekakucity Actors
    31679,  # Last Exile
    80020,  # Super Dragon Ball Heroes
    232926,  # 7th Time Loop: The Villainess Enjoys a Carefree Life ...
    1041,  # Noir
    27660,  # Legend of the Galactic Heroes
    8880,  # Space Cobra
    249964,  # I May Be a Guild Receptionist, but I'll Solo Any Boss...
    48623,  # Hakkenden: Eight Dogs of the East
    222625,  # Atelier Ryza: Ever Darkness & the Secret Hideout the ...
    258055,  # Once Upon a Witch's Death
    138441,  # Ya Boy Kongming!
    248947,  # FAIRY TAIL 100 YEARS QUEST
    35753,  # The Familiar of Zero
    220779,  # The Great Cleric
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
    # Conspiracy / cult docs — distinctive queries (avoid generic “The Family”).
    "Wild Wild Country",
    "Keep Sweet: Pray and Obey",
    "Leah Remini: Scientology and the Aftermath",
    "The Keepers",
    "Q: Into the Storm",
    "How to Become a Cult Leader",
    "Waco: American Apocalypse",
    "Escaping Twin Flames",
    "The Vow",
    "Seduced: Inside the NXIVM Cult",
    "LuLaRich",
    "Heaven's Gate: The Cult of Cults",
    "Jonestown: Terror in the Jungle",
    "Shiny Happy People",
    "Sins of Our Mother",
    "Dancing for the Devil: The 7M TikTok Cult",
    "Cults and Extreme Belief",
    "Trust Me: The False Prophet",
    "Jeffrey Epstein: Filthy Rich",
    "Who Killed Malcolm X?",
    "Wormwood",
    "Conspiracy Theory with Jesse Ventura",
    "Hellier",
    "The Secret of Skinwalker Ranch",
    "Project Blue Book",
    "Unsolved Mysteries",
    "11.22.63",
    "The Cult of The Family",
    "Overgeared",
    "Shangri-La Frontier",
    "Log Horizon",
    "BOFURI",
    "The Laid-Off Cheat-Granting Mage Enjoys a Second Lease on Life",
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

# Compact tone labels used by Taste scoring (must stay in sync with taste.js VIBE_NAMES).
VIBE_NAMES = (
    "Dark",
    "Psychological",
    "Sports",
    "SliceOfLife",
    "BattleShonen",
    "Isekai",
    "Romance",
    "ComedyForward",
    "MysteryThriller",
    "PrestigeCrime",
    "Wholesome",
    "Gore",
    "SlowBurn",
    "SupernaturalHorror",
)

VIBE_OPPOSE = {
    "Dark": {"Wholesome", "ComedyForward", "SliceOfLife"},
    "Wholesome": {"Dark", "Gore", "SupernaturalHorror", "Psychological"},
    "ComedyForward": {"Dark", "Gore", "PrestigeCrime"},
    "SliceOfLife": {"Dark", "Gore", "BattleShonen"},
    "Gore": {"Wholesome", "SliceOfLife", "ComedyForward"},
    "Sports": {"Isekai", "SupernaturalHorror"},
    "Isekai": {"Sports", "PrestigeCrime"},
    "BattleShonen": {"SliceOfLife", "PrestigeCrime"},
    "PrestigeCrime": {"BattleShonen", "Isekai", "ComedyForward"},
    "SupernaturalHorror": {"Wholesome", "Sports", "ComedyForward"},
}

# (name, rank, haystack regex, keyword needles)
VIBE_RULES: list[tuple[str, int, re.Pattern[str], tuple[str, ...]]] = [
    (
        "Dark",
        94,
        re.compile(
            r"\b(dystopia|orphanage|betrayal|revenge|tragedy|grim|bleak|cruel|"
            r"child abuse|massacre|despair|nihilis|hopeless)\b",
            re.I,
        ),
        ("dystopia", "revenge", "tragedy", "betrayal", "orphanage", "child abuse"),
    ),
    (
        "Psychological",
        93,
        re.compile(
            r"\b(psychological|mind games|serial killer|manipulat|gaslight|"
            r"unreliable narrator|identity crisis|paranoia)\b",
            re.I,
        ),
        ("psychological", "serial killer", "psychology", "mind games"),
    ),
    (
        "Sports",
        95,
        re.compile(
            r"\b(soccer|football|basketball|volleyball|baseball|tennis|sports?|"
            r"tournament|athlete|boxing|swimming)\b",
            re.I,
        ),
        ("sports", "soccer", "football (soccer)", "basketball", "volleyball", "tournament"),
    ),
    (
        "SliceOfLife",
        92,
        re.compile(
            r"\b(slice of life|everyday life|school life|coming of age|"
            r"quiet life|daily life)\b",
            re.I,
        ),
        ("slice of life", "school life", "coming of age", "iyashikei"),
    ),
    (
        "BattleShonen",
        91,
        re.compile(
            r"\b(shonen|shounen|nen\b|devil fruit|hashira|cursed energy|"
            r"pirate|ninja|soul reaper|tournament arc|power.?up)\b",
            re.I,
        ),
        ("shonen", "shounen", "battle", "fighting"),
    ),
    (
        "Isekai",
        94,
        re.compile(
            r"\b(isekai|another world|transmigrat|reincarnat|trapped in|"
            r"summoned to|other world|parallel world)\b",
            re.I,
        ),
        ("isekai", "reincarnation", "parallel world", "another world"),
    ),
    (
        "Romance",
        90,
        re.compile(
            r"\b(romance|love triangle|falling in love|dating|romantic couple)\b",
            re.I,
        ),
        ("romance", "love triangle", "dating"),
    ),
    (
        "ComedyForward",
        90,
        re.compile(
            r"\b(?<!dark\s)(comedy|parody|satire|slapstick|hilarious|sitcom)\b",
            re.I,
        ),
        ("parody", "satire", "sitcom", "slapstick"),
    ),
    (
        "MysteryThriller",
        92,
        re.compile(
            r"\b(mystery|thriller|whodunit|detective|investigation|conspiracy|"
            r"cold case)\b",
            re.I,
        ),
        ("mystery", "thriller", "detective", "investigation", "conspiracy"),
    ),
    (
        "PrestigeCrime",
        93,
        re.compile(
            r"\b(cartel|drug empire|mob|mafia|heist|crime family|organized crime|"
            r"criminal underworld)\b",
            re.I,
        ),
        ("drug dealer", "mafia", "cartel", "heist", "organized crime", "crime"),
    ),
    (
        "Wholesome",
        91,
        re.compile(
            r"\b(wholesome|heartwarming|found family|feel.?good|healing|"
            r"comforting|iyashikei)\b",
            re.I,
        ),
        ("found family", "heartwarming", "healing", "iyashikei", "wholesome"),
    ),
    (
        "Gore",
        92,
        re.compile(r"\b(gore|gory|body horror|graphic violence|bloodbath|visceral)\b", re.I),
        ("gore", "body horror"),
    ),
    (
        "SlowBurn",
        88,
        re.compile(
            r"\b(slow burn|deliberate pace|character study|atmospheric|"
            r"meditat|slow.?paced)\b",
            re.I,
        ),
        ("slow burn", "character study"),
    ),
    (
        "SupernaturalHorror",
        93,
        re.compile(
            r"\b(horror|haunted house|exorcism|possession|ghost story|"
            r"body horror|cosmic horror)\b",
            re.I,
        ),
        ("horror", "haunted", "exorcism", "possession", "body horror"),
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
    "romance",
    "family",
    "kids",
    "adult animation",
    "shounen",
    "seinen",
    "shoujo",
}

# High-signal taste keywords — keep first and rank hotter than plot nouns.
KEYWORD_THEME_RANK = {
    "psychological": 96,
    "psychological thriller": 96,
    "psychological horror": 96,
    "thriller": 95,
    "suspense": 94,
    "horror": 95,
    "body horror": 95,
    "cosmic horror": 94,
    "supernatural horror": 94,
    "mystery": 90,
    "whodunit": 91,
    "serial killer": 94,
    "crime": 88,
    "noir": 90,
    "dystopia": 92,
    "post-apocalyptic": 91,
    "survival": 90,
    "revenge": 89,
    "tragedy": 88,
    "dark fantasy": 91,
    "angst": 87,
    "mind games": 93,
    "gaslighting": 92,
    "paranoia": 91,
    "coming of age": 84,
    "found family": 86,
    "slow burn": 88,
    "time travel": 87,
    "isekai": 93,
    "sports": 94,
    "school life": 82,
    "slice of life": 86,
    "romance": 85,
    "political": 86,
    "war": 88,
    "espionage": 89,
    "heist": 88,
    "occult": 90,
    "demon": 86,
    "vampire": 87,
    "zombie": 86,
    "ghost": 85,
    "murder": 88,
    "kidnapping": 87,
    "conspiracy": 89,
}

# Promote strong keywords into visible genres for filtering / display.
KEYWORD_TO_GENRE = {
    "thriller": "Thriller",
    "psychological thriller": "Thriller",
    "suspense": "Thriller",
    "horror": "Horror",
    "body horror": "Horror",
    "cosmic horror": "Horror",
    "supernatural horror": "Horror",
    "psychological horror": "Horror",
    "psychological": "Psychological",
    "mystery": "Mystery",
    "whodunit": "Mystery",
    "crime": "Crime",
    "noir": "Crime",
    "romance": "Romance",
    "war": "War",
    "sports": "Sports",
}


def keyword_display_name(raw: str) -> str:
    name = (raw or "").strip()
    if not name:
        return ""
    if name.islower() or name.isupper():
        return name.title()
    return name


def keyword_tags(keywords: list[str] | None) -> list[dict]:
    """Prefer thematic keywords (thriller/psych/horror) over plot nouns."""
    theme: list[dict] = []
    plot: list[dict] = []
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
        display = keyword_display_name(name)
        if key in KEYWORD_THEME_RANK:
            theme.append({"n": display, "r": KEYWORD_THEME_RANK[key]})
        else:
            plot.append({"n": display, "r": 72})
    theme.sort(key=lambda t: -t["r"])
    # Theme keywords first, then a few plot nouns for flavor.
    out = theme[:10] + plot[:4]
    return out[:12]


def genres_from_keywords(genres: list[str], keywords: list[str] | None) -> list[str]:
    """Lift thriller/horror/psych keywords into the genre list."""
    out = list(genres)
    have = {g.lower() for g in out}
    for raw in keywords or []:
        mapped = KEYWORD_TO_GENRE.get((raw or "").strip().lower())
        if not mapped:
            continue
        if mapped.lower() in have:
            continue
        out.append(mapped)
        have.add(mapped.lower())
    return out


def vibe_tags(
    title: str,
    synopsis: str,
    genres: list[str],
    keywords: list[str] | None = None,
) -> list[dict]:
    """Map title/synopsis/keywords into a compact shared tone space."""
    kw = [str(k).lower() for k in (keywords or []) if k]
    # Keywords are often appended after a newline in stored synopsis.
    hay = f"{title}\n{synopsis}\n{' '.join(genres)}\n{' '.join(kw)}"
    genres_l = {g.lower() for g in genres}
    out: list[dict] = []
    seen: set[str] = set()

    def add(name: str, rank: int) -> None:
        if name in seen:
            return
        seen.add(name)
        out.append({"n": name, "r": rank})

    hay_l = hay.lower()
    for name, rank, pattern, needles in VIBE_RULES:
        hit = bool(pattern.search(hay))
        if not hit:
            for needle in needles:
                if needle in kw:
                    hit = True
                    break
                # Whole-word / phrase match only (avoid bromance→romance).
                if re.search(rf"(?<![a-z0-9]){re.escape(needle)}(?![a-z0-9])", hay_l):
                    hit = True
                    break
        if hit:
            add(name, rank)

    # Genre / medium helpers when regex is quiet.
    if "Horror" in genres and "SupernaturalHorror" not in seen:
        add("SupernaturalHorror", 86)
    if "Romance" in genres and "Romance" not in seen:
        add("Romance", 84)
    if (
        "Comedy" in genres
        and "ComedyForward" not in seen
        and "Dark" not in seen
        and "PrestigeCrime" not in seen
        and "Psychological" not in seen
    ):
        add("ComedyForward", 82)
    if "Crime" in genres and ("Mystery" in genres or "Drama" in genres):
        if "PrestigeCrime" not in seen and "MysteryThriller" not in seen:
            add("PrestigeCrime", 84)
    if "Anime" in genres_l or "animation" in genres_l:
        if re.search(r"\b(soccer|football|volleyball|basketball|sports?)\b", hay, re.I):
            add("Sports", 95)

    # Dark / dystopian titles are not SliceOfLife or Wholesome.
    if "Dark" in seen:
        out = [t for t in out if t["n"] not in ("SliceOfLife", "Wholesome")]
        seen = {t["n"] for t in out}
    if "Gore" in seen and "Wholesome" in seen:
        out = [t for t in out if t["n"] != "Wholesome"]

    out.sort(key=lambda t: -t["r"])
    return out[:8]


def item_vibe_set(item: dict) -> set[str]:
    vibes = item.get("vibes")
    if isinstance(vibes, list) and vibes:
        return {str(v) for v in vibes if v}
    names = set(VIBE_NAMES)
    out: set[str] = set()
    for tag in item.get("tags") or []:
        name = tag.get("n") if isinstance(tag, dict) else None
        if name in names:
            out.add(str(name))
    return out


def vibe_edge_multiplier(src_vibes: set[str], dst_vibes: set[str]) -> float:
    """Downweight TMDB neighbors that clash on tone."""
    if not src_vibes or not dst_vibes:
        return 1.0
    shared = src_vibes & dst_vibes
    if shared:
        return 1.0
    opposed = False
    for v in src_vibes:
        opp = VIBE_OPPOSE.get(v) or set()
        if dst_vibes & opp:
            opposed = True
            break
    if opposed:
        return 0.12
    # Both have vibes but no overlap — weak co-watch glue.
    return 0.38


def pick_content_rating(content_ratings: dict | None) -> str:
    """Prefer US TV rating, else first available."""
    results = (content_ratings or {}).get("results") or []
    if not results:
        return ""
    by_country = {str(r.get("iso_3166_1") or "").upper(): r for r in results}
    for code in ("US", "GB", "CA", "AU", "JP"):
        row = by_country.get(code)
        if row and row.get("rating"):
            return str(row["rating"]).strip()
    for row in results:
        if row.get("rating"):
            return str(row["rating"]).strip()
    return ""


def compact_credits(detail: dict) -> tuple[list[str], list[str]]:
    """Return (creators, cast) name lists."""
    creators: list[str] = []
    seen_c: set[str] = set()
    for row in detail.get("created_by") or []:
        name = (row.get("name") or "").strip()
        if name and name.lower() not in seen_c:
            seen_c.add(name.lower())
            creators.append(name)
        if len(creators) >= 6:
            break

    agg = detail.get("aggregate_credits") or {}

    def job_blob(row: dict) -> str:
        parts: list[str] = []
        raw_jobs = row.get("jobs")
        if isinstance(raw_jobs, list):
            for job in raw_jobs:
                if isinstance(job, dict):
                    parts.append(str(job.get("job") or job.get("name") or ""))
                elif job:
                    parts.append(str(job))
        elif raw_jobs:
            parts.append(str(raw_jobs))
        if row.get("job"):
            parts.append(str(row.get("job")))
        return " ".join(parts).lower()

    # Creator / showrunner style jobs from crew.
    for row in (agg.get("crew") or [])[:80]:
        jobs_l = job_blob(row if isinstance(row, dict) else {})
        if not any(
            k in jobs_l
            for k in ("creator", "showrunner", "executive producer", "director", "writer")
        ):
            continue
        name = (row.get("name") or "").strip()
        if name and name.lower() not in seen_c:
            seen_c.add(name.lower())
            creators.append(name)
        if len(creators) >= 8:
            break

    cast: list[str] = []
    seen_a: set[str] = set()
    cast_rows = list(agg.get("cast") or [])
    cast_rows.sort(key=lambda r: (int(r.get("order") or 999), -float(r.get("popularity") or 0)))
    for row in cast_rows[:12]:
        name = (row.get("name") or "").strip()
        if name and name.lower() not in seen_a:
            seen_a.add(name.lower())
            cast.append(name)
        if len(cast) >= 8:
            break
    return creators[:8], cast[:8]


def compact_reviews(reviews: dict | None) -> tuple[int, float]:
    """Return (review_count, avg_author_rating_0_100)."""
    block = reviews or {}
    total = int(block.get("total_results") or len(block.get("results") or []) or 0)
    ratings: list[float] = []
    for row in block.get("results") or []:
        details = row.get("author_details") or {}
        raw = details.get("rating")
        if raw is None:
            continue
        try:
            val = float(raw)
        except (TypeError, ValueError):
            continue
        # TMDB review ratings are typically 0–10.
        if val <= 10:
            val *= 10.0
        ratings.append(val)
    avg = sum(ratings) / len(ratings) if ratings else 0.0
    return total, round(avg, 1)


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
    show_type: str = "",
    companies: list[str] | None = None,
    content_rating: str = "",
    creators: list[str] | None = None,
    cast: list[str] | None = None,
    vote_count: int = 0,
    first_air: str = "",
    last_air: str = "",
    review_count: int = 0,
    review_score: float = 0.0,
    seasons: int = 0,
    kind: str = "tv",
    runtime: int = 0,
) -> dict:
    genres_n = normalize_genres(genres)
    genres_n = genres_from_keywords(genres_n, keywords)
    if anime and "Anime" not in genres_n:
        genres_n = ["Anime"] + genres_n
    vibes = vibe_tags(title, synopsis, genres_n, keywords)
    # Theme keywords carry the taste signal — keep them ahead of plot nouns.
    theme_kw = keyword_tags(keywords)
    tags = list(vibes)
    have = {t["n"].lower() for t in tags}
    for kt in theme_kw:
        key = kt["n"].lower()
        if key in have:
            # Upgrade rank if keyword is stronger than an existing vibe/super tag.
            for i, existing in enumerate(tags):
                if existing["n"].lower() == key and kt["r"] > existing.get("r", 0):
                    tags[i] = {"n": existing["n"], "r": kt["r"]}
            continue
        tags.append(kt)
        have.add(key)
    for st in super_tags(title, synopsis, genres_n):
        if st["n"].lower() in have:
            continue
        tags.append(st)
        have.add(st["n"].lower())
    tags.sort(key=lambda t: -t.get("r", 0))
    tags = tags[:16]
    company_list = [c for c in (companies or []) if c][:6]
    studios = company_list[:] if company_list else ([network] if network else [])
    last_year = 0
    if len(last_air or "") >= 4 and last_air[:4].isdigit():
        last_year = int(last_air[:4])
    packed = {
        "id": int(tv_id),
        "kind": kind or "tv",
        "anime": bool(anime),
        "title": title,
        "title_romaji": "",
        "title_native": "",
        "image": image or "",
        "banner": banner or "",
        "synopsis": clean_text(synopsis)[:600],
        "genres": genres_n,
        "vibes": [t["n"] for t in vibes],
        "tags": tags,
        "score": int(round(score)) if score else 0,
        "popularity": int(round(popularity)) if popularity else 0,
        "vote_count": int(vote_count or 0),
        "favourites": 0,
        "format": "MOVIE" if (kind or "tv") == "movie" else "TV",
        "type": (show_type or "").strip(),
        "status": status or "",
        "episodes": int(episodes or 0),
        "seasons": int(seasons or 0),
        "year": int(year or 0),
        "last_year": int(last_year or 0),
        "first_air": first_air or "",
        "last_air": last_air or "",
        "season": "",
        "studios": studios,
        "companies": company_list,
        "related": related[:12],
    }
    if network:
        packed["network"] = network
    if origin_country:
        packed["origin"] = list(origin_country)[:4]
    if original_language:
        packed["lang"] = original_language
    if content_rating:
        packed["rating"] = content_rating
    if creators:
        packed["creators"] = list(creators)[:8]
    if cast:
        packed["cast"] = list(cast)[:8]
    if review_count:
        packed["review_count"] = int(review_count)
    if review_score:
        packed["review_score"] = float(review_score)
    if keywords:
        packed["keywords"] = [str(k).strip() for k in keywords if k][:30]
    if runtime:
        packed["runtime"] = int(runtime)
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


def tmdb_get_soft(path: str, api_key: str, params: dict | None = None) -> dict:
    """List/discover helper: skip transient API blanks instead of aborting the sync."""
    try:
        return tmdb_get(path, api_key, params)
    except urllib.error.HTTPError as exc:
        if exc.code in (404, 500, 502, 503, 504):
            print(f"  soft-fail {exc.code} on {path}", flush=True)
            time.sleep(1.2)
            return {}
        raise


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
        print(f"TMDB search seed '{query}'...", flush=True)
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
    for page in range(1, 41):
        if len(seen) >= max_titles * 2:
            break
        print(f"TMDB popular page {page}…", flush=True)
        data = tmdb_get_soft("/tv/popular", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.22)

    for page in range(1, 10):
        print(f"TMDB trending week page {page}…", flush=True)
        data = tmdb_get_soft("/trending/tv/week", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.22)

    for page in range(1, 12):
        print(f"TMDB on_the_air page {page}…", flush=True)
        data = tmdb_get_soft("/tv/on_the_air", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.22)

    # 3) All-time / highly voted (keeps finished prestige shows).
    for page in range(1, 25):
        if len(seen) >= max_titles * 2:
            break
        print(f"TMDB top_rated page {page}…", flush=True)
        data = tmdb_get_soft("/tv/top_rated", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.22)

    # Reality / competition often non-English (e.g. Culinary Class Wars).
    open_lang_genres = {10764, 99}  # Reality, Documentary

    for genre_id in TMDB_DISCOVER_GENRES:
        for sort_by in ("popularity.desc", "vote_count.desc"):
            pages = 8 if genre_id in (18, 35, 10764, 80, 10765) else 5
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
                data = tmdb_get_soft("/discover/tv", api_key, params)
                add_page(data.get("results") or [])
                time.sleep(0.2)

    # Japanese animation / anime (same collab graph as live-action TV).
    for sort_by in ("popularity.desc", "vote_count.desc", "first_air_date.desc"):
        pages = 30 if sort_by != "first_air_date.desc" else 18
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
            data = tmdb_get_soft("/discover/tv", api_key, params)
            add_page(data.get("results") or [])
            time.sleep(0.2)

    # Pinned titles always kept even if over max.
    room = max(0, max_titles - len(pinned))
    merged = pinned + ids[:room]
    print(f"Collected {len(merged)} ids ({len(pinned)} pinned, pool {len(seen)})", flush=True)
    return merged


def tmdb_pack_show(
    api_key: str, tv_id: int
) -> tuple[dict, dict[str, float], set[str]]:
    detail = tmdb_get(
        f"/tv/{tv_id}",
        api_key,
        {
            "language": "en-US",
            "append_to_response": (
                "keywords,recommendations,similar,"
                "content_ratings,aggregate_credits,reviews"
            ),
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
    last_air = detail.get("last_air_date") or ""
    vote = float(detail.get("vote_average") or 0) * 10.0  # align to 0–100 like AniList
    vote_count = int(detail.get("vote_count") or 0)
    pop = float(detail.get("popularity") or 0) * 40.0
    companies = []
    for row in detail.get("production_companies") or []:
        name = (row.get("name") or "").strip()
        if name:
            companies.append(name)
        if len(companies) >= 6:
            break
    content_rating = pick_content_rating(detail.get("content_ratings"))
    creators, cast = compact_credits(detail)
    review_count, review_score = compact_reviews(detail.get("reviews"))

    keywords = []
    for row in ((detail.get("keywords") or {}).get("results") or []):
        if row.get("name"):
            keywords.append(row["name"])
    synopsis = detail.get("overview") or ""
    if keywords:
        # Keep a long keyword tail so theme words (thriller/psych) survive packaging.
        synopsis = synopsis + "\n" + ", ".join(keywords[:30])

    related: list[dict] = []
    edges: dict[str, float] = {}
    from_rec: set[str] = set()
    from_sim: set[str] = set()

    def consume(block: dict, weight_base: float, bucket: set[str]) -> None:
        for row in (block.get("results") or [])[:15]:
            oid = int(row.get("id") or 0)
            if not oid or oid == tv_id:
                continue
            key = f"tv:{oid}"
            edge_votes = float(row.get("vote_count") or 1)
            w = weight_base * (1.0 + min(3.0, edge_votes / 400.0))
            edges[key] = edges.get(key, 0.0) + w
            bucket.add(key)
            if len(related) < 12:
                related.append({"id": oid, "kind": "tv", "rel": "RECOMMENDATION"})

    # Prefer true recommendations over "similar" co-watch glue.
    consume(detail.get("recommendations") or {}, 9.0, from_rec)
    consume(detail.get("similar") or {}, 4.0, from_sim)
    similar_only = from_sim - from_rec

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
        show_type=str(detail.get("type") or ""),
        companies=companies,
        content_rating=content_rating,
        creators=creators,
        cast=cast,
        vote_count=vote_count,
        first_air=first,
        last_air=last_air,
        review_count=review_count,
        review_score=review_score,
        seasons=int(detail.get("number_of_seasons") or 0),
    )
    return item, edges, similar_only


def item_key(item: dict) -> str:
    return f"{item.get('kind') or 'tv'}:{item['id']}"


def pick_movie_certification(release_dates: dict | None) -> str:
    results = (release_dates or {}).get("results") or []
    by_country = {str(r.get("iso_3166_1") or "").upper(): r for r in results}
    for code in ("US", "GB", "CA", "AU", "JP"):
        row = by_country.get(code)
        if not row:
            continue
        for rel in row.get("release_dates") or []:
            cert = str(rel.get("certification") or "").strip()
            if cert:
                return cert
    return ""


def compact_movie_credits(detail: dict) -> tuple[list[str], list[str]]:
    credits = detail.get("credits") or {}
    creators: list[str] = []
    seen_c: set[str] = set()
    crew = list(credits.get("crew") or [])
    for row in crew:
        job = str(row.get("job") or "").lower()
        if job not in ("director", "writer", "screenplay"):
            continue
        name = (row.get("name") or "").strip()
        if name and name.lower() not in seen_c:
            seen_c.add(name.lower())
            creators.append(name)
        if len(creators) >= 6:
            break
    cast: list[str] = []
    seen_a: set[str] = set()
    cast_rows = list(credits.get("cast") or [])
    cast_rows.sort(key=lambda r: (int(r.get("order") or 999), -float(r.get("popularity") or 0)))
    for row in cast_rows[:12]:
        name = (row.get("name") or "").strip()
        if name and name.lower() not in seen_a:
            seen_a.add(name.lower())
            cast.append(name)
        if len(cast) >= 8:
            break
    return creators[:8], cast[:8]


def movie_keywords(detail: dict) -> list[str]:
    block = detail.get("keywords") or {}
    rows = block.get("keywords") or block.get("results") or []
    out: list[str] = []
    for row in rows:
        name = (row.get("name") or "").strip() if isinstance(row, dict) else ""
        if name:
            out.append(name)
    return out


def prune_collab_to_catalog(
    items: list[dict],
    collab: dict[str, dict[str, float]],
    similar_only: dict[str, set[str]] | None = None,
) -> dict[str, dict[str, float]]:
    """Keep only in-catalog edges; soften anime↔live and vibe-clashing links."""
    catalog = {item_key(it) for it in items}
    by_key = {item_key(it): it for it in items}
    anime_keys = {k for k, it in by_key.items() if it.get("anime")}
    vibe_cache = {k: item_vibe_set(it) for k, it in by_key.items()}
    sim_map = similar_only or {}
    pruned: dict[str, dict[str, float]] = defaultdict(dict)
    dropped = 0
    cross_softened = 0
    vibe_softened = 0
    similar_dropped = 0
    for src, edges in collab.items():
        if src not in catalog:
            continue
        src_anime = src in anime_keys
        src_kind = (by_key.get(src) or {}).get("kind") or "tv"
        src_vibes = vibe_cache.get(src) or set()
        src_sim = sim_map.get(src) or set()
        for dst, weight in edges.items():
            if dst not in catalog or dst == src:
                dropped += 1
                continue
            w = float(weight)
            dst_anime = dst in anime_keys
            dst_kind = (by_key.get(dst) or {}).get("kind") or "tv"
            # TMDB often bridges animation↔live-action weakly; keep bridge but quieter.
            if src_anime != dst_anime:
                w *= 0.28
                cross_softened += 1
            if src_kind != dst_kind:
                w *= 0.42
                cross_softened += 1
            dst_vibes = vibe_cache.get(dst) or set()
            vibe_m = vibe_edge_multiplier(src_vibes, dst_vibes)
            if vibe_m < 1.0:
                w *= vibe_m
                vibe_softened += 1
            # Drop weak similar-only neighbors that already fail vibe agreement.
            if dst in src_sim and vibe_m < 0.5:
                similar_dropped += 1
                continue
            if w <= 0.05:
                continue
            pruned[src][dst] = pruned[src].get(dst, 0.0) + w
    # related[] should also stay inside the catalog.
    for item in items:
        key = item_key(item)
        keep = []
        for rel in item.get("related") or []:
            rid = rel.get("id")
            if rid is None:
                continue
            dst_kind = rel.get("kind") or item.get("kind") or "tv"
            dst = f"{dst_kind}:{rid}"
            if dst in catalog and dst != key:
                keep.append(rel)
        item["related"] = keep[:12]
    print(
        f"Pruned collab: dropped {dropped} off-catalog, "
        f"softened {cross_softened} anime/live + {vibe_softened} vibe-clash, "
        f"dropped {similar_dropped} similar-only clashes",
        flush=True,
    )
    return {k: v for k, v in pruned.items() if v}


def retag_item_vibes(item: dict, keywords: list[str] | None = None) -> dict:
    """Recompute vibes/tags/genres from keywords (no full TMDB details fetch)."""
    row = dict(item)
    synopsis = row.get("synopsis") or ""
    title = row.get("title") or ""
    if keywords is None:
        keywords = list(row.get("keywords") or [])
    if not keywords and "\n" in synopsis:
        tail = synopsis.rsplit("\n", 1)[-1]
        if "," in tail and len(tail) < 420:
            keywords = [p.strip() for p in tail.split(",") if p.strip()]
    # Drop previously lifted keyword-genres so we can re-apply cleanly.
    lifted = {"Thriller", "Horror", "Psychological", "Sports"}
    base_genres = [g for g in (row.get("genres") or []) if g not in lifted]
    genres_n = normalize_genres(base_genres)
    genres_n = genres_from_keywords(genres_n, keywords)
    if row.get("anime") and "Anime" not in genres_n:
        genres_n = ["Anime"] + [g for g in genres_n if g != "Anime"]
    vibes = vibe_tags(title, synopsis, genres_n, keywords)
    theme_kw = keyword_tags(keywords)
    tags = list(vibes)
    have = {t["n"].lower() for t in tags}
    for kt in theme_kw:
        key = kt["n"].lower()
        if key in have:
            for i, existing in enumerate(tags):
                if existing["n"].lower() == key and kt["r"] > existing.get("r", 0):
                    tags[i] = {"n": existing["n"], "r": kt["r"]}
            continue
        tags.append(kt)
        have.add(key)
    for st in super_tags(title, synopsis, genres_n):
        if st["n"].lower() in have:
            continue
        tags.append(st)
        have.add(st["n"].lower())
    tags.sort(key=lambda t: -t.get("r", 0))
    row["genres"] = genres_n
    row["vibes"] = [t["n"] for t in vibes]
    row["tags"] = tags[:16]
    if keywords:
        row["keywords"] = [str(k).strip() for k in keywords if k][:30]
        # Refresh synopsis keyword tail so the UI shows theme words too.
        overview = synopsis.split("\n", 1)[0]
        row["synopsis"] = (overview + "\n" + ", ".join(row["keywords"]))[:600]
    return row


def tmdb_collect_movie_ids(api_key: str, max_movies: int) -> list[int]:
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
            if tid:
                add_id(tid, pin=pin)

    for tid in MUST_INCLUDE_MOVIE_IDS:
        add_id(int(tid), pin=True)

    for page in range(1, 31):
        if len(seen) >= max_movies * 2:
            break
        print(f"TMDB movie popular page {page}...", flush=True)
        data = tmdb_get_soft("/movie/popular", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.2)

    for page in range(1, 8):
        print(f"TMDB movie trending page {page}...", flush=True)
        data = tmdb_get_soft("/trending/movie/week", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.2)

    for page in range(1, 21):
        if len(seen) >= max_movies * 2:
            break
        print(f"TMDB movie top_rated page {page}...", flush=True)
        data = tmdb_get_soft("/movie/top_rated", api_key, {"page": page, "language": "en-US"})
        add_page(data.get("results") or [])
        time.sleep(0.2)

    open_lang_genres = {16, 99}  # Animation, Documentary
    for genre_id in TMDB_MOVIE_DISCOVER_GENRES:
        for sort_by in ("popularity.desc", "vote_count.desc"):
            pages = 6 if genre_id in (18, 35, 28, 53, 878) else 4
            for page in range(1, pages + 1):
                if len(seen) >= max_movies * 2:
                    break
                print(
                    f"TMDB movie discover genre={genre_id} sort={sort_by} page {page}...",
                    flush=True,
                )
                params = {
                    "page": page,
                    "language": "en-US",
                    "sort_by": sort_by,
                    "with_genres": str(genre_id),
                    "include_adult": "false",
                    "vote_count.gte": "80" if sort_by == "vote_count.desc" else "20",
                }
                if genre_id not in open_lang_genres:
                    params["with_original_language"] = "en"
                data = tmdb_get_soft("/discover/movie", api_key, params)
                add_page(data.get("results") or [])
                time.sleep(0.18)

    for sort_by in ("popularity.desc", "vote_count.desc"):
        for page in range(1, 16):
            if len(seen) >= max_movies * 3:
                break
            print(f"TMDB movie anime sort={sort_by} page {page}...", flush=True)
            params = {
                "page": page,
                "language": "en-US",
                "sort_by": sort_by,
                "with_genres": "16",
                "with_original_language": "ja",
                "include_adult": "false",
                "vote_count.gte": "20" if sort_by == "vote_count.desc" else "8",
            }
            data = tmdb_get_soft("/discover/movie", api_key, params)
            add_page(data.get("results") or [])
            time.sleep(0.18)

    room = max(0, max_movies - len(pinned))
    merged = pinned + ids[:room]
    print(
        f"Collected {len(merged)} movie ids ({len(pinned)} pinned, pool {len(seen)})",
        flush=True,
    )
    return merged


def tmdb_pack_movie(
    api_key: str, movie_id: int
) -> tuple[dict, dict[str, float], set[str]]:
    detail = tmdb_get(
        f"/movie/{movie_id}",
        api_key,
        {
            "language": "en-US",
            "append_to_response": (
                "keywords,recommendations,similar,release_dates,credits,reviews"
            ),
        },
    )
    if detail.get("adult"):
        raise RuntimeError("adult title")
    genres = [g.get("name") or "" for g in (detail.get("genres") or [])]
    companies = []
    for row in detail.get("production_companies") or []:
        name = (row.get("name") or "").strip()
        if name:
            companies.append(name)
        if len(companies) >= 6:
            break
    poster = detail.get("poster_path") or ""
    backdrop = detail.get("backdrop_path") or ""
    year = 0
    released = detail.get("release_date") or ""
    if len(released) >= 4 and released[:4].isdigit():
        year = int(released[:4])
    vote = float(detail.get("vote_average") or 0) * 10.0
    vote_count = int(detail.get("vote_count") or 0)
    pop = float(detail.get("popularity") or 0) * 40.0
    keywords = movie_keywords(detail)
    synopsis = detail.get("overview") or ""
    if keywords:
        synopsis = synopsis + "\n" + ", ".join(keywords[:30])

    related: list[dict] = []
    edges: dict[str, float] = {}
    from_rec: set[str] = set()
    from_sim: set[str] = set()

    def consume(block: dict, weight_base: float, bucket: set[str]) -> None:
        for row in (block.get("results") or [])[:15]:
            oid = int(row.get("id") or 0)
            if not oid or oid == movie_id:
                continue
            key = f"movie:{oid}"
            edge_votes = float(row.get("vote_count") or 1)
            w = weight_base * (1.0 + min(3.0, edge_votes / 400.0))
            edges[key] = edges.get(key, 0.0) + w
            bucket.add(key)
            if len(related) < 12:
                related.append({"id": oid, "kind": "movie", "rel": "RECOMMENDATION"})

    consume(detail.get("recommendations") or {}, 9.0, from_rec)
    consume(detail.get("similar") or {}, 4.0, from_sim)
    similar_only = from_sim - from_rec

    origin = list(detail.get("origin_country") or [])
    original_language = str(detail.get("original_language") or "")
    anime = is_anime_show(
        genres=genres,
        origin_country=origin,
        keywords=keywords,
        original_language=original_language,
    )
    creators, cast = compact_movie_credits(detail)
    review_count, review_score = compact_reviews(detail.get("reviews"))
    studios = companies[:]
    item = pack_tv_item(
        tv_id=movie_id,
        title=detail.get("title") or detail.get("original_title") or f"Movie {movie_id}",
        synopsis=synopsis,
        genres=genres,
        image=f"{TMDB_IMG}/w500{poster}" if poster else "",
        banner=f"{TMDB_IMG}/w780{backdrop}" if backdrop else "",
        score=vote,
        popularity=pop,
        year=year,
        episodes=0,
        network=studios[0] if studios else "",
        status=detail.get("status") or "",
        related=related,
        anime=anime,
        origin_country=origin,
        original_language=original_language,
        keywords=keywords,
        show_type="Movie",
        companies=companies,
        content_rating=pick_movie_certification(detail.get("release_dates")),
        creators=creators,
        cast=cast,
        vote_count=vote_count,
        first_air=released,
        last_air=released,
        review_count=review_count,
        review_score=review_score,
        seasons=0,
        kind="movie",
        runtime=int(detail.get("runtime") or 0),
    )
    return item, edges, similar_only


def _ingest_packed(
    items: list[dict],
    collab: dict[str, dict[str, float]],
    similar_only: dict[str, set[str]],
    item: dict,
    edges: dict[str, float],
    sim_only: set[str],
) -> None:
    items.append(item)
    src = item_key(item)
    if sim_only:
        similar_only[src] |= set(sim_only)
    for dst, weight in edges.items():
        collab[src][dst] = collab[src].get(dst, 0.0) + weight
        collab[dst][src] = collab[dst].get(src, 0.0) + weight * 0.65


def sync_tmdb(
    api_key: str, max_titles: int, max_movies: int = 1000
) -> tuple[list[dict], dict[str, dict[str, float]]]:
    ids = tmdb_collect_ids(api_key, max_titles)
    items: list[dict] = []
    collab: dict[str, dict[str, float]] = defaultdict(dict)
    similar_only: dict[str, set[str]] = defaultdict(set)
    for i, tv_id in enumerate(ids, start=1):
        print(f"TMDB details {i}/{len(ids)} id={tv_id}...", flush=True)
        try:
            item, edges, sim_only = tmdb_pack_show(api_key, tv_id)
        except Exception as exc:
            print(f"  skip {tv_id}: {exc}", flush=True)
            time.sleep(0.4)
            continue
        _ingest_packed(items, collab, similar_only, item, edges, sim_only)
        time.sleep(0.22)

    if max_movies > 0:
        movie_ids = tmdb_collect_movie_ids(api_key, max_movies)
        for i, movie_id in enumerate(movie_ids, start=1):
            print(f"TMDB movie details {i}/{len(movie_ids)} id={movie_id}...", flush=True)
            try:
                item, edges, sim_only = tmdb_pack_movie(api_key, movie_id)
            except Exception as exc:
                print(f"  skip movie {movie_id}: {exc}", flush=True)
                time.sleep(0.35)
                continue
            _ingest_packed(items, collab, similar_only, item, edges, sim_only)
            time.sleep(0.22)

    items.sort(key=lambda row: (-row["popularity"], -row["score"], row["title"]))
    return items, prune_collab_to_catalog(items, collab, similar_only)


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
    parser = argparse.ArgumentParser(description="Sync unified TV+anime+movie catalog for Whisper Taste.")
    parser.add_argument("--max", type=int, default=2000, help="Max TV titles to keep.")
    parser.add_argument("--max-movies", type=int, default=1000, help="Max movies to keep.")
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
        print("Source: TMDB (live-action + anime + movies)", flush=True)
        items, collab = sync_tmdb(api_key, max(50, args.max), max(0, args.max_movies))
        source_label = "TMDB"
    else:
        print("Source: TVMaze (set TMDB_API_KEY for TMDB instead)", flush=True)
        items, collab = sync_tvmaze(max(50, args.max))
        source_label = "TVMaze"

    compact = compact_collab(collab)
    synced = datetime.now().isoformat(timespec="seconds")
    anime_n = sum(1 for it in items if it.get("anime"))
    movie_n = sum(1 for it in items if it.get("kind") == "movie")
    kinds = ["tv"] + (["movie"] if movie_n else [])
    payload = {
        "source": source_label,
        "kind": "tv",
        "kinds": kinds,
        "count": len(items),
        "anime": anime_n,
        "movies": movie_n,
        "synced": synced,
        "items": items,
        "edges": compact,
        "pairs": sum(len(v) for v in compact.values()),
    }
    args.out.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")

    site = {
        "source": source_label,
        "kinds": kinds,
        "count": len(items),
        "anime": anime_n,
        "movies": movie_n,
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
        f"Wrote {len(items)} titles ({anime_n} anime, {movie_n} movies) -> {args.out_js.name}; "
        f"{payload['pairs']} collab pairs",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
