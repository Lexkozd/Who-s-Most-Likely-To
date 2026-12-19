const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const DATA_DIR = path.resolve(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'rooms-data.json');

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;
const FEED_LIMIT = 500;
const DEFAULT_QUESTION_COUNT = 60;
const MIN_QUESTION_COUNT = 1;
const MAX_QUESTION_COUNT = 300;
const VALID_TIMER_MODES = new Set(['none', 'per_question', 'total']);
const VALID_GAME_MODES = new Set(['classic', 'party']);
const VALID_PARTY_PHASES = new Set(['lobby', 'voting', 'reveal', 'finished']);
const VALID_PARTY_ACTIONS = new Set(['start', 'reveal', 'next', 'finish', 'reset_lobby']);
const DEFAULT_PER_QUESTION_SECONDS = 15;
const DEFAULT_TOTAL_GAME_SECONDS = 600;
const MIN_TIMER_SECONDS = 1;
const MAX_PER_QUESTION_SECONDS = 3600;
const MAX_TOTAL_GAME_SECONDS = 10800;
const MIN_CARD_TIMER_SECONDS = 1;
const MAX_CARD_TIMER_SECONDS = 300;
const MIN_GAME_TIMER_SECONDS = 1;
const MAX_GAME_TIMER_SECONDS = 7200;
const DEFAULT_EXTEND_SECONDS = 120;
const DISCONNECT_GRACE_MS = 60000;
const SWEEP_INTERVAL_MS = 15000;
const MAX_AVATAR_BYTES = 35 * 1024;
const AVATAR_DATA_URL_RE = /^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/;

// Exact 1-based inclusive question ID ranges for the 8 categories in public/questions.js
const CATEGORY_RANGES = [
  [1, 40],
  [41, 80],
  [81, 115],
  [116, 155],
  [156, 195],
  [196, 230],
  [231, 265],
  [266, 300]
];

const DEFAULT_TITLE = 'Who Is Most Likely To…';
const AUTO_SUBTITLE_RE = /^\d+ Preselected Questions · /;

function defaultSubtitleForCount(count) {
  const n = normalizeQuestionCount(count, DEFAULT_QUESTION_COUNT);
  if (n % CATEGORY_RANGES.length === 0) {
    const perCat = n / CATEGORY_RANGES.length;
    const minCatLen = Math.min(...CATEGORY_RANGES.map(([s, e]) => e - s + 1));
    if (perCat <= minCatLen) {
      return `${n} Preselected Questions · ${perCat} per Category`;
    }
  }
  if (n === MAX_QUESTION_COUNT) {
    return `${n} Preselected Questions · All 8 Categories`;
  }
  return `${n} Preselected Questions · Balanced Across 8 Categories`;
}

function normalizeQuestionCount(raw, fallback = DEFAULT_QUESTION_COUNT) {
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') {
    return fallback;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(MIN_QUESTION_COUNT, Math.min(MAX_QUESTION_COUNT, Math.round(num)));
}

function normalizeTimerMode(raw, fallback = 'none') {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().toLowerCase();
  return VALID_TIMER_MODES.has(cleaned) ? cleaned : fallback;
}

function normalizeGameMode(raw, fallback = 'classic') {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().toLowerCase();
  return VALID_GAME_MODES.has(cleaned) ? cleaned : fallback;
}

function normalizePartyPhase(raw, fallback = 'lobby') {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().toLowerCase();
  return VALID_PARTY_PHASES.has(cleaned) ? cleaned : fallback;
}

function cleanPassword(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, 64);
}

function hashRoomPassword(code, password) {
  const cleanPwd = cleanPassword(password);
  return crypto.createHash('sha256').update(`${code}:${cleanPwd}`, 'utf8').digest('hex');
}

function verifyRoomPassword(room, password) {
  if (!room || !room.hasPassword || !room.passwordHash) return true;
  const cleanPwd = cleanPassword(password);
  if (!cleanPwd) return false;
  const candidate = hashRoomPassword(room.code, cleanPwd);
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(String(room.passwordHash), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function computeRoomPassToken(room) {
  const secret = (room && (room.ownerToken || room.code)) || 'mlt';
  const payload = `pass:${room.code}:${room.passwordHash || ''}`;
  return crypto.createHmac('sha256', String(secret)).update(payload, 'utf8').digest('hex');
}

function isValidRoomPassToken(room, token) {
  if (!room || !room.hasPassword || !room.passwordHash) return true;
  if (typeof token !== 'string' || !token) return false;
  const expected = computeRoomPassToken(room);
  const a = Buffer.from(token, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function normalizeTimerSeconds(mode, raw, fallback) {
  if (mode === 'none') return 0;
  const defaultSec = mode === 'per_question' ? DEFAULT_PER_QUESTION_SECONDS : DEFAULT_TOTAL_GAME_SECONDS;
  const maxSec = mode === 'per_question' ? MAX_PER_QUESTION_SECONDS : MAX_TOTAL_GAME_SECONDS;
  const fb = typeof fallback === 'number' && Number.isFinite(fallback) && fallback >= MIN_TIMER_SECONDS
    ? Math.min(maxSec, Math.round(fallback))
    : defaultSec;
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') {
    return fb;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return fb;
  return Math.max(MIN_TIMER_SECONDS, Math.min(maxSec, Math.round(num)));
}

function normalizeCardTimerSeconds(raw, fallback = 0) {
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean' || typeof raw === 'object') {
    return fallback;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  if (num <= 0) return 0;
  return Math.max(MIN_CARD_TIMER_SECONDS, Math.min(MAX_CARD_TIMER_SECONDS, Math.round(num)));
}

function normalizeGameTimerSeconds(raw, fallback = 0) {
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean' || typeof raw === 'object') {
    return fallback;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  if (num <= 0) return 0;
  return Math.max(MIN_GAME_TIMER_SECONDS, Math.min(MAX_GAME_TIMER_SECONDS, Math.round(num)));
}

function deriveLegacyTimerFields(cardTimerSeconds, gameTimerSeconds) {
  const card = normalizeCardTimerSeconds(cardTimerSeconds, 0);
  const game = normalizeGameTimerSeconds(gameTimerSeconds, 0);
  if (game > 0) return { timerMode: 'total', timerSeconds: game };
  if (card > 0) return { timerMode: 'per_question', timerSeconds: card };
  return { timerMode: 'none', timerSeconds: 0 };
}

function resolveRoomTimers(obj) {
  if (!obj || typeof obj !== 'object') {
    return { cardTimerSeconds: 0, gameTimerSeconds: 0 };
  }
  const hasCard = obj.cardTimerSeconds !== undefined && obj.cardTimerSeconds !== null;
  const hasGame = obj.gameTimerSeconds !== undefined && obj.gameTimerSeconds !== null;
  if (hasCard || hasGame) {
    return {
      cardTimerSeconds: hasCard ? normalizeCardTimerSeconds(obj.cardTimerSeconds, 0) : 0,
      gameTimerSeconds: hasGame ? normalizeGameTimerSeconds(obj.gameTimerSeconds, 0) : 0
    };
  }
  const legacyMode = normalizeTimerMode(obj.timerMode, 'none');
  const legacySec = legacyMode === 'none' ? 0 : normalizeTimerSeconds(legacyMode, obj.timerSeconds);
  if (legacyMode === 'per_question') {
    return {
      cardTimerSeconds: normalizeCardTimerSeconds(legacySec, 0),
      gameTimerSeconds: 0
    };
  }
  if (legacyMode === 'total') {
    return {
      cardTimerSeconds: 0,
      gameTimerSeconds: normalizeGameTimerSeconds(legacySec, 0)
    };
  }
  return { cardTimerSeconds: 0, gameTimerSeconds: 0 };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg'
};

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify({ rooms: {} }, null, 2), 'utf8');
  }
}

function readData() {
  ensureDataFile();
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.rooms && typeof parsed.rooms === 'object' && !Array.isArray(parsed.rooms)) {
      return { rooms: parsed.rooms };
    }
    return { rooms: {} };
  } catch (err) {
    console.error('Error reading rooms-data.json, returning empty store:', err);
    return { rooms: {} };
  }
}

