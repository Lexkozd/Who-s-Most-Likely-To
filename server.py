#!/usr/bin/env python3
"""
Zero-dependency Python 3 server matching server.js API 1:1.
Used automatically by start.bat if Node.js is not installed on the machine.
"""

import hashlib
import hmac
import json
import math
import mimetypes
import os
import random
import re
import secrets
import socket
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

PORT = int(os.environ.get("PORT", "3000"))
HOST = os.environ.get("HOST", "0.0.0.0")
BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = (BASE_DIR / "public").resolve()
DATA_DIR = (BASE_DIR / "data").resolve()
DATA_FILE = DATA_DIR / "rooms-data.json"
LOCK = threading.Lock()
SYS_RAND = random.SystemRandom()

ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
ROOM_CODE_LENGTH = 6
FEED_LIMIT = 500
DEFAULT_QUESTION_COUNT = 60
MIN_QUESTION_COUNT = 1
MAX_QUESTION_COUNT = 300
VALID_TIMER_MODES = {"none", "per_question", "total"}
VALID_GAME_MODES = {"classic", "party"}
VALID_PARTY_PHASES = {"lobby", "voting", "reveal", "finished"}
VALID_PARTY_ACTIONS = {"start", "reveal", "next", "finish", "reset_lobby"}
STANDARD_RADIO_TRACK_IDS = ["cozy-game-night", "its-just-a-game", "vibes", "bassline-shuffle", "jazz-time"]
HOT_SEAT_TRACK_ID = "hot-seat"
VALID_RADIO_ACTIONS = {"next", "prev", "toggle_pause", "toggle_shuffle", "ended"}
DEFAULT_PER_QUESTION_SECONDS = 15
DEFAULT_TOTAL_GAME_SECONDS = 600
MIN_TIMER_SECONDS = 1
MAX_PER_QUESTION_SECONDS = 3600
MAX_TOTAL_GAME_SECONDS = 10800
MIN_CARD_TIMER_SECONDS = 1
MAX_CARD_TIMER_SECONDS = 300
MIN_GAME_TIMER_SECONDS = 1
MAX_GAME_TIMER_SECONDS = 7200
DEFAULT_EXTEND_SECONDS = 120
DISCONNECT_GRACE_MS = 60000
SWEEP_INTERVAL_SECONDS = 15
MAX_AVATAR_BYTES = 35 * 1024
AVATAR_DATA_URL_RE = re.compile(r"^data:image/(png|webp);base64,[A-Za-z0-9+/=]+$")

# Exact 1-based inclusive question ID ranges for the 8 categories in public/questions.js
CATEGORY_RANGES = [
    (1, 40),
    (41, 80),
    (81, 115),
    (116, 155),
    (156, 195),
    (196, 230),
    (231, 265),
    (266, 300),
]

DEFAULT_TITLE = "Who Is Most Likely To…"
AUTO_SUBTITLE_RE = re.compile(r"^\d+ Preselected Questions · ")

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".mp3": "audio/mpeg",
}

RE_ROOM_EXPORT = re.compile(r"^/api/rooms/([^/]+)/export$")
RE_ROOM = re.compile(r"^/api/rooms/([^/]+)$")
RE_ROOM_JOIN = re.compile(r"^/api/rooms/([^/]+)/join$")
RE_ROOM_READY = re.compile(r"^/api/rooms/([^/]+)/ready$")
RE_ROOM_PROFILE = re.compile(r"^/api/rooms/([^/]+)/profile$")
RE_ROOM_DISCONNECT = re.compile(r"^/api/rooms/([^/]+)/disconnect$")
RE_ROOM_LEAVE = re.compile(r"^/api/rooms/([^/]+)/leave$")
RE_ROOM_VOTE = re.compile(r"^/api/rooms/([^/]+)/vote$")
RE_ROOM_PARTY = re.compile(r"^/api/rooms/([^/]+)/party$")
RE_ROOM_SETTINGS = re.compile(r"^/api/rooms/([^/]+)/settings$")
RE_ROOM_REROLL = re.compile(r"^/api/rooms/([^/]+)/reroll$")
RE_ROOM_RADIO = re.compile(r"^/api/rooms/([^/]+)/radio$")
RE_ROOM_PLAYER = re.compile(r"^/api/rooms/([^/]+)/players/(.+)$")


def utc_now_iso():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def utc_now_ms():
    return int(time.time() * 1000)


def normalize_question_count(raw, fallback=DEFAULT_QUESTION_COUNT):
    if raw is None or raw == "" or isinstance(raw, (bool, dict, list)):
        return fallback
    try:
        num = float(raw)
    except (TypeError, ValueError):
        return fallback
    if not math.isfinite(num):
        return fallback
    return max(MIN_QUESTION_COUNT, min(MAX_QUESTION_COUNT, int(round(num))))


def normalize_timer_mode(raw, fallback="none"):
    if not isinstance(raw, str):
        return fallback
    cleaned = raw.strip().lower()
    return cleaned if cleaned in VALID_TIMER_MODES else fallback


def normalize_game_mode(raw, fallback="classic"):
    if not isinstance(raw, str):
        return fallback
    cleaned = raw.strip().lower()
    return cleaned if cleaned in VALID_GAME_MODES else fallback


def normalize_party_phase(raw, fallback="lobby"):
    if not isinstance(raw, str):
        return fallback
    cleaned = raw.strip().lower()
    return cleaned if cleaned in VALID_PARTY_PHASES else fallback


def clean_password(raw):
    if not isinstance(raw, str):
        return ""
    return raw.strip()[:64]


def hash_room_password(code, password):
    clean_pwd = clean_password(password)
    return hashlib.sha256(f"{code}:{clean_pwd}".encode("utf-8")).hexdigest()


def verify_room_password(room, password):
    if not isinstance(room, dict) or not room.get("hasPassword") or not room.get("passwordHash"):
        return True
    clean_pwd = clean_password(password)
    if not clean_pwd:
        return False
    candidate = hash_room_password(room.get("code") or "", clean_pwd)
    expected = str(room.get("passwordHash"))
    return hmac.compare_digest(candidate.encode("utf-8"), expected.encode("utf-8"))