function writeData(data) {
  ensureDataFile();
  const tmpFile = DATA_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
}

function randomInt(max) {
  if (typeof crypto.randomInt === 'function') {
    return crypto.randomInt(0, max);
  }
  return crypto.randomBytes(4).readUInt32BE(0) % max;
}

function shuffleArray(items) {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

function selectQuestions(count = DEFAULT_QUESTION_COUNT) {
  const targetCount = normalizeQuestionCount(count, DEFAULT_QUESTION_COUNT);
  const pools = CATEGORY_RANGES.map(([start, end]) => {
    const pool = [];
    for (let i = start; i <= end; i += 1) {
      pool.push('q' + String(i).padStart(3, '0'));
    }
    return shuffleArray(pool);
  });

  const base = Math.floor(targetCount / pools.length);
  const takes = pools.map((pool) => Math.min(base, pool.length));
  let assigned = takes.reduce((sum, n) => sum + n, 0);
  let remaining = targetCount - assigned;

  while (remaining > 0) {
    const available = [];
    for (let i = 0; i < pools.length; i += 1) {
      if (takes[i] < pools[i].length) {
        available.push(i);
      }
    }
    if (!available.length) break;
    shuffleArray(available);
    for (const idx of available) {
      if (remaining <= 0) break;
      takes[idx] += 1;
      remaining -= 1;
    }
  }

  const selected = [];
  for (let i = 0; i < pools.length; i += 1) {
    if (takes[i] > 0) {
      selected.push(...pools[i].slice(0, takes[i]));
    }
  }
  return shuffleArray(selected);
}

function generateDeck(count = DEFAULT_QUESTION_COUNT) {
  return selectQuestions(count);
}

function generateRoomCode(existingRooms) {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    let code = '';
    for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
      code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
    }
    if (!existingRooms[code]) {
      return code;
    }
  }
  throw new Error('Could not generate unique room code');
}

function generateOwnerToken() {
  return crypto.randomBytes(24).toString('hex');
}

function generateFeedId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
}

function normalizeKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function cleanName(name, maxLen = 40) {
  if (name == null || typeof name === 'boolean' || typeof name === 'object') return '';
  return String(name).trim().slice(0, maxLen);
}

function cleanAvatar(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_AVATAR_BYTES) return null;
  if (!AVATAR_DATA_URL_RE.test(trimmed)) return null;
  return trimmed;
}

function clearPlayerDisconnect(room, playerName) {
  if (!room || !playerName || !room.players || typeof room.players !== 'object') return false;
  const key = normalizeKey(playerName);
  const player = key ? room.players[key] : null;
  if (player && typeof player === 'object' && player.disconnectedAt != null) {
    player.disconnectedAt = null;
    return true;
  }
  return false;
}

function resetPlayersReady(room) {
  if (!room || !room.players || typeof room.players !== 'object') return;
  for (const player of Object.values(room.players)) {
    if (player && typeof player === 'object') {
      player.ready = false;
    }
  }
}

function sweepDisconnectedPlayers(data) {
  if (!data || !data.rooms || typeof data.rooms !== 'object') return false;
  const nowMs = Date.now();
  const nowIso = new Date().toISOString();
  let changed = false;

  for (const [code, room] of Object.entries(data.rooms)) {
    if (!room || typeof room !== 'object') continue;
    const playersObj = room.players && typeof room.players === 'object' ? room.players : {};
    const expiredKeys = [];
    for (const [pKey, player] of Object.entries(playersObj)) {
      if (!player || typeof player !== 'object') continue;
      if (
        typeof player.disconnectedAt === 'number' &&
        Number.isFinite(player.disconnectedAt) &&
        nowMs - player.disconnectedAt >= DISCONNECT_GRACE_MS
      ) {
        expiredKeys.push(pKey);
      }
    }
    if (!expiredKeys.length) continue;

    changed = true;
    const expiredSet = new Set(expiredKeys);
    for (const pKey of expiredKeys) {
      delete playersObj[pKey];
    }
    if (Array.isArray(room.feed)) {
      room.feed = room.feed.filter((item) => !(item && expiredSet.has(item.voterKey)));
    }

    const remaining = Object.values(playersObj).filter((p) => p && typeof p === 'object');
    if (remaining.length === 0) {
      delete data.rooms[code];
    } else {
      maybeAutoAdvancePartyTimer(room);
      checkPartyAllVoted(room);
      room.updatedAt = nowIso;
    }
  }
  return changed;
}

function normalizeCode(raw) {
  try {
    return decodeURIComponent(String(raw || '')).trim().toUpperCase();
  } catch {
    return String(raw || '').trim().toUpperCase();
  }
}

function dedupeNames(input) {
  let list = [];
  if (Array.isArray(input)) {
    list = input;
  } else if (typeof input === 'string') {
    list = input.split(/[,\n]+/);
  }
  const seen = new Set();
  const clean = [];
  for (const item of list) {
    const trimmed = cleanName(item, 40);
    if (!trimmed) continue;
    const key = normalizeKey(trimmed);
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(trimmed);
    }
  }
  return clean;
}

function isValidOwnerToken(room, token) {
  if (!room || typeof room.ownerToken !== 'string' || !room.ownerToken) return false;
  if (typeof token !== 'string' || !token) return false;
  const a = Buffer.from(token, 'utf8');
  const b = Buffer.from(room.ownerToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getOwnerTokenHeader(req) {
  const raw = req.headers['x-owner-token'];
  if (Array.isArray(raw)) return String(raw[0] || '').trim();
  return typeof raw === 'string' ? raw.trim() : '';
}

function getRoomPassHeader(req) {
  const raw = req.headers['x-room-pass'];
  if (Array.isArray(raw)) return String(raw[0] || '').trim();
  return typeof raw === 'string' ? raw.trim() : '';
}

function hasRoomPassAccess(room, ownerToken, roomPassToken) {
  if (!room || !room.hasPassword || !room.passwordHash) return true;
  if (isValidOwnerToken(room, ownerToken)) return true;
  return isValidRoomPassToken(room, roomPassToken);
}

function maybeAutoAdvancePartyTimer(room) {
  if (!room || normalizeGameMode(room.gameMode, 'classic') !== 'party') return false;
  if (normalizePartyPhase(room.partyPhase, 'lobby') !== 'voting') return false;
  if (
    typeof room.partyRoundEndsAt === 'number' &&
    Number.isFinite(room.partyRoundEndsAt) &&
    Date.now() >= room.partyRoundEndsAt
  ) {
    room.partyPhase = 'reveal';
    room.partyRoundEndsAt = null;
    room.updatedAt = new Date().toISOString();
    return true;
  }
  return false;
}

function checkPartyAllVoted(room) {
  if (!room || normalizeGameMode(room.gameMode, 'classic') !== 'party') return false;
  if (normalizePartyPhase(room.partyPhase, 'lobby') !== 'voting') return false;
  const questionIds = Array.isArray(room.questionIds) ? room.questionIds : [];
  const roundIdx =
    typeof room.partyRoundIndex === 'number' && Number.isFinite(room.partyRoundIndex) && room.partyRoundIndex >= 0
      ? Math.floor(room.partyRoundIndex)
      : 0;
  const currentQId = roundIdx < questionIds.length ? questionIds[roundIdx] : null;
  if (!currentQId) return false;
  const playersObj = room.players && typeof room.players === 'object' ? room.players : {};
  const players = Object.values(playersObj).filter((p) => p && typeof p === 'object');
  if (!players.length) return false;
  const allVoted = players.every((p) => {
    const answers = p.answers && typeof p.answers === 'object' ? p.answers : {};
    return Boolean(cleanName(answers[currentQId], 50));
  });
  if (allVoted) {
    room.partyPhase = 'reveal';
    room.partyRoundEndsAt = null;
    return true;
  }
  return false;
}

function buildPublicRoomSummary(room) {
  const questionIds = Array.isArray(room.questionIds) ? room.questionIds : [];
  const questionCount = normalizeQuestionCount(
    room.questionCount,
    questionIds.length || DEFAULT_QUESTION_COUNT
  );
  const { cardTimerSeconds, gameTimerSeconds } = resolveRoomTimers(room);
  const { timerMode, timerSeconds } = deriveLegacyTimerFields(cardTimerSeconds, gameTimerSeconds);
  const playersObj = room.players && typeof room.players === 'object' ? room.players : {};
  const playerCount = Object.values(playersObj).filter((p) => p && typeof p === 'object').length;

  return {
    code: room.code,
    title: room.title,
    subtitle: room.subtitle,
    ownerName: room.ownerName,
    playerCount,
    questionCount,
    gameMode: normalizeGameMode(room.gameMode, 'classic'),
    anonymous: room.anonymous !== false,
    hasPassword: Boolean(room.hasPassword && room.passwordHash),
    cardTimerSeconds,
    gameTimerSeconds,
    timerMode,
    timerSeconds,
    createdAt: room.createdAt
  };
}

function buildResults(room) {
  const anonymous = room.anonymous !== false;
  const questionIds = Array.isArray(room.questionIds) ? room.questionIds : [];
  const validQuestions = new Set(questionIds);
  const friendMap = new Map();
  for (const friend of Array.isArray(room.friends) ? room.friends : []) {
    const key = normalizeKey(friend);
    if (key && !friendMap.has(key)) {
      friendMap.set(key, friend);
    }
  }

  const byQuestion = {};
  const players = room.players && typeof room.players === 'object' ? Object.values(room.players) : [];

  for (const player of players) {
    if (!player || typeof player !== 'object') continue;
    const answers = player.answers && typeof player.answers === 'object' ? player.answers : {};
    const voterName = cleanName(player.name, 40);
    for (const [qId, rawTarget] of Object.entries(answers)) {
      if (!validQuestions.has(qId)) continue;
      const target = cleanName(rawTarget, 50);
      if (!target) continue;
      const targetKey = normalizeKey(target);
      if (!byQuestion[qId]) byQuestion[qId] = new Map();
      let entry = byQuestion[qId].get(targetKey);
      if (!entry) {
        entry = {
          name: friendMap.get(targetKey) || target,
          count: 0,
          voters: []
        };
        byQuestion[qId].set(targetKey, entry);
      }
      entry.count += 1;
      if (!anonymous && voterName) {
        entry.voters.push(voterName);
      }
    }
  }

  const results = {};
  for (const [qId, targetMap] of Object.entries(byQuestion)) {
    const entries = Array.from(targetMap.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
    const picks = entries.map((entry) => {
      if (anonymous) {
        return { name: entry.name, count: entry.count };
      }
      const voters = [...entry.voters].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
      return { name: entry.name, count: entry.count, voters };
    });
    const total = picks.reduce((sum, p) => sum + p.count, 0);
    results[qId] = { total, picks };
  }

  return results;
}

function sanitizeRoom(room, viewerPlayerName) {
  const anonymous = room.anonymous !== false;
  const questionIds = Array.isArray(room.questionIds) ? [...room.questionIds] : [];
  const validQuestions = new Set(questionIds);
  const playersObj = room.players && typeof room.players === 'object' ? room.players : {};

  const playersSummary = Object.values(playersObj)
    .filter((p) => p && typeof p === 'object')
    .map((p) => {
      const answers = p.answers && typeof p.answers === 'object' ? p.answers : {};
      let answeredCount = 0;
      for (const qId of Object.keys(answers)) {
        if (validQuestions.has(qId) && cleanName(answers[qId], 50)) {
          answeredCount += 1;
        }
      }
      return {
        key: p.key || normalizeKey(p.name),
        name: p.name,
        answeredCount,
        ready: Boolean(p.ready),
        avatar: p.avatar || null,
        disconnectedAt:
          typeof p.disconnectedAt === 'number' && Number.isFinite(p.disconnectedAt)
            ? p.disconnectedAt
            : null,
        updatedAt: p.updatedAt || p.createdAt || room.createdAt
      };
    })
    .sort((a, b) => {
      if (b.answeredCount !== a.answeredCount) return b.answeredCount - a.answeredCount;
      return a.key.localeCompare(b.key);
    });

  const friendAvatars = {};
  for (const p of Object.values(playersObj)) {
    if (!p || typeof p !== 'object') continue;
    if (p.avatar) {
      const pKey = p.key || normalizeKey(p.name);
      if (pKey) friendAvatars[pKey] = p.avatar;
    }
  }

  const myAnswers = {};
  const viewerKey = viewerPlayerName ? normalizeKey(viewerPlayerName) : '';
  const viewerPlayer = viewerKey ? playersObj[viewerKey] : null;
  if (viewerPlayer && viewerPlayer.answers && typeof viewerPlayer.answers === 'object') {
    for (const [qId, val] of Object.entries(viewerPlayer.answers)) {
      if (validQuestions.has(qId)) {
        const cleanVal = cleanName(val, 50);
        if (cleanVal) myAnswers[qId] = cleanVal;
      }
    }
  }

  const feed = [];
  for (const item of Array.isArray(room.feed) ? room.feed : []) {
    if (!item || typeof item !== 'object') continue;
    if (!validQuestions.has(item.questionId)) continue;
    const sanitized = {
      id: item.id,
      questionId: item.questionId,
      target: item.target,
      createdAt: item.createdAt
    };
    if (!anonymous) {
      sanitized.voterName = item.voterName;
    }
    feed.push(sanitized);
  }

  const questionCount = normalizeQuestionCount(
    room.questionCount,
    questionIds.length || DEFAULT_QUESTION_COUNT
  );
  const { cardTimerSeconds, gameTimerSeconds } = resolveRoomTimers(room);
  const { timerMode, timerSeconds } = deriveLegacyTimerFields(cardTimerSeconds, gameTimerSeconds);
  const timerEndsAt =
    gameTimerSeconds > 0 && typeof room.timerEndsAt === 'number' && Number.isFinite(room.timerEndsAt)
      ? room.timerEndsAt
      : null;
  const timerPausedRemainingMs =
    gameTimerSeconds > 0 && typeof room.timerPausedRemainingMs === 'number' && Number.isFinite(room.timerPausedRemainingMs)
      ? Math.max(0, Math.round(room.timerPausedRemainingMs))
      : null;

  const isPublic = Boolean(room.isPublic);
  const hasPassword = Boolean(room.hasPassword && room.passwordHash);
  const gameMode = normalizeGameMode(room.gameMode, 'classic');
  const partyPhase = normalizePartyPhase(room.partyPhase, 'lobby');
  const partyRoundIndex =
    typeof room.partyRoundIndex === 'number' && Number.isFinite(room.partyRoundIndex) && room.partyRoundIndex >= 0
      ? Math.floor(room.partyRoundIndex)
      : 0;
  const partyRoundEndsAt =
    typeof room.partyRoundEndsAt === 'number' && Number.isFinite(room.partyRoundEndsAt)
      ? Math.round(room.partyRoundEndsAt)
      : null;

  const roundVotedKeys = [];
  const currentRoundQId =
    partyRoundIndex >= 0 && partyRoundIndex < questionIds.length
      ? questionIds[partyRoundIndex]
      : null;
  if (currentRoundQId) {
    for (const p of Object.values(playersObj)) {
      if (!p || typeof p !== 'object') continue;
      const ans = p.answers && typeof p.answers === 'object' ? p.answers : {};
      if (cleanName(ans[currentRoundQId], 50)) {
        roundVotedKeys.push(p.key || normalizeKey(p.name));
      }
    }
    roundVotedKeys.sort();
  }

  return {
    code: room.code,
    title: room.title,
    subtitle: room.subtitle,
    ownerName: room.ownerName,
    anonymous,
    isPublic,
    hasPassword,
    gameMode,
    partyPhase,
    partyRoundIndex,
    partyRoundEndsAt,
    roundVotedKeys,
    createdAt: room.createdAt,
    questionCount,
    cardTimerSeconds,
    gameTimerSeconds,
    timerMode,
    timerSeconds,
    timerEndsAt,
    timerPausedRemainingMs,
    serverNow: Date.now(),
    questionIds,
    friends: Array.isArray(room.friends) ? [...room.friends] : [],
    friendAvatars,
    playersSummary,
    myAnswers,
    results: buildResults(room),
    feed
  };
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let bytes = 0;
    const MAX_BYTES = 2 * 1024 * 1024;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try {
        const parsed = JSON.parse(body);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new Error('JSON body must be an object'));
        }
        resolve(parsed);
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(reqPath, res) {
  let decodedPath = reqPath;
  try {
    decodedPath = decodeURIComponent(reqPath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  let relPath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  relPath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  let filePath = path.resolve(PUBLIC_DIR, relPath);

  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal server error');
      return;
    }
    res.writeHead(200, { 'Content-Type': mime });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = urlObj.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }

  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // GET /api/public-rooms -> list all public rooms sorted newest first
    if (pathname === '/api/public-rooms' && req.method === 'GET') {
      const data = readData();
      if (sweepDisconnectedPlayers(data)) {
        writeData(data);
      }
      const rooms = Object.values(data.rooms)
        .filter((room) => room && typeof room === 'object' && room.isPublic === true)
        .map(buildPublicRoomSummary)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      return sendJson(res, 200, { ok: true, rooms });
    }

    // POST /api/rooms -> create a new room
    if (pathname === '/api/rooms' && req.method === 'POST') {
      const body = await parseBody(req);
      const ownerName = cleanName(body.ownerName, 40);
      if (!ownerName) {
        return sendJson(res, 400, { error: 'Owner name is required' });
      }
      const ownerAvatar = cleanAvatar(body.avatar);

      const questionCount = normalizeQuestionCount(body.questionCount, DEFAULT_QUESTION_COUNT);
      const { cardTimerSeconds, gameTimerSeconds } = resolveRoomTimers(body);
      const { timerMode, timerSeconds } = deriveLegacyTimerFields(cardTimerSeconds, gameTimerSeconds);
      const gameMode = normalizeGameMode(body.gameMode, 'classic');
      const isPublic = typeof body.isPublic === 'boolean' ? body.isPublic : false;
      const rawPassword = cleanPassword(body.password);

      const title = typeof body.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 80)
        : DEFAULT_TITLE;
      const subtitle = typeof body.subtitle === 'string' && body.subtitle.trim()
        ? body.subtitle.trim().slice(0, 120)
        : defaultSubtitleForCount(questionCount);
      const anonymous = typeof body.anonymous === 'boolean' ? body.anonymous : true;

      const initialFriends = dedupeNames(body.friends);
      const friends = dedupeNames([ownerName, ...initialFriends]);

      const data = readData();
      sweepDisconnectedPlayers(data);
      const code = generateRoomCode(data.rooms);
      const ownerToken = generateOwnerToken();
      const ownerKey = normalizeKey(ownerName);
      const now = new Date().toISOString();
      const hasPassword = Boolean(rawPassword);
      const passwordHash = hasPassword ? hashRoomPassword(code, rawPassword) : null;

      const room = {
        code,
        ownerToken,
        ownerName,
        title,
        subtitle,
        anonymous,
        isPublic,
        hasPassword,
        passwordHash,
        gameMode,
        partyPhase: 'lobby',
        partyRoundIndex: 0,
        partyRoundEndsAt: null,
        questionCount,
        cardTimerSeconds,
        gameTimerSeconds,
        timerMode,
        timerSeconds,
        timerEndsAt: null,
        timerPausedRemainingMs: null,
        createdAt: now,
        updatedAt: now,
        questionIds: selectQuestions(questionCount),
        friends,
        players: {
          [ownerKey]: {
            key: ownerKey,
            name: ownerName,
            ready: false,
            avatar: ownerAvatar,
            disconnectedAt: null,
            createdAt: now,
            updatedAt: now,
            answers: {}
          }
        },
        feed: []
      };

      data.rooms[code] = room;
      writeData(data);

      const resp = {
        ok: true,
        code,
        ownerToken,
        room: sanitizeRoom(room, ownerName)
      };
      if (hasPassword) {
        resp.roomPassToken = computeRoomPassToken(room);
      }
      return sendJson(res, 201, resp);
    }

    // GET /api/rooms/:code/export -> download sanitized room JSON
    const exportMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/export$/);
    if (exportMatch && req.method === 'GET') {
      const code = normalizeCode(exportMatch[1]);
      const data = readData();
      if (sweepDisconnectedPlayers(data)) {
        writeData(data);
      }
      const room = data.rooms[code];
      if (!room) {
        return sendJson(res, 404, { error: 'Room not found' });
      }
      const ownerToken = getOwnerTokenHeader(req);
      const passToken = getRoomPassHeader(req) || (urlObj.searchParams.get('pass') || '').trim();
      if (!hasRoomPassAccess(room, ownerToken, passToken)) {
        return sendJson(res, 401, { error: 'Password required', passwordRequired: true });
      }
      return sendJson(res, 200, sanitizeRoom(room, null), {
        'Content-Disposition': `attachment; filename="most-likely-to-${room.code}.json"`
      });
    }

    // GET /api/rooms/:code -> fetch sanitized room state
    const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
    if (roomMatch && req.method === 'GET') {
      const code = normalizeCode(roomMatch[1]);
      const data = readData();
      let dirty = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (dirty) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }
      const ownerToken = getOwnerTokenHeader(req);
      const passToken = getRoomPassHeader(req);
      if (!hasRoomPassAccess(room, ownerToken, passToken)) {
        if (dirty) writeData(data);
        return sendJson(res, 401, { error: 'Password required', passwordRequired: true });
      }
      const playerParam = urlObj.searchParams.get('player') || '';
      if (clearPlayerDisconnect(room, playerParam)) {
        dirty = true;
      }
      if (maybeAutoAdvancePartyTimer(room)) {
        dirty = true;
      }
      if (dirty) {
        writeData(data);
      }
      const isOwner = isValidOwnerToken(room, ownerToken);
      return sendJson(res, 200, {
        ok: true,
        isOwner,
        room: sanitizeRoom(room, playerParam)
      });
    }

    // POST /api/rooms/:code/join -> join room as a player
    const joinMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/join$/);
    if (joinMatch && req.method === 'POST') {
      const code = normalizeCode(joinMatch[1]);
      const body = await parseBody(req);
      const playerName = cleanName(body.playerName, 40);
      if (!playerName) {
        return sendJson(res, 400, { error: 'Player name is required' });
      }
      const incomingAvatar = cleanAvatar(body.avatar);

      const data = readData();
      const swept = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }

      const ownerToken = getOwnerTokenHeader(req);
      const isOwner = isValidOwnerToken(room, ownerToken);
      if (room.hasPassword && room.passwordHash) {
        const pwdProvided = body.password !== undefined && body.password !== null;
        if (!verifyRoomPassword(room, body.password)) {
          if (!isOwner || pwdProvided) {
            if (swept) writeData(data);
            return sendJson(res, 401, { error: 'Incorrect password', passwordRequired: true });
          }
        }
      }

      const playerKey = normalizeKey(playerName);
      const now = new Date().toISOString();
      if (!room.players || typeof room.players !== 'object') {
        room.players = {};
      }
      const existing = room.players[playerKey];
      if (existing) {
        existing.name = playerName;
        existing.disconnectedAt = null;
        if (incomingAvatar) {
          existing.avatar = incomingAvatar;
        }
        existing.updatedAt = now;
      } else {
        room.players[playerKey] = {
          key: playerKey,
          name: playerName,
          ready: false,
          avatar: incomingAvatar,
          disconnectedAt: null,
          createdAt: now,
          updatedAt: now,
          answers: {}
        };
      }
      room.friends = dedupeNames([...(Array.isArray(room.friends) ? room.friends : []), playerName]);
      room.updatedAt = now;
      writeData(data);

      const resp = {
        ok: true,
        playerName: room.players[playerKey].name,
        isOwner,
        room: sanitizeRoom(room, playerName)
      };
      if (room.hasPassword && room.passwordHash) {
        resp.roomPassToken = computeRoomPassToken(room);
      }
      return sendJson(res, 200, resp);
    }

    // POST /api/rooms/:code/ready -> toggle player ready status
    const readyMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/ready$/);
    if (readyMatch && req.method === 'POST') {
      const code = normalizeCode(readyMatch[1]);
      const body = await parseBody(req);
      const playerName = cleanName(body.playerName, 40);
      if (!playerName) {
        return sendJson(res, 400, { error: 'Player name is required' });
      }

      const data = readData();
      const swept = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }
      if (!hasRoomPassAccess(room, getOwnerTokenHeader(req), getRoomPassHeader(req))) {
        if (swept) writeData(data);
        return sendJson(res, 401, { error: 'Password required', passwordRequired: true });
      }

      const playerKey = normalizeKey(playerName);
      const player = room.players && typeof room.players === 'object' ? room.players[playerKey] : null;
      if (!player || typeof player !== 'object') {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Player not found in room' });
      }

      const now = new Date().toISOString();
      player.ready = Boolean(body.ready);
      player.disconnectedAt = null;
      player.updatedAt = now;
      room.updatedAt = now;
      writeData(data);

      return sendJson(res, 200, {
        ok: true,
        ready: player.ready,
        room: sanitizeRoom(room, player.name)
      });
    }

    // POST /api/rooms/:code/profile -> update player avatar
    const profileMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/profile$/);
    if (profileMatch && req.method === 'POST') {
      const code = normalizeCode(profileMatch[1]);
      const body = await parseBody(req);
      const playerName = cleanName(body.playerName, 40);
      if (!playerName) {
        return sendJson(res, 400, { error: 'Player name is required' });
      }

      let nextAvatar = null;
      if (body.avatar !== undefined && body.avatar !== null && body.avatar !== '') {
        nextAvatar = cleanAvatar(body.avatar);
        if (!nextAvatar) {
          return sendJson(res, 400, { error: 'Invalid avatar image (must be PNG/WebP data URL under 35KB)' });
        }
      }

      const data = readData();
      const swept = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }
      if (!hasRoomPassAccess(room, getOwnerTokenHeader(req), getRoomPassHeader(req))) {
        if (swept) writeData(data);
        return sendJson(res, 401, { error: 'Password required', passwordRequired: true });
      }

      const playerKey = normalizeKey(playerName);
      const player = room.players && typeof room.players === 'object' ? room.players[playerKey] : null;
      if (!player || typeof player !== 'object') {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Player not found in room' });
      }

      const now = new Date().toISOString();
      player.avatar = nextAvatar;
      player.disconnectedAt = null;
      player.updatedAt = now;
      room.updatedAt = now;
      writeData(data);

      return sendJson(res, 200, {
        ok: true,
        avatar: player.avatar,
        room: sanitizeRoom(room, player.name)
      });
    }

    // POST /api/rooms/:code/disconnect -> mark player disconnected for 60s grace period (sendBeacon friendly)
    const disconnectMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/disconnect$/);
    if (disconnectMatch && req.method === 'POST') {
      const code = normalizeCode(disconnectMatch[1]);
      const body = await parseBody(req);
      const playerName = cleanName(body.playerName, 40);
      if (!playerName) {
        return sendJson(res, 400, { error: 'Player name is required' });
      }

      const data = readData();
      const swept = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }

      const ownerTok = getOwnerTokenHeader(req) || (typeof body.ownerToken === 'string' ? body.ownerToken.trim() : '');
      const passTok = getRoomPassHeader(req) || (typeof body.roomPassToken === 'string' ? body.roomPassToken.trim() : '');
      if (!hasRoomPassAccess(room, ownerTok, passTok)) {
        if (swept) writeData(data);
        return sendJson(res, 401, { error: 'Password required', passwordRequired: true });
      }

      const playerKey = normalizeKey(playerName);
      const player = room.players && typeof room.players === 'object' ? room.players[playerKey] : null;
      if (player && typeof player === 'object') {
        player.disconnectedAt = Date.now();
        room.updatedAt = new Date().toISOString();
        writeData(data);
        return sendJson(res, 200, { ok: true, disconnectedAt: player.disconnectedAt });
      }

      if (swept) writeData(data);
      return sendJson(res, 200, { ok: true, disconnectedAt: null });
    }

    // POST /api/rooms/:code/leave -> remove player; auto-delete room if 0 players remain
    const leaveMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/leave$/);
    if (leaveMatch && req.method === 'POST') {
      const code = normalizeCode(leaveMatch[1]);
      const body = await parseBody(req);
      const playerName = cleanName(body.playerName, 40);
      if (!playerName) {
        return sendJson(res, 400, { error: 'Player name is required' });
      }

      const data = readData();
      const swept = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }

      if (!hasRoomPassAccess(room, getOwnerTokenHeader(req), getRoomPassHeader(req))) {
        if (swept) writeData(data);
        return sendJson(res, 401, { error: 'Password required', passwordRequired: true });
      }

      const playerKey = normalizeKey(playerName);
      if (room.players && typeof room.players === 'object' && room.players[playerKey]) {
        delete room.players[playerKey];
      }
      if (Array.isArray(room.feed)) {
        room.feed = room.feed.filter((item) => !(item && item.voterKey === playerKey));
      }

      const remainingPlayers =
        room.players && typeof room.players === 'object'
          ? Object.values(room.players).filter((p) => p && typeof p === 'object')
          : [];

      if (remainingPlayers.length === 0) {
        delete data.rooms[code];
        writeData(data);
        return sendJson(res, 200, { ok: true, deleted: true });
      }

      maybeAutoAdvancePartyTimer(room);
      checkPartyAllVoted(room);
      room.updatedAt = new Date().toISOString();
      writeData(data);

      return sendJson(res, 200, {
        ok: true,
        deleted: false,
        room: sanitizeRoom(room, null)
      });
    }

    // POST /api/rooms/:code/vote -> save or clear a vote
    const voteMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/vote$/);
    if (voteMatch && req.method === 'POST') {
      const code = normalizeCode(voteMatch[1]);
      const body = await parseBody(req);
      const playerName = cleanName(body.playerName, 40);
      if (!playerName) {
        return sendJson(res, 400, { error: 'Player name is required' });
      }

      const questionId = String(body.questionId || '').trim();
      const data = readData();
      const swept = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }

      if (!hasRoomPassAccess(room, getOwnerTokenHeader(req), getRoomPassHeader(req))) {
        if (swept) writeData(data);
        return sendJson(res, 401, { error: 'Password required', passwordRequired: true });
      }

      if (!Array.isArray(room.questionIds) || !room.questionIds.includes(questionId)) {
        if (swept) writeData(data);
        return sendJson(res, 400, { error: 'Question is not in this room deck' });
      }

      const { gameTimerSeconds: voteGameTimerSec } = resolveRoomTimers(room);
      if (
        voteGameTimerSec > 0 &&
        typeof room.timerEndsAt === 'number' &&
        Number.isFinite(room.timerEndsAt) &&
        Date.now() >= room.timerEndsAt
      ) {
        if (swept) writeData(data);
        return sendJson(res, 400, { error: "Time's up!" });
      }

      const playerKey = normalizeKey(playerName);
      const now = new Date().toISOString();
      if (!room.players || typeof room.players !== 'object') {
        room.players = {};
      }
      let player = room.players[playerKey];
      if (!player) {
        player = {
          key: playerKey,
          name: playerName,
          ready: false,
          avatar: null,
          disconnectedAt: null,
          createdAt: now,
          updatedAt: now,
          answers: {}
        };
        room.players[playerKey] = player;
        room.friends = dedupeNames([...(Array.isArray(room.friends) ? room.friends : []), playerName]);
      } else {
        player.name = playerName;
        player.disconnectedAt = null;
        player.updatedAt = now;
        if (!player.answers || typeof player.answers !== 'object') {
          player.answers = {};
        }
      }

      const target = body.target == null ? '' : cleanName(body.target, 50);
      const currentFeed = Array.isArray(room.feed) ? room.feed : [];
      const filteredFeed = currentFeed.filter(
        (item) => !(item && item.voterKey === playerKey && item.questionId === questionId)
      );

      if (!target) {
        delete player.answers[questionId];
        room.feed = filteredFeed;
      } else {
        player.answers[questionId] = target;
        filteredFeed.unshift({
          id: generateFeedId(),
          questionId,
          target,
          voterKey: playerKey,
          voterName: player.name,
          createdAt: now
        });
        room.feed = filteredFeed.slice(0, FEED_LIMIT);
        if (body.addToRoster) {
          room.friends = dedupeNames([...(Array.isArray(room.friends) ? room.friends : []), target]);
        }
      }

      maybeAutoAdvancePartyTimer(room);
      checkPartyAllVoted(room);

      room.updatedAt = now;
      writeData(data);

      return sendJson(res, 200, {
        ok: true,
        answeredCount: Object.keys(player.answers).length,
        room: sanitizeRoom(room, player.name)
      });
    }

    // POST /api/rooms/:code/party -> owner-only Live Party round control
    const partyMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/party$/);
    if (partyMatch && req.method === 'POST') {
      const code = normalizeCode(partyMatch[1]);
      const body = await parseBody(req);
      const data = readData();
      const swept = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }
      if (!isValidOwnerToken(room, getOwnerTokenHeader(req))) {
        if (swept) writeData(data);
        return sendJson(res, 403, { error: 'Owner authentication required' });
      }

      const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
      if (!VALID_PARTY_ACTIONS.has(action)) {
        if (swept) writeData(data);
        return sendJson(res, 400, { error: 'Invalid party action' });
      }

      const questionIds = Array.isArray(room.questionIds) ? room.questionIds : [];
      const { cardTimerSeconds, gameTimerSeconds } = resolveRoomTimers(room);
      const nowMs = Date.now();

      if (action === 'start') {
        resetPlayersReady(room);
        room.partyRoundIndex = 0;
        if (questionIds.length > 0) {
          room.partyPhase = 'voting';
          room.partyRoundEndsAt =
            cardTimerSeconds > 0
              ? nowMs + cardTimerSeconds * 1000
              : null;
          if (gameTimerSeconds > 0 && !room.timerEndsAt && !room.timerPausedRemainingMs) {
            room.timerEndsAt = nowMs + gameTimerSeconds * 1000;
          }
        } else {
          room.partyPhase = 'finished';
          room.partyRoundEndsAt = null;
        }
      } else if (action === 'reveal') {
        room.partyPhase = 'reveal';
        room.partyRoundEndsAt = null;
      } else if (action === 'next') {
        const currentIdx =
          typeof room.partyRoundIndex === 'number' && Number.isFinite(room.partyRoundIndex) && room.partyRoundIndex >= 0
            ? Math.floor(room.partyRoundIndex)
            : 0;
        const nextIdx = currentIdx + 1;
        room.partyRoundIndex = nextIdx;
        if (nextIdx < questionIds.length) {
          room.partyPhase = 'voting';
          room.partyRoundEndsAt =
            cardTimerSeconds > 0
              ? nowMs + cardTimerSeconds * 1000
              : null;
        } else {
          room.partyPhase = 'finished';
          room.partyRoundEndsAt = null;
        }
      } else if (action === 'finish') {
        room.partyPhase = 'finished';
        room.partyRoundEndsAt = null;
      } else if (action === 'reset_lobby') {
        resetPlayersReady(room);
        room.partyPhase = 'lobby';
        room.partyRoundIndex = 0;
        room.partyRoundEndsAt = null;
        room.timerEndsAt = null;
        room.timerPausedRemainingMs = null;
      }

      const viewer = urlObj.searchParams.get('player') || cleanName(body.playerName, 40) || room.ownerName;
      clearPlayerDisconnect(room, viewer);
      room.updatedAt = new Date().toISOString();
      writeData(data);

      return sendJson(res, 200, {
        ok: true,
        room: sanitizeRoom(room, viewer)
      });
    }

    // PATCH /api/rooms/:code/settings -> owner-only room settings update
    const settingsMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/settings$/);
    if (settingsMatch && req.method === 'PATCH') {
      const code = normalizeCode(settingsMatch[1]);
      const body = await parseBody(req);
      const data = readData();
      const swept = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }
      if (!isValidOwnerToken(room, getOwnerTokenHeader(req))) {
        if (swept) writeData(data);
        return sendJson(res, 403, { error: 'Owner authentication required' });
      }

      if (typeof body.anonymous === 'boolean') {
        room.anonymous = body.anonymous;
      }
      if (typeof body.isPublic === 'boolean') {
        room.isPublic = body.isPublic;
      }
      if (Object.prototype.hasOwnProperty.call(body, 'password')) {
        const nextPwd = body.password === null ? '' : cleanPassword(body.password);
        if (!nextPwd) {
          room.hasPassword = false;
          room.passwordHash = null;
        } else {
          room.hasPassword = true;
          room.passwordHash = hashRoomPassword(room.code, nextPwd);
        }
      }
      if (typeof body.gameMode === 'string' && VALID_GAME_MODES.has(body.gameMode.trim().toLowerCase())) {
        const prevGameMode = normalizeGameMode(room.gameMode, 'classic');
        const nextGameMode = normalizeGameMode(body.gameMode, prevGameMode);
        room.gameMode = nextGameMode;
        if (nextGameMode !== prevGameMode) {
          room.partyPhase = 'lobby';
          room.partyRoundIndex = 0;
          room.partyRoundEndsAt = null;
        }
      }
      if (typeof body.title === 'string' && body.title.trim()) {
        room.title = body.title.trim().slice(0, 80);
      }
      if (typeof body.subtitle === 'string') {
        room.subtitle = body.subtitle.trim().slice(0, 120);
      }
      if (Array.isArray(body.friends)) {
        room.friends = dedupeNames(body.friends);
      }

      const prevTimers = resolveRoomTimers(room);
      let nextCardTimerSeconds = prevTimers.cardTimerSeconds;
      let nextGameTimerSeconds = prevTimers.gameTimerSeconds;
      let gameTimerConfigChanged = false;

      const hasCardTimerParam = Object.prototype.hasOwnProperty.call(body, 'cardTimerSeconds') && body.cardTimerSeconds !== undefined;
      const hasGameTimerParam = Object.prototype.hasOwnProperty.call(body, 'gameTimerSeconds') && body.gameTimerSeconds !== undefined;

      if (hasCardTimerParam || hasGameTimerParam) {
        if (hasCardTimerParam) {
          nextCardTimerSeconds = normalizeCardTimerSeconds(body.cardTimerSeconds, 0);
        }
        if (hasGameTimerParam) {
          const parsedGame = normalizeGameTimerSeconds(body.gameTimerSeconds, 0);
          if (parsedGame !== nextGameTimerSeconds) {
            gameTimerConfigChanged = true;
          }
          nextGameTimerSeconds = parsedGame;
        }
      } else if (
        (typeof body.timerMode === 'string' && VALID_TIMER_MODES.has(body.timerMode.trim().toLowerCase())) ||
        (body.timerSeconds !== undefined && body.timerSeconds !== null && body.timerSeconds !== '')
      ) {
        const prevLegacy = deriveLegacyTimerFields(prevTimers.cardTimerSeconds, prevTimers.gameTimerSeconds);
        const nextLegacyMode =
          typeof body.timerMode === 'string' && VALID_TIMER_MODES.has(body.timerMode.trim().toLowerCase())
            ? normalizeTimerMode(body.timerMode, prevLegacy.timerMode)
            : prevLegacy.timerMode;
        if (nextLegacyMode === 'none') {
          nextCardTimerSeconds = 0;
          if (nextGameTimerSeconds !== 0) gameTimerConfigChanged = true;
          nextGameTimerSeconds = 0;
        } else if (nextLegacyMode === 'per_question') {
          const rawSecs = body.timerSeconds !== undefined && body.timerSeconds !== null && body.timerSeconds !== ''
            ? body.timerSeconds
            : prevTimers.cardTimerSeconds || DEFAULT_PER_QUESTION_SECONDS;
          nextCardTimerSeconds = normalizeCardTimerSeconds(
            normalizeTimerSeconds('per_question', rawSecs, prevTimers.cardTimerSeconds || DEFAULT_PER_QUESTION_SECONDS),
            DEFAULT_PER_QUESTION_SECONDS
          );
          if (nextGameTimerSeconds !== 0) gameTimerConfigChanged = true;
          nextGameTimerSeconds = 0;
        } else if (nextLegacyMode === 'total') {
          const rawSecs = body.timerSeconds !== undefined && body.timerSeconds !== null && body.timerSeconds !== ''
            ? body.timerSeconds
            : prevTimers.gameTimerSeconds || DEFAULT_TOTAL_GAME_SECONDS;
          const parsedGame = normalizeGameTimerSeconds(
            normalizeTimerSeconds('total', rawSecs, prevTimers.gameTimerSeconds || DEFAULT_TOTAL_GAME_SECONDS),
            DEFAULT_TOTAL_GAME_SECONDS
          );
          nextCardTimerSeconds = 0;
          if (parsedGame !== nextGameTimerSeconds) gameTimerConfigChanged = true;
          nextGameTimerSeconds = parsedGame;
        }
      }

      room.cardTimerSeconds = nextCardTimerSeconds;
      room.gameTimerSeconds = nextGameTimerSeconds;
      if (room.gameTimerSeconds <= 0 || gameTimerConfigChanged) {
        room.timerEndsAt = null;
        room.timerPausedRemainingMs = null;
      }

      if (typeof body.timerAction === 'string') {
        const action = body.timerAction.trim().toLowerCase();
        const nowMs = Date.now();
        if (action === 'reset') {
          room.timerEndsAt = null;
          room.timerPausedRemainingMs = null;
        } else if (action === 'start' && room.gameTimerSeconds > 0) {
          if (typeof room.timerPausedRemainingMs === 'number' && room.timerPausedRemainingMs > 0) {
            room.timerEndsAt = nowMs + room.timerPausedRemainingMs;
            room.timerPausedRemainingMs = null;
          } else if (!(typeof room.timerEndsAt === 'number' && room.timerEndsAt > nowMs)) {
            room.timerEndsAt = nowMs + room.gameTimerSeconds * 1000;
            room.timerPausedRemainingMs = null;
          }
        } else if (action === 'pause' && room.gameTimerSeconds > 0) {
          if (typeof room.timerEndsAt === 'number' && room.timerEndsAt > nowMs) {
            room.timerPausedRemainingMs = Math.max(0, room.timerEndsAt - nowMs);
            room.timerEndsAt = null;
          }
        } else if (action === 'extend') {
          const rawExt = body.extendSeconds;
          const extNum = Number(rawExt);
          const extendSeconds =
            rawExt !== undefined && rawExt !== null && rawExt !== '' && typeof rawExt !== 'boolean' && Number.isFinite(extNum) && extNum > 0
              ? Math.max(1, Math.min(MAX_GAME_TIMER_SECONDS, Math.round(extNum)))
              : DEFAULT_EXTEND_SECONDS;
          if (room.gameTimerSeconds <= 0) {
            room.gameTimerSeconds = normalizeGameTimerSeconds(extendSeconds, DEFAULT_EXTEND_SECONDS);
          }
          const baseMs =
            typeof room.timerEndsAt === 'number' && Number.isFinite(room.timerEndsAt)
              ? Math.max(nowMs, room.timerEndsAt)
              : typeof room.timerPausedRemainingMs === 'number' && Number.isFinite(room.timerPausedRemainingMs) && room.timerPausedRemainingMs > 0
              ? nowMs + room.timerPausedRemainingMs
              : nowMs;
          room.timerEndsAt = baseMs + extendSeconds * 1000;
          room.timerPausedRemainingMs = null;
        } else if (action === 'disable_game_timer') {
          room.gameTimerSeconds = 0;
          room.timerEndsAt = null;
          room.timerPausedRemainingMs = null;
        }
      }

      const derivedLegacy = deriveLegacyTimerFields(room.cardTimerSeconds, room.gameTimerSeconds);
      room.timerMode = derivedLegacy.timerMode;
      room.timerSeconds = derivedLegacy.timerSeconds;

      const viewer = urlObj.searchParams.get('player') || cleanName(body.playerName, 40) || room.ownerName;
      clearPlayerDisconnect(room, viewer);
      room.updatedAt = new Date().toISOString();
      writeData(data);

      const resp = {
        ok: true,
        room: sanitizeRoom(room, viewer)
      };
      if (room.hasPassword && room.passwordHash) {
        resp.roomPassToken = computeRoomPassToken(room);
      }
      return sendJson(res, 200, resp);
    }

    // POST /api/rooms/:code/reroll -> owner-only fresh balanced question deck
    const rerollMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/reroll$/);
    if (rerollMatch && req.method === 'POST') {
      const code = normalizeCode(rerollMatch[1]);
      const body = await parseBody(req);
      const data = readData();
      const swept = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }
      if (!isValidOwnerToken(room, getOwnerTokenHeader(req))) {
        if (swept) writeData(data);
        return sendJson(res, 403, { error: 'Owner authentication required' });
      }

      const currentCount = normalizeQuestionCount(
        room.questionCount,
        (Array.isArray(room.questionIds) && room.questionIds.length) || DEFAULT_QUESTION_COUNT
      );
      const nextCount = body.questionCount !== undefined
        ? normalizeQuestionCount(body.questionCount, currentCount)
        : currentCount;

      const now = new Date().toISOString();
      room.questionCount = nextCount;
      room.questionIds = selectQuestions(nextCount);
      room.timerEndsAt = null;
      room.timerPausedRemainingMs = null;
      room.partyPhase = 'lobby';
      room.partyRoundIndex = 0;
      room.partyRoundEndsAt = null;
      if (!room.subtitle || AUTO_SUBTITLE_RE.test(room.subtitle)) {
        room.subtitle = defaultSubtitleForCount(nextCount);
      }
      room.feed = [];
      if (room.players && typeof room.players === 'object') {
        for (const player of Object.values(room.players)) {
          if (player && typeof player === 'object') {
            player.answers = {};
            player.ready = false;
            player.updatedAt = now;
          }
        }
      }
      const viewer = urlObj.searchParams.get('player') || cleanName(body.playerName, 40) || room.ownerName;
      clearPlayerDisconnect(room, viewer);
      room.updatedAt = now;
      writeData(data);

      return sendJson(res, 200, {
        ok: true,
        room: sanitizeRoom(room, viewer)
      });
    }

    // DELETE /api/rooms/:code/players/:playerKey -> owner-only remove player answers & feed
    const deletePlayerMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/players\/(.+)$/);
    if (deletePlayerMatch && req.method === 'DELETE') {
      const code = normalizeCode(deletePlayerMatch[1]);
      let rawPlayerKey = deletePlayerMatch[2];
      try {
        rawPlayerKey = decodeURIComponent(rawPlayerKey);
      } catch {
        // Keep raw if malformed encoding
      }
      const playerKey = normalizeKey(rawPlayerKey);

      const data = readData();
      const swept = sweepDisconnectedPlayers(data);
      const room = data.rooms[code];
      if (!room) {
        if (swept) writeData(data);
        return sendJson(res, 404, { error: 'Room not found' });
      }
      if (!isValidOwnerToken(room, getOwnerTokenHeader(req))) {
        if (swept) writeData(data);
        return sendJson(res, 403, { error: 'Owner authentication required' });
      }

      if (room.players && room.players[playerKey]) {
        delete room.players[playerKey];
      }
      if (Array.isArray(room.feed)) {
        room.feed = room.feed.filter((item) => !(item && item.voterKey === playerKey));
      }

      const remainingPlayers =
        room.players && typeof room.players === 'object'
          ? Object.values(room.players).filter((p) => p && typeof p === 'object')
          : [];

      if (remainingPlayers.length === 0) {
        delete data.rooms[code];
        writeData(data);
        return sendJson(res, 200, { ok: true, deleted: true });
      }

      room.updatedAt = new Date().toISOString();
      writeData(data);

      const viewer = urlObj.searchParams.get('player') || room.ownerName;
      return sendJson(res, 200, {
        ok: true,
        deleted: false,
        room: sanitizeRoom(room, viewer)
      });
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'API route not found' });
    }

    return serveStatic(pathname, res);
  } catch (err) {
    console.error('Request error:', err);
    return sendJson(res, 400, { error: err.message || 'Bad request' });
  }
});

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

ensureDataFile();
const sweepTimer = setInterval(() => {
  try {
    const data = readData();
    if (sweepDisconnectedPlayers(data)) {
      writeData(data);
    }
  } catch (err) {
    console.error('Error sweeping disconnected players:', err);
  }
}, SWEEP_INTERVAL_MS);
if (typeof sweepTimer.unref === 'function') {
  sweepTimer.unref();
}

server.listen(PORT, HOST, () => {
  console.log(`\nMost Likely To Room Server running!`);
  console.log(`   Local:   http://localhost:${PORT}`);
  const lans = getLanAddresses();
  for (const ip of lans) {
    console.log(`   Network: http://${ip}:${PORT}  (share with friends on the same Wi-Fi)`);
  }
  console.log(`   Data:    ${DATA_FILE}\n`);
});