def compute_room_pass_token(room):
    secret = (room.get("ownerToken") or room.get("code") or "mlt") if isinstance(room, dict) else "mlt"
    code = room.get("code") if isinstance(room, dict) else ""
    pwd_hash = (room.get("passwordHash") or "") if isinstance(room, dict) else ""
    payload = f"pass:{code}:{pwd_hash}"
    return hmac.new(str(secret).encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()


def is_valid_room_pass_token(room, token):
    if not isinstance(room, dict) or not room.get("hasPassword") or not room.get("passwordHash"):
        return True
    if not isinstance(token, str) or not token:
        return False
    expected = compute_room_pass_token(room)
    return hmac.compare_digest(token.encode("utf-8"), expected.encode("utf-8"))


def has_room_pass_access(room, owner_token, room_pass_token):
    if not isinstance(room, dict) or not room.get("hasPassword") or not room.get("passwordHash"):
        return True
    if is_valid_owner_token(room, owner_token):
        return True
    return is_valid_room_pass_token(room, room_pass_token)


def radio_tracks_for_mode(game_mode):
    if normalize_game_mode(game_mode, "classic") == "hotseat":
        return [HOT_SEAT_TRACK_ID] + list(STANDARD_RADIO_TRACK_IDS)
    return list(STANDARD_RADIO_TRACK_IDS)


def default_room_radio(game_mode):
    tracks = radio_tracks_for_mode(game_mode)
    return {
        "trackId": tracks[0],
        "paused": False,
        "shuffle": False,
        "positionSec": 0.0,
        "updatedAt": utc_now_ms(),
        "seq": 1,
        "reason": "init",
    }


def normalize_room_radio(raw_radio, game_mode):
    tracks = radio_tracks_for_mode(game_mode)
    r = raw_radio if isinstance(raw_radio, dict) else {}
    raw_id = r.get("trackId")
    track_id = raw_id if isinstance(raw_id, str) and raw_id in tracks else tracks[0]
    raw_pos = r.get("positionSec")
    position_sec = (
        float(raw_pos)
        if not isinstance(raw_pos, bool)
        and isinstance(raw_pos, (int, float))
        and math.isfinite(raw_pos)
        and raw_pos >= 0
        else 0.0
    )
    raw_upd = r.get("updatedAt")
    updated_at = (
        int(round(raw_upd))
        if not isinstance(raw_upd, bool)
        and isinstance(raw_upd, (int, float))
        and math.isfinite(raw_upd)
        and raw_upd > 0
        else utc_now_ms()
    )
    raw_seq = r.get("seq")
    seq = (
        int(math.floor(raw_seq))
        if not isinstance(raw_seq, bool)
        and isinstance(raw_seq, (int, float))
        and math.isfinite(raw_seq)
        and raw_seq >= 1
        else 1
    )
    reason = str(r.get("reason") or "sync")[:24]
    return {
        "trackId": track_id,
        "paused": bool(r.get("paused")),
        "shuffle": bool(r.get("shuffle")),
        "positionSec": position_sec,
        "updatedAt": updated_at,
        "seq": seq,
        "reason": reason,
    }


def pick_adjacent_radio_track(tracks, current_id, direction, use_shuffle):
    if len(tracks) <= 1:
        return tracks[0]
    try:
        cur_idx = tracks.index(current_id)
    except ValueError:
        cur_idx = 0
    if not use_shuffle:
        step = -1 if direction == "prev" else 1
        return tracks[(cur_idx + step) % len(tracks)]
    candidates = [tid for tid in tracks if tid != current_id]
    return SYS_RAND.choice(candidates) if candidates else tracks[0]


def maybe_auto_advance_party_timer(room):
    if not isinstance(room, dict) or normalize_game_mode(room.get("gameMode"), "classic") != "party":
        return False
    if normalize_party_phase(room.get("partyPhase"), "lobby") != "voting":
        return False
    raw_ends = room.get("partyRoundEndsAt")
    if (
        not isinstance(raw_ends, bool)
        and isinstance(raw_ends, (int, float))
        and math.isfinite(raw_ends)
        and utc_now_ms() >= raw_ends
    ):
        room["partyPhase"] = "reveal"
        room["partyRoundEndsAt"] = None
        room["updatedAt"] = utc_now_iso()
        return True
    return False


def check_party_all_voted(room):
    # Host must explicitly advance to reveal (Skip) even once all players have locked votes
    return False


def build_public_room_summary(room):
    question_ids = room.get("questionIds") if isinstance(room.get("questionIds"), list) else []
    question_count = normalize_question_count(
        room.get("questionCount"),
        len(question_ids) or DEFAULT_QUESTION_COUNT,
    )
    card_timer_seconds, game_timer_seconds = resolve_room_timers(room)
    timer_mode, timer_seconds = derive_legacy_timer_fields(card_timer_seconds, game_timer_seconds)
    players_obj = room.get("players") if isinstance(room.get("players"), dict) else {}
    player_count = sum(1 for p in players_obj.values() if isinstance(p, dict))
    return {
        "code": room.get("code"),
        "title": room.get("title"),
        "subtitle": room.get("subtitle"),
        "ownerName": room.get("ownerName"),
        "playerCount": player_count,
        "questionCount": question_count,
        "gameMode": normalize_game_mode(room.get("gameMode"), "classic"),
        "anonymous": room.get("anonymous") is not False,
        "hasPassword": bool(room.get("hasPassword") and room.get("passwordHash")),
        "cardTimerSeconds": card_timer_seconds,
        "gameTimerSeconds": game_timer_seconds,
        "timerMode": timer_mode,
        "timerSeconds": timer_seconds,
        "createdAt": room.get("createdAt"),
    }


def normalize_timer_seconds(mode, raw, fallback=None):
    if mode == "none":
        return 0
    default_sec = DEFAULT_PER_QUESTION_SECONDS if mode == "per_question" else DEFAULT_TOTAL_GAME_SECONDS
    max_sec = MAX_PER_QUESTION_SECONDS if mode == "per_question" else MAX_TOTAL_GAME_SECONDS
    if (
        fallback is not None
        and not isinstance(fallback, bool)
        and isinstance(fallback, (int, float))
        and math.isfinite(fallback)
        and fallback >= MIN_TIMER_SECONDS
    ):
        fb = min(max_sec, int(round(fallback)))
    else:
        fb = default_sec
    if raw is None or raw == "" or isinstance(raw, (bool, dict, list)):
        return fb
    try:
        num = float(raw)
    except (TypeError, ValueError):
        return fb
    if not math.isfinite(num) or num <= 0:
        return fb
    return max(MIN_TIMER_SECONDS, min(max_sec, int(round(num))))


def normalize_card_timer_seconds(raw, fallback=0):
    if raw is None or raw == "" or isinstance(raw, (bool, dict, list)):
        return fallback
    try:
        num = float(raw)
    except (TypeError, ValueError):
        return fallback
    if not math.isfinite(num):
        return fallback
    if num <= 0:
        return 0
    return max(MIN_CARD_TIMER_SECONDS, min(MAX_CARD_TIMER_SECONDS, int(round(num))))


def normalize_game_timer_seconds(raw, fallback=0):
    if raw is None or raw == "" or isinstance(raw, (bool, dict, list)):
        return fallback
    try:
        num = float(raw)
    except (TypeError, ValueError):
        return fallback
    if not math.isfinite(num):
        return fallback
    if num <= 0:
        return 0
    return max(MIN_GAME_TIMER_SECONDS, min(MAX_GAME_TIMER_SECONDS, int(round(num))))


def derive_legacy_timer_fields(card_timer_seconds, game_timer_seconds):
    card = normalize_card_timer_seconds(card_timer_seconds, 0)
    game = normalize_game_timer_seconds(game_timer_seconds, 0)
    if game > 0:
        return "total", game
    if card > 0:
        return "per_question", card
    return "none", 0


def resolve_room_timers(obj):
    if not isinstance(obj, dict):
        return 0, 0
    has_card = "cardTimerSeconds" in obj and obj.get("cardTimerSeconds") is not None
    has_game = "gameTimerSeconds" in obj and obj.get("gameTimerSeconds") is not None
    if has_card or has_game:
        return (
            normalize_card_timer_seconds(obj.get("cardTimerSeconds"), 0) if has_card else 0,
            normalize_game_timer_seconds(obj.get("gameTimerSeconds"), 0) if has_game else 0,
        )
    legacy_mode = normalize_timer_mode(obj.get("timerMode"), "none")
    legacy_sec = 0 if legacy_mode == "none" else normalize_timer_seconds(legacy_mode, obj.get("timerSeconds"))
    if legacy_mode == "per_question":
        return normalize_card_timer_seconds(legacy_sec, 0), 0
    if legacy_mode == "total":
        return 0, normalize_game_timer_seconds(legacy_sec, 0)
    return 0, 0


def default_subtitle_for_count(count):
    n = normalize_question_count(count, DEFAULT_QUESTION_COUNT)
    if n % len(CATEGORY_RANGES) == 0:
        per_cat = n // len(CATEGORY_RANGES)
        min_cat_len = min(end - start + 1 for start, end in CATEGORY_RANGES)
        if per_cat <= min_cat_len:
            return f"{n} Preselected Questions · {per_cat} per Category"
    if n == MAX_QUESTION_COUNT:
        return f"{n} Preselected Questions · All 8 Categories"
    return f"{n} Preselected Questions · Balanced Across 8 Categories"


def ensure_data_file():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if not DATA_FILE.exists():
        DATA_FILE.write_text(json.dumps({"rooms": {}}, indent=2), encoding="utf-8")


def read_data():
    ensure_data_file()
    try:
        parsed = json.loads(DATA_FILE.read_text(encoding="utf-8"))
        if isinstance(parsed, dict) and isinstance(parsed.get("rooms"), dict):
            return {"rooms": parsed["rooms"]}
        return {"rooms": {}}
    except Exception:
        return {"rooms": {}}


def write_data(data):
    ensure_data_file()
    tmp = DATA_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(DATA_FILE)


def select_questions(count=DEFAULT_QUESTION_COUNT):
    target_count = normalize_question_count(count, DEFAULT_QUESTION_COUNT)
    pools = []
    for start, end in CATEGORY_RANGES:
        pool = [f"q{i:03d}" for i in range(start, end + 1)]
        SYS_RAND.shuffle(pool)
        pools.append(pool)

    base = target_count // len(pools)
    takes = [min(base, len(pool)) for pool in pools]
    remaining = target_count - sum(takes)

    while remaining > 0:
        available = [i for i, pool in enumerate(pools) if takes[i] < len(pool)]
        if not available:
            break
        SYS_RAND.shuffle(available)
        for idx in available:
            if remaining <= 0:
                break
            takes[idx] += 1
            remaining -= 1

    selected = []
    for i, pool in enumerate(pools):
        if takes[i] > 0:
            selected.extend(pool[: takes[i]])
    SYS_RAND.shuffle(selected)
    return selected


def generate_deck(count=DEFAULT_QUESTION_COUNT):
    return select_questions(count)


def generate_room_code(existing_rooms):
    for _ in range(1000):
        code = "".join(SYS_RAND.choice(ROOM_CODE_ALPHABET) for _ in range(ROOM_CODE_LENGTH))
        if code not in existing_rooms:
            return code
    raise RuntimeError("Could not generate unique room code")


def generate_owner_token():
    return secrets.token_hex(24)


def generate_feed_id():
    ts = int(time.time() * 1000)
    return f"{ts:x}-{secrets.token_hex(6)}"


def normalize_key(name):
    return re.sub(r"\s+", " ", str(name or "").strip().lower())


def clean_name(name, max_len=40):
    if name is None or isinstance(name, (bool, dict, list)):
        return ""
    return str(name).strip()[:max_len]


def clean_avatar(raw):
    if not isinstance(raw, str):
        return None
    trimmed = raw.strip()
    if not trimmed or len(trimmed) > MAX_AVATAR_BYTES:
        return None
    if not AVATAR_DATA_URL_RE.match(trimmed):
        return None
    return trimmed


def clear_player_disconnect(room, player_name):
    if not isinstance(room, dict) or not player_name:
        return False
    players = room.get("players")
    if not isinstance(players, dict):
        return False
    key = normalize_key(player_name)
    player = players.get(key) if key else None
    if isinstance(player, dict) and player.get("disconnectedAt") is not None:
        player["disconnectedAt"] = None
        return True
    return False


def reset_players_ready(room):
    if not isinstance(room, dict):
        return
    players = room.get("players")
    if not isinstance(players, dict):
        return
    owner_key = normalize_key(room.get("ownerName", ""))
    for pkey, player in players.items():
        if isinstance(player, dict):
            player["ready"] = (pkey == owner_key)


def sweep_disconnected_players(data):
    if not isinstance(data, dict) or not isinstance(data.get("rooms"), dict):
        return False
    now_ms = utc_now_ms()
    now_iso = utc_now_iso()
    changed = False
    empty_rooms = []

    for code, room in list(data["rooms"].items()):
        if not isinstance(room, dict):
            continue
        players_obj = room.get("players") if isinstance(room.get("players"), dict) else {}
        expired_keys = []
        for p_key, player in list(players_obj.items()):
            if not isinstance(player, dict):
                continue
            disc = player.get("disconnectedAt")
            if (
                not isinstance(disc, bool)
                and isinstance(disc, (int, float))
                and math.isfinite(disc)
                and (now_ms - disc) >= DISCONNECT_GRACE_MS
            ):
                expired_keys.append(p_key)
        if not expired_keys:
            continue

        changed = True
        expired_set = set(expired_keys)
        for p_key in expired_keys:
            players_obj.pop(p_key, None)
        if isinstance(room.get("feed"), list):
            room["feed"] = [
                item
                for item in room["feed"]
                if not (isinstance(item, dict) and item.get("voterKey") in expired_set)
            ]

        remaining = [p for p in players_obj.values() if isinstance(p, dict)]
        if len(remaining) == 0:
            empty_rooms.append(code)
        else:
            maybe_auto_advance_party_timer(room)
            check_party_all_voted(room)
            room["updatedAt"] = now_iso

    for code in empty_rooms:
        data["rooms"].pop(code, None)

    return changed


def normalize_code(raw):
    return unquote(str(raw or "")).strip().upper()


def dedupe_names(items):
    if isinstance(items, list):
        raw_list = items
    elif isinstance(items, str):
        raw_list = re.split(r"[,\n]+", items)
    else:
        raw_list = []

    seen = set()
    clean = []
    for item in raw_list:
        trimmed = clean_name(item, 40)
        if not trimmed:
            continue
        key = normalize_key(trimmed)
        if key not in seen:
            seen.add(key)
            clean.append(trimmed)
    return clean


def is_valid_owner_token(room, token):
    if not isinstance(room, dict):
        return False
    expected = room.get("ownerToken")
    if not isinstance(expected, str) or not expected:
        return False
    if not isinstance(token, str) or not token:
        return False
    return hmac.compare_digest(expected.encode("utf-8"), token.encode("utf-8"))


def build_results(room):
    anonymous = room.get("anonymous") is not False
    question_ids = room.get("questionIds") if isinstance(room.get("questionIds"), list) else []
    valid_questions = set(question_ids)

    friend_map = {}
    for friend in room.get("friends") if isinstance(room.get("friends"), list) else []:
        key = normalize_key(friend)
        if key and key not in friend_map:
            friend_map[key] = friend

    by_question = {}
    players = room.get("players") if isinstance(room.get("players"), dict) else {}

    for player in players.values():
        if not isinstance(player, dict):
            continue
        answers = player.get("answers") if isinstance(player.get("answers"), dict) else {}
        voter_name = clean_name(player.get("name"), 40)
        for qid, raw_target in answers.items():
            if qid not in valid_questions:
                continue
            target = clean_name(raw_target, 50)
            if not target:
                continue
            target_key = normalize_key(target)
            q_bucket = by_question.setdefault(qid, {})
            entry = q_bucket.get(target_key)
            if entry is None:
                entry = {
                    "name": friend_map.get(target_key, target),
                    "count": 0,
                    "voters": [],
                }
                q_bucket[target_key] = entry
            entry["count"] += 1
            if not anonymous and voter_name:
                entry["voters"].append(voter_name)

    results = {}
    for qid, target_map in by_question.items():
        entries = sorted(
            target_map.values(),
            key=lambda e: (-e["count"], e["name"].lower()),
        )
        picks = []
        for entry in entries:
            if anonymous:
                picks.append({"name": entry["name"], "count": entry["count"]})
            else:
                voters = sorted(entry["voters"], key=lambda v: v.lower())
                picks.append({"name": entry["name"], "count": entry["count"], "voters": voters})
        total = sum(p["count"] for p in picks)
        results[qid] = {"total": total, "picks": picks}

    return results


def sanitize_room(room, viewer_player_name=None):
    anonymous = room.get("anonymous") is not False
    question_ids = list(room.get("questionIds")) if isinstance(room.get("questionIds"), list) else []
    valid_questions = set(question_ids)
    players_obj = room.get("players") if isinstance(room.get("players"), dict) else {}

    players_summary = []
    for p in players_obj.values():
        if not isinstance(p, dict):
            continue
        answers = p.get("answers") if isinstance(p.get("answers"), dict) else {}
        answered_count = sum(
            1 for qid, val in answers.items() if qid in valid_questions and clean_name(val, 50)
        )
        raw_disc = p.get("disconnectedAt")
        disc_val = (
            int(raw_disc)
            if not isinstance(raw_disc, bool)
            and isinstance(raw_disc, (int, float))
            and math.isfinite(raw_disc)
            else None
        )
        players_summary.append(
            {
                "key": p.get("key") or normalize_key(p.get("name")),
                "name": p.get("name"),
                "answeredCount": answered_count,
                "ready": bool(p.get("ready")),
                "avatar": p.get("avatar") or None,
                "disconnectedAt": disc_val,
                "updatedAt": p.get("updatedAt") or p.get("createdAt") or room.get("createdAt"),
            }
        )
    players_summary.sort(key=lambda item: (-item["answeredCount"], item["key"]))

    friend_avatars = {}
    for p in players_obj.values():
        if not isinstance(p, dict):
            continue
        if p.get("avatar"):
            p_key = p.get("key") or normalize_key(p.get("name"))
            if p_key:
                friend_avatars[p_key] = p["avatar"]

    my_answers = {}
    viewer_key = normalize_key(viewer_player_name) if viewer_player_name else ""
    viewer_player = players_obj.get(viewer_key) if viewer_key else None
    if isinstance(viewer_player, dict) and isinstance(viewer_player.get("answers"), dict):
        for qid, val in viewer_player["answers"].items():
            if qid in valid_questions:
                clean_val = clean_name(val, 50)
                if clean_val:
                    my_answers[qid] = clean_val

    feed = []
    raw_feed = room.get("feed") if isinstance(room.get("feed"), list) else []
    for item in raw_feed:
        if not isinstance(item, dict):
            continue
        if item.get("questionId") not in valid_questions:
            continue
        sanitized = {
            "id": item.get("id"),
            "questionId": item.get("questionId"),
            "target": item.get("target"),
            "createdAt": item.get("createdAt"),
        }
        if not anonymous:
            sanitized["voterName"] = item.get("voterName")
        feed.append(sanitized)

    question_count = normalize_question_count(
        room.get("questionCount"),
        len(question_ids) or DEFAULT_QUESTION_COUNT,
    )
    card_timer_seconds, game_timer_seconds = resolve_room_timers(room)
    timer_mode, timer_seconds = derive_legacy_timer_fields(card_timer_seconds, game_timer_seconds)
    raw_ends_at = room.get("timerEndsAt")
    timer_ends_at = (
        int(raw_ends_at)
        if game_timer_seconds > 0
        and not isinstance(raw_ends_at, bool)
        and isinstance(raw_ends_at, (int, float))
        and math.isfinite(raw_ends_at)
        else None
    )
    raw_paused = room.get("timerPausedRemainingMs")
    timer_paused_remaining_ms = (
        max(0, int(round(raw_paused)))
        if game_timer_seconds > 0
        and not isinstance(raw_paused, bool)
        and isinstance(raw_paused, (int, float))
        and math.isfinite(raw_paused)
        else None
    )

    is_public = bool(room.get("isPublic"))
    has_password = bool(room.get("hasPassword") and room.get("passwordHash"))
    game_mode = normalize_game_mode(room.get("gameMode"), "classic")
    party_phase = normalize_party_phase(room.get("partyPhase"), "lobby")
    raw_round_idx = room.get("partyRoundIndex")
    party_round_index = (
        int(math.floor(raw_round_idx))
        if not isinstance(raw_round_idx, bool)
        and isinstance(raw_round_idx, (int, float))
        and math.isfinite(raw_round_idx)
        and raw_round_idx >= 0
        else 0
    )
    raw_party_ends = room.get("partyRoundEndsAt")
    party_round_ends_at = (
        int(round(raw_party_ends))
        if not isinstance(raw_party_ends, bool)
        and isinstance(raw_party_ends, (int, float))
        and math.isfinite(raw_party_ends)
        else None
    )

    round_voted_keys = []
    current_round_qid = question_ids[party_round_index] if 0 <= party_round_index < len(question_ids) else None
    if current_round_qid:
        for p in players_obj.values():
            if not isinstance(p, dict):
                continue
            ans = p.get("answers") if isinstance(p.get("answers"), dict) else {}
            if clean_name(ans.get(current_round_qid), 50):
                round_voted_keys.append(p.get("key") or normalize_key(p.get("name")))
        round_voted_keys.sort()

    return {
        "code": room.get("code"),
        "title": room.get("title"),
        "subtitle": room.get("subtitle"),
        "ownerName": room.get("ownerName"),
        "anonymous": anonymous,
        "isPublic": is_public,
        "hasPassword": has_password,
        "gameMode": game_mode,
        "radio": normalize_room_radio(room.get("radio"), game_mode),
        "partyPhase": party_phase,
        "partyRoundIndex": party_round_index,
        "partyRoundEndsAt": party_round_ends_at,
        "roundVotedKeys": round_voted_keys,
        "createdAt": room.get("createdAt"),
        "questionCount": question_count,
        "cardTimerSeconds": card_timer_seconds,
        "gameTimerSeconds": game_timer_seconds,
        "timerMode": timer_mode,
        "timerSeconds": timer_seconds,
        "timerEndsAt": timer_ends_at,
        "timerPausedRemainingMs": timer_paused_remaining_ms,
        "serverNow": utc_now_ms(),
        "questionIds": question_ids,
        "friends": list(room.get("friends")) if isinstance(room.get("friends"), list) else [],
        "friendAvatars": friend_avatars,
        "playersSummary": players_summary,
        "myAnswers": my_answers,
        "results": build_results(room),
        "feed": feed,
    }


class SurveyHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass  # Keep console clean

    def _parsed_url(self):
        parsed = urlparse(self.path)
        pathname = parsed.path
        if len(pathname) > 1 and pathname.endswith("/"):
            pathname = pathname[:-1]
        query = parse_qs(parsed.query)
        return pathname, query

    def _query_param(self, query, name):
        vals = query.get(name)
        return vals[0] if vals else ""

    def _owner_token(self):
        return (self.headers.get("X-Owner-Token") or "").strip()

    def _room_pass_token(self):
        return (self.headers.get("X-Room-Pass") or "").strip()

    def send_json(self, code, payload, extra_headers=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Invalid Content-Length")
        if length > 2 * 1024 * 1024:
            raise ValueError("Payload too large")
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        if not raw.strip():
            return {}
        try:
            parsed = json.loads(raw)
        except Exception:
            raise ValueError("Invalid JSON")
        if not isinstance(parsed, dict):
            raise ValueError("JSON body must be an object")
        return parsed

    def serve_static(self, req_path):
        decoded = unquote(req_path)
        rel = "index.html" if decoded == "/" else decoded.lstrip("/")
        target = (PUBLIC_DIR / rel).resolve()
        if target != PUBLIC_DIR and PUBLIC_DIR not in target.parents:
            self.send_response(403)
            self.end_headers()
            return
        if not target.exists() or target.is_dir():
            target = PUBLIC_DIR / "index.html"
        ext = target.suffix.lower()
        mime = MIME_TYPES.get(ext)
        if not mime:
            mime, _ = mimetypes.guess_type(str(target))
            if not mime:
                mime = "application/octet-stream"
            elif mime.startswith("text/") or mime in ("application/javascript", "application/json"):
                mime += "; charset=utf-8"
        content = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        pathname, query = self._parsed_url()

        if pathname == "/api/public-rooms":
            with LOCK:
                data = read_data()
                if sweep_disconnected_players(data):
                    write_data(data)
                rooms = [
                    build_public_room_summary(room)
                    for room in data["rooms"].values()
                    if isinstance(room, dict) and room.get("isPublic") is True
                ]
            rooms.sort(key=lambda item: str(item.get("createdAt") or ""), reverse=True)
            return self.send_json(200, {"ok": True, "rooms": rooms})

        m = RE_ROOM_EXPORT.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            token = self._owner_token()
            pass_token = self._room_pass_token() or self._query_param(query, "pass").strip()
            with LOCK:
                data = read_data()
                if sweep_disconnected_players(data):
                    write_data(data)
                room = data["rooms"].get(code)
                if not room:
                    return self.send_json(404, {"error": "Room not found"})
                if not has_room_pass_access(room, token, pass_token):
                    return self.send_json(401, {"error": "Password required", "passwordRequired": True})
                payload = sanitize_room(room, None)
            return self.send_json(
                200,
                payload,
                {"Content-Disposition": f'attachment; filename="most-likely-to-{payload["code"]}.json"'},
            )

        m = RE_ROOM.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            player_param = self._query_param(query, "player")
            token = self._owner_token()
            pass_token = self._room_pass_token()
            with LOCK:
                data = read_data()
                dirty = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if dirty:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not has_room_pass_access(room, token, pass_token):
                    if dirty:
                        write_data(data)
                    return self.send_json(401, {"error": "Password required", "passwordRequired": True})
                if clear_player_disconnect(room, player_param):
                    dirty = True
                if maybe_auto_advance_party_timer(room):
                    dirty = True
                if dirty:
                    write_data(data)
                is_owner = is_valid_owner_token(room, token)
                sanitized = sanitize_room(room, player_param)
            return self.send_json(200, {"ok": True, "isOwner": is_owner, "room": sanitized})

        if pathname.startswith("/api/"):
            return self.send_json(404, {"error": "API route not found"})

        self.serve_static(pathname)

    def do_POST(self):
        pathname, query = self._parsed_url()
        try:
            body = self.read_json_body()
        except Exception as exc:
            return self.send_json(400, {"error": str(exc)})

        if pathname == "/api/rooms":
            owner_name = clean_name(body.get("ownerName"), 40)
            if not owner_name:
                return self.send_json(400, {"error": "Owner name is required"})
            owner_avatar = clean_avatar(body.get("avatar"))

            question_count = normalize_question_count(body.get("questionCount"), DEFAULT_QUESTION_COUNT)
            card_timer_seconds, game_timer_seconds = resolve_room_timers(body)
            timer_mode, timer_seconds = derive_legacy_timer_fields(card_timer_seconds, game_timer_seconds)
            game_mode = normalize_game_mode(body.get("gameMode"), "classic")
            is_public = body["isPublic"] if isinstance(body.get("isPublic"), bool) else False
            raw_password = clean_password(body.get("password"))

            raw_title = body.get("title")
            title = raw_title.strip()[:80] if isinstance(raw_title, str) and raw_title.strip() else DEFAULT_TITLE
            raw_subtitle = body.get("subtitle")
            subtitle = (
                raw_subtitle.strip()[:120]
                if isinstance(raw_subtitle, str) and raw_subtitle.strip()
                else default_subtitle_for_count(question_count)
            )
            anonymous = body["anonymous"] if isinstance(body.get("anonymous"), bool) else True

            initial_friends = dedupe_names(body.get("friends"))
            friends = dedupe_names([owner_name] + initial_friends)

            owner_key = normalize_key(owner_name)
            now = utc_now_iso()

            with LOCK:
                data = read_data()
                sweep_disconnected_players(data)
                code = generate_room_code(data["rooms"])
                owner_token = generate_owner_token()
                has_password = bool(raw_password)
                password_hash = hash_room_password(code, raw_password) if has_password else None
                room = {
                    "code": code,
                    "ownerToken": owner_token,
                    "ownerName": owner_name,
                    "title": title,
                    "subtitle": subtitle,
                    "anonymous": anonymous,
                    "isPublic": is_public,
                    "hasPassword": has_password,
                    "passwordHash": password_hash,
                    "gameMode": game_mode,
                    "radio": default_room_radio(game_mode),
                    "partyPhase": "lobby",
                    "partyRoundIndex": 0,
                    "partyRoundEndsAt": None,
                    "questionCount": question_count,
                    "cardTimerSeconds": card_timer_seconds,
                    "gameTimerSeconds": game_timer_seconds,
                    "timerMode": timer_mode,
                    "timerSeconds": timer_seconds,
                    "timerEndsAt": None,
                    "timerPausedRemainingMs": None,
                    "createdAt": now,
                    "updatedAt": now,
                    "questionIds": select_questions(question_count),
                    "friends": friends,
                    "players": {
                        owner_key: {
                            "key": owner_key,
                            "name": owner_name,
                            "ready": True,
                            "avatar": owner_avatar,
                            "disconnectedAt": None,
                            "createdAt": now,
                            "updatedAt": now,
                            "answers": {},
                        }
                    },
                    "feed": [],
                }
                data["rooms"][code] = room
                write_data(data)
                sanitized = sanitize_room(room, owner_name)
                pass_token_resp = compute_room_pass_token(room) if has_password else None

            resp = {
                "ok": True,
                "code": code,
                "ownerToken": owner_token,
                "room": sanitized,
            }
            if pass_token_resp:
                resp["roomPassToken"] = pass_token_resp
            return self.send_json(201, resp)

        m = RE_ROOM_JOIN.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            player_name = clean_name(body.get("playerName"), 40)
            if not player_name:
                return self.send_json(400, {"error": "Player name is required"})
            incoming_avatar = clean_avatar(body.get("avatar"))

            player_key = normalize_key(player_name)
            now = utc_now_iso()
            token = self._owner_token()

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                is_owner = is_valid_owner_token(room, token)
                if room.get("hasPassword") and room.get("passwordHash"):
                    pwd_provided = "password" in body and body.get("password") is not None
                    if not verify_room_password(room, body.get("password")):
                        if not is_owner or pwd_provided:
                            if swept:
                                write_data(data)
                            return self.send_json(401, {"error": "Incorrect password", "passwordRequired": True})
                players = room.setdefault("players", {})
                existing = players.get(player_key)
                if isinstance(existing, dict):
                    existing["name"] = player_name
                    existing["disconnectedAt"] = None
                    if incoming_avatar:
                        existing["avatar"] = incoming_avatar
                    existing["updatedAt"] = now
                else:
                    players[player_key] = {
                        "key": player_key,
                        "name": player_name,
                        "ready": False,
                        "avatar": incoming_avatar,
                        "disconnectedAt": None,
                        "createdAt": now,
                        "updatedAt": now,
                        "answers": {},
                    }
                existing_friends = room.get("friends") if isinstance(room.get("friends"), list) else []
                room["friends"] = dedupe_names(existing_friends + [player_name])
                room["updatedAt"] = now
                write_data(data)
                resolved_name = players[player_key]["name"]
                sanitized = sanitize_room(room, player_name)
                pass_token_resp = (
                    compute_room_pass_token(room) if (room.get("hasPassword") and room.get("passwordHash")) else None
                )

            resp = {
                "ok": True,
                "playerName": resolved_name,
                "isOwner": is_owner,
                "room": sanitized,
            }
            if pass_token_resp:
                resp["roomPassToken"] = pass_token_resp
            return self.send_json(200, resp)

        m = RE_ROOM_READY.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            player_name = clean_name(body.get("playerName"), 40)
            if not player_name:
                return self.send_json(400, {"error": "Player name is required"})

            player_key = normalize_key(player_name)
            token = self._owner_token()
            pass_token = self._room_pass_token()
            now = utc_now_iso()

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not has_room_pass_access(room, token, pass_token):
                    if swept:
                        write_data(data)
                    return self.send_json(401, {"error": "Password required", "passwordRequired": True})
                players = room.get("players")
                player = players.get(player_key) if isinstance(players, dict) else None
                if not isinstance(player, dict):
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Player not found in room"})

                player["ready"] = bool(body.get("ready"))
                player["disconnectedAt"] = None
                player["updatedAt"] = now
                room["updatedAt"] = now
                write_data(data)
                ready_val = player["ready"]
                sanitized = sanitize_room(room, player.get("name"))

            return self.send_json(200, {"ok": True, "ready": ready_val, "room": sanitized})

        m = RE_ROOM_PROFILE.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            player_name = clean_name(body.get("playerName"), 40)
            if not player_name:
                return self.send_json(400, {"error": "Player name is required"})

            raw_avatar = body.get("avatar")
            next_avatar = None
            if raw_avatar is not None and raw_avatar != "":
                next_avatar = clean_avatar(raw_avatar)
                if not next_avatar:
                    return self.send_json(
                        400,
                        {"error": "Invalid avatar image (must be PNG/WebP data URL under 35KB)"},
                    )

            player_key = normalize_key(player_name)
            token = self._owner_token()
            pass_token = self._room_pass_token()
            now = utc_now_iso()

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not has_room_pass_access(room, token, pass_token):
                    if swept:
                        write_data(data)
                    return self.send_json(401, {"error": "Password required", "passwordRequired": True})
                players = room.get("players")
                player = players.get(player_key) if isinstance(players, dict) else None
                if not isinstance(player, dict):
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Player not found in room"})

                player["avatar"] = next_avatar
                player["disconnectedAt"] = None
                player["updatedAt"] = now
                room["updatedAt"] = now
                write_data(data)
                sanitized = sanitize_room(room, player.get("name"))

            return self.send_json(200, {"ok": True, "avatar": next_avatar, "room": sanitized})

        m = RE_ROOM_DISCONNECT.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            player_name = clean_name(body.get("playerName"), 40)
            if not player_name:
                return self.send_json(400, {"error": "Player name is required"})

            player_key = normalize_key(player_name)
            body_owner_tok = body.get("ownerToken").strip() if isinstance(body.get("ownerToken"), str) else ""
            body_pass_tok = body.get("roomPassToken").strip() if isinstance(body.get("roomPassToken"), str) else ""
            token = self._owner_token() or body_owner_tok
            pass_token = self._room_pass_token() or body_pass_tok

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not has_room_pass_access(room, token, pass_token):
                    if swept:
                        write_data(data)
                    return self.send_json(401, {"error": "Password required", "passwordRequired": True})
                players = room.get("players")
                player = players.get(player_key) if isinstance(players, dict) else None
                if isinstance(player, dict):
                    disc_ms = utc_now_ms()
                    player["disconnectedAt"] = disc_ms
                    room["updatedAt"] = utc_now_iso()
                    write_data(data)
                    return self.send_json(200, {"ok": True, "disconnectedAt": disc_ms})
                if swept:
                    write_data(data)
            return self.send_json(200, {"ok": True, "disconnectedAt": None})

        m = RE_ROOM_LEAVE.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            player_name = clean_name(body.get("playerName"), 40)
            if not player_name:
                return self.send_json(400, {"error": "Player name is required"})

            player_key = normalize_key(player_name)
            token = self._owner_token()
            pass_token = self._room_pass_token()

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not has_room_pass_access(room, token, pass_token):
                    if swept:
                        write_data(data)
                    return self.send_json(401, {"error": "Password required", "passwordRequired": True})

                players = room.get("players")
                if isinstance(players, dict) and player_key in players:
                    del players[player_key]
                if isinstance(room.get("feed"), list):
                    room["feed"] = [
                        item
                        for item in room["feed"]
                        if not (isinstance(item, dict) and item.get("voterKey") == player_key)
                    ]

                remaining_players = (
                    [p for p in players.values() if isinstance(p, dict)]
                    if isinstance(players, dict)
                    else []
                )
                if len(remaining_players) == 0:
                    data["rooms"].pop(code, None)
                    write_data(data)
                    return self.send_json(200, {"ok": True, "deleted": True})

                maybe_auto_advance_party_timer(room)
                check_party_all_voted(room)
                room["updatedAt"] = utc_now_iso()
                write_data(data)
                sanitized = sanitize_room(room, None)

            return self.send_json(200, {"ok": True, "deleted": False, "room": sanitized})

        m = RE_ROOM_VOTE.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            player_name = clean_name(body.get("playerName"), 40)
            if not player_name:
                return self.send_json(400, {"error": "Player name is required"})
            question_id = str(body.get("questionId") or "").strip()
            target = "" if body.get("target") is None else clean_name(body.get("target"), 50)
            add_to_roster = bool(body.get("addToRoster"))

            player_key = normalize_key(player_name)
            now = utc_now_iso()
            token = self._owner_token()
            pass_token = self._room_pass_token()

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not has_room_pass_access(room, token, pass_token):
                    if swept:
                        write_data(data)
                    return self.send_json(401, {"error": "Password required", "passwordRequired": True})
                question_ids = room.get("questionIds") if isinstance(room.get("questionIds"), list) else []
                if question_id not in question_ids:
                    if swept:
                        write_data(data)
                    return self.send_json(400, {"error": "Question is not in this room deck"})

                _, vote_game_timer_sec = resolve_room_timers(room)
                raw_ends_at = room.get("timerEndsAt")
                if (
                    vote_game_timer_sec > 0
                    and not isinstance(raw_ends_at, bool)
                    and isinstance(raw_ends_at, (int, float))
                    and math.isfinite(raw_ends_at)
                    and utc_now_ms() >= raw_ends_at
                ):
                    if swept:
                        write_data(data)
                    return self.send_json(400, {"error": "Time's up!"})

                players = room.setdefault("players", {})
                player = players.get(player_key)
                if not isinstance(player, dict):
                    player = {
                        "key": player_key,
                        "name": player_name,
                        "ready": False,
                        "avatar": None,
                        "disconnectedAt": None,
                        "createdAt": now,
                        "updatedAt": now,
                        "answers": {},
                    }
                    players[player_key] = player
                    existing_friends = room.get("friends") if isinstance(room.get("friends"), list) else []
                    room["friends"] = dedupe_names(existing_friends + [player_name])
                else:
                    player["name"] = player_name
                    player["disconnectedAt"] = None
                    player["updatedAt"] = now
                    if not isinstance(player.get("answers"), dict):
                        player["answers"] = {}

                current_feed = room.get("feed") if isinstance(room.get("feed"), list) else []
                filtered_feed = [
                    item
                    for item in current_feed
                    if not (
                        isinstance(item, dict)
                        and item.get("voterKey") == player_key
                        and item.get("questionId") == question_id
                    )
                ]

                if not target:
                    player["answers"].pop(question_id, None)
                    room["feed"] = filtered_feed
                else:
                    player["answers"][question_id] = target
                    filtered_feed.insert(
                        0,
                        {
                            "id": generate_feed_id(),
                            "questionId": question_id,
                            "target": target,
                            "voterKey": player_key,
                            "voterName": player["name"],
                            "createdAt": now,
                        },
                    )
                    room["feed"] = filtered_feed[:FEED_LIMIT]
                    if add_to_roster:
                        existing_friends = room.get("friends") if isinstance(room.get("friends"), list) else []
                        room["friends"] = dedupe_names(existing_friends + [target])

                maybe_auto_advance_party_timer(room)
                check_party_all_voted(room)

                room["updatedAt"] = now
                write_data(data)
                answered_count = len(player["answers"])
                sanitized = sanitize_room(room, player["name"])

            return self.send_json(
                200,
                {
                    "ok": True,
                    "answeredCount": answered_count,
                    "room": sanitized,
                },
            )

        m = RE_ROOM_PARTY.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            token = self._owner_token()
            viewer_param = self._query_param(query, "player")
            raw_action = body.get("action")
            action = raw_action.strip().lower() if isinstance(raw_action, str) else ""

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not is_valid_owner_token(room, token):
                    if swept:
                        write_data(data)
                    return self.send_json(403, {"error": "Owner authentication required"})
                if action not in VALID_PARTY_ACTIONS:
                    if swept:
                        write_data(data)
                    return self.send_json(400, {"error": "Invalid party action"})

                question_ids = room.get("questionIds") if isinstance(room.get("questionIds"), list) else []
                card_timer_seconds, game_timer_seconds = resolve_room_timers(room)
                now_ms = utc_now_ms()

                if action == "start":
                    reset_players_ready(room)
                    room["partyRoundIndex"] = 0
                    if len(question_ids) > 0:
                        room["partyPhase"] = "voting"
                        room["partyRoundEndsAt"] = (
                            now_ms + card_timer_seconds * 1000
                            if card_timer_seconds > 0
                            else None
                        )
                        if (
                            game_timer_seconds > 0
                            and not room.get("timerEndsAt")
                            and not room.get("timerPausedRemainingMs")
                        ):
                            room["timerEndsAt"] = now_ms + game_timer_seconds * 1000
                    else:
                        room["partyPhase"] = "finished"
                        room["partyRoundEndsAt"] = None
                elif action == "reveal":
                    room["partyPhase"] = "reveal"
                    room["partyRoundEndsAt"] = None
                elif action == "next":
                    raw_idx = room.get("partyRoundIndex")
                    cur_idx = (
                        int(math.floor(raw_idx))
                        if not isinstance(raw_idx, bool)
                        and isinstance(raw_idx, (int, float))
                        and math.isfinite(raw_idx)
                        and raw_idx >= 0
                        else 0
                    )
                    next_idx = cur_idx + 1
                    room["partyRoundIndex"] = next_idx
                    if next_idx < len(question_ids):
                        room["partyPhase"] = "voting"
                        room["partyRoundEndsAt"] = (
                            now_ms + card_timer_seconds * 1000
                            if card_timer_seconds > 0
                            else None
                        )
                    else:
                        room["partyPhase"] = "finished"
                        room["partyRoundEndsAt"] = None
                elif action == "finish":
                    room["partyPhase"] = "finished"
                    room["partyRoundEndsAt"] = None
                elif action == "reset_lobby":
                    reset_players_ready(room)
                    room["partyPhase"] = "lobby"
                    room["partyRoundIndex"] = 0
                    room["partyRoundEndsAt"] = None
                    room["timerEndsAt"] = None
                    room["timerPausedRemainingMs"] = None

                viewer = viewer_param or clean_name(body.get("playerName"), 40) or room.get("ownerName")
                clear_player_disconnect(room, viewer)
                room["updatedAt"] = utc_now_iso()
                write_data(data)
                sanitized = sanitize_room(room, viewer)

            return self.send_json(200, {"ok": True, "room": sanitized})

        m = RE_ROOM_REROLL.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            token = self._owner_token()
            viewer_param = self._query_param(query, "player")
            now = utc_now_iso()

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not is_valid_owner_token(room, token):
                    if swept:
                        write_data(data)
                    return self.send_json(403, {"error": "Owner authentication required"})

                existing_qids = room.get("questionIds") if isinstance(room.get("questionIds"), list) else []
                current_count = normalize_question_count(
                    room.get("questionCount"),
                    len(existing_qids) or DEFAULT_QUESTION_COUNT,
                )
                next_count = (
                    normalize_question_count(body.get("questionCount"), current_count)
                    if "questionCount" in body and body.get("questionCount") is not None
                    else current_count
                )

                room["questionCount"] = next_count
                room["questionIds"] = select_questions(next_count)
                room["timerEndsAt"] = None
                room["timerPausedRemainingMs"] = None
                room["partyPhase"] = "lobby"
                room["partyRoundIndex"] = 0
                room["partyRoundEndsAt"] = None
                room["radio"] = normalize_room_radio(room.get("radio"), normalize_game_mode(room.get("gameMode"), "classic"))
                if not room.get("subtitle") or AUTO_SUBTITLE_RE.match(str(room.get("subtitle"))):
                    room["subtitle"] = default_subtitle_for_count(next_count)
                room["feed"] = []
                players = room.get("players")
                owner_key = normalize_key(room.get("ownerName", ""))
                if isinstance(players, dict):
                    for pkey, player in players.items():
                        if isinstance(player, dict):
                            player["answers"] = {}
                            player["ready"] = (pkey == owner_key)
                            player["updatedAt"] = now
                viewer = viewer_param or clean_name(body.get("playerName"), 40) or room.get("ownerName")
                clear_player_disconnect(room, viewer)
                room["updatedAt"] = now
                write_data(data)
                sanitized = sanitize_room(room, viewer)

            return self.send_json(200, {"ok": True, "room": sanitized})

        m = RE_ROOM_RADIO.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            action = str(body.get("action") or "").strip().lower()
            if action not in VALID_RADIO_ACTIONS:
                return self.send_json(400, {"error": "Invalid radio action"})
            req_track_id = body.get("trackId")
            token = self._owner_token()
            pass_token = self._room_pass_token()
            viewer_param = self._query_param(query, "player")

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not has_room_pass_access(room, token, pass_token):
                    if swept:
                        write_data(data)
                    return self.send_json(401, {"error": "Password required", "passwordRequired": True})

                gm = normalize_game_mode(room.get("gameMode"), "classic")
                tracks = radio_tracks_for_mode(gm)
                cur = normalize_room_radio(room.get("radio"), gm)
                now_ms = utc_now_ms()
                cur_pos = (
                    cur["positionSec"]
                    if cur["paused"]
                    else cur["positionSec"] + max(0.0, (now_ms - cur["updatedAt"]) / 1000.0)
                )
                nxt = dict(cur)
                nxt["updatedAt"] = now_ms
                nxt["seq"] = cur["seq"] + 1

                if action in ("next", "prev", "ended"):
                    if (
                        isinstance(req_track_id, str)
                        and req_track_id in tracks
                        and (req_track_id != cur["trackId"] or len(tracks) <= 1)
                    ):
                        nxt["trackId"] = req_track_id
                    else:
                        nxt["trackId"] = pick_adjacent_radio_track(
                            tracks, cur["trackId"], "prev" if action == "prev" else "next", cur["shuffle"]
                        )
                    nxt["paused"] = False
                    nxt["positionSec"] = 0.0
                    nxt["reason"] = "ended" if action == "ended" else "skip"
                elif action == "toggle_pause":
                    nxt["paused"] = not cur["paused"]
                    nxt["positionSec"] = cur_pos
                    nxt["reason"] = "toggle"
                elif action == "toggle_shuffle":
                    nxt["shuffle"] = not cur["shuffle"]
                    nxt["positionSec"] = cur_pos
                    nxt["reason"] = "shuffle"

                room["radio"] = nxt
                viewer = viewer_param or clean_name(body.get("playerName"), 40) or room.get("ownerName")
                clear_player_disconnect(room, viewer)
                room["updatedAt"] = utc_now_iso()
                write_data(data)
                sanitized = sanitize_room(room, viewer)

            return self.send_json(200, {"ok": True, "room": sanitized})

        return self.send_json(404, {"error": "API route not found"})

    def do_PATCH(self):
        pathname, query = self._parsed_url()
        try:
            body = self.read_json_body()
        except Exception as exc:
            return self.send_json(400, {"error": str(exc)})

        m = RE_ROOM_SETTINGS.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            token = self._owner_token()
            viewer_param = self._query_param(query, "player")

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not is_valid_owner_token(room, token):
                    if swept:
                        write_data(data)
                    return self.send_json(403, {"error": "Owner authentication required"})

                if isinstance(body.get("anonymous"), bool):
                    room["anonymous"] = body["anonymous"]
                if isinstance(body.get("isPublic"), bool):
                    room["isPublic"] = body["isPublic"]
                if "password" in body:
                    next_pwd = "" if body.get("password") is None else clean_password(body.get("password"))
                    if not next_pwd:
                        room["hasPassword"] = False
                        room["passwordHash"] = None
                    else:
                        room["hasPassword"] = True
                        room["passwordHash"] = hash_room_password(room.get("code") or code, next_pwd)
                raw_game_mode = body.get("gameMode")
                if isinstance(raw_game_mode, str) and raw_game_mode.strip().lower() in VALID_GAME_MODES:
                    prev_game_mode = normalize_game_mode(room.get("gameMode"), "classic")
                    next_game_mode = normalize_game_mode(raw_game_mode, prev_game_mode)
                    room["gameMode"] = next_game_mode
                    if next_game_mode != prev_game_mode:
                        room["partyPhase"] = "lobby"
                        room["partyRoundIndex"] = 0
                        room["partyRoundEndsAt"] = None
                if isinstance(body.get("title"), str) and body["title"].strip():
                    room["title"] = body["title"].strip()[:80]
                if isinstance(body.get("subtitle"), str):
                    room["subtitle"] = body["subtitle"].strip()[:120]
                if isinstance(body.get("friends"), list):
                    room["friends"] = dedupe_names(body["friends"])

                prev_card_timer_seconds, prev_game_timer_seconds = resolve_room_timers(room)
                next_card_timer_seconds = prev_card_timer_seconds
                next_game_timer_seconds = prev_game_timer_seconds
                game_timer_config_changed = False

                has_card_timer_param = "cardTimerSeconds" in body and body.get("cardTimerSeconds") is not None
                has_game_timer_param = "gameTimerSeconds" in body and body.get("gameTimerSeconds") is not None

                raw_mode = body.get("timerMode")
                raw_secs = body.get("timerSeconds")
                has_legacy_mode = isinstance(raw_mode, str) and raw_mode.strip().lower() in VALID_TIMER_MODES
                has_legacy_secs = "timerSeconds" in body and raw_secs is not None and raw_secs != ""

                if has_card_timer_param or has_game_timer_param:
                    if has_card_timer_param:
                        next_card_timer_seconds = normalize_card_timer_seconds(body.get("cardTimerSeconds"), 0)
                    if has_game_timer_param:
                        parsed_game = normalize_game_timer_seconds(body.get("gameTimerSeconds"), 0)
                        if parsed_game != next_game_timer_seconds:
                            game_timer_config_changed = True
                        next_game_timer_seconds = parsed_game
                elif has_legacy_mode or has_legacy_secs:
                    prev_legacy_mode, _ = derive_legacy_timer_fields(prev_card_timer_seconds, prev_game_timer_seconds)
                    next_legacy_mode = normalize_timer_mode(raw_mode, prev_legacy_mode) if has_legacy_mode else prev_legacy_mode
                    if next_legacy_mode == "none":
                        next_card_timer_seconds = 0
                        if next_game_timer_seconds != 0:
                            game_timer_config_changed = True
                        next_game_timer_seconds = 0
                    elif next_legacy_mode == "per_question":
                        use_secs = raw_secs if has_legacy_secs else (prev_card_timer_seconds or DEFAULT_PER_QUESTION_SECONDS)
                        next_card_timer_seconds = normalize_card_timer_seconds(
                            normalize_timer_seconds("per_question", use_secs, prev_card_timer_seconds or DEFAULT_PER_QUESTION_SECONDS),
                            DEFAULT_PER_QUESTION_SECONDS,
                        )
                        if next_game_timer_seconds != 0:
                            game_timer_config_changed = True
                        next_game_timer_seconds = 0
                    elif next_legacy_mode == "total":
                        use_secs = raw_secs if has_legacy_secs else (prev_game_timer_seconds or DEFAULT_TOTAL_GAME_SECONDS)
                        parsed_game = normalize_game_timer_seconds(
                            normalize_timer_seconds("total", use_secs, prev_game_timer_seconds or DEFAULT_TOTAL_GAME_SECONDS),
                            DEFAULT_TOTAL_GAME_SECONDS,
                        )
                        next_card_timer_seconds = 0
                        if parsed_game != next_game_timer_seconds:
                            game_timer_config_changed = True
                        next_game_timer_seconds = parsed_game

                room["cardTimerSeconds"] = next_card_timer_seconds
                room["gameTimerSeconds"] = next_game_timer_seconds
                if room["gameTimerSeconds"] <= 0 or game_timer_config_changed:
                    room["timerEndsAt"] = None
                    room["timerPausedRemainingMs"] = None

                raw_action = body.get("timerAction")
                if isinstance(raw_action, str):
                    action = raw_action.strip().lower()
                    now_ms = utc_now_ms()
                    if action == "reset":
                        room["timerEndsAt"] = None
                        room["timerPausedRemainingMs"] = None
                    elif action == "start" and room.get("gameTimerSeconds", 0) > 0:
                        paused_ms = room.get("timerPausedRemainingMs")
                        ends_at = room.get("timerEndsAt")
                        if (
                            not isinstance(paused_ms, bool)
                            and isinstance(paused_ms, (int, float))
                            and paused_ms > 0
                        ):
                            room["timerEndsAt"] = now_ms + int(round(paused_ms))
                            room["timerPausedRemainingMs"] = None
                        elif not (
                            not isinstance(ends_at, bool)
                            and isinstance(ends_at, (int, float))
                            and ends_at > now_ms
                        ):
                            room["timerEndsAt"] = now_ms + int(room["gameTimerSeconds"]) * 1000
                            room["timerPausedRemainingMs"] = None
                    elif action == "pause" and room.get("gameTimerSeconds", 0) > 0:
                        ends_at = room.get("timerEndsAt")
                        if (
                            not isinstance(ends_at, bool)
                            and isinstance(ends_at, (int, float))
                            and ends_at > now_ms
                        ):
                            room["timerPausedRemainingMs"] = max(0, int(round(ends_at - now_ms)))
                            room["timerEndsAt"] = None
                    elif action == "extend":
                        raw_ext = body.get("extendSeconds")
                        extend_seconds = DEFAULT_EXTEND_SECONDS
                        if raw_ext is not None and raw_ext != "" and not isinstance(raw_ext, (bool, dict, list)):
                            try:
                                ext_num = float(raw_ext)
                                if math.isfinite(ext_num) and ext_num > 0:
                                    extend_seconds = max(1, min(MAX_GAME_TIMER_SECONDS, int(round(ext_num))))
                            except (TypeError, ValueError):
                                pass
                        if room.get("gameTimerSeconds", 0) <= 0:
                            room["gameTimerSeconds"] = normalize_game_timer_seconds(extend_seconds, DEFAULT_EXTEND_SECONDS)
                        ends_at = room.get("timerEndsAt")
                        paused_ms = room.get("timerPausedRemainingMs")
                        if (
                            not isinstance(ends_at, bool)
                            and isinstance(ends_at, (int, float))
                            and math.isfinite(ends_at)
                        ):
                            base_ms = max(now_ms, int(round(ends_at)))
                        elif (
                            not isinstance(paused_ms, bool)
                            and isinstance(paused_ms, (int, float))
                            and math.isfinite(paused_ms)
                            and paused_ms > 0
                        ):
                            base_ms = now_ms + int(round(paused_ms))
                        else:
                            base_ms = now_ms
                        room["timerEndsAt"] = base_ms + extend_seconds * 1000
                        room["timerPausedRemainingMs"] = None
                    elif action == "disable_game_timer":
                        room["gameTimerSeconds"] = 0
                        room["timerEndsAt"] = None
                        room["timerPausedRemainingMs"] = None

                derived_mode, derived_secs = derive_legacy_timer_fields(
                    room.get("cardTimerSeconds", 0), room.get("gameTimerSeconds", 0)
                )
                room["timerMode"] = derived_mode
                room["timerSeconds"] = derived_secs

                viewer = viewer_param or clean_name(body.get("playerName"), 40) or room.get("ownerName")
                clear_player_disconnect(room, viewer)
                room["updatedAt"] = utc_now_iso()
                write_data(data)
                sanitized = sanitize_room(room, viewer)
                pass_token_resp = (
                    compute_room_pass_token(room) if (room.get("hasPassword") and room.get("passwordHash")) else None
                )

            resp = {"ok": True, "room": sanitized}
            if pass_token_resp:
                resp["roomPassToken"] = pass_token_resp
            return self.send_json(200, resp)

        return self.send_json(404, {"error": "API route not found"})

    def do_DELETE(self):
        pathname, query = self._parsed_url()

        m = RE_ROOM_PLAYER.match(pathname)
        if m:
            code = normalize_code(m.group(1))
            player_key = normalize_key(unquote(m.group(2)))
            token = self._owner_token()
            viewer_param = self._query_param(query, "player")

            with LOCK:
                data = read_data()
                swept = sweep_disconnected_players(data)
                room = data["rooms"].get(code)
                if not room:
                    if swept:
                        write_data(data)
                    return self.send_json(404, {"error": "Room not found"})
                if not is_valid_owner_token(room, token):
                    if swept:
                        write_data(data)
                    return self.send_json(403, {"error": "Owner authentication required"})

                players = room.get("players")
                if isinstance(players, dict) and player_key in players:
                    del players[player_key]
                if isinstance(room.get("feed"), list):
                    room["feed"] = [
                        item
                        for item in room["feed"]
                        if not (isinstance(item, dict) and item.get("voterKey") == player_key)
                    ]

                remaining_players = (
                    [p for p in players.values() if isinstance(p, dict)]
                    if isinstance(players, dict)
                    else []
                )
                if len(remaining_players) == 0:
                    data["rooms"].pop(code, None)
                    write_data(data)
                    return self.send_json(200, {"ok": True, "deleted": True})

                room["updatedAt"] = utc_now_iso()
                write_data(data)
                viewer = viewer_param or room.get("ownerName")
                sanitized = sanitize_room(room, viewer)

            return self.send_json(200, {"ok": True, "deleted": False, "room": sanitized})

        return self.send_json(404, {"error": "API route not found"})


def get_lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return None


def _periodic_sweep_loop():
    while True:
        time.sleep(SWEEP_INTERVAL_SECONDS)
        try:
            with LOCK:
                data = read_data()
                if sweep_disconnected_players(data):
                    write_data(data)
        except Exception:
            pass


if __name__ == "__main__":
    ensure_data_file()
    sweeper = threading.Thread(target=_periodic_sweep_loop, daemon=True)
    sweeper.start()
    httpd = ThreadingHTTPServer((HOST, PORT), SurveyHandler)
    print("\nMost Likely To Room Server running (Python fallback server)!")
    print(f"   Local:   http://localhost:{PORT}")
    lan_ip = get_lan_ip()
    if lan_ip:
        print(f"   Network: http://{lan_ip}:{PORT}  (share with friends on the same Wi-Fi)")
    print(f"   Data:    {DATA_FILE}\n")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        httpd.server_close()
