/* Most Likely To — Room-Based Survey & Live Anonymous Feed Frontend */

(function () {
  const CATEGORIES = window.SURVEY_CATEGORIES || [];
  const QUESTIONS = window.SURVEY_QUESTIONS || [];
  const QUESTION_BY_ID = Object.fromEntries(QUESTIONS.map((q) => [q.id, q]));
  const DEFAULT_QUESTION_COUNT = 12;
  const MIN_QUESTION_COUNT = 1;
  const MAX_QUESTION_COUNT = 300;

  const PACE_PRESETS = {
    quick: { label: 'Quickplay', count: 12, cardTimerSeconds: 0, gameTimerMinutes: 0 }
  };

  const AVATAR_PALETTE = [
    '#9E262B', '#2F638F', '#2E7D5B', '#7B4A9E',
    '#C46A1A', '#267A8C', '#B83353', '#B07B18',
    '#4A5899', '#2A8073', '#AD3E6E', '#5D8028'
  ];

  const STORAGE_ACTIVE_ROOM = 'mlt_active_room_v2';
  const STORAGE_OWNER_TOKENS = 'mlt_owner_tokens_v2';
  const STORAGE_ROOM_PASS_TOKENS = 'mlt_room_pass_tokens_v2';
  const STORAGE_LAST_NAME = 'mlt_last_name_v2';
  const STORAGE_THEME = 'mlt_theme_v1';
  const STORAGE_PROFILE = 'mlt_profile_v1';
  const CLOSE_GRACE_MS = 60000;
  const MAX_AVATAR_DATA_URL_LEN = 35 * 1024;
  const PARTY_REVEAL_INTRO_MS = 2600;

  const DEFAULT_THEME = {
    mode: 'light'
  };

  const state = {
    roomCode: null,
    playerName: '',
    isOwner: false,
    room: null,
    serverClockOffsetMs: 0,

    currentView: 'lobby', // 'lobby' | 'play' | 'quiz' | 'complete' | 'feed' | 'results' | 'room'

    // Lobby Create Room config state
    createGameMode: 'party',
    createPace: 'quick', // 'quick' | 'custom'
    createQuestionCount: DEFAULT_QUESTION_COUNT,
    createCardTimerSeconds: 0,
    createGameTimerMinutes: 0,
    pendingRoomCreate: null,
    lastRenderedPartyPhase: null,
    partyDraftTarget: '',
    partyAllVotedDismissedKey: '',
    partyRevealIntroTimer: null,
    partyRevealIntroKey: '',
    partyRevealIntroDoneKey: '',
    pageSwipeRunning: false,

    // Theme state
    theme: { ...DEFAULT_THEME },

    // Device profile & Drawful 2 canvas state
    profile: {
      name: '',
      avatar: null
    },
    draw: {
      tool: 'brush', // 'brush' | 'eraser'
      color: '#111116',
      bgColor: '#FFFFFF',
      size: 9,
      drawing: false,
      lastX: 0,
      lastY: 0,
      history: []
    },
    disconnectSent: false,

    // Public Servers state
    publicRooms: [],
    publicRoomsSearch: '',
    publicJoinTarget: null,

    // Owner Controls draft state
    ownerGameMode: 'party',
    ownerCardTimerSeconds: 0,
    ownerGameTimerMinutes: 0,
    ownerRerollCount: DEFAULT_QUESTION_COUNT,

    // Active quiz session (the room's preselected questions)
    deck: [],
    deckIndex: 0,
    pendingSaves: 0,
    autoAdvanceTimer: null,
    drawerCatFilter: 'all',

    // Timers
    perQuestionTimerInterval: null,
    perQuestionDeadline: null,
    totalTimerInterval: null,
    partyTimerInterval: null,
    partyTimerTriggeredExpiryFor: null,
    wasLockedByTime: false,

    // Live Party UI tracking
    lastPartyRoundKey: '',

    // Live Feed & Room Sync state
    feedPollTimer: null,
    feedPollIntervalMs: 0,
    isPollingFeed: false,
    feedCatFilter: 'all',
    feedSearch: '',
    seenFeedIds: new Set(),

    // Results filters
    resultsCatFilter: 'all',
    resultsSearch: '',
    showVoters: true,
    showUnanswered: false,
    spotlightFriend: null
  };

  // ==================== HELPERS ====================
  const $ = (id) => document.getElementById(id);

  function normalizeKey(name) {
    return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function colorForName(name) {
    const key = normalizeKey(name);
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    }
    return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
  }

  function initialsForName(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function isValidAvatarDataUrl(val) {
    return (
      typeof val === 'string' &&
      val.length > 0 &&
      val.length <= MAX_AVATAR_DATA_URL_LEN &&
      /^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/.test(val)
    );
  }

  function getAvatarForName(name) {
    const key = normalizeKey(name);
    if (!key) return null;
    if (state.room) {
      if (state.room.friendAvatars && typeof state.room.friendAvatars === 'object') {
        const direct = state.room.friendAvatars[key] || state.room.friendAvatars[name];
        if (isValidAvatarDataUrl(direct)) return direct;
      }
      if (Array.isArray(state.room.playersSummary)) {
        const match = state.room.playersSummary.find(
          (p) => p && (p.key === key || normalizeKey(p.name) === key)
        );
        if (match && isValidAvatarDataUrl(match.avatar)) return match.avatar;
      }
    }
    if (
      state.profile &&
      isValidAvatarDataUrl(state.profile.avatar) &&
      (key === normalizeKey(state.playerName) || key === normalizeKey(state.profile.name))
    ) {
      return state.profile.avatar;
    }
    return null;
  }

  function renderAvatarHtml(name, sizeClass = '') {
    const cls = sizeClass ? `friend-avatar ${sizeClass}` : 'friend-avatar';
    const avatar = getAvatarForName(name);
    if (avatar) {
      return `<span class="${cls} has-img"><img src="${escapeHtml(avatar)}" alt="${escapeHtml(name)}" class="avatar-img" /></span>`;
    }
    return `<span class="${cls}" style="background:${colorForName(name)};">${escapeHtml(initialsForName(name))}</span>`;
  }

  function applyAvatarElement(el, name, explicitAvatar = undefined) {
    if (!el) return;
    const avatar = explicitAvatar !== undefined ? explicitAvatar : getAvatarForName(name);
    if (isValidAvatarDataUrl(avatar)) {
      el.classList.add('has-img');
      el.style.background = '';
      el.innerHTML = `<img src="${escapeHtml(avatar)}" alt="${escapeHtml(name || 'Avatar')}" class="avatar-img" />`;
    } else {
      el.classList.remove('has-img');
      el.style.background = colorForName(name || '?');
      el.textContent = initialsForName(name || '?');
    }
  }

  function stripQuestionPrefix(text) {
    return String(text || '').replace(/^Who is most likely to\s+/i, '');
  }

  function timeAgo(isoStr) {
    if (!isoStr) return 'just now';
    const ms = Date.now() - new Date(isoStr).getTime();
    if (Number.isNaN(ms) || ms < 10000) return 'just now';
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const days = Math.floor(hr / 24);
    return `${days}d ago`;
  }

  function toast(msg) {
    const container = $('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 2600);
  }

  function getInviteUrl(code) {
    const base = window.location.origin + window.location.pathname;
    return `${base}?room=${encodeURIComponent(code)}`;
  }

  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        toast(successMsg);
        return;
      }
    } catch (_) {
      // fallback below
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast(successMsg);
    } catch (_) {
      toast('Could not copy automatically — copy from the box.');
    }
    ta.remove();
  }

  // ==================== THEME ENGINE & CUSTOM COLOR WHEELS ====================
  const CUSTOM_THEME_VARS = [
    '--bg', '--surface', '--surface-alt', '--surface-tint', '--input-bg', '--ink', '--on-ink',
    '--muted', '--border', '--border-strong', '--accent', '--accent-dark',
    '--accent-text', '--accent-soft', '--on-accent', '--btn-primary-bg',
    '--btn-primary-fg', '--btn-primary-border', '--btn-primary-shadow',
    '--btn-dark-bg', '--btn-dark-fg', '--btn-dark-shadow', '--topbar-bg',
    '--topbar-ink', '--topbar-muted', '--topbar-border',
    '--hero-backdrop', '--hero-ink', '--hero-muted',
    '--pattern-dot', '--highlight-bg', '--highlight-fg', '--anon-bg', '--anon-fg',
    '--revealed-bg', '--revealed-fg', '--revealed-border', '--danger-bg',
    '--danger-fg', '--danger-border', '--party-bg', '--party-fg', '--party-border',
    '--timer-bg', '--timer-fg', '--timer-border', '--warn-bg', '--warn-fg',
    '--warn-border', '--shadow-color', '--shadow-card'
  ];

  function normalizeHex(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s.toUpperCase()}`;
    if (/^[0-9a-fA-F]{3}$/.test(s)) {
      return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`.toUpperCase();
    }
    return null;
  }

  function hexToRgb(hex) {
    const clean = (normalizeHex(hex) || '#000000').slice(1);
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16)
    };
  }

  function rgbToHex(r, g, b) {
    const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
  }

  function rgbToHsv(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    let h = 0;
    if (d !== 0) {
      if (max === rn) h = 60 * (((gn - bn) / d) % 6);
      else if (max === gn) h = 60 * ((bn - rn) / d + 2);
      else h = 60 * ((rn - gn) / d + 4);
    }
    if (h < 0) h += 360;
    const s = max === 0 ? 0 : d / max;
    return { h, s, v: max };
  }

  function hsvToRgb(h, s, v) {
    const hh = ((h % 360) + 360) % 360;
    const c = v * s;
    const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
    const m = v - c;
    let rp = 0;
    let gp = 0;
    let bp = 0;
    if (hh < 60) { rp = c; gp = x; bp = 0; }
    else if (hh < 120) { rp = x; gp = c; bp = 0; }
    else if (hh < 180) { rp = 0; gp = c; bp = x; }
    else if (hh < 240) { rp = 0; gp = x; bp = c; }
    else if (hh < 300) { rp = x; gp = 0; bp = c; }
    else { rp = c; gp = 0; bp = x; }
    return {
      r: Math.round((rp + m) * 255),
      g: Math.round((gp + m) * 255),
      b: Math.round((bp + m) * 255)
    };
  }

  function mixHex(hexA, hexB, weightB) {
    const a = hexToRgb(hexA);
    const b = hexToRgb(hexB);
    const w = Math.max(0, Math.min(1, weightB));
    return rgbToHex(
      a.r + (b.r - a.r) * w,
      a.g + (b.g - a.g) * w,
      a.b + (b.b - a.b) * w
    );
  }

  function relativeLuminance(hex) {
    const { r, g, b } = hexToRgb(hex);
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function contrastRatio(hexA, hexB) {
    const l1 = relativeLuminance(hexA);
    const l2 = relativeLuminance(hexB);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  function bestTextColor(bgHex) {
    return contrastRatio(bgHex, '#FFFFFF') >= contrastRatio(bgHex, '#111116') ? '#FFFFFF' : '#111116';
  }

  function ensureReadableColor(fgHex, bgHex, targetRatio = 4.6) {
    if (contrastRatio(fgHex, bgHex) >= targetRatio) return fgHex;
    const target = bestTextColor(bgHex);
    for (let step = 1; step <= 20; step += 1) {
      const candidate = mixHex(fgHex, target, step / 20);
      if (contrastRatio(candidate, bgHex) >= targetRatio) return candidate;
    }
    return target;
  }

  function loadSavedTheme() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_THEME) || 'null');
      if (raw && typeof raw === 'object') {
        return { mode: raw.mode === 'dark' ? 'dark' : 'light' };
      }
    } catch (_) {
      // ignore invalid storage
    }
    return { ...DEFAULT_THEME };
  }

  function syncThemeToggleButton() {
    const btn = $('openThemeModalBtn');
    if (!btn) return;
    const isDark = state.theme.mode === 'dark';
    btn.textContent = isDark ? 'Cozy Theme' : 'Dark Theme';
    btn.title = isDark ? 'Switch to Cozy theme' : 'Switch to Dark theme';
  }

  function applyTheme(nextTheme, { save = true } = {}) {
    const mode = nextTheme && nextTheme.mode === 'dark' ? 'dark' : 'light';
    state.theme = { mode };

    const root = document.documentElement;
    if (mode === 'dark') {
      root.setAttribute('data-theme', 'dark');
      root.setAttribute('data-theme-tone', 'dark');
    } else {
      root.removeAttribute('data-theme');
      root.removeAttribute('data-theme-tone');
    }

    syncThemeToggleButton();

    if (save) {
      try {
        localStorage.setItem(STORAGE_THEME, JSON.stringify(state.theme));
      } catch (_) {
        // ignore quota errors
      }
    }
  }

  function toggleThemeMode() {
    const nextMode = state.theme.mode === 'dark' ? 'light' : 'dark';
    applyTheme({ mode: nextMode });
  }

  function initTheme() {
    const saved = loadSavedTheme();
    state.theme = saved;
    applyTheme(saved, { save: false });
  }

  // ==================== STORAGE ====================
  function loadOwnerTokens() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_OWNER_TOKENS) || '{}') || {};
    } catch (_) {
      return {};
    }
  }

  function getOwnerToken(code) {
    if (!code) return '';
    const tokens = loadOwnerTokens();
    return tokens[String(code).toUpperCase()] || '';
  }

  function saveOwnerToken(code, token) {
    if (!code || !token) return;
    const tokens = loadOwnerTokens();
    tokens[String(code).toUpperCase()] = token;
    localStorage.setItem(STORAGE_OWNER_TOKENS, JSON.stringify(tokens));
  }

  function loadRoomPassTokens() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_ROOM_PASS_TOKENS) || '{}') || {};
    } catch (_) {
      return {};
    }
  }

  function getRoomPassToken(code) {
    if (!code) return '';
    const tokens = loadRoomPassTokens();
    return tokens[String(code).toUpperCase()] || '';
  }

  function saveRoomPassToken(code, token) {
    if (!code || !token) return;
    const tokens = loadRoomPassTokens();
    tokens[String(code).toUpperCase()] = token;
    localStorage.setItem(STORAGE_ROOM_PASS_TOKENS, JSON.stringify(tokens));
  }

  function clearRoomPassToken(code) {
    if (!code) return;
    const tokens = loadRoomPassTokens();
    delete tokens[String(code).toUpperCase()];
    localStorage.setItem(STORAGE_ROOM_PASS_TOKENS, JSON.stringify(tokens));
  }

  function saveActiveSession(code, playerName, extra = {}) {
    const payload = {
      code: String(code).toUpperCase(),
      playerName,
      ...extra
    };
    localStorage.setItem(STORAGE_ACTIVE_ROOM, JSON.stringify(payload));
    if (playerName) {
      localStorage.setItem(STORAGE_LAST_NAME, playerName);
      saveProfile({ name: playerName });
    }
  }

  function loadActiveSession() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_ACTIVE_ROOM) || 'null');
      if (raw && raw.code && raw.playerName) return raw;
    } catch (_) {
      // ignore
    }
    return null;
  }

  function clearActiveSession() {
    localStorage.removeItem(STORAGE_ACTIVE_ROOM);
  }

  function loadProfile() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_PROFILE) || 'null');
      if (raw && typeof raw === 'object') {
        const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : '';
        const avatar = isValidAvatarDataUrl(raw.avatar) ? raw.avatar : null;
        return { name: name || (localStorage.getItem(STORAGE_LAST_NAME) || '').trim().slice(0, 40), avatar };
      }
    } catch (_) {
      // ignore invalid storage
    }
    const fallbackName = (localStorage.getItem(STORAGE_LAST_NAME) || '').trim().slice(0, 40);
    return { name: fallbackName, avatar: null };
  }

  function saveProfile(partial = {}) {
    const nextName =
      partial.name !== undefined
        ? String(partial.name || '').trim().slice(0, 40)
        : state.profile.name;
    const nextAvatar =
      partial.avatar !== undefined
        ? isValidAvatarDataUrl(partial.avatar)
          ? partial.avatar
          : null
        : state.profile.avatar;
    state.profile = { name: nextName, avatar: nextAvatar };
    try {
      localStorage.setItem(STORAGE_PROFILE, JSON.stringify(state.profile));
      if (nextName) {
        localStorage.setItem(STORAGE_LAST_NAME, nextName);
      }
    } catch (_) {
      // ignore storage quota errors
    }
    syncProfileUI();
  }

  function syncProfileUI({ forceFillInputs = false } = {}) {
    const { name, avatar } = state.profile;
    const profileInput = $('profileNameInput');
    if (profileInput && document.activeElement !== profileInput) {
      profileInput.value = name;
    }
    applyAvatarElement($('profileAvatarPreview'), name || '?', avatar);
    applyAvatarElement($('topbarProfileTriggerAvatar'), name || '?', avatar);
    if ($('clearProfileAvatarBtn')) {
      $('clearProfileAvatarBtn').classList.toggle('hidden', !avatar);
    }

    // Auto-fill name inputs across Lobby & Join modals
    const fillTargets = ['createOwnerName', 'joinPlayerName', 'publicJoinName'];
    for (const id of fillTargets) {
      const input = $(id);
      if (!input || document.activeElement === input) continue;
      if (forceFillInputs || !input.value.trim()) {
        input.value = name;
      }
    }

    // Update topbar player profile pill if in a room
    if (state.roomCode && state.playerName) {
      applyAvatarElement($('topbarAvatar'), state.playerName);
      if ($('topbarPlayerName')) {
        $('topbarPlayerName').textContent = state.playerName;
      }
    }
  }

  // ==================== DRAWFUL 2 CANVAS ICON EDITOR ====================
  function updateDrawToolbarUI() {
    document.querySelectorAll('[data-draw-color]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.drawColor.toUpperCase() === state.draw.color.toUpperCase());
    });
    document.querySelectorAll('[data-draw-size]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.drawSize) === state.draw.size);
    });
    if ($('drawToolBrush')) $('drawToolBrush').classList.toggle('active', state.draw.tool === 'brush');
    if ($('drawToolEraser')) $('drawToolEraser').classList.toggle('active', state.draw.tool === 'eraser');
    if ($('drawUndoBtn')) $('drawUndoBtn').disabled = state.draw.history.length === 0;
  }

  function pushDrawHistory() {
    const canvas = $('drawIconCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      const snap = ctx.getImageData(0, 0, canvas.width, canvas.height);
      state.draw.history.push(snap);
      if (state.draw.history.length > 25) {
        state.draw.history.shift();
      }
    } catch (_) {
      // ignore
    }
    updateDrawToolbarUI();
  }

  function undoDrawCanvas() {
    const canvas = $('drawIconCanvas');
    if (!canvas || !state.draw.history.length) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const prev = state.draw.history.pop();
    if (prev) {
      ctx.putImageData(prev, 0, 0);
    }
    updateDrawToolbarUI();
  }

  function clearDrawCanvas(recordUndo = true) {
    const canvas = $('drawIconCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (recordUndo) pushDrawHistory();
    state.draw.bgColor = '#FFFFFF';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    updateDrawToolbarUI();
  }

  function fillDrawBackground() {
    const canvas = $('drawIconCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    pushDrawHistory();
    state.draw.bgColor = state.draw.color;
    ctx.fillStyle = state.draw.bgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    updateDrawToolbarUI();
  }

  function exportCanvasDataUrl(canvas) {
    const TARGET_LEN = 25 * 1024;
    const tryEncode = (srcCanvas, size, qualities) => {
      const target = document.createElement('canvas');
      target.width = size;
      target.height = size;
      const tctx = target.getContext('2d');
      tctx.fillStyle = '#FFFFFF';
      tctx.fillRect(0, 0, size, size);
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      tctx.drawImage(srcCanvas, 0, 0, size, size);

      for (const q of qualities) {
        let url = '';
        try {
          url = target.toDataURL('image/webp', q);
        } catch (_) {
          url = '';
        }
        if (isValidAvatarDataUrl(url) && url.length <= TARGET_LEN) {
          return url;
        }
      }
      const pngUrl = target.toDataURL('image/png');
      if (isValidAvatarDataUrl(pngUrl) && pngUrl.length <= MAX_AVATAR_DATA_URL_LEN) {
        return pngUrl;
      }
      return null;
    };

    const at128 = tryEncode(canvas, 128, [0.82, 0.72, 0.58, 0.45]);
    if (at128) return at128;
    const at96 = tryEncode(canvas, 96, [0.72, 0.55, 0.4]);
    if (at96) return at96;

    const fallback = document.createElement('canvas');
    fallback.width = 96;
    fallback.height = 96;
    const fctx = fallback.getContext('2d');
    fctx.drawImage(canvas, 0, 0, 96, 96);
    const url = fallback.toDataURL('image/png');
    return isValidAvatarDataUrl(url) ? url : null;
  }

  function encodeIconCode(dataUrl) {
    if (typeof dataUrl !== 'string') return '';
    const m = dataUrl.match(/^data:image\/(png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return dataUrl;
    return `ICON-${m[2]}`;
  }

  function decodeIconCode(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s) return null;
    if (/^data:image\/(png|webp|jpeg|jpg|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(s)) {
      return s.replace(/\s+/g, '');
    }
    const prefixed = s.match(/^ICON-(?:([PW]):)?([A-Za-z0-9+/=\s]+)$/i);
    if (prefixed) {
      const tag = (prefixed[1] || '').toUpperCase();
      const b64 = prefixed[2].replace(/\s+/g, '');
      if (b64.length < 16) return null;
      let mime = 'image/png';
      if (tag === 'W' || b64.startsWith('UklGR')) mime = 'image/webp';
      else if (tag === 'P' || b64.startsWith('iVBOR')) mime = 'image/png';
      else if (b64.startsWith('/9j/')) mime = 'image/jpeg';
      else if (b64.startsWith('R0lGOD')) mime = 'image/gif';
      return `data:${mime};base64,${b64}`;
    }
    return null;
  }

  function drawImageCenterCroppedToCanvas(img) {
    const canvas = $('drawIconCanvas');
    if (!canvas || !img) return false;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const iw = img.naturalWidth || img.width || 0;
    const ih = img.naturalHeight || img.height || 0;
    if (!iw || !ih) return false;

    pushDrawHistory();
    const side = Math.min(iw, ih);
    const sx = (iw - side) / 2;
    const sy = (ih - side) / 2;
    ctx.save();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, side, side, 0, 0, canvas.width, canvas.height);
    ctx.restore();
    updateDrawToolbarUI();
    return true;
  }

  function loadDataUrlToDrawCanvas(dataUrl, successMsg) {
    return new Promise((resolve) => {
      if (!dataUrl) {
        resolve(false);
        return;
      }
      const img = new Image();
      img.onload = () => {
        const ok = drawImageCenterCroppedToCanvas(img);
        if (ok && successMsg) toast(successMsg);
        resolve(ok);
      };
      img.onerror = () => {
        toast('Could not read that image or icon code.');
        resolve(false);
      };
      img.src = dataUrl;
    });
  }

  function loadBlobToDrawCanvas(blob, successMsg) {
    return new Promise((resolve) => {
      if (!blob) {
        resolve(false);
        return;
      }
      const reader = new FileReader();
      reader.onload = async () => {
        const ok = await loadDataUrlToDrawCanvas(String(reader.result || ''), successMsg);
        resolve(ok);
      };
      reader.onerror = () => {
        toast('Could not read image file.');
        resolve(false);
      };
      reader.readAsDataURL(blob);
    });
  }

  async function copyDrawCanvasImage() {
    const canvas = $('drawIconCanvas');
    if (!canvas) return;
    try {
      if (navigator.clipboard && navigator.clipboard.write && typeof window.ClipboardItem === 'function') {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (blob) {
          await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
          toast('Icon image copied to clipboard!');
          return;
        }
      }
    } catch (_) {
      // Fallback to copying compact ICON-... code text below
    }
    const compact = exportCanvasDataUrl(canvas) || canvas.toDataURL('image/png');
    const code = encodeIconCode(compact);
    await copyText(code, 'Icon code copied to clipboard!');
  }

  function saveDrawCanvasPng() {
    const canvas = $('drawIconCanvas');
    if (!canvas) return;
    const pngUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = 'most-likely-to-icon.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('⬇ Saved icon as PNG!');
  }

  function toggleDrawPasteBox(forceOpen = undefined) {
    const wrap = $('drawPasteBoxWrap');
    const input = $('drawPasteCodeInput');
    if (!wrap) return;
    const open = forceOpen !== undefined ? forceOpen : wrap.classList.contains('hidden');
    wrap.classList.toggle('hidden', !open);
    if (open && input) {
      input.value = '';
      setTimeout(() => input.focus(), 20);
    }
  }

  async function applyDrawPasteText(rawText) {
    const decoded = decodeIconCode(rawText);
    if (!decoded) {
      toast('Paste a valid image, ICON-... code, or data:image/... URL.');
      return false;
    }
    const ok = await loadDataUrlToDrawCanvas(decoded, 'Imported icon onto canvas!');
    if (ok) {
      toggleDrawPasteBox(false);
    }
    return ok;
  }

  async function handlePasteImageOrCodeButton() {
    // 1. Try reading clipboard image items directly
    if (navigator.clipboard && navigator.clipboard.read) {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = (item.types || []).find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            if (blob) {
              await loadBlobToDrawCanvas(blob, 'Pasted image onto canvas!');
              toggleDrawPasteBox(false);
              return;
            }
          }
        }
      } catch (_) {
        // Fall through to readText / inline paste box
      }
    }

    // 2. Try reading clipboard text for ICON-... or data:image/...
    if (navigator.clipboard && navigator.clipboard.readText) {
      try {
        const text = await navigator.clipboard.readText();
        const decoded = decodeIconCode(text);
        if (decoded) {
          await loadDataUrlToDrawCanvas(decoded, 'Pasted icon code onto canvas!');
          toggleDrawPasteBox(false);
          return;
        }
      } catch (_) {
        // Fall through to inline paste box
      }
    }

    // 3. Fallback: open inline paste box so user can press Ctrl+V (image or code)
    toggleDrawPasteBox(true);
    toast('Press Ctrl+V to paste an image or ICON-... code!');
  }

  function openDrawIconModal() {
    const backdrop = $('drawIconModalBackdrop');
    const canvas = $('drawIconCanvas');
    if (!backdrop || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    state.draw.history = [];
    state.draw.tool = 'brush';
    state.draw.bgColor = '#FFFFFF';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    toggleDrawPasteBox(false);

    if (isValidAvatarDataUrl(state.profile.avatar)) {
      const img = new Image();
      img.onload = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      };
      img.src = state.profile.avatar;
    }

    backdrop.classList.remove('hidden');
    updateDrawToolbarUI();
  }

  function closeDrawIconModal() {
    const backdrop = $('drawIconModalBackdrop');
    if (backdrop) backdrop.classList.add('hidden');
    toggleDrawPasteBox(false);
    state.draw.drawing = false;
  }

  async function syncProfileAvatarToServer(avatar) {
    if (!state.roomCode || !state.playerName) return;
    try {
      const data = await apiRequest(`/api/rooms/${encodeURIComponent(state.roomCode)}/profile`, {
        method: 'POST',
        body: {
          playerName: state.playerName,
          avatar: avatar || null
        }
      });
      if (data && data.room) {
        applyRoomState(data.room, { preserveMyAnswers: true });
        renderCurrentActiveView();
      }
    } catch (err) {
      toast(err.message || 'Saved locally, but could not sync icon to room');
    }
  }

  async function saveDrawnIcon() {
    const canvas = $('drawIconCanvas');
    if (!canvas) return;
    const dataUrl = exportCanvasDataUrl(canvas);
    if (!dataUrl) {
      toast('Could not encode icon — try clearing and drawing again.');
      return;
    }
    saveProfile({ avatar: dataUrl });
    closeDrawIconModal();
    if (state.roomCode && state.playerName) {
      await syncProfileAvatarToServer(dataUrl);
      toast('Icon updated for everyone in the room!');
    } else {
      toast('Icon saved to your device profile!');
    }
  }

  function bindDrawIconCanvas() {
    const canvas = $('drawIconCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const getCanvasCoords = (e) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / (rect.width || 1);
      const scaleY = canvas.height / (rect.height || 1);
      return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY
      };
    };

    const strokeColor = () => (state.draw.tool === 'eraser' ? state.draw.bgColor : state.draw.color);

    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pushDrawHistory();
      state.draw.drawing = true;
      const { x, y } = getCanvasCoords(e);
      state.draw.lastX = x;
      state.draw.lastY = y;
      if (canvas.setPointerCapture) {
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
      }
      ctx.save();
      ctx.fillStyle = strokeColor();
      ctx.beginPath();
      ctx.arc(x, y, state.draw.size / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!state.draw.drawing) return;
      e.preventDefault();
      const { x, y } = getCanvasCoords(e);
      ctx.save();
      ctx.strokeStyle = strokeColor();
      ctx.lineWidth = state.draw.size;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(state.draw.lastX, state.draw.lastY);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.restore();
      state.draw.lastX = x;
      state.draw.lastY = y;
    });

    const endStroke = () => {
      state.draw.drawing = false;
    };
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);
  }

  function setRoomUrlParam(code) {
    try {
      if (code) {
        const next = `${window.location.pathname}?room=${encodeURIComponent(code)}`;
        window.history.replaceState(null, '', next);
      } else {
        window.history.replaceState(null, '', window.location.pathname);
      }
    } catch (_) {
      // ignore history errors
    }
  }

  function handlePageUnload() {
    if (!state.roomCode || !state.playerName || state.disconnectSent) return;
    state.disconnectSent = true;
    const code = state.roomCode;
    const playerName = state.playerName;
    try {
      localStorage.setItem(
        STORAGE_ACTIVE_ROOM,
        JSON.stringify({
          code: String(code).toUpperCase(),
          playerName,
          closedAt: Date.now()
        })
      );
    } catch (_) {
      // ignore
    }
    const payload = {
      playerName,
      roomPassToken: getRoomPassToken(code) || undefined,
      ownerToken: getOwnerToken(code) || undefined
    };
    const url = `/api/rooms/${encodeURIComponent(code)}/disconnect`;
    try {
      if (navigator.sendBeacon) {
        const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
        navigator.sendBeacon(url, blob);
      }
    } catch (_) {
      // ignore beacon errors
    }
  }

  // ==================== ROOM DATA & TIMER HELPERS ====================
  function clampInt(val, min, max, fallback) {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, Math.round(num)));
  }

  function describeDeckBalance(count) {
    const n = clampInt(count, MIN_QUESTION_COUNT, MAX_QUESTION_COUNT, DEFAULT_QUESTION_COUNT);
    if (n === MAX_QUESTION_COUNT) return 'All 300 questions across 8 categories';
    if (n % 8 === 0 && n / 8 <= 35) return `${n / 8} per category`;
    if (n < 8) return `${n} random across 8 categories`;
    const lo = Math.floor(n / 8);
    const hi = Math.ceil(n / 8);
    return `${lo}–${hi} per category`;
  }

  function getDeckSize(roomObj = state.room) {
    if (!roomObj) return DEFAULT_QUESTION_COUNT;
    const idsLen = Array.isArray(roomObj.questionIds) ? roomObj.questionIds.length : 0;
    const rawCount = Number(roomObj.questionCount);
    if (Number.isFinite(rawCount) && rawCount >= 1) return Math.round(rawCount);
    return idsLen || DEFAULT_QUESTION_COUNT;
  }

  function updateRoomOpenTimerDisplay() {
    const corner = $('roomOpenTimerCorner');
    const el = $('roomOpenTimerDisplay');
    const show = Boolean(state.room && state.room.createdAt && state.currentView !== 'lobby');
    if (corner) corner.classList.toggle('hidden', !show);
    if (!el) return;
    if (!show) {
      el.textContent = '00:00';
      return;
    }
    const startMs = Date.parse(state.room.createdAt);
    if (!Number.isFinite(startMs)) {
      el.textContent = '00:00';
      return;
    }
    el.textContent = formatClock(Math.max(0, (Date.now() - startMs) / 1000));
  }

  function formatClock(totalSeconds) {
    const sec = Math.max(0, Math.ceil(totalSeconds));
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const rem = sec % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    }
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function getRoomTimers(room = state.room) {
    if (!room || typeof room !== 'object') {
      return { cardTimerSeconds: 0, gameTimerSeconds: 0 };
    }
    const hasCard = room.cardTimerSeconds !== undefined && room.cardTimerSeconds !== null;
    const hasGame = room.gameTimerSeconds !== undefined && room.gameTimerSeconds !== null;
    if (hasCard || hasGame) {
      const c = Number(room.cardTimerSeconds || 0);
      const g = Number(room.gameTimerSeconds || 0);
      return {
        cardTimerSeconds: Number.isFinite(c) && c > 0 ? Math.round(c) : 0,
        gameTimerSeconds: Number.isFinite(g) && g > 0 ? Math.round(g) : 0
      };
    }
    const mode = room.timerMode || 'none';
    const secs = Number(room.timerSeconds || 0);
    if (mode === 'per_question' && secs > 0) {
      return { cardTimerSeconds: Math.round(secs), gameTimerSeconds: 0 };
    }
    if (mode === 'total' && secs > 0) {
      return { cardTimerSeconds: 0, gameTimerSeconds: Math.round(secs) };
    }
    return { cardTimerSeconds: 0, gameTimerSeconds: 0 };
  }

  function formatTimersSummary(cardTimerSeconds, gameTimerSeconds) {
    const parts = [];
    if (cardTimerSeconds > 0) {
      parts.push(`${cardTimerSeconds}s/card`);
    }
    if (gameTimerSeconds > 0) {
      if (gameTimerSeconds % 60 === 0) parts.push(`${gameTimerSeconds / 60}m game`);
      else parts.push(`${formatClock(gameTimerSeconds)} game`);
    }
    return parts.length ? parts.join(' · ') : 'Off';
  }

  function getTotalTimerState(room = state.room) {
    const { gameTimerSeconds } = getRoomTimers(room);
    if (!room || gameTimerSeconds <= 0) {
      return { active: false, running: false, paused: false, expired: false, remainingMs: 0, totalMs: 0 };
    }
    const totalMs = gameTimerSeconds * 1000;
    const nowServer = Date.now() + state.serverClockOffsetMs;
    if (typeof room.timerEndsAt === 'number' && Number.isFinite(room.timerEndsAt)) {
      const remainingMs = Math.max(0, room.timerEndsAt - nowServer);
      const expired = remainingMs <= 0;
      return { active: true, running: !expired, paused: false, expired, remainingMs, totalMs };
    }
    if (typeof room.timerPausedRemainingMs === 'number' && Number.isFinite(room.timerPausedRemainingMs)) {
      const remainingMs = Math.max(0, room.timerPausedRemainingMs);
      const expired = remainingMs <= 0;
      return { active: true, running: false, paused: !expired, expired, remainingMs, totalMs };
    }
    return { active: true, running: false, paused: false, expired: false, remainingMs: totalMs, totalMs };
  }

  function isVotingLocked() {
    return getTotalTimerState(state.room).expired;
  }

  function getRoomQuestions() {
    const ids = (state.room && state.room.questionIds) || [];
    return ids.map((id) => QUESTION_BY_ID[id]).filter(Boolean);
  }

  function getMyAnswers() {
    return (state.room && state.room.myAnswers) || {};
  }

  function getTotalRoomVotes() {
    if (!state.room || !state.room.results) return 0;
    const ids = state.room.questionIds || [];
    let total = 0;
    for (const qId of ids) {
      const stat = state.room.results[qId];
      if (stat && typeof stat.total === 'number') total += stat.total;
    }
    return total;
  }

  function applyRoomState(newRoom, opts = {}) {
    if (!newRoom) return;
    if (typeof newRoom.serverNow === 'number' && Number.isFinite(newRoom.serverNow)) {
      state.serverClockOffsetMs = newRoom.serverNow - Date.now();
    }

    const prevDeckKey =
      state.room && Array.isArray(state.room.questionIds) ? state.room.questionIds.join(',') : '';
    const nextDeckKey = Array.isArray(newRoom.questionIds) ? newRoom.questionIds.join(',') : '';
    const deckChanged = Boolean(prevDeckKey && nextDeckKey && prevDeckKey !== nextDeckKey);

    const prevAnswers = state.room && state.room.myAnswers ? { ...state.room.myAnswers } : null;
    const shouldPreserveAnswers =
      !deckChanged &&
      opts.preserveMyAnswers &&
      prevAnswers &&
      Object.keys(prevAnswers).length > 0 &&
      (!newRoom.myAnswers || Object.keys(newRoom.myAnswers).length === 0);

    state.room = {
      ...newRoom,
      myAnswers: shouldPreserveAnswers ? prevAnswers : { ...(newRoom.myAnswers || {}) }
    };

    if (opts.seedSeenFeed) {
      state.seenFeedIds = new Set((state.room.feed || []).map((item) => item.id));
    }

    if (deckChanged) {
      clearPartyRevealIntro();
      hidePartyAllVotedOverlay();
      state.partyAllVotedDismissedKey = '';
      state.partyRevealIntroDoneKey = '';
      state.deck = getRoomQuestions();
      state.deckIndex = 0;
      state.spotlightFriend = null;
      state.seenFeedIds = new Set((state.room.feed || []).map((item) => item.id));
      toast(`Deck updated to ${getDeckSize()} fresh questions!`);
      if (state.currentView === 'quiz') {
        renderCurrentCard('next');
      }
    }

    syncGlobalChrome();
    ensureTotalTimerLoop();
    ensurePartyRoundTimerLoop();
    syncTimerUI();
    ensureRoomPolling();
    if (state.currentView !== 'lobby') {
      syncRadioFromRoom(state.room);
    }
  }

  // ==================== API CLIENT ====================
  async function apiRequest(path, options = {}) {
    const codeForAuth = options.roomCode || state.roomCode;
    const token = getOwnerToken(codeForAuth);
    const passToken = options.roomPassToken || getRoomPassToken(codeForAuth);
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers['X-Owner-Token'] = token;
    }
    if (passToken) {
      headers['X-Room-Pass'] = passToken;
    }

    const res = await fetch(path, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store'
    });

    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      data = {};
    }

    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function refreshRoomState({ silent = false, seedSeenFeed = false } = {}) {
    if (!state.roomCode) return;
    const q = state.playerName ? `?player=${encodeURIComponent(state.playerName)}` : '';
    try {
      const data = await apiRequest(`/api/rooms/${encodeURIComponent(state.roomCode)}${q}`);
      state.isOwner = Boolean(data.isOwner);
      applyRoomState(data.room, { seedSeenFeed });
      return data;
    } catch (err) {
      if (!silent) {
        console.error(err);
        toast(err.message || 'Could not refresh room data');
      }
      throw err;
    }
  }

  async function submitVoteToServer(qId, target, addToRoster = false) {
    if (!state.roomCode || !state.playerName || !state.room) return;

    // Snapshot previous value for rollback on error (e.g., Time's up!)
    if (!state.room.myAnswers) state.room.myAnswers = {};
    const hadPrev = Object.prototype.hasOwnProperty.call(state.room.myAnswers, qId);
    const prevVal = state.room.myAnswers[qId];

    // Optimistic local update
    if (!target) {
      delete state.room.myAnswers[qId];
    } else {
      state.room.myAnswers[qId] = target;
      if (addToRoster) {
        if (!Array.isArray(state.room.friends)) state.room.friends = [];
        const exists = state.room.friends.some((f) => normalizeKey(f) === normalizeKey(target));
        if (!exists) state.room.friends.push(target);
      }
    }

    state.pendingSaves += 1;
    updateSaveBadge();

    try {
      const data = await apiRequest(`/api/rooms/${encodeURIComponent(state.roomCode)}/vote`, {
        method: 'POST',
        body: {
          playerName: state.playerName,
          questionId: qId,
          target: target || null,
          addToRoster: Boolean(addToRoster)
        }
      });

      // Keep local optimistic answers if other rapid votes are still in flight
      const preserveLocal = state.pendingSaves > 1;
      const localSnapshot = { ...(state.room.myAnswers || {}) };
      applyRoomState(data.room);
      if (preserveLocal) {
        state.room.myAnswers = { ...(state.room.myAnswers || {}), ...localSnapshot };
      } else if (target) {
        state.room.myAnswers[qId] = target;
      } else {
        delete state.room.myAnswers[qId];
      }
    } catch (err) {
      console.error(err);
      if (state.room && state.room.myAnswers) {
        if (hadPrev) state.room.myAnswers[qId] = prevVal;
        else delete state.room.myAnswers[qId];
      }
      toast(err.message || 'Could not save vote');
      if (err.status === 400 && /time's up/i.test(err.message || '')) {
        refreshRoomState({ silent: true }).catch(() => {});
      }
    } finally {
      state.pendingSaves = Math.max(0, state.pendingSaves - 1);
      updateSaveBadge();
      syncGlobalChrome();
      syncTimerUI();
      if (state.room && state.room.gameMode === 'party' && state.currentView === 'play') {
        renderPartyStage();
      }
    }
  }

  async function patchRoomSettings(payload, successMsg, opts = {}) {
    if (!state.roomCode) return;
    const q = state.playerName ? `?player=${encodeURIComponent(state.playerName)}` : '';
    const data = await apiRequest(`/api/rooms/${encodeURIComponent(state.roomCode)}/settings${q}`, {
      method: 'PATCH',
      body: payload
    });
    if (data.roomPassToken) {
      saveRoomPassToken(state.roomCode, data.roomPassToken);
    } else if (data.room && !data.room.hasPassword) {
      clearRoomPassToken(state.roomCode);
    }
    applyRoomState(data.room, { preserveMyAnswers: true });
    if (opts.syncOwnerControls) {
      syncOwnerControlsFromRoom();
    }
    if (successMsg) toast(successMsg);
    renderCurrentActiveView();
  }

  async function sendPartyAction(action) {
    if (!state.isOwner || !state.roomCode) return;
    const q = state.playerName ? `?player=${encodeURIComponent(state.playerName)}` : '';
    try {
      const data = await apiRequest(`/api/rooms/${encodeURIComponent(state.roomCode)}/party${q}`, {
        method: 'POST',
        body: { action }
      });
      applyRoomState(data.room);
      renderCurrentActiveView();
    } catch (err) {
      toast(err.message || 'Could not update party state');
    }
  }

  function getMyPlayerSummary() {
    if (!state.room || !Array.isArray(state.room.playersSummary) || !state.playerName) return null;
    const myKey = normalizeKey(state.playerName);
    return (
      state.room.playersSummary.find((p) => p && (p.key === myKey || normalizeKey(p.name) === myKey)) ||
      null
    );
  }

  async function toggleReadyUp() {
    if (!state.roomCode || !state.playerName || !state.room) return;
    const me = getMyPlayerSummary();
    const nextReady = !(me && me.ready);
    try {
      const data = await apiRequest(`/api/rooms/${encodeURIComponent(state.roomCode)}/ready`, {
        method: 'POST',
        body: {
          playerName: state.playerName,
          ready: nextReady
        }
      });
      if (data && data.room) {
        applyRoomState(data.room, { preserveMyAnswers: true });
        renderCurrentActiveView();
      }
    } catch (err) {
      toast(err.message || 'Could not update ready status');
    }
  }

  // ==================== TIMER ENGINE (PER-QUESTION & TOTAL GAME) ====================
  function stopPerQuestionTimer() {
    if (state.perQuestionTimerInterval) {
      clearInterval(state.perQuestionTimerInterval);
      state.perQuestionTimerInterval = null;
    }
    state.perQuestionDeadline = null;
  }

  function startPerQuestionTimer() {
    stopPerQuestionTimer();
    const wrap = $('perQuestionTimerWrap');
    const pill = $('quizTimerPill');
    const room = state.room;
    const { cardTimerSeconds, gameTimerSeconds } = getRoomTimers(room);

    if (
      state.currentView !== 'quiz' ||
      !room ||
      cardTimerSeconds <= 0 ||
      isVotingLocked() ||
      !state.deck[state.deckIndex]
    ) {
      if (wrap) wrap.classList.add('hidden');
      if (pill && gameTimerSeconds <= 0) {
        pill.classList.add('hidden');
      }
      return;
    }

    const durationMs = cardTimerSeconds * 1000;
    state.perQuestionDeadline = Date.now() + durationMs;

    if (wrap) wrap.classList.remove('hidden');
    if (pill && gameTimerSeconds <= 0) pill.classList.remove('hidden');

    const updatePerQ = () => {
      if (state.currentView !== 'quiz' || !state.perQuestionDeadline || isVotingLocked()) {
        stopPerQuestionTimer();
        return;
      }
      const remainingMs = Math.max(0, state.perQuestionDeadline - Date.now());
      const remainingSec = Math.ceil(remainingMs / 1000);
      const pct = durationMs > 0 ? Math.max(0, Math.min(100, (remainingMs / durationMs) * 100)) : 0;

      const isDanger = remainingSec <= 3 || pct <= 15;
      const isWarning = !isDanger && (remainingSec <= 5 || pct <= 35);

      if ($('perQuestionTimerText')) $('perQuestionTimerText').textContent = `${remainingSec}s`;
      if ($('perQuestionTimerFill')) $('perQuestionTimerFill').style.width = `${pct}%`;
      if (wrap) {
        wrap.classList.toggle('timer-warning', isWarning);
        wrap.classList.toggle('timer-danger', isDanger);
      }
      if (pill && gameTimerSeconds <= 0) {
        pill.textContent = `${remainingSec}s`;
        pill.classList.remove('timer-paused');
        pill.classList.toggle('timer-warning', isWarning);
        pill.classList.toggle('timer-danger', isDanger);
      }

      if (remainingMs <= 0) {
        stopPerQuestionTimer();
        clearTimeout(state.autoAdvanceTimer);
        toast("Time's up on this card — skipping!");
        if (state.deckIndex < state.deck.length - 1) {
          state.deckIndex += 1;
          renderCurrentCard('next');
        } else {
          showCompletionScreen();
        }
      }
    };

    updatePerQ();
    state.perQuestionTimerInterval = setInterval(updatePerQ, 100);
  }

  function stopPartyRoundTimerLoop() {
    if (state.partyTimerInterval) {
      clearInterval(state.partyTimerInterval);
      state.partyTimerInterval = null;
    }
  }

  function syncPartyRoundTimerUI() {
    const wrap = $('partyRoundTimerWrap');
    const room = state.room;
    if (
      !room ||
      room.gameMode !== 'party' ||
      room.partyPhase !== 'voting' ||
      typeof room.partyRoundEndsAt !== 'number' ||
      !Number.isFinite(room.partyRoundEndsAt)
    ) {
      if (wrap) wrap.classList.add('hidden');
      return;
    }

    const { cardTimerSeconds } = getRoomTimers(room);
    const totalMs = Math.max(1000, (cardTimerSeconds || 15) * 1000);
    const nowServer = Date.now() + state.serverClockOffsetMs;
    const remainingMs = Math.max(0, room.partyRoundEndsAt - nowServer);
    const remainingSec = Math.ceil(remainingMs / 1000);
    const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
    const isDanger = remainingSec <= 3 || pct <= 15;
    const isWarning = !isDanger && (remainingSec <= 5 || pct <= 35);

    if (wrap) {
      wrap.classList.remove('hidden');
      wrap.classList.toggle('timer-warning', isWarning);
      wrap.classList.toggle('timer-danger', isDanger);
    }
    if ($('partyRoundTimerText')) $('partyRoundTimerText').textContent = `${remainingSec}s`;
    if ($('partyRoundTimerFill')) $('partyRoundTimerFill').style.width = `${pct}%`;

    const roundKey = `${room.code}:${room.partyRoundIndex}:${room.partyRoundEndsAt}`;
    if (remainingMs <= 0 && state.partyTimerTriggeredExpiryFor !== roundKey) {
      state.partyTimerTriggeredExpiryFor = roundKey;
      refreshRoomState({ silent: true })
        .then(() => {
          if (state.currentView === 'play') renderPlayOverview();
        })
        .catch(() => {});
    }
  }

  function ensurePartyRoundTimerLoop() {
    const room = state.room;
    const active =
      Boolean(state.roomCode && room) &&
      room.gameMode === 'party' &&
      room.partyPhase === 'voting' &&
      typeof room.partyRoundEndsAt === 'number' &&
      Number.isFinite(room.partyRoundEndsAt);

    if (active) {
      syncPartyRoundTimerUI();
      if (!state.partyTimerInterval) {
        state.partyTimerInterval = setInterval(syncPartyRoundTimerUI, 100);
      }
    } else {
      stopPartyRoundTimerLoop();
      if ($('partyRoundTimerWrap')) $('partyRoundTimerWrap').classList.add('hidden');
    }
  }

  function stopTotalTimerLoop() {
    if (state.totalTimerInterval) {
      clearInterval(state.totalTimerInterval);
      state.totalTimerInterval = null;
    }
  }

  function ensureTotalTimerLoop() {
    if (state.room && state.roomCode) {
      if (!state.totalTimerInterval) {
        state.totalTimerInterval = setInterval(() => {
          updateRoomOpenTimerDisplay();
          const { gameTimerSeconds } = getRoomTimers(state.room);
          if (gameTimerSeconds > 0) syncTimerUI();
        }, 250);
      }
    } else {
      stopTotalTimerLoop();
    }
  }

  function syncTimesUpBanner(prefix, expired) {
    const banner = $(`${prefix}TimesUpBanner`);
    if (!banner) return;
    banner.classList.toggle('hidden', !expired);
    const isOwner = Boolean(state.isOwner);
    const extendBtn = $(`${prefix}TimesUpExtendBtn`);
    const restartBtn = $(`${prefix}TimesUpRestartBtn`);
    const removeBtn = $(`${prefix}TimesUpRemoveBtn`);
    if (extendBtn) extendBtn.classList.toggle('hidden', !isOwner);
    if (restartBtn) restartBtn.classList.toggle('hidden', !isOwner);
    if (removeBtn) removeBtn.classList.toggle('hidden', !isOwner);
    const desc = $(`${prefix}TimesUpDesc`);
    if (desc) {
      desc.textContent = isOwner
        ? 'The game clock reached 00:00. Add +2 min, restart the timer, or remove the limit to keep playing — or view Results!'
        : 'The game clock reached 00:00. Waiting for the host to add time, restart, or remove the limit — or view Results now.';
    }
  }

  let vintageClockRafId = 0;

  function stopVintageClockLoop() {
    if (vintageClockRafId) {
      cancelAnimationFrame(vintageClockRafId);
      vintageClockRafId = 0;
    }
  }

  function updateVintageClockHands(remMs, totalMs, { running = false, paused = false, danger = false, expired = false } = {}) {
    const safeTotal = Math.max(1000, Number(totalMs) || 60000);
    const clampedRem = expired ? 0 : Math.max(0, Math.min(safeTotal, Number(remMs) || 0));
    const elapsedMs = expired ? safeTotal : Math.max(0, safeTotal - clampedRem);
    const progress = Math.max(0, Math.min(1, elapsedMs / safeTotal));
    const sweepDeg = expired ? Math.max(360, Math.round(safeTotal / 1000) * 6) : Math.floor(elapsedMs / 1000) * 6;
    const progressDeg = Math.min(360, progress * 360);

    const arm = $('bottomTimerClockArm');
    const progressArm = $('bottomTimerClockProgressArm');
    const arc = $('bottomTimerClockArc');
    const bar = $('bottomGameTimerBar');

    if (arm) {
      const prevDeg = Number(arm.dataset.deg || '0');
      if (sweepDeg === 0 && prevDeg > 6) {
        arm.style.transition = 'none';
        arm.style.transform = 'rotate(0deg)';
        void arm.offsetWidth;
        arm.style.transition = '';
      } else {
        arm.style.transform = `rotate(${sweepDeg}deg)`;
      }
      arm.dataset.deg = String(sweepDeg);
    }
    if (progressArm) {
      progressArm.style.transform = `rotate(${progressDeg.toFixed(2)}deg)`;
      progressArm.dataset.deg = progressDeg.toFixed(2);
    }
    if (arc) {
      arc.style.strokeDashoffset = (292.17 * progress).toFixed(2);
      arc.dataset.progress = progress.toFixed(3);
    }
    if (bar) {
      bar.classList.toggle('timer-running', Boolean(running && !expired));
      bar.classList.toggle('timer-paused', Boolean(paused && !expired));
      bar.classList.toggle('timer-danger', Boolean(danger && !expired));
      bar.classList.toggle('timer-expired', Boolean(expired));
    }
  }

  function ensureVintageClockLoop() {
    if (vintageClockRafId) return;
    const tick = () => {
      const room = state.room;
      if (!room || !state.roomCode || !['play', 'quiz'].includes(state.currentView)) {
        vintageClockRafId = 0;
        return;
      }
      const { gameTimerSeconds } = getRoomTimers(room);
      if (!(gameTimerSeconds > 0)) {
        vintageClockRafId = 0;
        return;
      }
      const t = getTotalTimerState(room);
      const isDanger = Boolean(t.expired || (t.running && t.remainingMs <= 15000));
      updateVintageClockHands(t.remainingMs, gameTimerSeconds * 1000, {
        running: t.running,
        paused: t.paused,
        danger: isDanger,
        expired: Boolean(t.expired),
      });
      const bottomPill = $('bottomGameTimerPill');
      if (bottomPill) {
        bottomPill.textContent = t.expired ? '00:00' : formatClock(t.remainingMs / 1000);
        bottomPill.classList.toggle('timer-danger', isDanger);
        bottomPill.classList.toggle('timer-expired', Boolean(t.expired));
      }

      if (!t.running || t.expired) {
        vintageClockRafId = 0;
        return;
      }
      vintageClockRafId = requestAnimationFrame(tick);
    };
    vintageClockRafId = requestAnimationFrame(tick);
  }

  function syncTimerUI() {
    const room = state.room;
    const bottomBar = $('bottomGameTimerBar');
    const bottomPill = $('bottomGameTimerPill');
    const playPill = $('playTimerPill');
    const playPanel = $('playTimerPanel');
    const quizPill = $('quizTimerPill');
    const partyGamePill = $('partyGameTimerPill');
    const ownerClockBar = $('ownerGameClockBar');

    if (!room || !state.roomCode || state.currentView === 'lobby') {
      stopVintageClockLoop();
      if (bottomBar) bottomBar.classList.add('hidden');
      if (partyGamePill) partyGamePill.classList.add('hidden');
      syncTimesUpBanner('play', false);
      syncTimesUpBanner('quiz', false);
      syncTimesUpBanner('party', false);
      return;
    }

    const { cardTimerSeconds, gameTimerSeconds } = getRoomTimers(room);
    const hasCard = cardTimerSeconds > 0;
    const hasGame = gameTimerSeconds > 0;

    // Summary pill on Classic Play Overview
    if (playPill) {
      if (hasCard || hasGame) {
        playPill.textContent = formatTimersSummary(cardTimerSeconds, gameTimerSeconds);
        playPill.classList.remove('hidden');
      } else {
        playPill.classList.add('hidden');
      }
    }

    if (!hasCard && !hasGame) {
      stopVintageClockLoop();
      const wasLocked = state.wasLockedByTime;
      state.wasLockedByTime = false;
      if (bottomBar) bottomBar.classList.add('hidden');
      if (playPanel) playPanel.classList.add('hidden');
      if (quizPill) quizPill.classList.add('hidden');
      if (partyGamePill) partyGamePill.classList.add('hidden');
      if ($('perQuestionTimerWrap')) $('perQuestionTimerWrap').classList.add('hidden');
      if (ownerClockBar) ownerClockBar.classList.add('hidden');
      syncTimesUpBanner('play', false);
      syncTimesUpBanner('quiz', false);
      syncTimesUpBanner('party', false);
      applyQuizLockState(false);
      if (wasLocked && state.currentView === 'quiz') {
        stopPerQuestionTimer();
      }
      return;
    }

    if (!hasGame && hasCard) {
      stopVintageClockLoop();
      const wasLocked = state.wasLockedByTime;
      state.wasLockedByTime = false;
      if (bottomBar) bottomBar.classList.add('hidden');
      if (playPanel) playPanel.classList.add('hidden');
      if (partyGamePill) partyGamePill.classList.add('hidden');
      if (ownerClockBar) ownerClockBar.classList.add('hidden');
      syncTimesUpBanner('play', false);
      syncTimesUpBanner('quiz', false);
      syncTimesUpBanner('party', false);
      applyQuizLockState(false);
      if (wasLocked && state.currentView === 'quiz') {
        startPerQuestionTimer();
      }
      return;
    }

    // Per-Game Timer is active (possibly ALSO with Per-Card Timer!)
    const t = getTotalTimerState(room);
    const formatted = formatClock(t.remainingMs / 1000);
    const isDanger = t.expired || (t.running && t.remainingMs <= 15000);
    const isWarning = !isDanger && t.running && t.remainingMs <= 60000;

    const prevLocked = state.wasLockedByTime;
    if (t.expired && !prevLocked) {
      state.wasLockedByTime = true;
      stopPerQuestionTimer();
      toast("Time's up! Voting is now locked.");
    } else if (!t.expired) {
      state.wasLockedByTime = false;
    }

    const statusLabel = t.expired
      ? "Time's Up! Voting locked"
      : t.running
      ? 'Running live'
      : t.paused
      ? 'Paused by host'
      : state.isOwner
      ? 'Ready — starts when you begin or click Start'
      : 'Waiting for host to start timer';

    const pillText = t.expired
      ? "00:00 · Time's Up"
      : t.paused
      ? `${formatted}`
      : t.running
      ? `${formatted}`
      : `${formatted} · Ready`;

    const pillClasses =
      'timer-pill' +
      (isDanger ? ' timer-danger' : isWarning ? ' timer-warning' : '') +
      (t.paused ? ' timer-paused' : '');

    const showBottomTimer = ['play', 'quiz'].includes(state.currentView);
    if (bottomBar) bottomBar.classList.toggle('hidden', !showBottomTimer);
    if (bottomPill) {
      bottomPill.textContent = t.expired ? '00:00' : formatted;
      bottomPill.classList.toggle('timer-danger', isDanger);
      bottomPill.classList.toggle('timer-expired', Boolean(t.expired));
    }
    if (showBottomTimer) {
      updateVintageClockHands(t.remainingMs, gameTimerSeconds * 1000, {
        running: t.running,
        paused: t.paused,
        danger: isDanger,
        expired: Boolean(t.expired),
      });
      if (t.running && !t.expired) ensureVintageClockLoop();
      else stopVintageClockLoop();
    } else {
      stopVintageClockLoop();
    }
    if (quizPill && state.currentView === 'quiz') {
      quizPill.textContent = pillText;
      quizPill.className = pillClasses;
    }
    if (partyGamePill) {
      partyGamePill.textContent = pillText;
      partyGamePill.className = pillClasses;
    }
    if (!hasCard && $('perQuestionTimerWrap')) {
      $('perQuestionTimerWrap').classList.add('hidden');
    }

    if (playPanel) {
      playPanel.classList.remove('hidden');
      const disp = $('playTimerDisplay');
      if (disp) {
        disp.textContent = formatted;
        disp.className = 'timer-clock-badge' + (isDanger ? ' timer-danger' : isWarning ? ' timer-warning' : '');
      }
      if ($('playTimerStatus')) $('playTimerStatus').textContent = statusLabel;
      const ownerBtns = $('playTimerOwnerBtns');
      if (ownerBtns) {
        ownerBtns.classList.toggle('hidden', !state.isOwner);
        if (state.isOwner) {
          $('playTimerStartBtn').textContent = t.paused ? '▶ Resume' : t.expired ? '▶ Restart' : '▶ Start';
          $('playTimerStartBtn').disabled = t.running;
          $('playTimerPauseBtn').disabled = !t.running;
        }
      }
    }

    syncTimesUpBanner('play', t.expired);
    syncTimesUpBanner('quiz', t.expired);
    syncTimesUpBanner('party', t.expired);

    if (ownerClockBar && state.isOwner) {
      ownerClockBar.classList.remove('hidden');
      const oDisp = $('ownerClockDisplay');
      if (oDisp) {
        oDisp.textContent = formatted;
        oDisp.className = 'timer-clock-badge' + (isDanger ? ' timer-danger' : isWarning ? ' timer-warning' : '');
      }
      if ($('ownerClockStatus')) {
        $('ownerClockStatus').textContent = t.expired
          ? "Time's Up"
          : t.running
          ? 'Running'
          : t.paused
          ? 'Paused'
          : 'Ready';
      }
      if ($('ownerTimerStartBtn')) {
        $('ownerTimerStartBtn').textContent = t.paused ? '▶ Resume' : t.expired ? '▶ Restart' : '▶ Start';
        $('ownerTimerStartBtn').disabled = t.running;
      }
      if ($('ownerTimerPauseBtn')) {
        $('ownerTimerPauseBtn').disabled = !t.running;
      }
    }

    applyQuizLockState(t.expired);

    // If unlocked while in Classic quiz view with per-card timer active, resume card countdown
    if (prevLocked && !t.expired && state.currentView === 'quiz' && hasCard) {
      startPerQuestionTimer();
    }
  }

  function applyQuizLockState(locked) {
    const isLocked = Boolean(locked);
    const cardIds = ['quizCard', 'partyVotingCard'];
    for (const cid of cardIds) {
      const card = $(cid);
      if (!card) continue;
      card.classList.toggle('votes-locked', isLocked);
      card.querySelectorAll('.friend-vote-btn').forEach((btn) => {
        btn.disabled = isLocked;
      });
    }
    const customInput = $('customVoteInput');
    if (customInput) customInput.disabled = isLocked;
    const customBtn = $('customVoteForm') && $('customVoteForm').querySelector('button[type="submit"]');
    if (customBtn) customBtn.disabled = isLocked;
    const clearBtn = $('clearAnswerBtn');
    if (clearBtn) clearBtn.disabled = isLocked;
    const partyCustomInput = $('partyCustomVoteInput');
    if (partyCustomInput) partyCustomInput.disabled = isLocked;
    const partyCustomBtn = $('partyCustomVoteForm') && $('partyCustomVoteForm').querySelector('button[type="submit"]');
    if (partyCustomBtn) partyCustomBtn.disabled = isLocked;
  }

  async function sendTimerAction(action, extra = {}) {
    if (!state.isOwner || !state.roomCode) return;
    const labels = {
      start: 'Game timer started!',
      pause: 'Game timer paused.',
      reset: 'Game timer reset.',
      extend: '+ Added +2 minutes — voting unlocked!',
      disable_game_timer: '∞ Game time limit removed — keep playing!'
    };
    const body = { timerAction: action, ...extra };
    try {
      await patchRoomSettings(body, labels[action] || 'Timer updated', {
        syncOwnerControls: action === 'disable_game_timer' || action === 'extend'
      });
    } catch (err) {
      toast(err.message || 'Could not update timer');
    }
  }

  function updateSaveBadge() {
    const badge = $('saveStatusBadge');
    if (!badge) return;
    if (state.pendingSaves > 0) {
      badge.textContent = 'Saving…';
      badge.classList.add('saving');
    } else {
      badge.textContent = 'Saved ✓';
      badge.classList.remove('saving');
    }
  }

  // ==================== TOPBAR & GLOBAL CHROME ====================
  function syncGlobalChrome() {
    const inRoom = Boolean(state.room && state.roomCode);
    const showingRoomChrome = inRoom && state.currentView !== 'lobby';

    if ($('lobbyTaglinePill')) $('lobbyTaglinePill').classList.toggle('hidden', showingRoomChrome);
    $('roomNavTabs').classList.toggle('hidden', !showingRoomChrome);
    $('roomTopbarControls').classList.toggle('hidden', !showingRoomChrome);
    if ($('leaveRoomBtn')) $('leaveRoomBtn').classList.toggle('hidden', !showingRoomChrome);

    if (!showingRoomChrome) {
      if ($('navTitle')) $('navTitle').textContent = 'Most Likely To';
      document.title = 'Who Is Most Likely To… — Room Party Quiz';
      syncTimerUI();
      return;
    }

    const room = state.room;
    const roomTitle = `Room ${room.code}`;
    if ($('navTitle')) $('navTitle').textContent = roomTitle;
    document.title = `${roomTitle} — Most Likely To`;

    if ($('topbarRoomCode')) $('topbarRoomCode').textContent = room.code;
    syncTimerUI();
  }

  function renderRejoinBanner() {
    const banner = $('rejoinRoomBanner');
    if (!banner) return;
    if (state.roomCode && state.room) {
      if ($('rejoinRoomCodeTag')) $('rejoinRoomCodeTag').textContent = state.roomCode;
      if ($('rejoinRoomTitle')) $('rejoinRoomTitle').textContent = `Room ${state.roomCode}`;
      if ($('rejoinRoomMeta')) $('rejoinRoomMeta').textContent = `Playing as ${state.playerName || 'Player'} · Still active`;
      if ($('rejoinPrevRoomBtn')) $('rejoinPrevRoomBtn').textContent = `Rejoin Room ${state.roomCode} →`;
      banner.classList.remove('hidden');
      return;
    }
    const saved = loadActiveSession();
    if (saved && saved.code) {
      if ($('rejoinRoomCodeTag')) $('rejoinRoomCodeTag').textContent = saved.code;
      if ($('rejoinRoomTitle')) $('rejoinRoomTitle').textContent = `Room ${saved.code}`;
      if ($('rejoinRoomMeta')) $('rejoinRoomMeta').textContent = `Playing as ${saved.playerName || 'Player'} · Rejoin if still open`;
      if ($('rejoinPrevRoomBtn')) $('rejoinPrevRoomBtn').textContent = `Rejoin Room ${saved.code} →`;
      banner.classList.remove('hidden');
      return;
    }
    banner.classList.add('hidden');
  }

  async function handleRejoinPreviousRoom() {
    if (state.roomCode && state.room) {
      setRoomUrlParam(state.roomCode);
      showView('play');
      return;
    }
    const saved = loadActiveSession();
    if (!saved || !saved.code) {
      renderRejoinBanner();
      toast('That room is no longer active.');
      return;
    }
    state.roomCode = saved.code;
    state.playerName = saved.playerName;
    try {
      await refreshRoomState({ silent: true, seedSeenFeed: true });
      setRoomUrlParam(saved.code);
      showView('play');
    } catch (err) {
      state.roomCode = null;
      state.room = null;
      clearActiveSession();
      renderRejoinBanner();
      if (err.status === 401 && err.data && err.data.passwordRequired) {
        clearRoomPassToken(saved.code);
        enterLobby({ prefillCode: saved.code, passwordPrompt: true });
        return;
      }
      setRoomUrlParam(null);
      toast(`Previous room ${saved.code} has closed.`);
    }
  }

  // ==================== VIEW ROUTING & POLLING ====================
  function stopFeedPolling() {
    if (state.feedPollTimer) {
      clearInterval(state.feedPollTimer);
      state.feedPollTimer = null;
      state.feedPollIntervalMs = 0;
    }
  }

  function ensureRoomPolling() {
    const isParty = Boolean(state.room && state.room.gameMode === 'party');
    const shouldPoll =
      Boolean(state.roomCode) &&
      state.currentView !== 'lobby' &&
      (isParty ||
        state.currentView === 'play' ||
        state.currentView === 'feed' ||
        state.currentView === 'room' ||
        (state.room && getRoomTimers(state.room).gameTimerSeconds > 0));

    if (!shouldPoll) {
      stopFeedPolling();
      return;
    }

    const desiredMs = isParty ? 2000 : 3000;
    if (state.feedPollTimer && state.feedPollIntervalMs === desiredMs) return;
    stopFeedPolling();
    state.feedPollIntervalMs = desiredMs;

    state.feedPollTimer = setInterval(async () => {
      if (!state.roomCode || state.isPollingFeed || state.currentView === 'lobby') return;
      state.isPollingFeed = true;
      try {
        await refreshRoomState({ silent: true });
        if (state.currentView === 'feed') {
          renderFeed();
        } else if (state.currentView === 'play') {
          renderPlayOverview();
        } else if (state.currentView === 'results') {
          renderResults();
        } else if (state.currentView === 'room') {
          renderRoomAndFriends();
        }
      } catch (err) {
        if (err && err.status === 404) {
          stopFeedPolling();
          clearActiveSession();
          setRoomUrlParam(null);
          enterLobby();
          toast('Room was closed.');
        }
        // otherwise silent retry next interval
      } finally {
        state.isPollingFeed = false;
      }
    }, desiredMs);
  }

  function showView(viewName, { scrollTop = true } = {}) {
    if (viewName === 'feed' || viewName === 'results') {
      viewName = 'play';
    }
    if (viewName !== 'quiz') {
      clearTimeout(state.autoAdvanceTimer);
      stopPerQuestionTimer();
      closeDeckDrawer();
    }
    if (viewName !== 'play') {
      hidePartyAllVotedOverlay();
      clearPartyRevealIntro();
    }

    state.currentView = viewName;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    const target = $('view-' + viewName);
    if (target) target.classList.add('active');

    document.querySelectorAll('.nav-tab').forEach((tab) => {
      const tabView = tab.dataset.view;
      const isPlayGroup = tabView === 'play' && ['play', 'quiz', 'complete'].includes(viewName);
      tab.classList.toggle('active', tabView === viewName || isPlayGroup);
    });

    syncGlobalChrome();
    syncTimerUI();
    updateRoomOpenTimerDisplay();
    ensureRoomPolling();
    if (viewName === 'lobby') {
      stopVintageClockLoop();
      syncRadioFromRoom(null);
    } else if (viewName === 'play' && state.room) {
      syncRadioFromRoom(state.room, { isInitialJoin: audioState.syncedRoomCode !== state.room.code });
    }

    if (viewName === 'play') {
      renderPlayOverview();
      refreshRoomState({ silent: true }).then(() => {
        if (state.currentView === 'play') renderPlayOverview();
      }).catch(() => {});
    } else if (viewName === 'feed') {
      renderFeed();
      refreshRoomState({ silent: true }).then(() => {
        if (state.currentView === 'feed') renderFeed();
      }).catch(() => {});
    } else if (viewName === 'results') {
      renderResults();
      refreshRoomState({ silent: true }).then(() => {
        if (state.currentView === 'results') renderResults();
      }).catch(() => {});
    } else if (viewName === 'room') {
      syncOwnerControlsFromRoom();
      renderRoomAndFriends();
      refreshRoomState({ silent: true }).then(() => {
        if (state.currentView === 'room') {
          syncOwnerControlsFromRoom();
          renderRoomAndFriends();
        }
      }).catch(() => {});
    }

    if (scrollTop) {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  function renderCurrentActiveView() {
    if (state.currentView === 'play') renderPlayOverview();
    else if (state.currentView === 'quiz') renderCurrentCard('none');
    else if (state.currentView === 'feed') renderFeed();
    else if (state.currentView === 'results') renderResults();
    else if (state.currentView === 'room') renderRoomAndFriends();
  }

  // ==================== ROOM LOBBY & PUBLIC SERVERS ====================
  function normalizeCardSecDraft(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return clampInt(n, 5, 300, 15);
  }

  function normalizeGameMinDraft(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return clampInt(n, 1, 120, 3);
  }

  function formatCreateBtnTimerSuffix(cardSec, gameMin) {
    const parts = [];
    if (cardSec > 0) parts.push(`${cardSec}s`);
    if (gameMin > 0) parts.push(`${gameMin}m`);
    return parts.length ? ` (${parts.join(' · ')})` : '';
  }

  function selectCreatePace(pace) {
    if (pace === 'custom') {
      state.createPace = 'custom';
    } else {
      const preset = PACE_PRESETS.quick;
      state.createPace = 'quick';
      state.createQuestionCount = preset.count;
      state.createCardTimerSeconds = 0;
      state.createGameTimerMinutes = 0;
    }
    syncCreateConfigUI();
  }

  function syncCreateConfigUI() {
    const count = clampInt(state.createQuestionCount, MIN_QUESTION_COUNT, MAX_QUESTION_COUNT, DEFAULT_QUESTION_COUNT);
    state.createQuestionCount = count;

    // Game Mode UI
    const gameMode = 'party';
    state.createGameMode = gameMode;
    document.querySelectorAll('[data-create-game-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.createGameMode === gameMode);
    });

    // Game Type Presets & Collapsible Customizer
    const pace = state.createPace === 'custom' ? 'custom' : 'quick';
    document.querySelectorAll('[data-create-pace]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.createPace === pace);
    });
    if ($('createCustomOptions')) {
      $('createCustomOptions').classList.toggle('hidden', pace !== 'custom');
    }

    const countInput = $('createQuestionCount');
    if (countInput && Number(countInput.value) !== count) countInput.value = String(count);

    const countHint = $('createCountHint');
    if (countHint) countHint.textContent = describeDeckBalance(count);

    document.querySelectorAll('[data-create-count]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.createCount) === count);
    });

    state.createCardTimerSeconds = 0;
    state.createGameTimerMinutes = 0;

    const createBtn = $('createRoomBtn');
    if (createBtn && !createBtn.disabled) {
      createBtn.textContent = 'Create Room →';
    }
  }

  function syncOwnerControlsFromRoom() {
    if (!state.room) return;
    const room = state.room;
    state.ownerGameMode = 'party';
    state.ownerRerollCount = getDeckSize(room);
    const { cardTimerSeconds, gameTimerSeconds } = getRoomTimers(room);
    state.ownerCardTimerSeconds = cardTimerSeconds;
    state.ownerGameTimerMinutes = gameTimerSeconds > 0 ? clampInt(Math.round(gameTimerSeconds / 60), 1, 120, 5) : 0;
    if ($('ownerPublicToggle')) $('ownerPublicToggle').checked = Boolean(room.isPublic);
    if ($('ownerPasswordInput')) $('ownerPasswordInput').value = '';
    syncOwnerConfigUI();
  }

  function syncOwnerConfigUI() {
    // Owner Game Mode & Access UI
    document.querySelectorAll('[data-owner-game-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.ownerGameMode === state.ownerGameMode);
    });
    if (state.room) {
      const hasPwd = Boolean(state.room.hasPassword);
      const isPub = Boolean(state.room.isPublic);
      const pwdPill = $('ownerPasswordStatusPill');
      if (pwdPill) {
        pwdPill.textContent = `${isPub ? 'Public' : 'Private'} · ${hasPwd ? 'Password' : 'Open'}`;
        pwdPill.className = `pill ${hasPwd ? 'pill-lock' : 'pill-open'}`;
      }
      if ($('ownerClearPasswordBtn')) {
        $('ownerClearPasswordBtn').classList.toggle('hidden', !hasPwd);
      }
    }

    // Owner Independent Per-Card & Per-Game Timers Draft UI
    const cardSec = normalizeCardSecDraft(state.ownerCardTimerSeconds);
    state.ownerCardTimerSeconds = cardSec;
    if ($('ownerCardTimerSeconds') && document.activeElement !== $('ownerCardTimerSeconds') && Number($('ownerCardTimerSeconds').value) !== cardSec) {
      $('ownerCardTimerSeconds').value = String(cardSec);
    }
    document.querySelectorAll('[data-owner-card-sec]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.ownerCardSec) === cardSec);
    });
    if ($('ownerCardTimerHint')) {
      $('ownerCardTimerHint').textContent = cardSec > 0 ? `${cardSec}s / card` : 'Off';
    }

    const gameMin = normalizeGameMinDraft(state.ownerGameTimerMinutes);
    state.ownerGameTimerMinutes = gameMin;
    if ($('ownerGameTimerToggle')) {
      $('ownerGameTimerToggle').checked = gameMin > 0;
    }
    if ($('ownerGameTimerConfigWrap')) {
      $('ownerGameTimerConfigWrap').classList.toggle('hidden', gameMin <= 0);
    }
    if ($('ownerGameTimerMinutes') && document.activeElement !== $('ownerGameTimerMinutes') && Number($('ownerGameTimerMinutes').value) !== (gameMin > 0 ? gameMin : 5)) {
      $('ownerGameTimerMinutes').value = String(gameMin > 0 ? gameMin : 5);
    }
    document.querySelectorAll('[data-owner-game-min]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.ownerGameMin) === gameMin);
    });
    if ($('ownerGameTimerHint')) {
      $('ownerGameTimerHint').textContent = gameMin > 0 ? `${gameMin} min game` : 'Off';
    }

    // Owner Reroll Count UI
    const rerollCount = clampInt(state.ownerRerollCount, MIN_QUESTION_COUNT, MAX_QUESTION_COUNT, DEFAULT_QUESTION_COUNT);
    state.ownerRerollCount = rerollCount;
    if ($('ownerRerollCount') && Number($('ownerRerollCount').value) !== rerollCount) {
      $('ownerRerollCount').value = String(rerollCount);
    }
    document.querySelectorAll('[data-owner-reroll-count]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.ownerRerollCount) === rerollCount);
    });
    if ($('ownerRerollHint')) {
      $('ownerRerollHint').textContent = describeDeckBalance(rerollCount);
    }
    if ($('rerollDeckBtn')) {
      $('rerollDeckBtn').textContent = 'Apply & Re-roll Deck';
    }
  }

  async function fetchPublicRooms({ silent = false } = {}) {
    try {
      const data = await apiRequest('/api/public-rooms');
      const list = Array.isArray(data) ? data : Array.isArray(data.rooms) ? data.rooms : [];
      state.publicRooms = list;
      renderPublicServers();
    } catch (err) {
      if (!silent) {
        toast(err.message || 'Could not load public servers');
      }
    }
  }

  function renderPublicServers() {
    const grid = $('publicServersGrid');
    const empty = $('publicServersEmpty');
    const countPill = $('publicServersCount');
    if (!grid || !empty) return;

    const allRooms = state.publicRooms || [];
    if (countPill) {
      countPill.textContent = `${allRooms.length} online`;
    }

    const q = state.publicRoomsSearch.trim().toLowerCase();
    const filtered = allRooms.filter((r) => {
      if (!q) return true;
      return (
        String(r.title || '').toLowerCase().includes(q) ||
        String(r.subtitle || '').toLowerCase().includes(q) ||
        String(r.ownerName || '').toLowerCase().includes(q) ||
        String(r.code || '').toLowerCase().includes(q)
      );
    });

    if (!filtered.length) {
      grid.classList.add('hidden');
      empty.classList.remove('hidden');
      empty.innerHTML = '';
      return;
    }

    empty.classList.add('hidden');
    grid.classList.remove('hidden');

    grid.innerHTML = filtered
      .map((srv) => {
        const modeBadge = '<span class="pill pill-party">Live Party</span>';
        const lockBadge = srv.hasPassword
          ? '<span class="pill pill-lock">Password</span>'
          : '<span class="pill pill-open">Open</span>';
        const playersLabel = srv.playerCount === 1 ? '1 player' : `${srv.playerCount} players`;

        return `
          <article class="public-server-card">
            <div>
              <div class="public-server-badges">
                ${modeBadge}
                ${lockBadge}
              </div>
              <h3 class="public-server-title">Room ${escapeHtml(srv.code)}</h3>
            </div>

            <div>
              <div class="public-server-meta">
                <span>Hosted by ${escapeHtml(srv.ownerName || 'Host')}</span>
                <span>${escapeHtml(playersLabel)}</span>
              </div>
              <div class="public-server-foot" style="margin-top: 12px;">
                <span class="public-server-code">${escapeHtml(srv.code)}</span>
                <button type="button" class="btn btn-dark btn-sm" data-join-public="${escapeHtml(srv.code)}">
                  Join →
                </button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-join-public]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.joinPublic;
        const srv = (state.publicRooms || []).find((r) => r.code === code);
        if (srv) openPublicJoinModal(srv);
      });
    });
  }

  function openPublicJoinModal(srv) {
    state.publicJoinTarget = srv;
    const backdrop = $('publicJoinModalBackdrop');
    if (!backdrop) return;

    $('publicJoinTitle').textContent = `Room ${srv.code}`;
    $('publicJoinMeta').innerHTML = `
      <span class="public-server-code">${escapeHtml(srv.code)}</span>
      <span class="pill pill-party">Live Party</span>
      ${srv.hasPassword ? '<span class="pill pill-lock">Password Required</span>' : '<span class="pill pill-open">Open</span>'}
      <span class="pill pill-neutral">${srv.playerCount} · ${srv.questionCount}</span>
    `;

    const lastName = state.profile.name || localStorage.getItem(STORAGE_LAST_NAME) || '';
    const nameInput = $('publicJoinName');
    nameInput.value = lastName;

    const pwdWrap = $('publicJoinPasswordWrap');
    const pwdInput = $('publicJoinPassword');
    pwdInput.value = '';
    pwdInput.classList.remove('input-error');
    if (srv.hasPassword) {
      pwdWrap.classList.remove('hidden');
      pwdInput.required = true;
    } else {
      pwdWrap.classList.add('hidden');
      pwdInput.required = false;
    }

    const errEl = $('publicJoinError');
    errEl.textContent = '';
    errEl.classList.add('hidden');

    backdrop.classList.remove('hidden');
    setTimeout(() => {
      if (nameInput.value && srv.hasPassword) pwdInput.focus();
      else nameInput.focus();
    }, 30);
  }

  function closePublicJoinModal() {
    state.publicJoinTarget = null;
    const backdrop = $('publicJoinModalBackdrop');
    if (backdrop) backdrop.classList.add('hidden');
  }

  function enterLobby({ prefillCode = '', passwordPrompt = false } = {}) {
    stopFeedPolling();
    stopPerQuestionTimer();
    stopTotalTimerLoop();
    stopVintageClockLoop();
    stopPartyRoundTimerLoop();
    clearPartyRevealIntro();
    hidePartyAllVotedOverlay();
    resumeMusicAfterReveal({ forceClearCompleted: true });
    closePublicJoinModal();
    state.roomCode = null;
    state.room = null;
    syncRadioFromRoom(null);
    state.isOwner = false;
    state.wasLockedByTime = false;
    state.lastPartyRoundKey = '';
    state.lastRenderedPartyPhase = null;
    state.partyAllVotedDismissedKey = '';
    state.partyRevealIntroDoneKey = '';
    state.deck = [];
    state.deckIndex = 0;
    state.seenFeedIds.clear();
    state.spotlightFriend = null;
    clearPodiumCeremony();
    lastPodiumCeremonyKey = '';
    audioState.lastCardRevealKey = '';
    audioState.lastFinaleKey = '';
    audioState.lastNewCardDingKey = '';
    updateRoomOpenTimerDisplay();

    syncCreateConfigUI();
    syncProfileUI();

    const lastName = state.profile.name || localStorage.getItem(STORAGE_LAST_NAME) || '';
    if (!$('createOwnerName').value && lastName) {
      $('createOwnerName').value = lastName;
    }
    if (!$('joinPlayerName').value && lastName) {
      $('joinPlayerName').value = lastName;
    }

    if ($('joinRoomPassword')) {
      $('joinRoomPassword').classList.remove('input-error');
    }
    if ($('joinPasswordError')) {
      $('joinPasswordError').classList.add('hidden');
    }

    const banner = $('inviteBanner');
    if (prefillCode) {
      const cleanCode = prefillCode.trim().toUpperCase().slice(0, 6);
      $('joinRoomCode').value = cleanCode;
      $('inviteBannerText').textContent = passwordPrompt
        ? `Room ${cleanCode} requires a password to join.`
        : `Invite link detected for Room ${cleanCode}! Enter your name to join.`;
      banner.classList.remove('hidden');
      showView('lobby');
      setTimeout(() => {
        if (passwordPrompt && $('joinRoomPassword')) {
          $('joinRoomPassword').classList.add('input-error');
          $('joinRoomPassword').focus();
        } else {
          $('joinPlayerName').focus();
        }
      }, 40);
    } else {
      banner.classList.add('hidden');
      showView('lobby');
    }

    fetchPublicRooms({ silent: true });
  }

  function openLeaveConfirmModal() {
    const backdrop = $('leaveConfirmModalBackdrop');
    if (!backdrop) {
      leaveRoom();
      return;
    }
    if ($('leaveConfirmTitle')) {
      $('leaveConfirmTitle').textContent = 'Leave Room?';
    }
    backdrop.classList.remove('hidden');
  }

  function closeLeaveConfirmModal() {
    const backdrop = $('leaveConfirmModalBackdrop');
    if (backdrop) backdrop.classList.add('hidden');
  }

  async function leaveRoom() {
    closeLeaveConfirmModal();
    const code = state.roomCode;
    const playerName = state.playerName;
    let deleted = false;
    if (code && playerName) {
      try {
        const data = await apiRequest(`/api/rooms/${encodeURIComponent(code)}/leave`, {
          method: 'POST',
          roomCode: code,
          body: { playerName }
        });
        deleted = Boolean(data && data.deleted);
      } catch (_) {
        // Proceed with local leave even if room was already deleted
      }
    }
    state.disconnectSent = false;
    clearActiveSession();
    if (code) {
      clearRoomPassToken(code);
    }
    setRoomUrlParam(null);
    enterLobby();
    toast(deleted ? `Left Room ${code} — empty room deleted!` : 'Left room');
  }

  // ==================== TAB 1: PLAY OVERVIEW & LIVE PARTY STAGE ====================
  function renderPlayOverview() {
    if (!state.room) return;
    const room = state.room;
    const isParty = room.gameMode === 'party';

    if ($('partyStageContainer')) $('partyStageContainer').classList.toggle('hidden', !isParty);
    if ($('classicPlayContainer')) $('classicPlayContainer').classList.toggle('hidden', isParty);

    if (isParty) {
      renderPartyStage();
      return;
    }

    const roomQuestions = getRoomQuestions();
    const deckSize = getDeckSize(room);
    const myAnswers = getMyAnswers();
    const myAnsweredCount = roomQuestions.filter((q) => Boolean(myAnswers[q.id])).length;
    const players = room.playersSummary || [];

    $('playRoomTitle').textContent = room.title || 'Who Is Most Likely To…';
    $('playRoomSubtitle').textContent =
      room.subtitle || `${deckSize} Preselected Questions · ${describeDeckBalance(deckSize)}`;

    $('playDeckPill').textContent = `${deckSize} Preselected Questions · ${describeDeckBalance(deckSize)}`;
    $('playPlayersPill').textContent =
      players.length === 1 ? '1 player in room' : `${players.length} players in room`;

    applyAvatarElement($('playMyAvatar'), state.playerName);
    $('playMyName').textContent = state.playerName;
    $('playOwnerChip').classList.toggle('hidden', !state.isOwner);

    // Ready Up button & counter (Classic Overview)
    const meSummary = getMyPlayerSummary();
    const isMyReady = Boolean(meSummary && meSummary.ready);
    const classicReadyBtn = $('classicReadyBtn');
    if (classicReadyBtn) {
      classicReadyBtn.textContent = isMyReady ? 'Ready' : 'Ready';
      classicReadyBtn.classList.toggle('is-ready', isMyReady);
    }
    const readyCount = players.filter((p) => Boolean(p && p.ready)).length;
    const allReady = players.length > 0 && readyCount === players.length;
    const classicReadyPill = $('classicReadyCountPill');
    if (classicReadyPill) {
      classicReadyPill.textContent = allReady
        ? `${readyCount} / ${players.length} Ready`
        : `${readyCount} / ${players.length} Ready`;
      classicReadyPill.classList.toggle('all-ready', allReady);
    }

    $('playProgressFraction').textContent = `${myAnsweredCount} / ${deckSize}`;
    $('playProgressSubtitle').textContent =
      myAnsweredCount >= deckSize
        ? `All ${deckSize} cards answered! You can review or edit anytime.`
        : `${myAnsweredCount} of ${deckSize} questions answered`;

    const pct = deckSize ? Math.round((myAnsweredCount / deckSize) * 100) : 0;
    $('playOverviewProgressFill').style.width = `${pct}%`;

    const startBtn = $('startRoomGameBtn');
    if (myAnsweredCount === 0) {
      startBtn.textContent = `Start ${deckSize}-Card Game →`;
    } else if (myAnsweredCount < deckSize) {
      startBtn.textContent = `Resume ${deckSize}-Card Game (${myAnsweredCount}/${deckSize}) →`;
    } else {
      startBtn.textContent = `Review All ${deckSize} Cards →`;
    }

    if ($('playInviteInlineText')) {
      $('playInviteInlineText').textContent = `Invite friends to play the same ${deckSize} card${deckSize === 1 ? '' : 's'}:`;
    }
    if ($('playDeckBreakdownTitle')) {
      $('playDeckBreakdownTitle').textContent = `Room's ${deckSize}-Card Deck Breakdown`;
    }
    if ($('playDeckBreakdownSub')) {
      $('playDeckBreakdownSub').textContent = `${describeDeckBalance(deckSize)}, shuffled across all 8 categories`;
    }

    syncTimerUI();

    // Players in Room
    const playersListEl = $('playPlayersList');
    const sortedPlayers = [...players].sort(
      (a, b) => (b.answeredCount || 0) - (a.answeredCount || 0) || a.name.localeCompare(b.name)
    );
    if (!sortedPlayers.length) {
      playersListEl.innerHTML = '<p class="muted small">You are the first player here. Invite friends!</p>';
    } else {
      playersListEl.innerHTML = sortedPlayers
        .map((p, idx) => {
          const isMe = normalizeKey(p.name) === normalizeKey(state.playerName);
          const isHost = normalizeKey(p.name) === normalizeKey(room.ownerName);
          const count = isMe ? myAnsweredCount : (p.answeredCount || 0);
          const bulbCls = p.ready ? 'ready-bulb is-ready' : 'ready-bulb not-ready';
          const readyBadge = p.ready
            ? '<span class="ready-badge is-ready">Ready</span>'
            : '<span class="ready-badge not-ready">Not Ready</span>';
          return `
            <div class="mini-player-row paper-strip paper-strip-${idx % 6}">
              <div class="mini-player-left">
                <span class="${bulbCls}" title="${p.ready ? 'Ready' : 'Not Ready'}" aria-hidden="true"></span>
                ${renderAvatarHtml(p.name, 'friend-avatar-xs')}
                <span class="mini-player-name">${escapeHtml(p.name)}${isMe ? ' (You)' : ''}${isHost ? ' (Host)' : ''}</span>
              </div>
              <div class="mini-player-right">
                ${readyBadge}
                <span class="mini-player-progress">${count}/${deckSize}</span>
              </div>
            </div>
          `;
        })
        .join('');
    }

    // 8-Category Preselected Deck Breakdown
    const catGridEl = $('playDeckCatGrid');
    catGridEl.innerHTML = CATEGORIES.map((cat) => {
      const inDeck = roomQuestions.filter((q) => q.categoryId === cat.id);
      const answeredInCat = inDeck.filter((q) => Boolean(myAnswers[q.id])).length;
      return `
        <div class="deck-cat-card" style="--cat-color:${cat.color};--cat-bg:${cat.bg};">
          <span class="deck-cat-emoji">${cat.emoji}</span>
          <div>
            <div class="deck-cat-title">${escapeHtml(cat.shortTitle)}</div>
            <div class="deck-cat-meta">${answeredInCat}/${inDeck.length} answered</div>
          </div>
        </div>
      `;
    }).join('');
  }

  // ==================== LIVE PARTY SYNCHRONIZED UI ====================
  function triggerPageSwipeLeftTransition(onSwap, onDone) {
    const swap = typeof onSwap === 'function' ? onSwap : () => {};
    const doneCb = typeof onDone === 'function' ? onDone : null;
    const mainEl = document.querySelector('main.container');
    if (
      state.pageSwipeRunning ||
      !mainEl ||
      (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    ) {
      swap();
      if (doneCb) doneCb();
      return;
    }
    state.pageSwipeRunning = true;
    document.body.classList.add('page-sliding-transition');
    function onAnimationDone(animName, fallbackMs, cb) {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        mainEl.removeEventListener('animationend', handler);
        clearTimeout(fallback);
        cb();
      };
      const handler = (ev) => {
        if (ev.target === mainEl && ev.animationName === animName) finish();
      };
      mainEl.addEventListener('animationend', handler);
      const fallback = setTimeout(finish, fallbackMs);
    }
    mainEl.classList.remove('page-swipe-left-out', 'page-offscreen-right', 'page-swipe-in-right');
    void mainEl.offsetHeight;
    mainEl.classList.add('page-swipe-left-out');
    onAnimationDone('pageSwipeLeftOut', 650, () => {
      mainEl.classList.remove('page-swipe-left-out');
      mainEl.classList.add('page-offscreen-right');
      try { swap(); } catch (err) { console.error(err); }
      const nextFrame = (cb) => {
        let settled = false;
        const done = () => { if (!settled) { settled = true; cb(); } };
        requestAnimationFrame(done);
        setTimeout(done, 60);
      };
      nextFrame(() => nextFrame(() => {
        mainEl.classList.remove('page-offscreen-right');
        mainEl.classList.add('page-swipe-in-right');
        onAnimationDone('pageSwipeInFromRight', 800, () => {
          mainEl.classList.remove('page-swipe-in-right');
          document.body.classList.remove('page-sliding-transition');
          state.pageSwipeRunning = false;
          if (doneCb) doneCb();
        });
      }));
    });
  }

  function hidePartyAllVotedOverlay() {
    const overlay = $('partyAllVotedOverlay');
    if (overlay) overlay.classList.add('hidden');
  }

  function clearPartyRevealIntro() {
    clearTimeout(state.partyRevealIntroTimer);
    state.partyRevealIntroTimer = null;
    state.partyRevealIntroKey = '';
    stopDrumRoll();
  }

  function syncPartyAllVotedOverlay(room, roundIdx, totalCards, allVoted) {
    const overlay = $('partyAllVotedOverlay');
    if (!overlay || !room) return;
    const roundKey = `${room.code}:${room.deckSeed || ''}:${roundIdx}`;
    const shouldShow =
      state.currentView === 'play' &&
      (room.partyPhase || 'lobby') === 'voting' &&
      Boolean(allVoted) &&
      !isVotingLocked() &&
      state.partyAllVotedDismissedKey !== roundKey;

    if (!shouldShow) {
      overlay.classList.add('hidden');
      if (
        (room.partyPhase || 'lobby') === 'voting' &&
        !allVoted &&
        audioState.revealPaused &&
        audioState.revealPauseKey === 'party:' + roundKey
      ) {
        resumeMusicAfterReveal();
      }
      return;
    }

    pauseMusicForReveal('party:' + roundKey);

    const eyebrow = $('partyAllVotedEyebrow');
    if (eyebrow) eyebrow.textContent = `Round ${roundIdx + 1} / ${totalCards}`;
    const sub = $('partyAllVotedSub');
    if (sub) {
      sub.textContent = state.isOwner
        ? 'Ready to see who the group picked.'
        : `Waiting for ${room.ownerName || 'Host'} to reveal the results…`;
    }
    const revealBtn = $('partyAllVotedRevealBtn');
    if (revealBtn) revealBtn.classList.toggle('hidden', !state.isOwner);
    overlay.dataset.roundKey = roundKey;
    overlay.classList.remove('hidden');
  }

  function renderPartyRevealIntro(room) {
    if (!room) return;
    const roomQuestions = getRoomQuestions();
    const totalCards = roomQuestions.length || 1;
    const roundIdx = Math.max(0, Math.min(totalCards - 1, Number(room.partyRoundIndex || 0)));
    const q = roomQuestions[roundIdx];
    const promptText = q ? stripQuestionPrefix(q.text) : '';

    $('partyPhaseLobby').classList.add('hidden');
    $('partyPhaseVoting').classList.add('hidden');
    $('partyPhaseReveal').classList.remove('hidden');
    $('partyPhaseFinished').classList.add('hidden');

    if ($('partyRevealIntroEyebrow')) {
      $('partyRevealIntroEyebrow').textContent = `Round ${roundIdx + 1} / ${totalCards} · Results`;
    }
    if ($('partyRevealIntroPrompt')) {
      $('partyRevealIntroPrompt').textContent = promptText;
    }
    if ($('partyRevealIntroCard')) $('partyRevealIntroCard').classList.remove('hidden');
    if ($('partyRevealResultsWrap')) $('partyRevealResultsWrap').classList.add('hidden');
  }

  function renderPartyStage() {
    const room = state.room;
    if (!room) return;

    const phase = room.partyPhase || 'lobby';
    const prevPhase = state.lastRenderedPartyPhase;
    state.lastRenderedPartyPhase = phase;
    const curRevealKey = `${room.code}:${room.deckSeed || ''}:${Math.max(0, Number(room.partyRoundIndex || 0))}`;

    if (phase !== 'voting') {
      hidePartyAllVotedOverlay();
    }

    const applyPhaseView = () => {
      $('partyPhaseLobby').classList.toggle('hidden', phase !== 'lobby');
      $('partyPhaseVoting').classList.toggle('hidden', phase !== 'voting');
      $('partyPhaseReveal').classList.toggle('hidden', phase !== 'reveal');
      $('partyPhaseFinished').classList.toggle('hidden', phase !== 'finished');

      if (phase === 'lobby') {
        renderPartyLobby();
      } else if (phase === 'voting') {
        renderPartyVoting();
      } else if (phase === 'reveal') {
        if (state.partyRevealIntroKey === curRevealKey) {
          renderPartyRevealIntro(room);
        } else {
          renderPartyReveal();
        }
      } else if (phase === 'finished') {
        renderPartyFinished();
      }
    };

    if (prevPhase === 'voting' && phase === 'reveal' && state.currentView === 'play') {
      hidePartyAllVotedOverlay();
      clearPartyRevealIntro();
      state.partyAllVotedDismissedKey = '';
      state.partyRevealIntroKey = curRevealKey;
      pauseMusicForReveal('party:' + curRevealKey, { fadeMs: 420 });
      triggerPageSwipeLeftTransition(
        () => renderPartyRevealIntro(state.room),
        () => {
          playDrumRollWithFadeIn({ fadeInMs: 450, durationMs: PARTY_REVEAL_INTRO_MS });
          state.partyRevealIntroTimer = setTimeout(() => {
            if (
              !state.room ||
              state.currentView !== 'play' ||
              (state.room.partyPhase || 'lobby') !== 'reveal' ||
              state.partyRevealIntroKey !== curRevealKey
            ) {
              return;
            }
            stopDrumRoll({ fadeOutMs: 120 });
            state.partyRevealIntroTimer = null;
            state.partyRevealIntroKey = '';
            state.partyRevealIntroDoneKey = curRevealKey;
            triggerPageSwipeLeftTransition(() => {
              if ($('partyRevealIntroCard')) $('partyRevealIntroCard').classList.add('hidden');
              if ($('partyRevealResultsWrap')) $('partyRevealResultsWrap').classList.remove('hidden');
              renderPartyReveal();
            });
          }, PARTY_REVEAL_INTRO_MS);
        }
      );
    } else if (prevPhase === 'reveal' && (phase === 'voting' || phase === 'finished') && state.currentView === 'play') {
      clearPartyRevealIntro();
      hidePartyAllVotedOverlay();
      resumeMusicAfterReveal({ forceClearCompleted: true });
      state.partyAllVotedDismissedKey = '';
      if (phase === 'voting') {
        const rq = getRoomQuestions();
        const rIdx = Math.max(0, Math.min((rq.length || 1) - 1, Number(room.partyRoundIndex || 0)));
        const nq = rq[rIdx];
        if (nq) playNewCardDing(`party:${room.code}:${room.deckSeed}:${rIdx}:${nq.id}`);
      }
      triggerPageSwipeLeftTransition(applyPhaseView);
    } else if (prevPhase === 'lobby' && phase === 'voting' && state.currentView === 'play') {
      const rq = getRoomQuestions();
      const rIdx = Math.max(0, Math.min((rq.length || 1) - 1, Number(room.partyRoundIndex || 0)));
      const nq = rq[rIdx];
      if (nq) playNewCardDing(`party:${room.code}:${room.deckSeed}:${rIdx}:${nq.id}`);
      applyPhaseView();
    } else {
      applyPhaseView();
    }
    ensurePartyRoundTimerLoop();
  }

  function renderPartyLobby() {
    const room = state.room;
    const players = room.playersSummary || [];

    $('partyLobbyCode').textContent = room.code;

    const pubBtn = $('partyLobbyPublicBtn');
    if (pubBtn) {
      const isPub = Boolean(room.isPublic);
      pubBtn.textContent = isPub ? 'Public' : 'Private';
      pubBtn.classList.toggle('is-public', isPub);
      pubBtn.classList.toggle('is-private', !isPub);
      pubBtn.disabled = !state.isOwner;
    }

    if ($('partyLobbyPlayerCount')) {
      $('partyLobbyPlayerCount').textContent =
        players.length === 1 ? '1 player' : `${players.length} players`;
    }

    const renderLobbyChip = (p, idx) => {
      const isMe = normalizeKey(p.name) === normalizeKey(state.playerName);
      const isHost = normalizeKey(p.name) === normalizeKey(room.ownerName);
      const isReady = isHost || Boolean(p && p.ready);
      const bulbCls = isReady ? 'ready-bulb is-ready' : 'ready-bulb not-ready';
      const readyBadge = isReady
        ? '<span class="ready-badge is-ready">Ready</span>'
        : '<span class="ready-badge not-ready">Not Ready</span>';
      return `
        <div class="party-lobby-player-chip paper-strip-row">
          <span class="${bulbCls}" title="${isReady ? 'Ready' : 'Not Ready'}" aria-hidden="true"></span>
          <div class="paper-strip paper-strip-${idx % 6} party-strip-body">
            <div class="party-strip-left">
              ${renderAvatarHtml(p.name, 'friend-avatar-xs')}
              <span class="party-strip-name">${escapeHtml(p.name)}${isMe ? ' (You)' : ''}${isHost ? ' (Host)' : ''}</span>
            </div>
            ${readyBadge}
          </div>
        </div>
      `;
    };

    const sortedPlayers = [...players].sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' })
    );
    const mid = Math.ceil(sortedPlayers.length / 2);
    const colLeft = sortedPlayers.slice(0, mid).map((p, i) => renderLobbyChip(p, i)).join('');
    const colRight = sortedPlayers.slice(mid).map((p, i) => renderLobbyChip(p, mid + i)).join('');
    $('partyLobbyPlayers').innerHTML = sortedPlayers.length
      ? `<div class="lobby-players-col">${colLeft}</div><div class="lobby-players-col">${colRight}</div>`
      : '<p class="muted small">Waiting for players to join…</p>';

    const meSummary = getMyPlayerSummary();
    const isMyReady = state.isOwner || Boolean(meSummary && meSummary.ready);
    const partyReadyBtn = $('partyReadyBtn');
    if (partyReadyBtn) {
      partyReadyBtn.textContent = 'Ready';
      partyReadyBtn.classList.toggle('is-ready', isMyReady);
      partyReadyBtn.classList.toggle('hidden', state.isOwner);
    }

    $('partyLobbyOwnerBar').classList.toggle('hidden', !state.isOwner);
    $('partyLobbyGuestWait').classList.toggle('hidden', state.isOwner);
    if (!state.isOwner) {
      $('partyLobbyGuestWaitText').textContent = `Waiting for ${room.ownerName || 'the host'} to start the Live Party…`;
    }
  }

  function renderPartyVoting() {
    const room = state.room;
    const roomQuestions = getRoomQuestions();
    const totalCards = roomQuestions.length;
    const roundIdx = Math.max(0, Math.min(totalCards - 1, Number(room.partyRoundIndex || 0)));
    const q = roomQuestions[roundIdx];
    if (!q) {
      renderPartyFinished();
      return;
    }

    if ($('partyRevealIntroCard')) $('partyRevealIntroCard').classList.add('hidden');
    if ($('partyRevealResultsWrap')) $('partyRevealResultsWrap').classList.remove('hidden');

    const roundKey = `${room.code}:${roundIdx}:${q.id}`;
    const cardDingKey = `party:${room.code}:${room.deckSeed}:${roundIdx}:${q.id}`;
    if (document.body.dataset.view === 'play' || ($('view-play') && $('view-play').classList.contains('active'))) {
      playNewCardDing(cardDingKey);
    }
    const isNewRound = state.lastPartyRoundKey !== roundKey;
    state.lastPartyRoundKey = roundKey;
    if (isNewRound) {
      state.partyDraftTarget = '';
    }

    const myAnswers = getMyAnswers();
    const myPick = myAnswers[q.id] || '';
    const players = room.playersSummary || [];
    const votedSet = new Set(Array.isArray(room.roundVotedKeys) ? room.roundVotedKeys : []);
    const myKey = normalizeKey(state.playerName);
    if (myPick) votedSet.add(myKey);

    if ($('partyVotingRoundBadge')) $('partyVotingRoundBadge').textContent = `Round ${roundIdx + 1} / ${totalCards}`;
    if ($('partyVotingCatBadge')) $('partyVotingCatBadge').textContent = `${q.categoryShortTitle}`;

    // Live voted player chips (brown when waiting, green when locked in — no text label)
    $('partyVotedPlayersStrip').innerHTML = players
      .map((p) => {
        const key = p.key || normalizeKey(p.name);
        const hasVoted = votedSet.has(key);
        const isMe = key === myKey;
        return `
          <span class="party-voter-chip ${hasVoted ? 'has-voted' : ''}">
            ${renderAvatarHtml(p.name, 'friend-avatar-xs')}
            <span>${escapeHtml(p.name)}${isMe ? ' (You)' : ''}</span>
          </span>
        `;
      })
      .join('');

    // Question card
    const card = $('partyVotingCard');
    card.style.setProperty('--cat-color', q.categoryColor);
    card.style.setProperty('--cat-bg', q.categoryBg);
    if (isNewRound) {
      card.classList.remove('anim-next');
      void card.offsetWidth;
      card.classList.add('anim-next');
    }

    if ($('partyCardCatBadge')) {
      $('partyCardCatBadge').textContent = `${q.categoryNumber}. ${q.categoryTitle}`;
      $('partyCardCatBadge').style.setProperty('--cat-color', q.categoryColor);
      $('partyCardCatBadge').style.setProperty('--cat-bg', q.categoryBg);
    }
    if ($('partyCardQidBadge')) $('partyCardQidBadge').textContent = `Round ${roundIdx + 1}/${totalCards} · ${q.id.toUpperCase()}`;
    $('partyVotingQuestionText').textContent = stripQuestionPrefix(q.text);

    // Quick-pick friend buttons (click selects draft; click Vote button in bottom right to lock in)
    const friends = room.friends || [];
    const activeHighlight = state.partyDraftTarget || myPick || '';
    const grid = $('partyFriendsGrid');
    grid.innerHTML = friends
      .map((friend, idx) => {
        const isPicked = Boolean(activeHighlight) && normalizeKey(activeHighlight) === normalizeKey(friend);
        const keyHint = idx < 9 ? `<span class="friend-key-hint">${idx + 1}</span>` : '';
        return `
          <button
            type="button"
            class="friend-vote-btn ${isPicked ? 'selected' : ''}"
            data-party-friend="${escapeHtml(friend)}"
          >
            ${renderAvatarHtml(friend)}
            <span class="friend-name-label">${escapeHtml(friend)}</span>
            ${isPicked ? '<span class="friend-key-hint">✓</span>' : keyHint}
          </button>
        `;
      })
      .join('');

    if (isNewRound) {
      const customInput = $('partyCustomVoteInput');
      if (customInput) customInput.value = '';
    }

    const customInputEl = $('partyCustomVoteInput');
    const voteSubmitBtn = $('partyVoteSubmitBtn');
    const syncPartyVoteBtn = () => {
      if (!voteSubmitBtn) return;
      const typed = customInputEl ? customInputEl.value.trim() : '';
      voteSubmitBtn.disabled = !(state.partyDraftTarget || typed);
    };
    syncPartyVoteBtn();

    grid.querySelectorAll('[data-party-friend]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.partyDraftTarget = btn.dataset.partyFriend;
        if (customInputEl) customInputEl.value = '';
        grid.querySelectorAll('[data-party-friend]').forEach((b) => {
          b.classList.toggle('selected', normalizeKey(b.dataset.partyFriend) === normalizeKey(state.partyDraftTarget));
        });
        syncPartyVoteBtn();
      });
    });

    if (customInputEl && !customInputEl.dataset.boundVoteDraft) {
      customInputEl.dataset.boundVoteDraft = '1';
      customInputEl.addEventListener('input', () => {
        if (customInputEl.value.trim()) {
          state.partyDraftTarget = '';
          $('partyFriendsGrid').querySelectorAll('[data-party-friend]').forEach((b) => b.classList.remove('selected'));
        }
        const vb = $('partyVoteSubmitBtn');
        if (vb) vb.disabled = !(state.partyDraftTarget || customInputEl.value.trim());
      });
    }

    $('partyVotingOwnerBar').classList.toggle('hidden', !state.isOwner);
    if ($('partyRevealNowBtn')) $('partyRevealNowBtn').classList.toggle('hidden', !state.isOwner);
    syncPartyRoundTimerUI();

    const allVoted =
      players.length > 0 && players.every((p) => votedSet.has(p.key || normalizeKey(p.name)));
    syncPartyAllVotedOverlay(room, roundIdx, totalCards, allVoted);
  }

  function handlePartyVote(targetName, addToRoster = false) {
    if (isVotingLocked()) {
      toast("Time's up! Voting is locked.");
      return;
    }
    const clean = String(targetName || '').trim().slice(0, 50);
    if (!clean || !state.room) return;
    const roomQuestions = getRoomQuestions();
    const roundIdx = Math.max(0, Math.min(roomQuestions.length - 1, Number(state.room.partyRoundIndex || 0)));
    const q = roomQuestions[roundIdx];
    if (!q) return;

    document.querySelectorAll('[data-party-friend]').forEach((btn) => {
      btn.classList.toggle('selected', normalizeKey(btn.dataset.partyFriend) === normalizeKey(clean));
    });
    submitVoteToServer(q.id, clean, addToRoster);
  }

  function renderPartyReveal() {
    const room = state.room;
    const isAnon = Boolean(room.anonymous);
    const roomQuestions = getRoomQuestions();
    const totalCards = roomQuestions.length;
    const roundIdx = Math.max(0, Math.min(totalCards - 1, Number(room.partyRoundIndex || 0)));
    const q = roomQuestions[roundIdx];
    if (!q) {
      renderPartyFinished();
      return;
    }

    if ($('partyRevealIntroCard')) $('partyRevealIntroCard').classList.add('hidden');
    if ($('partyRevealResultsWrap')) $('partyRevealResultsWrap').classList.remove('hidden');

    if ($('partyRevealRoundBadge')) $('partyRevealRoundBadge').textContent = `Round ${roundIdx + 1} / ${totalCards} · Reveal`;
    if ($('partyRevealCatBadge')) {
      $('partyRevealCatBadge').textContent = `${q.categoryNumber}. ${q.categoryTitle}`;
      $('partyRevealCatBadge').style.setProperty('--cat-color', q.categoryColor);
      $('partyRevealCatBadge').style.setProperty('--cat-bg', q.categoryBg);
    }

    $('partyRevealQuestionText').textContent = stripQuestionPrefix(q.text);

    const stat = (room.results && room.results[q.id]) || null;
    const winnerBox = $('partyRevealWinnerBox');
    const barsEl = $('partyRevealBars');
    const votersEl = $('partyRevealVoters');

    const revealSfxKey = `${room.code}:${room.deckSeed}:${roundIdx}`;
    const partyPauseKey = 'party:' + revealSfxKey;
    if (stat && stat.total > 0 && audioState.lastCardRevealKey !== revealSfxKey) {
      audioState.lastCardRevealKey = revealSfxKey;
      pauseMusicForReveal(partyPauseKey);
      playSoundEffect('whoo', {
        onEnded: () => resumeMusicAfterReveal({ markCompletedKey: partyPauseKey, delayMs: 800, fadeMs: 750 }),
        maxWaitMs: 2600
      });
    } else if (!stat || !stat.total) {
      resumeMusicAfterReveal({ markCompletedKey: partyPauseKey });
    }

    if (!stat || !stat.total || !Array.isArray(stat.picks) || !stat.picks.length) {
      winnerBox.innerHTML = `
        <span class="complete-emoji" style="font-size:2rem;margin:0;">--</span>
        <div>
          <div class="party-winner-title">No Votes Cast</div>
          <div class="party-winner-name">Everyone skipped this card!</div>
        </div>
      `;
      barsEl.innerHTML = '<p class="muted small">No votes recorded for this round.</p>';
      votersEl.innerHTML = '';
    } else {
      const ranked = [...stat.picks].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      const topCount = ranked[0].count;
      const winners = ranked.filter((p) => p.count === topCount);
      const winnerNames = winners.map((w) => w.name).join(' & ');
      const topPct = Math.round((topCount / stat.total) * 100);
      let winnerStreak = 0;
      const streakKeys = new Set(winners.map((w) => normalizeKey(w.name)));
      for (let rIdx = roundIdx; rIdx >= 0 && streakKeys.size > 0; rIdx--) {
        const rq = roomQuestions[rIdx];
        const rStat = rq && room.results ? room.results[rq.id] : null;
        if (!rStat || !rStat.total || !Array.isArray(rStat.picks) || !rStat.picks.length) break;
        const rSorted = [...rStat.picks].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
        const rTop = rSorted[0].count;
        const rTopKeys = rSorted.filter((p) => p.count === rTop).map((p) => normalizeKey(p.name));
        const overlap = rTopKeys.filter((k) => streakKeys.has(k));
        if (!overlap.length) break;
        winnerStreak += 1;
        streakKeys.clear();
        overlap.forEach((k) => streakKeys.add(k));
      }
      const winnerStreakHtml = winnerStreak >= 2
        ? `<span class="fire-streak-badge" title="${winnerStreak}-Round Streak"><img class="fire-streak-icon" src="assets/fire-streak.png" alt="Streak fire" /><span class="fire-streak-count">${winnerStreak}×</span></span>`
        : '';

      winnerBox.innerHTML = `
        ${renderAvatarHtml(winners[0].name, 'friend-avatar-lg')}
        <div>
          <div class="party-winner-label-row">
            <div class="party-winner-title">${winners.length > 1 ? 'Tied Round Winners' : 'Most Likely Winner'}</div>
            ${winnerStreakHtml}
          </div>
          <div class="party-winner-name">${escapeHtml(winnerNames)}</div>
          <div class="muted small">${topCount} of ${stat.total} vote${stat.total === 1 ? '' : 's'} (${topPct}%)</div>
        </div>
      `;

      barsEl.innerHTML = ranked
        .map((p) => {
          const pct = Math.round((p.count / stat.total) * 100);
          const crown = p.count === topCount ? '#1 ' : '';
          return `
            <div class="q-bar-row">
              <div class="q-bar-name" title="${escapeHtml(p.name)}">${crown}${escapeHtml(p.name)}</div>
              <div class="q-bar-count">${p.count} (${pct}%)</div>
            </div>
          `;
        })
        .join('');

      if (isAnon) {
        votersEl.innerHTML = '';
      } else {
        const tags = ranked
          .flatMap((p) =>
            (p.voters || []).map(
              (v) => `<span class="voter-tag">${escapeHtml(v)} → ${escapeHtml(p.name)}</span>`
            )
          )
          .join('');
        votersEl.innerHTML = tags ? `<div class="q-voters-line">${tags}</div>` : '';
      }
    }

    // Owner vs Guest Footer
    $('partyRevealOwnerBar').classList.toggle('hidden', !state.isOwner);
    $('partyRevealGuestWait').classList.toggle('hidden', state.isOwner);
    if (state.isOwner) {
      const isLast = roundIdx >= totalCards - 1;
      $('partyNextCardBtn').textContent = isLast
        ? 'Show Final Podium →'
        : `Next Card (Round ${roundIdx + 2} / ${totalCards}) →`;
      $('partyRevealFinishBtn').classList.toggle('hidden', isLast);
    } else {
      $('partyRevealGuestWaitText').textContent = `Waiting for ${room.ownerName || 'the host'} to deal the next card…`;
    }
  }

  let podiumCeremonyTimer = 0;
  let podiumConfettiDelayTimer = 0;
  let podiumConfettiRafId = 0;
  let lastPodiumCeremonyKey = '';

  function stopPodiumConfettiSpray() {
    if (podiumConfettiDelayTimer) {
      clearTimeout(podiumConfettiDelayTimer);
      podiumConfettiDelayTimer = 0;
    }
    if (podiumConfettiRafId) {
      cancelAnimationFrame(podiumConfettiRafId);
      podiumConfettiRafId = 0;
    }
    document.querySelectorAll('.podium-confetti-canvas').forEach((cv) => {
      const ctx = cv.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, cv.width, cv.height);
    });
    document.querySelectorAll('.podium-stage-panel').forEach((el) => {
      delete el.dataset.confettiActive;
    });
  }

  function startPodiumConfettiSpray(panelEl) {
    if (!panelEl) return;
    const canvas = panelEl.querySelector('.podium-confetti-canvas');
    if (!canvas) return;
    if (podiumConfettiRafId) {
      cancelAnimationFrame(podiumConfettiRafId);
      podiumConfettiRafId = 0;
    }
    panelEl.dataset.confettiFired = '1';
    panelEl.dataset.confettiActive = '1';
    panelEl.dataset.confettiTicks = '0';

    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let w = Math.max(320, panelEl.clientWidth || 640);
    let h = Math.max(260, panelEl.clientHeight || 420);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const palette = ['#D4A43C', '#F2D27C', '#8F1D21', '#FAF0D7', '#2A5C45', '#C2C8CE', '#B46939'];
    const particles = [];
    const spawnBatch = (count, initialBurst = false) => {
      for (let i = 0; i < count; i++) {
        const spreadBias = (Math.random() + Math.random()) * 0.5;
        particles.push({
          x: w * (0.04 + spreadBias * 0.92),
          y: initialBurst ? (2 + Math.random() * 34) : (-14 - Math.random() * 24),
          vx: (Math.random() - 0.5) * 3.1,
          vy: 2.1 + Math.random() * 3.6,
          w: 6 + Math.random() * 6,
          h: 3.5 + Math.random() * 4.5,
          rot: Math.random() * Math.PI * 2,
          vr: (Math.random() - 0.5) * 0.2,
          wobble: Math.random() * Math.PI * 2,
          color: palette[Math.floor(Math.random() * palette.length)],
          isRibbon: Math.random() < 0.25
        });
      }
    };
    spawnBatch(36, true);

    let lastTs = performance.now();
    let accSpawn = 0;
    let tickCount = 0;

    const tick = (now) => {
      if (!document.body.contains(canvas) || panelEl.closest('.hidden') || (panelEl.offsetParent === null && panelEl.getBoundingClientRect().width === 0)) {
        podiumConfettiRafId = 0;
        delete panelEl.dataset.confettiActive;
        return;
      }
      const curW = Math.max(320, panelEl.clientWidth || w);
      const curH = Math.max(260, panelEl.clientHeight || h);
      const curDpr = Math.min(2, window.devicePixelRatio || 1);
      if (curW !== w || curH !== h || curDpr !== dpr) {
        w = curW;
        h = curH;
        dpr = curDpr;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      const dt = Math.min(40, Math.max(8, now - lastTs));
      lastTs = now;

      if (document.visibilityState !== 'hidden') {
        accSpawn += dt;
        if (accSpawn >= 65 && particles.length < 110) {
          spawnBatch(2 + (particles.length < 70 ? 1 : 0));
          accSpawn = 0;
        }
      }

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const stepScale = dt / 16.67;
      let writeIdx = 0;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.vy += 0.082 * stepScale;
        p.vx *= 0.992;
        p.vy *= 0.994;
        p.wobble += 0.14 * stepScale;
        p.x += (p.vx + Math.sin(p.wobble) * 0.45) * stepScale;
        p.y += p.vy * stepScale;
        p.rot += p.vr * stepScale;
        if (p.y > h + 28) continue;
        particles[writeIdx++] = p;

        ctx.save();
        ctx.globalAlpha = 0.94;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.scale(1, Math.cos(p.wobble * 1.4));
        ctx.fillStyle = p.color;
        ctx.strokeStyle = 'rgba(36, 22, 13, 0.35)';
        ctx.lineWidth = 0.7;
        const pw = p.isRibbon ? p.w * 1.4 : p.w;
        ctx.fillRect(-pw / 2, -p.h / 2, pw, p.h);
        ctx.strokeRect(-pw / 2, -p.h / 2, pw, p.h);
        ctx.restore();
      }
      particles.length = writeIdx;
      ctx.restore();

      tickCount += 1;
      panelEl.dataset.confettiTicks = String(tickCount);
      podiumConfettiRafId = requestAnimationFrame(tick);
    };
    podiumConfettiRafId = requestAnimationFrame(tick);
  }

  function clearPodiumCeremony({ keepConfetti = false } = {}) {
    if (podiumCeremonyTimer) {
      clearTimeout(podiumCeremonyTimer);
      podiumCeremonyTimer = 0;
    }
    if (!keepConfetti) {
      stopPodiumConfettiSpray();
    }
    document.querySelectorAll('.podium-stage-panel.ceremony-active').forEach((el) => {
      el.classList.remove('ceremony-active');
    });
  }

  function triggerPodiumCeremony(panelEl, ceremonyKey, { forceReplay = false } = {}) {
    if (!panelEl) return;
    if (!panelEl.querySelector('.podium-stage-grid')) {
      clearPodiumCeremony();
      return;
    }
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      clearPodiumCeremony();
      panelEl.classList.add('ceremony-done');
      lastPodiumCeremonyKey = ceremonyKey;
      return;
    }
    if (!forceReplay && lastPodiumCeremonyKey === ceremonyKey) {
      panelEl.classList.add('ceremony-done');
      startPodiumConfettiSpray(panelEl);
      return;
    }
    lastPodiumCeremonyKey = ceremonyKey;
    clearPodiumCeremony();
    panelEl.classList.remove('ceremony-done');
    delete panelEl.dataset.confettiFired;
    void panelEl.offsetWidth;

    panelEl.classList.add('ceremony-active');
    startPodiumConfettiSpray(panelEl);

    podiumCeremonyTimer = setTimeout(() => {
      podiumCeremonyTimer = 0;
      panelEl.classList.remove('ceremony-active');
      panelEl.classList.add('ceremony-done');
    }, 1200);
  }

  function renderPartyFinished() {
    const room = state.room;
    const isAnon = Boolean(room.anonymous);
    const analytics = computeRoomAnalytics();
    const totalCards = analytics.roomQuestions.length;

    $('partyFinalTitle').textContent = 'Final Results';
    $('partyFinalStatsPill').textContent = `${analytics.totalVotes} vote${analytics.totalVotes === 1 ? '' : 's'} · ${analytics.answeredQuestionsCount}/${totalCards} rounds`;

    $('partyFinishedOwnerBar').classList.toggle('hidden', !state.isOwner);

    // 1. Final Podium (Top 3 — Victorian Illustrated + Downward Confetti)
    const podiumEl = $('partyFinalPodium');
    const podiumPanel = $('partyPodiumPanel');
    const top3 = analytics.overallRanked.slice(0, 3);
    const finaleSfxKey = `party:${room.code}:${room.deckSeed}`;
    if (top3.length > 0 && audioState.lastFinaleKey !== finaleSfxKey) {
      audioState.lastFinaleKey = finaleSfxKey;
      playSoundEffect('fanfare');
    }
    const alreadyPlayed = lastPodiumCeremonyKey === finaleSfxKey;
    if (!top3.length) {
      podiumEl.innerHTML = '<p class="muted">No votes were cast during this party.</p>';
      clearPodiumCeremony();
    } else {
      const crownImg = '<img class="podium-gold-crown" src="assets/Crown.png" alt="1st Place Crown" />';
      const slotHtml = (entry, tierClass, placeText, tierLabel, pedestalSrc, withCrown) => {
        if (!entry) return `<div class="podium-column ${tierClass}" aria-hidden="true"></div>`;
        return `
          <div class="podium-column ${tierClass}">
            <div class="podium-contestant">
              ${
                withCrown
                  ? `<div class="podium-gold-crown-wrap">${crownImg}${renderAvatarHtml(entry.name, 'friend-avatar-lg')}</div>`
                  : renderAvatarHtml(entry.name, 'friend-avatar-lg')
              }
              <div class="podium-name">${escapeHtml(entry.name)}</div>
              <div class="podium-votes">${entry.count} vote${entry.count === 1 ? '' : 's'}</div>
            </div>
            <div class="podium-pedestal podium-pedestal-illustrated">
              <img class="podium-pedestal-img" src="${pedestalSrc}" alt="${placeText} ${tierLabel} Podium" />
              <span class="sr-only">${placeText} ${tierLabel}</span>
            </div>
          </div>
        `;
      };
      podiumEl.innerHTML = `
        <canvas class="podium-confetti-canvas" aria-hidden="true"></canvas>
        <div class="podium-stage-grid ${alreadyPlayed ? 'is-settled' : ''}">
          ${slotHtml(top3[1] || null, 'podium-silver', '2ND', 'SILVER', 'assets/Silver.png', false)}
          ${slotHtml(top3[0] || null, 'podium-gold', '1ST', 'GOLD', 'assets/Gold.png', true)}
          ${slotHtml(top3[2] || null, 'podium-bronze', '3RD', 'BRONZE', 'assets/Bronze.png', false)}
        </div>
      `;
      if (podiumPanel) {
        if (alreadyPlayed) podiumPanel.classList.add('ceremony-done');
        triggerPodiumCeremony(podiumPanel, finaleSfxKey);
      }
    }

    // 2. All Scores
    const scoresEl = $('partyFinalScores');
    if (!analytics.overallRanked.length) {
      scoresEl.innerHTML = '<p class="muted small">No scores yet.</p>';
    } else {
      const maxVotes = analytics.overallRanked[0].count || 1;
      scoresEl.innerHTML = analytics.overallRanked
        .map((entry, idx) => {
          const pct = Math.round((entry.count / maxVotes) * 100);
          const rankDisplay = idx === 0 ? '#1' : idx === 1 ? '#2' : idx === 2 ? '#3' : `#${idx + 1}`;
          return `
            <div class="lb-row" style="cursor:default;">
              <span class="lb-rank">${rankDisplay}</span>
              ${renderAvatarHtml(entry.name)}
              <div class="lb-main">
                <div class="lb-top">
                  <span class="lb-name">${escapeHtml(entry.name)}</span>
                  <span class="lb-votes">${entry.count} vote${entry.count === 1 ? '' : 's'}</span>
                </div>
              </div>
            </div>
          `;
        })
        .join('');
    }

    // 3. Category Champions
    $('partyFinalCategoryAwards').innerHTML = CATEGORIES.map((cat) => {
      const entries = Object.values(analytics.catCounts[cat.id] || {}).sort(
        (a, b) => b.count - a.count || a.name.localeCompare(b.name)
      );
      const champ = entries[0];
      const tied = entries.length > 1 && entries[1].count === champ.count;
      const winnerLabel = champ ? (tied ? `${champ.name} + tie` : champ.name) : 'No votes';
      const metaLabel = champ
        ? `${champ.count} vote${champ.count === 1 ? '' : 's'} in ${cat.shortTitle}`
        : cat.shortTitle;
      return `
        <div class="award-card" style="--cat-color:${cat.color};--cat-bg:${cat.bg};">
          <div class="award-emoji">CAT 0${cat.number}</div>
          <div class="award-title">${escapeHtml(cat.awardTitle)}</div>
          <div class="award-winner">${escapeHtml(winnerLabel)}</div>
          <div class="award-meta">${escapeHtml(metaLabel)}</div>
        </div>
      `;
    }).join('');

    // 4. Round-by-Round Recap
    $('partyFinalRecapSub').textContent = `${analytics.answeredQuestionsCount} of ${totalCards} rounds had votes`;
    const recapEl = $('partyFinalRecap');
    recapEl.innerHTML = analytics.roomQuestions
      .map((q, idx) => {
        const stat = analytics.questionStats[q.id];
        if (!stat) {
          return `
            <div class="q-result-card">
              <div class="q-result-head">
                <span class="cat-badge" style="--cat-color:${q.categoryColor};--cat-bg:${q.categoryBg};">Round ${idx + 1} · ${escapeHtml(q.categoryShortTitle)}</span>
                <span class="qid-badge">No votes</span>
              </div>
              <p class="q-result-text">${escapeHtml(q.text)}</p>
            </div>
          `;
        }
        const ranked = [...stat.picks].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
        const topCount = ranked[0] ? ranked[0].count : 0;
        const barsHtml = ranked
          .map((p) => {
            const pct = Math.round((p.count / stat.total) * 100);
            const crown = p.count === topCount ? '#1 ' : '';
            return `
              <div class="q-bar-row">
                <div class="q-bar-name" title="${escapeHtml(p.name)}">${crown}${escapeHtml(p.name)}</div>
                <div class="q-bar-count">${p.count} (${pct}%)</div>
              </div>
            `;
          })
          .join('');
        let votersHtml = '';
        if (!isAnon) {
          const tags = ranked
            .flatMap((p) =>
              (p.voters || []).map((v) => `<span class="voter-tag">${escapeHtml(v)} → ${escapeHtml(p.name)}</span>`)
            )
            .join('');
          if (tags) votersHtml = `<div class="q-voters-line">${tags}</div>`;
        }
        return `
          <div class="q-result-card">
            <div class="q-result-head">
              <span class="cat-badge" style="--cat-color:${q.categoryColor};--cat-bg:${q.categoryBg};">Round ${idx + 1} · ${escapeHtml(q.categoryShortTitle)}</span>
              <span class="qid-badge">${stat.total} vote${stat.total === 1 ? '' : 's'}</span>
            </div>
            <p class="q-result-text">${escapeHtml(q.text)}</p>
            <div class="q-bars">${barsHtml}</div>
            ${votersHtml}
          </div>
        `;
      })
      .join('');
  }

  // ==================== PARTY QUIZ 80-CARD ENGINE ====================
  function startQuizSession() {
    if (state.room && state.room.gameMode === 'party') {
      showView('play');
      return;
    }
    const deck = getRoomQuestions();
    if (!deck.length) {
      toast('No questions found in this room.');
      return;
    }

    state.deck = deck;
    const myAnswers = getMyAnswers();
    const firstUnanswered = deck.findIndex((q) => !myAnswers[q.id]);
    state.deckIndex = firstUnanswered >= 0 ? firstUnanswered : 0;

    // Auto-start game timer when host begins Classic game if not yet started
    const { gameTimerSeconds } = getRoomTimers(state.room);
    if (
      state.isOwner &&
      gameTimerSeconds > 0 &&
      !state.room.timerEndsAt &&
      !state.room.timerPausedRemainingMs
    ) {
      sendTimerAction('start');
    }

    showView('quiz');
    renderCurrentCard('next');
  }

  function renderCurrentCard(direction = 'next') {
    const q = state.deck[state.deckIndex];
    if (!q) {
      showCompletionScreen();
      return;
    }

    const myAnswers = getMyAnswers();
    const currentAnswer = myAnswers[q.id] || '';
    const totalCards = state.deck.length;

    // HUD
    if ($('hudVoterBadge')) $('hudVoterBadge').textContent = state.playerName;
    $('hudProgressText').textContent = `${state.deckIndex + 1} / ${totalCards}`;
    $('openDrawerBtn').textContent = `Deck Map (${totalCards})`;

    const pct = Math.round(((state.deckIndex + 1) / totalCards) * 100);
    const fill = $('quizProgressFill');
    fill.style.width = `${pct}%`;
    fill.style.backgroundColor = q.categoryColor;

    // Card styling & animation
    const card = $('quizCard');
    card.style.setProperty('--cat-color', q.categoryColor);
    card.style.setProperty('--cat-bg', q.categoryBg);
    card.classList.remove('anim-next', 'anim-prev');
    if (direction === 'next' || direction === 'prev') {
      void card.offsetWidth;
      card.classList.add(direction === 'prev' ? 'anim-prev' : 'anim-next');
    }

    $('cardCatBadge').textContent = `${q.categoryNumber}. ${q.categoryTitle}`;
    $('cardQidBadge').textContent = `Card ${state.deckIndex + 1}/${totalCards} · ${q.id.toUpperCase()}`;
    $('cardQuestionText').textContent = stripQuestionPrefix(q.text);

    // Quick-pick Friend Buttons
    const friends = (state.room && state.room.friends) || [];
    const grid = $('cardFriendsGrid');
    grid.innerHTML = friends
      .map((friend, idx) => {
        const isPicked = normalizeKey(currentAnswer) === normalizeKey(friend);
        const keyHint = idx < 9 ? `<span class="friend-key-hint">${idx + 1}</span>` : '';
        return `
          <button
            type="button"
            class="friend-vote-btn ${isPicked ? 'selected' : ''}"
            data-friend="${escapeHtml(friend)}"
          >
            ${renderAvatarHtml(friend)}
            <span class="friend-name-label">${escapeHtml(friend)}</span>
            ${isPicked ? '<span class="friend-key-hint">✓</span>' : keyHint}
          </button>
        `;
      })
      .join('');

    grid.querySelectorAll('.friend-vote-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleVote(btn.dataset.friend, false);
      });
    });

    // Custom input reflects custom answer if not in roster
    const isInRoster = friends.some((f) => normalizeKey(f) === normalizeKey(currentAnswer));
    $('customVoteInput').value = currentAnswer && !isInRoster ? currentAnswer : '';

    // Controls
    $('prevCardBtn').disabled = state.deckIndex === 0;
    $('clearAnswerBtn').classList.toggle('hidden', !currentAnswer);
    $('skipCardBtn').textContent = state.deckIndex === totalCards - 1 ? 'Finish →' : 'Skip →';

    // Sync timers & lock state for this card
    syncTimerUI();
    startPerQuestionTimer();
  }

  function handleVote(targetName, addToRoster = false) {
    if (isVotingLocked()) {
      toast("Time's up! Voting is locked.");
      return;
    }

    const clean = String(targetName || '').trim().slice(0, 50);
    if (!clean) return;

    const q = state.deck[state.deckIndex];
    if (!q) return;

    stopPerQuestionTimer();

    document.querySelectorAll('.friend-vote-btn').forEach((btn) => {
      const match = normalizeKey(btn.dataset.friend) === normalizeKey(clean);
      btn.classList.toggle('selected', match);
    });

    submitVoteToServer(q.id, clean, addToRoster);

    clearTimeout(state.autoAdvanceTimer);
    state.autoAdvanceTimer = setTimeout(() => {
      if (state.deckIndex < state.deck.length - 1) {
        state.deckIndex += 1;
        renderCurrentCard('next');
      } else {
        showCompletionScreen();
      }
    }, 170);
  }

  function clearCurrentVote() {
    if (isVotingLocked()) {
      toast("Time's up! Voting is locked.");
      return;
    }
    const q = state.deck[state.deckIndex];
    if (!q) return;
    submitVoteToServer(q.id, null, false);
    renderCurrentCard('none');
    toast('Vote cleared');
  }

  function showCompletionScreen() {
    stopPerQuestionTimer();
    const roomQuestions = getRoomQuestions();
    const deckSize = getDeckSize();
    const myAnswers = getMyAnswers();
    const answeredIds = roomQuestions.filter((q) => Boolean(myAnswers[q.id]));
    const totalAnswered = answeredIds.length;
    const remaining = deckSize - totalAnswered;

    const tally = {};
    for (const q of answeredIds) {
      const pick = myAnswers[q.id];
      tally[pick] = (tally[pick] || 0) + 1;
    }
    const sorted = Object.entries(tally).sort((a, b) => b[1] - a[1]);
    const favTarget = sorted[0] ? `${sorted[0][0]} (${sorted[0][1]}x)` : '—';

    $('completeTitle').textContent =
      remaining === 0
        ? `All ${deckSize} Cards Conquered, ${state.playerName}!`
        : `Nice Round, ${state.playerName}!`;

    $('completeSubtitle').textContent =
      remaining === 0
        ? 'You answered every single question in this room. Check out the Live Feed and Leaderboard!'
        : `Your votes are live! You still have ${remaining} skipped card${remaining === 1 ? '' : 's'} left if you want to finish them.`;

    $('completeStats').innerHTML = `
      <div class="stat-box">
        <div class="stat-val">${totalAnswered} / ${deckSize}</div>
        <div class="stat-lbl">Room Cards Answered</div>
      </div>
      <div class="stat-box">
        <div class="stat-val">${escapeHtml(favTarget)}</div>
        <div class="stat-lbl">Your #1 Target</div>
      </div>
    `;

    showView('complete');
  }

  // ==================== DECK MAP DRAWER (80 CARDS) ====================
  function openDeckDrawer() {
    state.drawerCatFilter = 'all';
    renderDeckDrawer();
    $('drawerBackdrop').classList.remove('hidden');
  }

  function renderDeckDrawer() {
    const myAnswers = getMyAnswers();
    const answeredInDeck = state.deck.filter((q) => Boolean(myAnswers[q.id])).length;
    if ($('drawerTitle')) $('drawerTitle').textContent = `${state.deck.length}-Card Deck Map`;
    $('drawerSummary').textContent = `${answeredInDeck} of ${state.deck.length} room cards answered`;

    $('drawerCatJumps').innerHTML =
      `<button type="button" class="filter-pill ${state.drawerCatFilter === 'all' ? 'active' : ''}" data-drawer-cat="all">All (${state.deck.length})</button>` +
      CATEGORIES.map((cat) => {
        const count = state.deck.filter((q) => q.categoryId === cat.id).length;
        return `
          <button type="button" class="filter-pill ${state.drawerCatFilter === cat.id ? 'active' : ''}" data-drawer-cat="${cat.id}">
            ${escapeHtml(cat.shortTitle)} (${count})
          </button>`;
      }).join('');

    $('drawerCatJumps').querySelectorAll('[data-drawer-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.drawerCatFilter = btn.dataset.drawerCat;
        renderDeckDrawer();
      });
    });

    $('drawerQuestionGrid').innerHTML = state.deck
      .map((q, idx) => {
        const isCurrent = idx === state.deckIndex;
        const isAnswered = Boolean(myAnswers[q.id]);
        const dimmed = state.drawerCatFilter !== 'all' && q.categoryId !== state.drawerCatFilter;
        return `
          <button
            type="button"
            class="drawer-cell ${isAnswered ? 'answered' : ''} ${isCurrent ? 'current' : ''} ${dimmed ? 'dimmed' : ''}"
            data-idx="${idx}"
            title="#${idx + 1} (${escapeHtml(q.categoryShortTitle)}): ${escapeHtml(q.text)}"
          >
            ${idx + 1}
          </button>
        `;
      })
      .join('');

    $('drawerQuestionGrid').querySelectorAll('.drawer-cell').forEach((cell) => {
      cell.addEventListener('click', () => {
        state.deckIndex = Number(cell.dataset.idx);
        closeDeckDrawer();
        renderCurrentCard('next');
      });
    });
  }

  function closeDeckDrawer() {
    const backdrop = $('drawerBackdrop');
    if (backdrop) backdrop.classList.add('hidden');
  }

  // ==================== TAB 2: NICHENAUT-STYLE LIVE FEED ====================
  function renderFeed() {
    if (!state.room) return;
    const room = state.room;
    const isAnon = Boolean(room.anonymous);
    const feedItems = room.feed || [];

    // Empty state when no votes in room yet
    const hasAnyVotes = feedItems.length > 0;
    $('feedEmptyState').classList.toggle('hidden', hasAnyVotes);
    const streamEl = $('feedStream');
    streamEl.classList.toggle('hidden', !hasAnyVotes);
    if (!hasAnyVotes) return;

    // Filter feed items
    const query = state.feedSearch.trim().toLowerCase();
    const filtered = feedItems.filter((item) => {
      const q = QUESTION_BY_ID[item.questionId];
      if (!q) return false;
      if (query) {
        const qMatch = q.text.toLowerCase().includes(query);
        const tMatch = String(item.target || '').toLowerCase().includes(query);
        const vMatch = !isAnon && String(item.voterName || '').toLowerCase().includes(query);
        if (!qMatch && !tMatch && !vMatch) return false;
      }
      return true;
    });

    if (!filtered.length) {
      streamEl.innerHTML = `
        <div class="empty-state">
          <p class="muted">No feed cards match this filter yet.</p>
        </div>
      `;
      return;
    }

    const newlySeen = [];
    streamEl.innerHTML = filtered
      .map((item) => {
        const q = QUESTION_BY_ID[item.questionId];
        const isNew = !state.seenFeedIds.has(item.id);
        if (isNew) newlySeen.push(item.id);

        const targetName = item.target || '—';
        const showVoter = !isAnon && Boolean(item.voterName);

        const footerHtml = showVoter
          ? `
            <div class="feed-card-footer">
              <span class="feed-voter-revealed">
                <span>Voted by</span>
                ${renderAvatarHtml(item.voterName, 'friend-avatar-xs')}
                <strong>${escapeHtml(item.voterName)}</strong>
              </span>
            </div>
          `
          : '';

        return `
          <article class="feed-card ${isNew ? 'feed-card-new' : ''}" style="--cat-color:${q.categoryColor};--cat-bg:${q.categoryBg};">
            <div class="feed-card-head">
              <span class="cat-badge">${escapeHtml(q.categoryShortTitle)}</span>
              <span class="feed-timestamp">${escapeHtml(timeAgo(item.createdAt))}</span>
            </div>

            <h3 class="feed-question">${escapeHtml(q.text)}</h3>

            <div class="feed-reveal-box">
              <div class="feed-reveal-left">
                ${renderAvatarHtml(targetName)}
                <div>
                  <div class="feed-picked-label">Picked</div>
                  <div class="feed-picked-name">${escapeHtml(targetName)}</div>
                </div>
              </div>
              <span class="qid-badge">${q.id.toUpperCase()}</span>
            </div>

            ${footerHtml}
          </article>
        `;
      })
      .join('');

    for (const id of newlySeen) {
      state.seenFeedIds.add(id);
    }
  }

  // ==================== TAB 3: LIVE RESULTS (80-QUESTION SCOPE) ====================
  function computeRoomAnalytics() {
    const room = state.room;
    const roomQuestions = getRoomQuestions();
    const serverResults = (room && room.results) || {};

    const overallCounts = {}; // normalized -> { name, count }
    const catCounts = {}; // catId -> { normalized -> { name, count } }
    const questionStats = {}; // qId -> { total, picks: [{ name, count, voters? }] }

    for (const cat of CATEGORIES) {
      catCounts[cat.id] = {};
    }

    let totalVotes = 0;

    for (const q of roomQuestions) {
      const stat = serverResults[q.id];
      if (!stat || !stat.total || !Array.isArray(stat.picks)) continue;

      totalVotes += stat.total;
      questionStats[q.id] = stat;

      for (const pick of stat.picks) {
        const name = String(pick.name || '').trim();
        const count = Number(pick.count || 0);
        if (!name || count <= 0) continue;
        const pKey = normalizeKey(name);

        if (!overallCounts[pKey]) overallCounts[pKey] = { name, count: 0 };
        overallCounts[pKey].count += count;

        if (!catCounts[q.categoryId][pKey]) catCounts[q.categoryId][pKey] = { name, count: 0 };
        catCounts[q.categoryId][pKey].count += count;
      }
    }

    const overallRanked = Object.values(overallCounts).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name)
    );
    const playersSummary = (room && room.playersSummary) || [];
    const activeVoters = playersSummary.filter((p) => (p.answeredCount || 0) > 0).length;

    return {
      roomQuestions,
      playersSummary,
      activeVoters,
      totalVotes,
      answeredQuestionsCount: Object.keys(questionStats).length,
      overallRanked,
      catCounts,
      questionStats
    };
  }

  function renderResults() {
    if (!state.room) return;
    syncGlobalChrome();

    const room = state.room;
    const isAnon = Boolean(room.anonymous);
    const analytics = computeRoomAnalytics();
    const deckSize = getDeckSize(room);

    // Subtitle & JSON export link
    $('resultsSubtitle').textContent = `Scoped to Room ${room.code}'s ${deckSize} preselected questions.`;
    $('exportJsonLink').href = `/api/rooms/${encodeURIComponent(room.code)}/export`;
    if ($('resultsEmptyText')) {
      $('resultsEmptyText').textContent = `Vote on a few of the ${deckSize} cards to unlock the live leaderboard, friend spotlight, and category awards.`;
    }
    if ($('resultsCatAwardsSub')) {
      $('resultsCatAwardsSub').textContent = `Most votes in each of the 8 categories (${describeDeckBalance(deckSize)})`;
    }
    if ($('resultsBreakdownTitle')) {
      $('resultsBreakdownTitle').textContent = `${deckSize}-Question Breakdown`;
    }

    const isEmpty = analytics.totalVotes === 0;
    $('resultsEmptyState').classList.toggle('hidden', !isEmpty);
    $('resultsContent').classList.toggle('hidden', isEmpty);
    if (isEmpty) return;

    const topWinner = analytics.overallRanked[0];

    // 1. KPI Strip
    $('resultsKpis').innerHTML = `
      <div class="kpi-card kpi-highlight">
        <div class="kpi-label">Overall Chaos Crown</div>
        <div class="kpi-value">${escapeHtml(topWinner ? topWinner.name : '—')}</div>
        <div class="kpi-sub">${topWinner ? `${topWinner.count} total "most likely" vote${topWinner.count === 1 ? '' : 's'}` : ''}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Players Voted</div>
        <div class="kpi-value">${analytics.activeVoters} / ${analytics.playersSummary.length}</div>
        <div class="kpi-sub">Active in Room ${escapeHtml(room.code)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Total Votes Cast</div>
        <div class="kpi-value">${analytics.totalVotes}</div>
        <div class="kpi-sub">Across the ${deckSize}-card deck</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Questions Voted On</div>
        <div class="kpi-value">${analytics.answeredQuestionsCount} / ${deckSize}</div>
        <div class="kpi-sub">${Math.round((analytics.answeredQuestionsCount / deckSize) * 100)}% deck coverage</div>
      </div>
    `;

    // 2. Overall Leaderboard
    const maxVotes = topWinner ? topWinner.count : 1;
    const lbEl = $('overallLeaderboard');
    lbEl.innerHTML = analytics.overallRanked
      .map((entry, idx) => {
        const pct = Math.round((entry.count / maxVotes) * 100);
        const rankDisplay = idx === 0 ? '#1' : idx === 1 ? '#2' : idx === 2 ? '#3' : `#${idx + 1}`;
        const isActive =
          state.spotlightFriend && normalizeKey(state.spotlightFriend) === normalizeKey(entry.name);
        return `
          <button type="button" class="lb-row ${isActive ? 'active' : ''}" data-spotlight="${escapeHtml(entry.name)}">
            <span class="lb-rank">${rankDisplay}</span>
            ${renderAvatarHtml(entry.name)}
            <div class="lb-main">
              <div class="lb-top">
                <span class="lb-name">${escapeHtml(entry.name)}</span>
                <span class="lb-votes">${entry.count} vote${entry.count === 1 ? '' : 's'}</span>
              </div>
              <div class="lb-bar-track">
                <div class="lb-bar-fill" style="width:${pct}%;background:${colorForName(entry.name)};"></div>
              </div>
            </div>
          </button>
        `;
      })
      .join('');

    lbEl.querySelectorAll('.lb-row').forEach((row) => {
      row.addEventListener('click', () => {
        const name = row.dataset.spotlight;
        state.spotlightFriend =
          state.spotlightFriend && normalizeKey(state.spotlightFriend) === normalizeKey(name) ? null : name;
        renderResults();
      });
    });

    // 3. Friend Spotlight
    renderFriendSpotlight(analytics);

    // 4. Category Champions
    $('categoryAwardsGrid').innerHTML = CATEGORIES.map((cat) => {
      const entries = Object.values(analytics.catCounts[cat.id] || {}).sort(
        (a, b) => b.count - a.count || a.name.localeCompare(b.name)
      );
      const champ = entries[0];
      const tied = entries.length > 1 && entries[1].count === champ.count;
      const winnerLabel = champ ? (tied ? `${champ.name} + tie` : champ.name) : 'No votes yet';
      const metaLabel = champ
        ? `${champ.count} vote${champ.count === 1 ? '' : 's'} in ${cat.shortTitle}`
        : cat.shortTitle;
      return `
        <div class="award-card" style="--cat-color:${cat.color};--cat-bg:${cat.bg};">
          <div class="award-emoji">CAT 0${cat.number}</div>
          <div class="award-title">${escapeHtml(cat.awardTitle)}</div>
          <div class="award-winner">${escapeHtml(winnerLabel)}</div>
          <div class="award-meta">${escapeHtml(metaLabel)}</div>
        </div>
      `;
    }).join('');

    // 5. Breakdown Controls respect voter privacy
    $('showVotersWrap').classList.toggle('hidden', isAnon);

    // Category Filter Pills
    const filterWrap = $('resultsCatFilters');
    filterWrap.innerHTML =
      `<button type="button" class="filter-pill ${state.resultsCatFilter === 'all' ? 'active' : ''}" data-cat="all">All Categories</button>` +
      CATEGORIES.map(
        (cat) => `
          <button type="button" class="filter-pill ${state.resultsCatFilter === cat.id ? 'active' : ''}" data-cat="${cat.id}">
            ${escapeHtml(cat.shortTitle)}
          </button>`
      ).join('');

    filterWrap.querySelectorAll('.filter-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        state.resultsCatFilter = pill.dataset.cat;
        renderResultsBreakdown(analytics);
        filterWrap.querySelectorAll('.filter-pill').forEach((p) => {
          p.classList.toggle('active', p.dataset.cat === state.resultsCatFilter);
        });
      });
    });

    renderResultsBreakdown(analytics);
  }

  function renderFriendSpotlight(analytics) {
    const clearBtn = $('clearSpotlightBtn');
    const titleEl = $('spotlightTitle');
    const bodyEl = $('friendSpotlightBody');

    const targetName =
      state.spotlightFriend || (analytics.overallRanked[0] && analytics.overallRanked[0].name);
    if (!targetName) {
      bodyEl.innerHTML = '<p class="muted">No data yet.</p>';
      clearBtn.classList.add('hidden');
      return;
    }

    const targetKey = normalizeKey(targetName);
    clearBtn.classList.toggle('hidden', !state.spotlightFriend);

    const moments = [];
    for (const q of analytics.roomQuestions) {
      const stat = analytics.questionStats[q.id];
      if (!stat) continue;
      const pick = stat.picks.find((p) => normalizeKey(p.name) === targetKey);
      if (!pick) continue;
      const topCount = Math.max(...stat.picks.map((p) => p.count));
      moments.push({
        q,
        votes: pick.count,
        total: stat.total,
        isWinner: pick.count === topCount,
        ratio: pick.count / stat.total
      });
    }

    moments.sort(
      (a, b) => Number(b.isWinner) - Number(a.isWinner) || b.votes - a.votes || b.ratio - a.ratio
    );

    titleEl.textContent = moments.length
      ? `Top Moments for ${targetName} (${moments.length})`
      : `Top Moments for ${targetName}`;

    if (!moments.length) {
      bodyEl.innerHTML = `<p class="muted">No votes for ${escapeHtml(targetName)} yet.</p>`;
      return;
    }

    bodyEl.innerHTML = moments
      .map(
        (m) => `
        <div class="spotlight-item" style="--cat-color:${m.q.categoryColor};">
          <div class="spotlight-item-meta">
            <span>${escapeHtml(m.q.categoryShortTitle)}</span>
            <span>${m.isWinner ? '#1 ' : ''}${m.votes}/${m.total} vote${m.total === 1 ? '' : 's'}</span>
          </div>
          <div class="spotlight-item-text">${escapeHtml(m.q.text)}</div>
        </div>`
      )
      .join('');
  }

  function renderResultsBreakdown(analytics) {
    const isAnon = Boolean(state.room && state.room.anonymous);
    const query = state.resultsSearch.trim().toLowerCase();
    const listEl = $('questionResultsList');

    const filtered = analytics.roomQuestions.filter((q) => {
      if (state.resultsCatFilter !== 'all' && q.categoryId !== state.resultsCatFilter) return false;
      const stat = analytics.questionStats[q.id];
      if (!state.showUnanswered && !stat) return false;
      if (query) {
        const textMatch = q.text.toLowerCase().includes(query) || q.id.toLowerCase().includes(query);
        const pickMatch =
          stat &&
          stat.picks.some((p) => {
            const nameHit = String(p.name || '').toLowerCase().includes(query);
            const voterHit =
              !isAnon &&
              Array.isArray(p.voters) &&
              p.voters.some((v) => String(v || '').toLowerCase().includes(query));
            return nameHit || voterHit;
          });
        if (!textMatch && !pickMatch) return false;
      }
      return true;
    });

    $('breakdownCountLabel').textContent = `Showing ${filtered.length} of ${analytics.roomQuestions.length} room questions`;

    if (!filtered.length) {
      listEl.innerHTML = '<p class="muted">No questions match this filter.</p>';
      return;
    }

    listEl.innerHTML = filtered
      .map((q) => {
        const stat = analytics.questionStats[q.id];
        if (!stat) {
          return `
            <div class="q-result-card">
              <div class="q-result-head">
                <span class="cat-badge" style="--cat-color:${q.categoryColor};--cat-bg:${q.categoryBg};">${escapeHtml(q.categoryShortTitle)}</span>
                <span class="qid-badge">${q.id.toUpperCase()} · No votes yet</span>
              </div>
              <p class="q-result-text">${escapeHtml(q.text)}</p>
            </div>
          `;
        }

        const rankedPicks = [...stat.picks].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
        const topCount = rankedPicks[0] ? rankedPicks[0].count : 0;

        const barsHtml = rankedPicks
          .map((p) => {
            const pct = Math.round((p.count / stat.total) * 100);
            const crown = p.count === topCount ? '#1 ' : '';
            return `
              <div class="q-bar-row">
                <div class="q-bar-name" title="${escapeHtml(p.name)}">${crown}${escapeHtml(p.name)}</div>
                <div class="q-bar-count">${p.count} (${pct}%)</div>
              </div>
            `;
          })
          .join('');

        let votersHtml = '';
        if (!isAnon && state.showVoters) {
          const tags = rankedPicks
            .flatMap((p) =>
              (p.voters || []).map(
                (v) => `<span class="voter-tag">${escapeHtml(v)} → ${escapeHtml(p.name)}</span>`
              )
            )
            .join('');
          if (tags) {
            votersHtml = `<div class="q-voters-line">${tags}</div>`;
          }
        }

        return `
          <div class="q-result-card">
            <div class="q-result-head">
              <span class="cat-badge" style="--cat-color:${q.categoryColor};--cat-bg:${q.categoryBg};">${escapeHtml(q.categoryShortTitle)}</span>
              <span class="qid-badge">${q.id.toUpperCase()} · ${stat.total} vote${stat.total === 1 ? '' : 's'}</span>
            </div>
            <p class="q-result-text">${escapeHtml(q.text)}</p>
            <div class="q-bars">${barsHtml}</div>
            ${votersHtml}
          </div>
        `;
      })
      .join('');
  }

  function exportCsv() {
    if (!state.room) return;
    const isAnon = Boolean(state.room.anonymous);
    const analytics = computeRoomAnalytics();
    const header = isAnon
      ? ['Card #', 'Question ID', 'Category', 'Question', 'Top Pick', 'Top Votes', 'Total Votes', 'Full Breakdown']
      : ['Card #', 'Question ID', 'Category', 'Question', 'Top Pick', 'Top Votes', 'Total Votes', 'Full Breakdown', 'Voters'];
    const rows = [header];

    analytics.roomQuestions.forEach((q, idx) => {
      const stat = analytics.questionStats[q.id];
      if (!stat) {
        const emptyRow = [String(idx + 1), q.id, q.categoryTitle, q.text, '', '0', '0', ''];
        if (!isAnon) emptyRow.push('');
        rows.push(emptyRow);
        return;
      }
      const ranked = [...stat.picks].sort((a, b) => b.count - a.count);
      const breakdown = ranked.map((p) => `${p.name}: ${p.count}`).join(' | ');
      const row = [
        String(idx + 1),
        q.id,
        q.categoryTitle,
        q.text,
        ranked[0] ? ranked[0].name : '',
        ranked[0] ? String(ranked[0].count) : '0',
        String(stat.total),
        breakdown
      ];
      if (!isAnon) {
        const votersStr = ranked
          .flatMap((p) => (p.voters || []).map((v) => `${v} -> ${p.name}`))
          .join(' | ');
        row.push(votersStr);
      }
      rows.push(row);
    });

    const csv = rows
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `most-likely-to-room-${state.room.code.toLowerCase()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast('Downloaded CSV!');
  }

  // ==================== TAB 4: ROOM & FRIENDS ====================
  function renderRoomAndFriends() {
    if (!state.room) return;
    syncGlobalChrome();

    const room = state.room;
    const deckSize = getDeckSize(room);
    const isAnon = Boolean(room.anonymous);
    const inviteUrl = getInviteUrl(room.code);
    const roomTimers = getRoomTimers(room);
    const roomTimerSummary = formatTimersSummary(roomTimers.cardTimerSeconds, roomTimers.gameTimerSeconds);
    const timerTag = roomTimerSummary !== 'Off' ? ` · ${roomTimerSummary}` : '';

    $('roomBigCode').textContent = room.code;
    $('roomShareUrl').textContent = inviteUrl;
    updateRoomOpenTimerDisplay();

    // Merged Room Players & Quick-Pick Friend Roster
    const friends = room.friends || [];
    const rosterKeySet = new Set(friends.map((f) => normalizeKey(f)));
    const playersSummary = room.playersSummary || [];

    $('addFriendForm').classList.toggle('hidden', !state.isOwner);
    $('rosterHelpText').textContent = state.isOwner
      ? 'Everyone in the room and quick-pick voting names in one list. Add friends above or remove / manage votes anytime.'
      : 'Everyone in the room and quick-pick voting names in one list.';

    $('roomPlayersCountLabel').textContent =
      `${playersSummary.length} joined · ${friends.length} in roster`;

    const mergedMap = new Map();
    for (const p of playersSummary) {
      const k = p.key || normalizeKey(p.name);
      if (!k) continue;
      mergedMap.set(k, {
        key: k,
        name: p.name,
        answeredCount: p.answeredCount || 0,
        ready: Boolean(p.ready),
        updatedAt: p.updatedAt || null,
        isJoined: true,
        inRoster: rosterKeySet.has(k)
      });
    }
    for (const fName of friends) {
      const k = normalizeKey(fName);
      if (!k) continue;
      if (!mergedMap.has(k)) {
        mergedMap.set(k, {
          key: k,
          name: fName,
          answeredCount: 0,
          ready: false,
          updatedAt: null,
          isJoined: false,
          inRoster: true
        });
      }
    }

    const mergedList = Array.from(mergedMap.values()).sort((a, b) => {
      if (a.isJoined !== b.isJoined) return a.isJoined ? -1 : 1;
      const aHost = normalizeKey(a.name) === normalizeKey(room.ownerName);
      const bHost = normalizeKey(b.name) === normalizeKey(room.ownerName);
      if (aHost !== bHost) return aHost ? -1 : 1;
      if (a.isJoined && (b.answeredCount || 0) !== (a.answeredCount || 0)) {
        return (b.answeredCount || 0) - (a.answeredCount || 0);
      }
      return a.name.localeCompare(b.name);
    });

    const playersEl = $('roomPlayersList');
    if (!mergedList.length) {
      playersEl.innerHTML = '<p class="muted small">No players or friends added yet.</p>';
    } else {
      playersEl.innerHTML = mergedList
        .map((p, idx) => {
          const isMe = p.isJoined && normalizeKey(p.name) === normalizeKey(state.playerName);
          const isHost = p.isJoined && normalizeKey(p.name) === normalizeKey(room.ownerName);
          const updated = p.isJoined && p.updatedAt ? `· Active ${timeAgo(p.updatedAt)}` : '';
          const bulbCls = p.ready ? 'ready-bulb is-ready' : 'ready-bulb not-ready';
          const readyBadge = p.isJoined
            ? (p.ready
                ? '<span class="ready-badge is-ready">Ready</span>'
                : '<span class="ready-badge not-ready">Not Ready</span>')
            : '';
          const rosterActionBtn = state.isOwner
            ? (p.inRoster
                ? `<button type="button" class="btn btn-danger btn-sm roster-remove-btn" data-remove-friend="${escapeHtml(p.name)}" title="Remove ${escapeHtml(p.name)} from quick-pick roster">Remove</button>`
                : `<button type="button" class="btn btn-secondary btn-sm" data-add-roster-friend="${escapeHtml(p.name)}" title="Add ${escapeHtml(p.name)} back to quick-pick roster">+ Roster</button>`)
            : '';
          const statusTag = p.isJoined
            ? `<span class="pill pill-neutral" style="padding:2px 8px;font-size:0.72rem;">${p.inRoster ? 'Joined · Quick-Pick' : 'Joined'}</span>`
            : '<span class="pill pill-neutral" style="padding:2px 8px;font-size:0.72rem;">Quick-Pick</span>';
          const subText = p.isJoined
            ? `${p.answeredCount || 0} / ${deckSize} answered ${escapeHtml(updated)}`
            : 'Quick-pick voting button';
          return `
            <div class="respondent-row paper-strip paper-strip-${idx % 6}">
              <div class="respondent-left">
                ${p.isJoined ? `<span class="${bulbCls}" title="${p.ready ? 'Ready' : 'Not Ready'}" aria-hidden="true"></span>` : ''}
                ${renderAvatarHtml(p.name)}
                <div>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <strong>${escapeHtml(p.name)}${isMe ? ' (You)' : ''}${isHost ? ' (Host)' : ''}</strong>${statusTag}
                  </div>
                  <div class="muted small">${subText}</div>
                </div>
              </div>
              <div class="mini-player-right">
                ${readyBadge}
                ${rosterActionBtn}
              </div>
            </div>
          `;
        })
        .join('');

      if (state.isOwner) {
        playersEl.querySelectorAll('[data-remove-friend]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const toRemove = btn.dataset.removeFriend;
            const updated = friends.filter((f) => normalizeKey(f) !== normalizeKey(toRemove));
            try {
              await patchRoomSettings({ friends: updated }, `Removed ${toRemove}`);
            } catch (err) {
              toast(err.message || 'Could not update roster');
            }
          });
        });
        playersEl.querySelectorAll('[data-add-roster-friend]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const toAdd = btn.dataset.addRosterFriend;
            const updated = dedupeNames([...friends, toAdd]);
            try {
              await patchRoomSettings({ friends: updated }, `Added ${toAdd} to roster`);
            } catch (err) {
              toast(err.message || 'Could not update roster');
            }
          });
        });
      }
    }

    // Owner Controls Panel (strictly visible only when isOwner === true)
    const ownerPanel = $('ownerControlsPanel');
    ownerPanel.classList.toggle('hidden', !state.isOwner);
    if (state.isOwner) {
      const statusPill = $('ownerAnonStatusPill');
      statusPill.textContent = isAnon ? 'Voters Hidden' : 'Voters Revealed';
      statusPill.className = `anon-pill ${isAnon ? 'anon-on' : 'anon-off'}`;

      $('ownerAnonDesc').textContent = isAnon
        ? 'Voter names are currently hidden on reveals. Flip this whenever you are ready!'
        : 'Voter names are currently visible on reveals. Hide them again anytime.';

      const toggleBtn = $('ownerToggleAnonBtn');
      toggleBtn.textContent = isAnon ? 'Reveal Voters' : 'Hide Voters';
      toggleBtn.classList.toggle('is-revealed', !isAnon);

      const timerStatusPill = $('ownerTimerStatusPill');
      if (timerStatusPill) {
        timerStatusPill.textContent = roomTimerSummary;
      }
      syncOwnerConfigUI();
      syncTimerUI();
    }
  }

  // ==================== EVENT LISTENERS ====================
  function bindEvents() {
    // Topbar Navigation (Logo returns to Main Menu keeping active room rejoinable)
    $('brandBtn').addEventListener('click', () => {
      if (state.currentView !== 'lobby') {
        setRoomUrlParam(null);
        showView('lobby');
        renderRejoinBanner();
      } else {
        renderRejoinBanner();
      }
    });

    if ($('rejoinPrevRoomBtn')) {
      $('rejoinPrevRoomBtn').addEventListener('click', handleRejoinPreviousRoom);
    }

    document.querySelectorAll('.nav-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        if (!state.roomCode) return;
        showView(tab.dataset.view);
      });
    });

    if ($('topbarRoomCodeBtn')) {
      $('topbarRoomCodeBtn').addEventListener('click', () => {
        if (!state.roomCode) return;
        copyText(getInviteUrl(state.roomCode), `Invite link copied for Room ${state.roomCode}!`);
      });
    }

    $('leaveRoomBtn').addEventListener('click', openLeaveConfirmModal);

    // Leave Room Confirmation Modal
    if ($('closeLeaveConfirmBtn')) {
      $('closeLeaveConfirmBtn').addEventListener('click', closeLeaveConfirmModal);
    }
    if ($('cancelLeaveRoomBtn')) {
      $('cancelLeaveRoomBtn').addEventListener('click', closeLeaveConfirmModal);
    }
    if ($('confirmLeaveRoomBtn')) {
      $('confirmLeaveRoomBtn').addEventListener('click', leaveRoom);
    }
    if ($('leaveConfirmModalBackdrop')) {
      $('leaveConfirmModalBackdrop').addEventListener('click', (e) => {
        if (e.target === $('leaveConfirmModalBackdrop')) closeLeaveConfirmModal();
      });
    }

    // Device Profile & Drawful 2 Icon Editor Modal
    if ($('profileNameInput')) {
      $('profileNameInput').addEventListener('input', (e) => {
        const val = e.target.value.trim().slice(0, 40);
        saveProfile({ name: val });
        syncProfileUI({ forceFillInputs: true });
      });
    }
    if ($('openDrawIconBtn')) {
      $('openDrawIconBtn').addEventListener('click', openDrawIconModal);
    }
    if ($('profileAvatarBtn')) {
      $('profileAvatarBtn').addEventListener('click', openDrawIconModal);
    }
    if ($('topbarProfileBtn')) {
      $('topbarProfileBtn').addEventListener('click', openDrawIconModal);
    }
    if ($('clearProfileAvatarBtn')) {
      $('clearProfileAvatarBtn').addEventListener('click', async () => {
        const btn = $('clearProfileAvatarBtn');
        if (btn.dataset.armed !== '1') {
          btn.dataset.armed = '1';
          btn.textContent = 'Confirm Remove?';
          btn.classList.add('is-confirming', 'btn-danger');
          setTimeout(() => {
            if (btn.dataset.armed === '1') {
              btn.dataset.armed = '0';
              btn.textContent = 'Remove Icon';
              btn.classList.remove('is-confirming', 'btn-danger');
            }
          }, 4000);
          return;
        }
        btn.dataset.armed = '0';
        btn.textContent = 'Remove Icon';
        btn.classList.remove('is-confirming', 'btn-danger');
        saveProfile({ avatar: null });
        if (state.roomCode && state.playerName) {
          await syncProfileAvatarToServer(null);
        }
        toast('Custom icon removed');
      });
    }
    if ($('closeDrawIconModalBtn')) {
      $('closeDrawIconModalBtn').addEventListener('click', closeDrawIconModal);
    }
    if ($('cancelDrawIconBtn')) {
      $('cancelDrawIconBtn').addEventListener('click', closeDrawIconModal);
    }
    if ($('drawIconModalBackdrop')) {
      $('drawIconModalBackdrop').addEventListener('click', (e) => {
        if (e.target === $('drawIconModalBackdrop')) closeDrawIconModal();
      });
    }
    document.querySelectorAll('[data-draw-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.draw.color = btn.dataset.drawColor;
        state.draw.tool = 'brush';
        updateDrawToolbarUI();
      });
    });
    document.querySelectorAll('[data-draw-size]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.draw.size = Number(btn.dataset.drawSize) || 9;
        updateDrawToolbarUI();
      });
    });
    if ($('drawToolBrush')) {
      $('drawToolBrush').addEventListener('click', () => {
        state.draw.tool = 'brush';
        updateDrawToolbarUI();
      });
    }
    if ($('drawToolEraser')) {
      $('drawToolEraser').addEventListener('click', () => {
        state.draw.tool = 'eraser';
        updateDrawToolbarUI();
      });
    }
    if ($('drawFillBgBtn')) {
      $('drawFillBgBtn').addEventListener('click', fillDrawBackground);
    }
    if ($('drawUndoBtn')) {
      $('drawUndoBtn').addEventListener('click', undoDrawCanvas);
    }
    if ($('drawClearBtn')) {
      $('drawClearBtn').addEventListener('click', () => {
        const btn = $('drawClearBtn');
        if (btn.dataset.armed !== '1') {
          btn.dataset.armed = '1';
          btn.textContent = 'Confirm Clear?';
          btn.classList.add('is-confirming', 'btn-danger');
          setTimeout(() => {
            if (btn.dataset.armed === '1') {
              btn.dataset.armed = '0';
              btn.textContent = 'Clear';
              btn.classList.remove('is-confirming', 'btn-danger');
            }
          }, 4000);
          return;
        }
        btn.dataset.armed = '0';
        btn.textContent = 'Clear';
        btn.classList.remove('is-confirming', 'btn-danger');
        clearDrawCanvas(true);
        toast('Canvas cleared!');
      });
    }
    if ($('saveDrawIconBtn')) {
      $('saveDrawIconBtn').addEventListener('click', saveDrawnIcon);
    }
    if ($('drawCopyImgBtn')) {
      $('drawCopyImgBtn').addEventListener('click', copyDrawCanvasImage);
    }
    if ($('drawSavePngBtn')) {
      $('drawSavePngBtn').addEventListener('click', saveDrawCanvasPng);
    }
    if ($('drawImportImgBtn') && $('drawImportFileInput')) {
      $('drawImportImgBtn').addEventListener('click', () => {
        $('drawImportFileInput').value = '';
        $('drawImportFileInput').click();
      });
      $('drawImportFileInput').addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        await loadBlobToDrawCanvas(file, 'Imported image onto canvas — doodle on top or Save Icon!');
        e.target.value = '';
      });
    }
    if ($('drawPasteImgBtn')) {
      $('drawPasteImgBtn').addEventListener('click', handlePasteImageOrCodeButton);
    }
    if ($('drawApplyPasteBtn') && $('drawPasteCodeInput')) {
      $('drawApplyPasteBtn').addEventListener('click', () => {
        applyDrawPasteText($('drawPasteCodeInput').value);
      });
      $('drawPasteCodeInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applyDrawPasteText($('drawPasteCodeInput').value);
        }
      });
    }
    document.addEventListener('paste', async (e) => {
      const backdrop = $('drawIconModalBackdrop');
      if (!backdrop || backdrop.classList.contains('hidden')) return;
      const cd = e.clipboardData;
      if (!cd) return;

      // 1. Check for pasted image item
      const items = cd.items ? Array.from(cd.items) : [];
      const imgItem = items.find((it) => it && it.type && it.type.startsWith('image/'));
      if (imgItem) {
        const file = imgItem.getAsFile();
        if (file) {
          e.preventDefault();
          await loadBlobToDrawCanvas(file, 'Pasted image onto canvas!');
          toggleDrawPasteBox(false);
          return;
        }
      }

      // 2. Check for pasted ICON-... or data:image/... text
      const text = cd.getData('text/plain') || cd.getData('text') || '';
      const decoded = decodeIconCode(text);
      if (decoded) {
        e.preventDefault();
        await loadDataUrlToDrawCanvas(decoded, 'Pasted icon code onto canvas!');
        toggleDrawPasteBox(false);
      }
    });
    bindDrawIconCanvas();

    // Ready Up Buttons
    if ($('partyReadyBtn')) {
      $('partyReadyBtn').addEventListener('click', toggleReadyUp);
    }
    if ($('classicReadyBtn')) {
      $('classicReadyBtn').addEventListener('click', toggleReadyUp);
    }

    // 60-Second Browser Close Grace Hooks
    window.addEventListener('pagehide', handlePageUnload);
    window.addEventListener('beforeunload', handlePageUnload);
    window.addEventListener('pageshow', () => {
      state.disconnectSent = false;
      if (state.roomCode && state.playerName) {
        saveActiveSession(state.roomCode, state.playerName);
        refreshRoomState({ silent: true }).catch(() => {});
      }
    });

    // Theme Toggle (Cozy / Dark)
    if ($('openThemeModalBtn')) {
      $('openThemeModalBtn').addEventListener('click', toggleThemeMode);
    }

    // Top-right Profile Dropdown
    function setProfileDropdownOpen(open) {
      const dd = $('profileDropdown');
      const btn = $('topbarProfileMenuBtn');
      if (!dd || !btn) return;
      dd.classList.toggle('hidden', !open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    if ($('topbarProfileMenuBtn')) {
      $('topbarProfileMenuBtn').addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = !$('profileDropdown').classList.contains('hidden');
        setProfileDropdownOpen(!isOpen);
      });
    }
    document.addEventListener('click', (e) => {
      const menu = $('topbarProfileMenu');
      if (menu && !menu.contains(e.target)) {
        setProfileDropdownOpen(false);
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('profileDropdown') && !$('profileDropdown').classList.contains('hidden')) {
        setProfileDropdownOpen(false);
      }
    });
    if ($('openDrawIconBtn')) {
      $('openDrawIconBtn').addEventListener('click', () => setProfileDropdownOpen(false));
    }
    if ($('profileAvatarBtn')) {
      $('profileAvatarBtn').addEventListener('click', () => setProfileDropdownOpen(false));
    }

    // Lobby: Game Mode, Game Pace, Visibility, Password, Question Count & Timer Selectors
    document.querySelectorAll('[data-create-game-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.createGameMode = btn.dataset.createGameMode;
        syncCreateConfigUI();
      });
    });

    document.querySelectorAll('[data-create-pace]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectCreatePace(btn.dataset.createPace);
      });
    });

    if ($('createPublicToggle')) {
      $('createPublicToggle').addEventListener('change', syncCreateConfigUI);
    }
    if ($('createRoomPassword')) {
      $('createRoomPassword').addEventListener('input', syncCreateConfigUI);
    }
    if ($('createAnonToggle')) {
      $('createAnonToggle').addEventListener('change', syncCreateConfigUI);
    }

    document.querySelectorAll('[data-create-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.createQuestionCount = Number(btn.dataset.createCount);
        syncCreateConfigUI();
      });
    });

    $('createQuestionCount').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      if (Number.isFinite(val) && val >= 1) {
        state.createQuestionCount = Math.min(MAX_QUESTION_COUNT, Math.round(val));
        document.querySelectorAll('[data-create-count]').forEach((btn) => {
          btn.classList.toggle('active', Number(btn.dataset.createCount) === state.createQuestionCount);
        });
        if ($('createCountHint')) $('createCountHint').textContent = describeDeckBalance(state.createQuestionCount);
        if ($('createRoomBtn') && !$('createRoomBtn').disabled) {
          $('createRoomBtn').textContent = 'Create Room →';
        }
      }
    });

    $('createQuestionCount').addEventListener('blur', () => {
      state.createQuestionCount = clampInt($('createQuestionCount').value, MIN_QUESTION_COUNT, MAX_QUESTION_COUNT, DEFAULT_QUESTION_COUNT);
      syncCreateConfigUI();
    });

    // Lobby: Create Room -> Prompt Host for Optional Password -> Auto-Public & Hidden Voters
    function closeHostPasswordPrompt() {
      if ($('hostPasswordPromptBackdrop')) {
        $('hostPasswordPromptBackdrop').classList.add('hidden');
      }
      state.pendingRoomCreate = null;
    }

    async function finalizeCreateRoom(password = '') {
      const draft = state.pendingRoomCreate;
      if (!draft) return;
      state.pendingRoomCreate = null;
      if ($('hostPasswordPromptBackdrop')) {
        $('hostPasswordPromptBackdrop').classList.add('hidden');
      }
      if ($('hostPasswordPromptInput')) {
        $('hostPasswordPromptInput').value = '';
      }

      const btn = $('createRoomBtn');
      if (btn) {
        btn.disabled = true;
        btn.textContent = `Dealing ${draft.questionCount} Cards…`;
      }

      try {
        const cleanPwd = String(password || '').trim().slice(0, 64);
        const data = await apiRequest('/api/rooms', {
          method: 'POST',
          body: {
            ownerName: draft.ownerName,
            avatar: state.profile.avatar || undefined,
            friends: draft.friends,
            anonymous: true,
            isPublic: true,
            password: cleanPwd || undefined,
            gameMode: 'party',
            questionCount: draft.questionCount,
            cardTimerSeconds: 0,
            gameTimerSeconds: 0
          }
        });

        state.disconnectSent = false;
        state.roomCode = data.code;
        state.playerName = draft.ownerName;
        state.isOwner = true;
        saveOwnerToken(data.code, data.ownerToken);
        if (data.roomPassToken) {
          saveRoomPassToken(data.code, data.roomPassToken);
        }
        saveActiveSession(data.code, draft.ownerName);
        setRoomUrlParam(data.code);
        applyRoomState(data.room, { seedSeenFeed: true });
        syncOwnerControlsFromRoom();
        showView('play');
        toast(`Room ${data.code} created!`);
      } catch (err) {
        toast(err.message || 'Could not create room');
      } finally {
        if (btn) {
          btn.disabled = false;
          syncCreateConfigUI();
        }
      }
    }

    if ($('closeHostPasswordPromptBtn')) {
      $('closeHostPasswordPromptBtn').addEventListener('click', closeHostPasswordPrompt);
    }
    if ($('hostPasswordPromptBackdrop')) {
      $('hostPasswordPromptBackdrop').addEventListener('click', (e) => {
        if (e.target === $('hostPasswordPromptBackdrop')) closeHostPasswordPrompt();
      });
    }
    if ($('skipHostPasswordBtn')) {
      $('skipHostPasswordBtn').addEventListener('click', () => finalizeCreateRoom(''));
    }
    if ($('hostPasswordPromptForm')) {
      $('hostPasswordPromptForm').addEventListener('submit', (e) => {
        e.preventDefault();
        finalizeCreateRoom($('hostPasswordPromptInput') ? $('hostPasswordPromptInput').value : '');
      });
    }

    $('createRoomForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const ownerName = $('createOwnerName').value.trim();
      const rawFriends = $('createFriendsInput') ? $('createFriendsInput').value.trim() : '';
      const questionCount = clampInt(
        $('createQuestionCount') ? $('createQuestionCount').value : state.createQuestionCount,
        MIN_QUESTION_COUNT,
        MAX_QUESTION_COUNT,
        DEFAULT_QUESTION_COUNT
      );
      state.createQuestionCount = questionCount;

      if (!ownerName) {
        toast('Enter your name to create a room.');
        $('createOwnerName').focus();
        return;
      }

      const friends = rawFriends
        ? rawFriends.split(',').map((s) => s.trim()).filter(Boolean)
        : [];

      state.pendingRoomCreate = {
        ownerName,
        friends,
        questionCount
      };
      if ($('hostPasswordPromptBackdrop')) {
        if ($('hostPasswordPromptInput')) $('hostPasswordPromptInput').value = '';
        $('hostPasswordPromptBackdrop').classList.remove('hidden');
        setTimeout(() => {
          if ($('hostPasswordPromptInput')) $('hostPasswordPromptInput').focus();
        }, 30);
      } else {
        finalizeCreateRoom('');
      }
    });

    // Lobby: Auto-uppercase Room Code input
    $('joinRoomCode').addEventListener('input', (e) => {
      const cleaned = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (e.target.value !== cleaned) e.target.value = cleaned;
    });

    if ($('joinRoomPassword')) {
      $('joinRoomPassword').addEventListener('input', () => {
        $('joinRoomPassword').classList.remove('input-error');
        if ($('joinPasswordError')) $('joinPasswordError').classList.add('hidden');
      });
    }

    // Lobby: Join Room
    $('joinRoomForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = $('joinRoomCode').value.trim().toUpperCase();
      const playerName = $('joinPlayerName').value.trim();
      const password = $('joinRoomPassword') ? $('joinRoomPassword').value.trim() : '';

      if (code.length !== 6) {
        toast('Enter a valid 6-character room code.');
        $('joinRoomCode').focus();
        return;
      }
      if (!playerName) {
        toast('Enter your name to join.');
        $('joinPlayerName').focus();
        return;
      }

      const btn = $('joinRoomBtn');
      btn.disabled = true;
      btn.textContent = 'Joining…';

      try {
        const joinBody = { playerName };
        if (password) joinBody.password = password;
        if (state.profile.avatar) joinBody.avatar = state.profile.avatar;
        const data = await apiRequest(`/api/rooms/${encodeURIComponent(code)}/join`, {
          method: 'POST',
          roomCode: code,
          body: joinBody
        });

        const resolvedName = data.playerName || playerName;
        state.disconnectSent = false;
        state.roomCode = code;
        state.playerName = resolvedName;
        state.isOwner = Boolean(data.isOwner);
        if (data.roomPassToken) {
          saveRoomPassToken(code, data.roomPassToken);
        }
        if ($('joinRoomPassword')) {
          $('joinRoomPassword').value = '';
          $('joinRoomPassword').classList.remove('input-error');
        }
        if ($('joinPasswordError')) $('joinPasswordError').classList.add('hidden');
        saveActiveSession(code, resolvedName);
        setRoomUrlParam(code);
        applyRoomState(data.room, { seedSeenFeed: true });
        showView('play');
        toast(`Joined Room ${code}!`);
      } catch (err) {
        if (err.status === 401 && err.data && err.data.passwordRequired) {
          if ($('joinRoomPassword')) {
            $('joinRoomPassword').classList.add('input-error');
            $('joinRoomPassword').focus();
          }
          if ($('joinPasswordError')) {
            $('joinPasswordError').textContent = password
              ? 'Incorrect room password. Please try again.'
              : 'This room is password-protected. Enter the password above.';
            $('joinPasswordError').classList.remove('hidden');
          }
          toast(err.message || 'Password required');
        } else {
          toast(err.message || 'Room not found — check the 6-character code.');
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'Join Room →';
      }
    });

    // Public Servers Directory Controls
    if ($('publicServersSearch')) {
      $('publicServersSearch').addEventListener('input', (e) => {
        state.publicRoomsSearch = e.target.value;
        renderPublicServers();
      });
    }
    if ($('refreshPublicServersBtn')) {
      $('refreshPublicServersBtn').addEventListener('click', async () => {
        await fetchPublicRooms();
        toast('Public servers refreshed');
      });
    }

    // Join Public Server Modal
    if ($('closePublicJoinModalBtn')) {
      $('closePublicJoinModalBtn').addEventListener('click', closePublicJoinModal);
    }
    if ($('cancelPublicJoinBtn')) {
      $('cancelPublicJoinBtn').addEventListener('click', closePublicJoinModal);
    }
    if ($('publicJoinModalBackdrop')) {
      $('publicJoinModalBackdrop').addEventListener('click', (e) => {
        if (e.target === $('publicJoinModalBackdrop')) closePublicJoinModal();
      });
    }
    if ($('publicJoinPassword')) {
      $('publicJoinPassword').addEventListener('input', () => {
        $('publicJoinPassword').classList.remove('input-error');
        if ($('publicJoinError')) $('publicJoinError').classList.add('hidden');
      });
    }
    if ($('publicJoinForm')) {
      $('publicJoinForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const srv = state.publicJoinTarget;
        if (!srv) return;
        const playerName = $('publicJoinName').value.trim();
        const password = $('publicJoinPassword') ? $('publicJoinPassword').value.trim() : '';
        const errEl = $('publicJoinError');

        if (!playerName) {
          errEl.textContent = 'Enter your name to join.';
          errEl.classList.remove('hidden');
          $('publicJoinName').focus();
          return;
        }
        if (srv.hasPassword && !password) {
          errEl.textContent = 'Enter the room password to join.';
          errEl.classList.remove('hidden');
          $('publicJoinPassword').classList.add('input-error');
          $('publicJoinPassword').focus();
          return;
        }

        const submitBtn = $('publicJoinSubmitBtn');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Joining…';

        try {
          const joinBody = { playerName };
          if (password) joinBody.password = password;
          if (state.profile.avatar) joinBody.avatar = state.profile.avatar;
          const data = await apiRequest(`/api/rooms/${encodeURIComponent(srv.code)}/join`, {
            method: 'POST',
            roomCode: srv.code,
            body: joinBody
          });

          const resolvedName = data.playerName || playerName;
          state.disconnectSent = false;
          state.roomCode = srv.code;
          state.playerName = resolvedName;
          state.isOwner = Boolean(data.isOwner);
          if (data.roomPassToken) {
            saveRoomPassToken(srv.code, data.roomPassToken);
          }
          saveActiveSession(srv.code, resolvedName);
          setRoomUrlParam(srv.code);
          closePublicJoinModal();
          applyRoomState(data.room, { seedSeenFeed: true });
          showView('play');
          const roomLabel = srv.title || `Room ${srv.code}`;
          toast(`Joined ${roomLabel}!`);
        } catch (err) {
          errEl.textContent = err.message || 'Could not join server.';
          errEl.classList.remove('hidden');
          if (err.status === 401 && err.data && err.data.passwordRequired) {
            $('publicJoinPasswordWrap').classList.remove('hidden');
            $('publicJoinPassword').classList.add('input-error');
            $('publicJoinPassword').focus();
          }
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Join Room →';
        }
      });
    }

    // Live Party Controls
    if ($('partyLobbyCodeBtn')) {
      $('partyLobbyCodeBtn').addEventListener('click', () => {
        if (!state.roomCode) return;
        copyText(getInviteUrl(state.roomCode), `Lobby Link copied for Room ${state.roomCode}!`);
      });
    }
    if ($('partyLobbyRoomSettingsBtn')) {
      $('partyLobbyRoomSettingsBtn').addEventListener('click', () => showView('room'));
    }
    if ($('partyHowToPlayBtn')) {
      $('partyHowToPlayBtn').addEventListener('click', () => {
        if ($('howToPlayOverlayBackdrop')) $('howToPlayOverlayBackdrop').classList.remove('hidden');
      });
    }
    if ($('howToPlayOkBtn')) {
      $('howToPlayOkBtn').addEventListener('click', () => {
        if ($('howToPlayOverlayBackdrop')) $('howToPlayOverlayBackdrop').classList.add('hidden');
      });
    }
    if ($('howToPlayOverlayBackdrop')) {
      $('howToPlayOverlayBackdrop').addEventListener('click', (e) => {
        if (e.target === $('howToPlayOverlayBackdrop')) $('howToPlayOverlayBackdrop').classList.add('hidden');
      });
    }
    if ($('partyLobbyPublicBtn')) {
      $('partyLobbyPublicBtn').addEventListener('click', async () => {
        if (!state.isOwner || !state.room) return;
        const nextPub = !Boolean(state.room.isPublic);
        try {
          await patchRoomSettings({ isPublic: nextPub }, nextPub ? 'Room is now Public!' : 'Room set to Private.', {
            syncOwnerControls: true
          });
        } catch (err) {
          toast(err.message || 'Could not update visibility');
        }
      });
    }
    if ($('partyStartBtn')) {
      $('partyStartBtn').addEventListener('click', () => sendPartyAction('start'));
    }
    if ($('partyRevealNowBtn')) {
      $('partyRevealNowBtn').addEventListener('click', () => sendPartyAction('reveal'));
    }
    if ($('partyAllVotedRevealBtn')) {
      $('partyAllVotedRevealBtn').addEventListener('click', () => sendPartyAction('reveal'));
    }
    if ($('partyAllVotedDismissBtn')) {
      $('partyAllVotedDismissBtn').addEventListener('click', () => {
        const overlay = $('partyAllVotedOverlay');
        state.partyAllVotedDismissedKey = (overlay && overlay.dataset.roundKey) || '';
        hidePartyAllVotedOverlay();
        resumeMusicAfterReveal();
      });
    }
    if ($('partyEndEarlyBtn')) {
      $('partyEndEarlyBtn').addEventListener('click', () => {
        if (confirm('End the Live Party early and jump to the Final Podium?')) {
          sendPartyAction('finish');
        }
      });
    }
    if ($('partyNextCardBtn')) {
      $('partyNextCardBtn').addEventListener('click', () => sendPartyAction('next'));
    }
    if ($('partyRevealFinishBtn')) {
      $('partyRevealFinishBtn').addEventListener('click', () => sendPartyAction('finish'));
    }
    if ($('partyResetLobbyBtn')) {
      $('partyResetLobbyBtn').addEventListener('click', () => {
        clearPodiumCeremony();
        lastPodiumCeremonyKey = '';
        audioState.lastNewCardDingKey = '';
        sendPartyAction('reset_lobby');
      });
    }
    if ($('partyPlayAgainBtn')) {
      $('partyPlayAgainBtn').addEventListener('click', async () => {
        if (!state.isOwner || !state.roomCode) return;
        const count = getDeckSize();
        if (!confirm(`Deal a fresh ${count}-card deck and return to the Party Lobby? All previous votes will be cleared.`)) {
          return;
        }
        try {
          const q = state.playerName ? `?player=${encodeURIComponent(state.playerName)}` : '';
          const data = await apiRequest(`/api/rooms/${encodeURIComponent(state.roomCode)}/reroll${q}`, {
            method: 'POST',
            body: { questionCount: count }
          });
          state.deck = [];
          state.deckIndex = 0;
          state.lastPartyRoundKey = '';
          state.partyAllVotedDismissedKey = '';
          state.partyRevealIntroDoneKey = '';
          clearPartyRevealIntro();
          hidePartyAllVotedOverlay();
          resumeMusicAfterReveal({ forceClearCompleted: true });
          state.spotlightFriend = null;
          state.seenFeedIds.clear();
          clearPodiumCeremony();
          lastPodiumCeremonyKey = '';
          audioState.lastCardRevealKey = '';
          audioState.lastFinaleKey = '';
          audioState.lastNewCardDingKey = '';
          applyRoomState(data.room, { seedSeenFeed: true });
          renderPlayOverview();
          toast(`Fresh ${count}-card party deck dealt!`);
        } catch (err) {
          toast(err.message || 'Could not start a new deck');
        }
      });
    }
    if ($('partyFinalGoResultsBtn')) {
      $('partyFinalGoResultsBtn').addEventListener('click', () => showView('results'));
    }
    if ($('partyFinalGoFeedBtn')) {
      $('partyFinalGoFeedBtn').addEventListener('click', () => showView('feed'));
    }
    if ($('partyCustomVoteForm')) {
      $('partyCustomVoteForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const input = $('partyCustomVoteInput');
        const typedName = input ? input.value.trim() : '';
        const chosenName = typedName || (state.partyDraftTarget || '').trim();
        if (!chosenName) {
          toast('Select a name or type one first.');
          return;
        }
        const addToRoster = Boolean(typedName);
        const alreadyInRoster = (state.room && state.room.friends || []).some((f) => normalizeKey(f) === normalizeKey(chosenName));
        if (addToRoster && !alreadyInRoster) toast(`Voted for ${chosenName} & added to quick-pick!`);
        state.partyDraftTarget = '';
        handlePartyVote(chosenName, addToRoster);
        if (input) input.value = '';
      });
    }

    // Play Overview Actions
    $('startRoomGameBtn').addEventListener('click', startQuizSession);
    $('playGoFeedBtn').addEventListener('click', () => showView('feed'));
    $('playManageRoomBtn').addEventListener('click', () => showView('room'));
    $('playCopyInviteBtn').addEventListener('click', () => {
      if (!state.roomCode) return;
      copyText(getInviteUrl(state.roomCode), `Invite link copied for Room ${state.roomCode}!`);
    });

    // Total Game Timer Quick Controls (Play Overview + All Time's Up Banners)
    $('playTimerStartBtn').addEventListener('click', () => sendTimerAction('start'));
    $('playTimerPauseBtn').addEventListener('click', () => sendTimerAction('pause'));
    if ($('playTimerExtendBtn')) {
      $('playTimerExtendBtn').addEventListener('click', () => sendTimerAction('extend', { extendSeconds: 120 }));
    }
    $('playTimerResetBtn').addEventListener('click', () => sendTimerAction('reset'));

    for (const prefix of ['play', 'quiz', 'party']) {
      const extBtn = $(`${prefix}TimesUpExtendBtn`);
      if (extBtn) extBtn.addEventListener('click', () => sendTimerAction('extend', { extendSeconds: 120 }));
      const restartBtn = $(`${prefix}TimesUpRestartBtn`);
      if (restartBtn) restartBtn.addEventListener('click', () => sendTimerAction('start'));
      const removeBtn = $(`${prefix}TimesUpRemoveBtn`);
      if (removeBtn) removeBtn.addEventListener('click', () => sendTimerAction('disable_game_timer'));
      const resBtn = $(`${prefix}TimesUpResultsBtn`);
      if (resBtn) resBtn.addEventListener('click', () => showView('results'));
    }
    $('quizTimesUpFeedBtn').addEventListener('click', () => showView('feed'));

    // Quiz Controls
    $('exitQuizBtn').addEventListener('click', () => showView('play'));

    $('prevCardBtn').addEventListener('click', () => {
      clearTimeout(state.autoAdvanceTimer);
      if (state.deckIndex > 0) {
        state.deckIndex -= 1;
        renderCurrentCard('prev');
      }
    });

    $('skipCardBtn').addEventListener('click', () => {
      clearTimeout(state.autoAdvanceTimer);
      if (state.deckIndex < state.deck.length - 1) {
        state.deckIndex += 1;
        renderCurrentCard('next');
      } else {
        showCompletionScreen();
      }
    });

    $('clearAnswerBtn').addEventListener('click', clearCurrentVote);

    $('customVoteForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('customVoteInput');
      const name = input.value.trim();
      if (!name) return;
      const addToRoster = true;
      toast(`Voted for ${name} & added to quick-pick!`);
      handleVote(name, addToRoster);
    });

    // Deck Drawer
    $('openDrawerBtn').addEventListener('click', openDeckDrawer);
    $('closeDrawerBtn').addEventListener('click', closeDeckDrawer);
    $('drawerBackdrop').addEventListener('click', (e) => {
      if (e.target === $('drawerBackdrop')) closeDeckDrawer();
    });

    // Completion Screen
    $('completeViewFeedBtn').addEventListener('click', () => showView('feed'));
    $('completeViewResultsBtn').addEventListener('click', () => showView('results'));
    $('completeMoreBtn').addEventListener('click', () => showView('play'));

    // Live Feed Controls
    $('feedEmptyPlayBtn').addEventListener('click', startQuizSession);

    $('refreshFeedBtn').addEventListener('click', async () => {
      try {
        await refreshRoomState();
        renderFeed();
        toast('Feed refreshed');
      } catch (_) {
        // toast already shown
      }
    });

    $('feedSearchInput').addEventListener('input', (e) => {
      state.feedSearch = e.target.value;
      renderFeed();
    });

    async function handleOwnerToggleAnonymity() {
      if (!state.isOwner || !state.room) return;
      const nextAnon = !state.room.anonymous;
      try {
        await patchRoomSettings(
          { anonymous: nextAnon },
          nextAnon ? 'Voter names hidden.' : 'Voter names revealed across Live Feed & Results!'
        );
      } catch (err) {
        toast(err.message || 'Could not update voter privacy setting');
      }
    }

    $('ownerToggleAnonBtn').addEventListener('click', handleOwnerToggleAnonymity);

    // Results Controls
    $('emptyGoPlayBtn').addEventListener('click', startQuizSession);

    $('refreshResultsBtn').addEventListener('click', async () => {
      try {
        await refreshRoomState();
        renderResults();
        toast('Results refreshed');
      } catch (_) {
        // toast already shown
      }
    });

    $('exportCsvBtn').addEventListener('click', exportCsv);

    if ($('exportJsonLink')) {
      $('exportJsonLink').addEventListener('click', async (e) => {
        if (!state.roomCode) return;
        e.preventDefault();
        try {
          const data = await apiRequest(`/api/rooms/${encodeURIComponent(state.roomCode)}/export`);
          const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `most-likely-to-${state.roomCode}.json`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
          toast('Downloaded JSON!');
        } catch (err) {
          toast(err.message || 'Could not export JSON');
        }
      });
    }

    $('clearSpotlightBtn').addEventListener('click', () => {
      state.spotlightFriend = null;
      renderResults();
    });

    $('resultsSearchInput').addEventListener('input', (e) => {
      state.resultsSearch = e.target.value;
      renderResultsBreakdown(computeRoomAnalytics());
    });

    $('showVotersToggle').addEventListener('change', (e) => {
      state.showVoters = e.target.checked;
      renderResultsBreakdown(computeRoomAnalytics());
    });

    $('showUnansweredResultsToggle').addEventListener('change', (e) => {
      state.showUnanswered = e.target.checked;
      renderResultsBreakdown(computeRoomAnalytics());
    });

    // Room & Friends Controls
    $('copyInviteLinkBtn').addEventListener('click', () => {
      if (!state.roomCode) return;
      copyText(getInviteUrl(state.roomCode), `Invite link copied for Room ${state.roomCode}!`);
    });

    $('copyRoomCodeBtn').addEventListener('click', () => {
      if (!state.roomCode) return;
      copyText(state.roomCode, `Room code ${state.roomCode} copied!`);
    });

    $('addFriendForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.isOwner || !state.room) return;
      const input = $('newFriendInput');
      const raw = input.value.trim();
      if (!raw) return;
      const additions = raw.split(',').map((s) => s.trim()).filter(Boolean);
      const updated = [...(state.room.friends || []), ...additions];
      try {
        await patchRoomSettings({ friends: updated }, `Added ${additions.join(', ')}`);
        input.value = '';
      } catch (err) {
        toast(err.message || 'Could not update friend roster');
      }
    });

    if ($('brandingForm')) {
      $('brandingForm').addEventListener('submit', async (e) => {
        e.preventDefault();
      });
    }

    // Owner Controls: Visibility, Password & Game Mode
    document.querySelectorAll('[data-owner-game-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.ownerGameMode = btn.dataset.ownerGameMode;
        syncOwnerConfigUI();
      });
    });

    if ($('ownerSaveAccessBtn')) {
      $('ownerSaveAccessBtn').addEventListener('click', async () => {
        if (!state.isOwner) return;
        const payload = {
          gameMode: 'party',
          isPublic: Boolean($('ownerPublicToggle') && $('ownerPublicToggle').checked)
        };
        const nextPwd = $('ownerPasswordInput') ? $('ownerPasswordInput').value.trim() : '';
        if (nextPwd) {
          payload.password = nextPwd;
        }
        try {
          await patchRoomSettings(payload, 'Room mode & access settings saved!', { syncOwnerControls: true });
          if ($('ownerPasswordInput')) $('ownerPasswordInput').value = '';
        } catch (err) {
          toast(err.message || 'Could not save room access settings');
        }
      });
    }

    if ($('ownerClearPasswordBtn')) {
      $('ownerClearPasswordBtn').addEventListener('click', async () => {
        if (!state.isOwner) return;
        try {
          await patchRoomSettings({ password: null }, 'Room password removed!', { syncOwnerControls: true });
        } catch (err) {
          toast(err.message || 'Could not remove password');
        }
      });
    }

    // Owner Controls: Game Timer Toggle & Clock Actions
    if ($('ownerGameTimerToggle')) {
      $('ownerGameTimerToggle').addEventListener('change', async () => {
        if (!state.isOwner) {
          syncOwnerConfigUI();
          return;
        }
        const enabled = $('ownerGameTimerToggle').checked;
        if (enabled) {
          const fallbackMin = clampInt(
            $('ownerGameTimerMinutes') ? $('ownerGameTimerMinutes').value : state.ownerGameTimerMinutes || 5,
            1,
            120,
            5
          );
          state.ownerGameTimerMinutes = fallbackMin;
        } else {
          state.ownerGameTimerMinutes = 0;
        }
        syncOwnerConfigUI();
        try {
          await patchRoomSettings(
            { gameTimerSeconds: enabled ? state.ownerGameTimerMinutes * 60 : 0 },
            enabled ? `Game timer enabled (${state.ownerGameTimerMinutes} min).` : 'Game timer turned off.',
            { syncOwnerControls: true }
          );
        } catch (err) {
          toast(err.message || 'Could not update game timer');
        }
      });
    }

    document.querySelectorAll('[data-owner-game-min]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.ownerGameTimerMinutes = normalizeGameMinDraft(btn.dataset.ownerGameMin);
        syncOwnerConfigUI();
      });
    });

    if ($('ownerGameTimerMinutes')) {
      $('ownerGameTimerMinutes').addEventListener('input', (e) => {
        const val = Number(e.target.value);
        if (Number.isFinite(val)) {
          state.ownerGameTimerMinutes = val <= 0 ? 0 : Math.min(120, Math.round(val));
          document.querySelectorAll('[data-owner-game-min]').forEach((btn) => {
            btn.classList.toggle('active', Number(btn.dataset.ownerGameMin) === state.ownerGameTimerMinutes);
          });
          if ($('ownerGameTimerHint')) {
            $('ownerGameTimerHint').textContent = state.ownerGameTimerMinutes > 0 ? `${state.ownerGameTimerMinutes} min game` : 'Off';
          }
        }
      });
      $('ownerGameTimerMinutes').addEventListener('blur', () => {
        state.ownerGameTimerMinutes = normalizeGameMinDraft($('ownerGameTimerMinutes').value);
        syncOwnerConfigUI();
      });
    }

    $('ownerSaveTimerBtn').addEventListener('click', async () => {
      if (!state.isOwner) return;
      const timerEnabled = !$('ownerGameTimerToggle') || $('ownerGameTimerToggle').checked;
      const gameTimerMinutes = timerEnabled
        ? normalizeGameMinDraft($('ownerGameTimerMinutes') ? $('ownerGameTimerMinutes').value : state.ownerGameTimerMinutes)
        : 0;
      state.ownerCardTimerSeconds = 0;
      state.ownerGameTimerMinutes = gameTimerMinutes;
      const gameTimerSeconds = gameTimerMinutes > 0 ? gameTimerMinutes * 60 : 0;
      const summary = formatTimersSummary(0, gameTimerSeconds);
      try {
        await patchRoomSettings(
          { cardTimerSeconds: 0, gameTimerSeconds },
          summary === 'Off' ? 'All timers turned off.' : `Timers updated (${summary})!`,
          { syncOwnerControls: true }
        );
      } catch (err) {
        toast(err.message || 'Could not save timers');
      }
    });

    $('ownerTimerStartBtn').addEventListener('click', () => sendTimerAction('start'));
    $('ownerTimerPauseBtn').addEventListener('click', () => sendTimerAction('pause'));
    if ($('ownerTimerExtendBtn')) {
      $('ownerTimerExtendBtn').addEventListener('click', () => sendTimerAction('extend', { extendSeconds: 120 }));
    }
    $('ownerTimerResetBtn').addEventListener('click', () => sendTimerAction('reset'));

    // Owner Controls: Re-roll Question Count Selector
    document.querySelectorAll('[data-owner-reroll-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.ownerRerollCount = Number(btn.dataset.ownerRerollCount);
        syncOwnerConfigUI();
      });
    });

    $('ownerRerollCount').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      if (Number.isFinite(val) && val >= 1) {
        state.ownerRerollCount = Math.min(MAX_QUESTION_COUNT, Math.round(val));
        document.querySelectorAll('[data-owner-reroll-count]').forEach((btn) => {
          btn.classList.toggle('active', Number(btn.dataset.ownerRerollCount) === state.ownerRerollCount);
        });
        if ($('ownerRerollHint')) $('ownerRerollHint').textContent = describeDeckBalance(state.ownerRerollCount);
      }
    });

    $('ownerRerollCount').addEventListener('blur', () => {
      state.ownerRerollCount = clampInt($('ownerRerollCount').value, MIN_QUESTION_COUNT, MAX_QUESTION_COUNT, getDeckSize());
      syncOwnerConfigUI();
    });

    $('rerollDeckBtn').addEventListener('click', async () => {
      if (!state.isOwner || !state.roomCode) return;
      const nextCount = clampInt($('ownerRerollCount').value, MIN_QUESTION_COUNT, MAX_QUESTION_COUNT, getDeckSize());
      state.ownerRerollCount = nextCount;
      const confirmed = confirm(
        `Deal ${nextCount} brand-new random question${nextCount === 1 ? '' : 's'} (${describeDeckBalance(nextCount)})?\n\nThis resets the timer and clears all votes and the live feed in this room, while keeping your players and friend roster.`
      );
      if (!confirmed) return;

      try {
        const q = state.playerName ? `?player=${encodeURIComponent(state.playerName)}` : '';
        const data = await apiRequest(
          `/api/rooms/${encodeURIComponent(state.roomCode)}/reroll${q}`,
          {
            method: 'POST',
            body: { questionCount: nextCount }
          }
        );
        state.deck = [];
        state.deckIndex = 0;
        state.spotlightFriend = null;
        state.seenFeedIds.clear();
        audioState.lastCardRevealKey = '';
        audioState.lastFinaleKey = '';
        audioState.lastNewCardDingKey = '';
        applyRoomState(data.room, { seedSeenFeed: true });
        syncOwnerControlsFromRoom();
        renderRoomAndFriends();
        toast(`Fresh ${nextCount}-card deck dealt! All votes & timer reset.`);
      } catch (err) {
        toast(err.message || 'Could not re-roll deck');
      }
    });

    // Keyboard shortcuts during quiz & modals
    document.addEventListener('keydown', (e) => {
      if ($('drawIconModalBackdrop') && !$('drawIconModalBackdrop').classList.contains('hidden')) {
        if (e.key === 'Escape') closeDrawIconModal();
        return;
      }
      if ($('leaveConfirmModalBackdrop') && !$('leaveConfirmModalBackdrop').classList.contains('hidden')) {
        if (e.key === 'Escape') closeLeaveConfirmModal();
        return;
      }
      if ($('publicJoinModalBackdrop') && !$('publicJoinModalBackdrop').classList.contains('hidden')) {
        if (e.key === 'Escape') closePublicJoinModal();
        return;
      }
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      // Live Party voting quick-pick shortcuts (1-9)
      if (
        state.currentView === 'play' &&
        state.room &&
        state.room.gameMode === 'party' &&
        state.room.partyPhase === 'voting'
      ) {
        if (e.key >= '1' && e.key <= '9') {
          const idx = Number(e.key) - 1;
          const friends = state.room.friends || [];
          if (friends[idx]) {
            e.preventDefault();
            handlePartyVote(friends[idx], false);
          }
        }
        return;
      }

      if (state.currentView !== 'quiz') return;
      if (!$('drawerBackdrop').classList.contains('hidden')) {
        if (e.key === 'Escape') closeDeckDrawer();
        return;
      }

      if (e.key >= '1' && e.key <= '9') {
        const idx = Number(e.key) - 1;
        const friends = (state.room && state.room.friends) || [];
        if (friends[idx]) {
          e.preventDefault();
          handleVote(friends[idx], false);
        }
      } else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 's') {
        e.preventDefault();
        $('skipCardBtn').click();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        $('prevCardBtn').click();
      }
    });
  }

  // ==================== PARLOR RADIO & CUSTOM AUDIO SFX ====================
  const RADIO_PREFS_KEY = 'mlt_radio_prefs_v1';
  const AUDIO_BASE = 'assets/';
  const STANDARD_RADIO_TRACKS = [
    { id: 'cozy-game-night', title: 'Cozy Game Night', file: 'Cozy%20Game%20Night.mp3' },
    { id: 'its-just-a-game', title: 'Its Just A Game', file: 'Its%20Just%20A%20Game.mp3' },
    { id: 'vibes', title: 'Vibes', file: 'Vibes.mp3' },
    { id: 'bassline-shuffle', title: 'Bassline Shuffle', file: 'Bassline%20Shuffle.mp3' },
    { id: 'jazz-time', title: 'Jazz Time!', file: 'Jazz%20Time!.mp3' }
  ];
  const HOT_SEAT_TRACK = { id: 'hot-seat', title: 'Hot Seat', file: 'Hot%20Seat.mp3', hotSeatOnly: true };
  const RADIO_TRACKS = STANDARD_RADIO_TRACKS;
  const SFX_FILES = {
    whoo: { file: 'WHOO.mp3', volume: 0.72 },
    ding: { file: 'Ding.mp3', volume: 0.68 },
    drumroll: { file: 'Drum%20Roll.mp3', volume: 0.72 },
    fanfare: { file: 'fanfare.mp3', volume: 0.78 },
    click: { file: 'ButtonClick.mp3', volume: 0.55 },
    switchandbeep: { file: 'switchandbeep.mp3', volume: 0.62 },
    radioSwitch: { file: 'switch.mp3', volume: 0.6 },
    boltclick: { file: 'boltclick.mp3', volume: 0.65 },
    sliding: { file: 'sliding.mp3', volume: 0.52 }
  };

  const audioState = {
    trackIndex: 0,
    trackId: 'cozy-game-night',
    volume: 0.35,
    muted: false,
    paused: false,
    revealPaused: false,
    revealPauseKey: '',
    revealCompletedKey: '',
    collapsed: false,
    shuffle: false,
    isPlaying: false,
    waitingGesture: false,
    waitingForSwitchSfx: false,
    switchGen: 0,
    trackHistory: [],
    shuffleBag: [],
    syncedRoomCode: '',
    lastRoomRadioSeq: 0,
    localSkipAt: 0,
    pendingSeekSec: null,
    lastCardRevealKey: '',
    lastFinaleKey: '',
    lastNewCardDingKey: '',
    lastSfx: '',
    lastClickPitch: 1,
    slidingActive: false,
    lastSlidingRate: 1,
    drumRollActive: false,
    sfxCounts: { whoo: 0, ding: 0, drumroll: 0, fanfare: 0, click: 0, switchandbeep: 0, radioSwitch: 0, boltclick: 0, sliding: 0 },
    gestureBound: false
  };
  window.__mltAudio = audioState;

  let bgmAudio = null;
  let bgmFadeRafId = 0;
  let bgmFadeFallbackTimer = null;
  let revealResumeTimerId = 0;
  let drumRollAudio = null;
  let drumRollFadeRafId = 0;
  let drumRollStopTimer = null;

  function getTracksForGameMode(gameMode) {
    return String(gameMode || '').toLowerCase() === 'hotseat'
      ? [HOT_SEAT_TRACK, ...STANDARD_RADIO_TRACKS]
      : STANDARD_RADIO_TRACKS;
  }

  function getActiveRadioTracks() {
    if (state.room && state.currentView !== 'lobby') {
      return getTracksForGameMode(state.room.gameMode);
    }
    return STANDARD_RADIO_TRACKS;
  }

  function findTrackInList(tracks, trackId) {
    const list = Array.isArray(tracks) && tracks.length ? tracks : STANDARD_RADIO_TRACKS;
    return list.find((t) => t.id === trackId) || list[0];
  }

  function pickAdjacentTrackId(tracks, currentId, direction = 'next', useShuffle = false) {
    const list = Array.isArray(tracks) && tracks.length ? tracks : STANDARD_RADIO_TRACKS;
    if (list.length <= 1) return list[0].id;
    const curIdx = Math.max(0, list.findIndex((t) => t.id === currentId));
    if (!useShuffle) {
      const nextIdx = direction === 'prev'
        ? (curIdx - 1 + list.length) % list.length
        : (curIdx + 1) % list.length;
      return list[nextIdx].id;
    }
    const validIds = list.map((t) => t.id);
    if (direction === 'prev') {
      while (audioState.trackHistory.length > 0) {
        const prevId = audioState.trackHistory.pop();
        if (prevId !== currentId && validIds.includes(prevId)) return prevId;
      }
      const candidates = validIds.filter((id) => id !== currentId);
      return candidates[Math.floor(Math.random() * candidates.length)] || list[0].id;
    }
    if (currentId && validIds.includes(currentId)) {
      audioState.trackHistory.push(currentId);
      if (audioState.trackHistory.length > 20) audioState.trackHistory.shift();
    }
    audioState.shuffleBag = audioState.shuffleBag.filter((id) => id !== currentId && validIds.includes(id));
    if (!audioState.shuffleBag.length) {
      audioState.shuffleBag = validIds.filter((id) => id !== currentId);
    }
    const pickIdx = Math.floor(Math.random() * audioState.shuffleBag.length);
    const [picked] = audioState.shuffleBag.splice(pickIdx, 1);
    return picked || list[0].id;
  }

  function loadRadioPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(RADIO_PREFS_KEY) || '{}');
      if (typeof raw.trackId === 'string' && STANDARD_RADIO_TRACKS.some((t) => t.id === raw.trackId)) {
        audioState.trackId = raw.trackId;
        audioState.trackIndex = STANDARD_RADIO_TRACKS.findIndex((t) => t.id === raw.trackId);
      } else if (typeof raw.trackIndex === 'number' && raw.trackIndex >= 0 && raw.trackIndex < STANDARD_RADIO_TRACKS.length) {
        audioState.trackIndex = raw.trackIndex;
        audioState.trackId = STANDARD_RADIO_TRACKS[raw.trackIndex].id;
      }
      if (typeof raw.volume === 'number' && raw.volume >= 0 && raw.volume <= 1) {
        audioState.volume = raw.volume;
      }
      if (typeof raw.muted === 'boolean') audioState.muted = raw.muted;
      if (typeof raw.paused === 'boolean') audioState.paused = raw.paused;
      if (typeof raw.collapsed === 'boolean') audioState.collapsed = raw.collapsed;
      if (typeof raw.shuffle === 'boolean') audioState.shuffle = raw.shuffle;
    } catch (_) {}
  }

  function saveRadioPrefs() {
    try {
      const savedStdIdx = STANDARD_RADIO_TRACKS.findIndex((t) => t.id === audioState.trackId);
      localStorage.setItem(
        RADIO_PREFS_KEY,
        JSON.stringify({
          trackIndex: savedStdIdx >= 0 ? savedStdIdx : 0,
          trackId: savedStdIdx >= 0 ? audioState.trackId : STANDARD_RADIO_TRACKS[0].id,
          volume: audioState.volume,
          muted: audioState.muted,
          paused: audioState.paused,
          collapsed: audioState.collapsed,
          shuffle: audioState.shuffle
        })
      );
    } catch (_) {}
  }

  function renderRadioUI() {
    const box = $('musicRadioBox');
    if (!box) return;
    const tracks = getActiveRadioTracks();
    const track = findTrackInList(tracks, audioState.trackId);
    const activeIdx = Math.max(0, tracks.indexOf(track));
    audioState.trackIndex = activeIdx;
    audioState.trackId = track.id;

    box.classList.toggle('is-playing', audioState.isPlaying && !audioState.muted);
    box.classList.toggle('is-muted', audioState.muted);
    box.classList.toggle('is-collapsed', audioState.collapsed);
    box.dataset.track = track.title;
    box.dataset.trackId = track.id;
    box.dataset.playing = audioState.isPlaying ? '1' : '0';
    box.dataset.revealPaused = audioState.revealPaused ? '1' : '0';
    box.dataset.shuffle = audioState.shuffle ? '1' : '0';
    box.dataset.waitingSfx = audioState.waitingForSwitchSfx ? '1' : '0';
    box.dataset.lastSfx = audioState.lastSfx || '';

    const titleEl = $('radioTrackTitle');
    if (titleEl) {
      titleEl.textContent = track.title;
      titleEl.title = track.title;
    }
    const numEl = $('radioTrackNum');
    if (numEl) numEl.textContent = `${activeIdx + 1} / ${tracks.length}`;
    const statusEl = $('radioStatusLabel');
    if (statusEl) {
      statusEl.textContent = audioState.waitingForSwitchSfx
        ? 'TUNING'
        : audioState.muted
          ? 'MUTED'
          : audioState.revealPaused
            ? 'PAUSED'
            : audioState.isPlaying
              ? 'ON AIR'
              : audioState.waitingGesture && !audioState.paused
                ? 'STANDBY'
                : 'PAUSED';
    }

    const playBtn = $('radioPlayPauseBtn');
    if (playBtn) {
      playBtn.innerHTML = audioState.isPlaying
        ? '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect x="2.2" y="2" width="2.6" height="8" rx="0.5"/><rect x="7.2" y="2" width="2.6" height="8" rx="0.5"/></svg>'
        : '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="M3 2l7 4-7 4V2z"/></svg>';
      playBtn.setAttribute('aria-label', audioState.isPlaying ? 'Pause music' : 'Play music');
      playBtn.title = audioState.isPlaying ? 'Pause music' : 'Play music';
    }

    const shuffleBtn = $('radioShuffleBtn');
    if (shuffleBtn) {
      shuffleBtn.classList.toggle('is-active', audioState.shuffle);
      shuffleBtn.setAttribute('aria-pressed', audioState.shuffle ? 'true' : 'false');
      shuffleBtn.title = audioState.shuffle ? 'Shuffle: On' : 'Shuffle: Off';
    }

    const muteBtn = $('radioMuteBtn');
    if (muteBtn) {
      muteBtn.classList.toggle('is-muted', audioState.muted);
      muteBtn.innerHTML = audioState.muted
        ? '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="M1.5 4.2h2.3L7 1.8v8.4L3.8 7.8H1.5V4.2z"/><path d="M8.5 4.2l2.5 3.6m0-3.6L8.5 7.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
        : '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="M1.5 4.2h2.3L7 1.8v8.4L3.8 7.8H1.5V4.2z"/><path d="M8.7 4a2.8 2.8 0 010 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
    }

    const wheelEl = $('radioVolumeWheel');
    const knobImgEl = $('radioVolumeKnobImg');
    const volPct = Math.round(audioState.volume * 100);
    const knobDeg = Math.round(-135 + audioState.volume * 270);
    if (wheelEl) {
      wheelEl.setAttribute('aria-valuenow', String(volPct));
      wheelEl.dataset.angle = String(knobDeg);
      wheelEl.title = `Volume: ${volPct}% — drag or scroll to turn`;
    }
    if (knobImgEl) {
      knobImgEl.style.transform = `rotate(${knobDeg}deg)`;
    }

    const colBtn = $('radioCollapseBtn');
    if (colBtn) {
      colBtn.innerHTML = audioState.collapsed
        ? '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M6 2v8M2 6h8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
        : '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2 6h8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span class="radio-collapse-label">Minimize</span>';
      colBtn.title = audioState.collapsed ? 'Expand radio' : 'Minimize radio';
      colBtn.setAttribute('aria-label', audioState.collapsed ? 'Expand radio' : 'Minimize radio');
    }
    const mobileBackdrop = $('radioMobileBackdrop');
    if (mobileBackdrop) {
      mobileBackdrop.classList.toggle('hidden', audioState.collapsed);
    }
  }

  function applyBgmAudioProperties() {
    if (!bgmAudio) return;
    bgmAudio.volume = audioState.volume;
    bgmAudio.muted = audioState.muted;
  }

  function bindAutoplayGesture() {
    if (audioState.gestureBound) return;
    audioState.gestureBound = true;
    const resume = () => {
      document.removeEventListener('pointerdown', resume, true);
      document.removeEventListener('keydown', resume, true);
      audioState.gestureBound = false;
      if (!audioState.paused && !audioState.revealPaused && !audioState.waitingForSwitchSfx && bgmAudio && bgmAudio.paused) {
        bgmAudio.play().then(() => {
          audioState.isPlaying = !bgmAudio.paused;
          audioState.waitingGesture = false;
          renderRadioUI();
        }).catch(() => {});
      }
    };
    document.addEventListener('pointerdown', resume, true);
    document.addEventListener('keydown', resume, true);
  }

  function loadTrackById(trackId, { autoplay = false, seekSec = 0, waitForSwitchSfx = false } = {}) {
    const tracks = getActiveRadioTracks();
    const track = findTrackInList(tracks, trackId);
    const idx = Math.max(0, tracks.indexOf(track));
    audioState.trackIndex = idx;
    audioState.trackId = track.id;

    const myGen = ++audioState.switchGen;
    if (bgmAudio) {
      try { bgmAudio.pause(); } catch (_) {}
    }
    audioState.isPlaying = false;
    audioState.paused = !autoplay;
    audioState.waitingForSwitchSfx = Boolean(waitForSwitchSfx);

    const beginPlay = () => {
      if (audioState.switchGen !== myGen) return;
      audioState.waitingForSwitchSfx = false;
      if (bgmAudio) {
        bgmAudio.src = AUDIO_BASE + track.file;
        audioState.pendingSeekSec = seekSec > 0.35 ? seekSec : null;
        applyBgmAudioProperties();
        if (autoplay && !audioState.paused && !audioState.revealPaused) {
          const p = bgmAudio.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (audioState.switchGen !== myGen) return;
              audioState.isPlaying = !bgmAudio.paused;
              audioState.waitingGesture = false;
              renderRadioUI();
            }).catch(() => {
              if (audioState.switchGen !== myGen) return;
              audioState.isPlaying = false;
              audioState.waitingGesture = true;
              bindAutoplayGesture();
              renderRadioUI();
            });
          }
        }
      }
      renderRadioUI();
    };

    saveRadioPrefs();
    renderRadioUI();

    if (waitForSwitchSfx) {
      playSoundEffect('switchandbeep', { onEnded: beginPlay, maxWaitMs: 2200 });
    } else {
      beginPlay();
    }
  }

  function loadTrack(idx, opts = {}) {
    const tracks = getActiveRadioTracks();
    const safeIdx = ((idx % tracks.length) + tracks.length) % tracks.length;
    loadTrackById(tracks[safeIdx].id, opts);
  }

  let preloadedDingAudio = null;
  function getPreloadedDingAudio() {
    if (preloadedDingAudio) return preloadedDingAudio;
    try {
      preloadedDingAudio = new Audio(AUDIO_BASE + SFX_FILES.ding.file);
      preloadedDingAudio.preload = 'auto';
      preloadedDingAudio.volume = SFX_FILES.ding.volume;
    } catch (_) {}
    return preloadedDingAudio;
  }

  function playNewCardDing(dingKey) {
    if (!dingKey || audioState.lastNewCardDingKey === dingKey) return;
    audioState.lastNewCardDingKey = dingKey;
    playSoundEffect('ding');
  }

  function playSoundEffect(key, { onEnded = null, maxWaitMs = 2200 } = {}) {
    const spec = SFX_FILES[key];
    const doneCb = typeof onEnded === 'function' ? onEnded : null;
    if (!spec) {
      if (doneCb) doneCb();
      return;
    }
    audioState.sfxCounts[key] = (audioState.sfxCounts[key] || 0) + 1;
    audioState.lastSfx = key;
    const pitch = key === 'click' ? Number((0.88 + Math.random() * 0.24).toFixed(3)) : 1;
    if (key === 'click') audioState.lastClickPitch = pitch;
    const box = $('musicRadioBox');
    if (box) {
      box.dataset.lastSfx = key;
      if (key === 'click') box.dataset.lastClickPitch = String(pitch);
    }
    let finished = false;
    let fallbackTimer = null;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (doneCb) doneCb();
    };
    if (doneCb) {
      fallbackTimer = setTimeout(finish, maxWaitMs);
    }
    try {
      const fx = key === 'ding' && getPreloadedDingAudio()
        ? getPreloadedDingAudio()
        : new Audio(AUDIO_BASE + spec.file);
      if (key === 'ding') {
        try { fx.currentTime = 0; } catch (_) {}
      }
      fx.volume = spec.volume;
      if (key === 'click') {
        try {
          fx.preservesPitch = false;
          if ('mozPreservesPitch' in fx) fx.mozPreservesPitch = false;
          if ('webkitPreservesPitch' in fx) fx.webkitPreservesPitch = false;
          fx.playbackRate = pitch;
        } catch (_) {}
      }
      fx.addEventListener('ended', finish, { once: true });
      fx.addEventListener('error', finish, { once: true });
      const p = fx.play();
      if (p && typeof p.catch === 'function') p.catch(finish);
    } catch (_) {
      finish();
    }
  }

  function cancelBgmFade() {
    if (bgmFadeRafId) {
      cancelAnimationFrame(bgmFadeRafId);
      bgmFadeRafId = 0;
    }
    if (bgmFadeFallbackTimer) {
      clearTimeout(bgmFadeFallbackTimer);
      bgmFadeFallbackTimer = null;
    }
    if (revealResumeTimerId) {
      clearTimeout(revealResumeTimerId);
      revealResumeTimerId = 0;
    }
  }

  function fadeOutBgm(durationMs = 450, onDone = null) {
    cancelBgmFade();
    const cb = typeof onDone === 'function' ? onDone : null;
    if (!bgmAudio || bgmAudio.paused) {
      audioState.isPlaying = false;
      renderRadioUI();
      if (cb) cb();
      return;
    }
    const startVol = Number.isFinite(bgmAudio.volume) ? bgmAudio.volume : audioState.volume;
    const startTime = performance.now();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      cancelBgmFade();
      if (bgmAudio) {
        try { bgmAudio.pause(); } catch (_) {}
        bgmAudio.volume = audioState.volume;
      }
      audioState.isPlaying = false;
      renderRadioUI();
      if (cb) cb();
    };
    if (durationMs <= 20 || startVol <= 0.01) {
      finish();
      return;
    }
    bgmFadeFallbackTimer = setTimeout(finish, durationMs + 140);
    const step = (now) => {
      if (settled || !bgmAudio) return;
      const t = Math.min(1, Math.max(0, (now - startTime) / durationMs));
      bgmAudio.volume = Math.max(0, Math.min(1, startVol * (1 - t)));
      if (t >= 1) {
        finish();
      } else {
        bgmFadeRafId = requestAnimationFrame(step);
      }
    };
    bgmFadeRafId = requestAnimationFrame(step);
  }

  function fadeInBgm(durationMs = 550) {
    cancelBgmFade();
    if (!bgmAudio || audioState.paused || audioState.revealPaused || audioState.waitingForSwitchSfx) {
      return;
    }
    bgmAudio.volume = 0;
    const startFade = () => {
      if (!bgmAudio || audioState.paused || audioState.revealPaused) return;
      audioState.isPlaying = !bgmAudio.paused;
      audioState.waitingGesture = false;
      renderRadioUI();
      const startTime = performance.now();
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        cancelBgmFade();
        if (bgmAudio && !audioState.revealPaused) bgmAudio.volume = audioState.volume;
      };
      if (durationMs <= 20) {
        finish();
        return;
      }
      bgmFadeFallbackTimer = setTimeout(finish, durationMs + 140);
      const step = (now) => {
        if (settled || !bgmAudio || audioState.paused || audioState.revealPaused) {
          cancelBgmFade();
          return;
        }
        const t = Math.min(1, Math.max(0, (now - startTime) / durationMs));
        bgmAudio.volume = Math.max(0, Math.min(1, audioState.volume * t));
        if (t >= 1) {
          finish();
        } else {
          bgmFadeRafId = requestAnimationFrame(step);
        }
      };
      bgmFadeRafId = requestAnimationFrame(step);
    };
    const p = bgmAudio.play();
    if (p && typeof p.then === 'function') {
      p.then(startFade).catch(() => {
        if (bgmAudio) bgmAudio.volume = audioState.volume;
        audioState.waitingGesture = true;
        bindAutoplayGesture();
        renderRadioUI();
      });
    } else {
      startFade();
    }
  }

  function stopDrumRoll({ fadeOutMs = 0 } = {}) {
    if (drumRollStopTimer) {
      clearTimeout(drumRollStopTimer);
      drumRollStopTimer = null;
    }
    if (drumRollFadeRafId) {
      cancelAnimationFrame(drumRollFadeRafId);
      drumRollFadeRafId = 0;
    }
    audioState.drumRollActive = false;
    const box = $('musicRadioBox');
    if (box) box.dataset.drumRoll = '0';

    const curEl = drumRollAudio;
    if (!curEl) return;
    if (fadeOutMs > 20 && !curEl.paused) {
      drumRollAudio = null;
      const startVol = Number.isFinite(curEl.volume) ? curEl.volume : 0.5;
      const startTime = performance.now();
      const finishStop = () => {
        try { curEl.pause(); } catch (_) {}
      };
      const cap = setTimeout(finishStop, fadeOutMs + 80);
      const fadeStep = (now) => {
        const t = Math.min(1, Math.max(0, (now - startTime) / fadeOutMs));
        curEl.volume = Math.max(0, startVol * (1 - t));
        if (t >= 1) {
          clearTimeout(cap);
          finishStop();
        } else {
          requestAnimationFrame(fadeStep);
        }
      };
      requestAnimationFrame(fadeStep);
      return;
    }
    try { curEl.pause(); } catch (_) {}
    drumRollAudio = null;
  }

  function playDrumRollWithFadeIn({ fadeInMs = 450, durationMs = 2600, onEnded = null } = {}) {
    stopDrumRoll();
    const spec = SFX_FILES.drumroll;
    const doneCb = typeof onEnded === 'function' ? onEnded : null;
    if (!spec) {
      if (doneCb) doneCb();
      return;
    }
    audioState.sfxCounts.drumroll = (audioState.sfxCounts.drumroll || 0) + 1;
    audioState.lastSfx = 'drumroll';
    audioState.drumRollActive = true;
    const box = $('musicRadioBox');
    if (box) {
      box.dataset.lastSfx = 'drumroll';
      box.dataset.drumRoll = '1';
    }

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      stopDrumRoll();
      if (doneCb) doneCb();
    };
    drumRollStopTimer = setTimeout(finish, durationMs);

    try {
      const dr = new Audio(AUDIO_BASE + spec.file);
      drumRollAudio = dr;
      dr.volume = 0;
      dr.muted = audioState.muted;
      dr.addEventListener('ended', finish);
      dr.addEventListener('error', () => {});

      const targetVol = spec.volume;
      const startTime = performance.now();
      const fadeStep = (now) => {
        if (finished || drumRollAudio !== dr) return;
        const t = Math.min(1, Math.max(0, (now - startTime) / Math.max(1, fadeInMs)));
        dr.volume = Math.max(0, Math.min(1, targetVol * t));
        if (t < 1) {
          drumRollFadeRafId = requestAnimationFrame(fadeStep);
        } else {
          drumRollFadeRafId = 0;
        }
      };

      const p = dr.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (!finished && drumRollAudio === dr) {
            drumRollFadeRafId = requestAnimationFrame(fadeStep);
          }
        }).catch(() => {});
      } else {
        drumRollFadeRafId = requestAnimationFrame(fadeStep);
      }
    } catch (_) {
      finish();
    }
  }

  function pauseMusicForReveal(roundKey = '', { fadeMs = 450 } = {}) {
    if (roundKey && audioState.revealCompletedKey === roundKey) return;
    if (audioState.revealPaused && (!roundKey || audioState.revealPauseKey === roundKey)) return;
    audioState.revealPaused = true;
    audioState.revealPauseKey = roundKey || 'reveal';
    fadeOutBgm(fadeMs);
  }

  function getExpectedRoomRadioSec(room) {
    if (!room || !room.radio) return 0;
    const tracks = getTracksForGameMode(room.gameMode);
    const r = room.radio && typeof room.radio === 'object' ? room.radio : {};
    const valid = tracks.some((t) => t.id === r.trackId);
    const pos = Number.isFinite(Number(r.positionSec)) && Number(r.positionSec) >= 0 ? Number(r.positionSec) : 0;
    const upd = Number.isFinite(Number(r.updatedAt)) && Number(r.updatedAt) > 0 ? Number(r.updatedAt) : Date.now();
    if (Boolean(r.paused) || !valid) return pos;
    return pos + Math.max(0, (Date.now() + (state.serverClockOffsetMs || 0) - upd) / 1000);
  }

  function resumeMusicAfterReveal({ markCompletedKey = '', forceClearCompleted = false, fadeMs = 550, delayMs = 0 } = {}) {
    if (revealResumeTimerId) {
      clearTimeout(revealResumeTimerId);
      revealResumeTimerId = 0;
    }
    if (forceClearCompleted) {
      audioState.revealCompletedKey = '';
    } else if (markCompletedKey) {
      audioState.revealCompletedKey = markCompletedKey;
    }
    if (!audioState.revealPaused) return;
    const doResume = () => {
      revealResumeTimerId = 0;
      if (!audioState.revealPaused) return;
      audioState.revealPaused = false;
      audioState.revealPauseKey = '';
      if (!audioState.paused && !audioState.waitingForSwitchSfx && bgmAudio) {
        const curRoom = state.room;
        if (curRoom && state.currentView !== 'lobby') {
          const expectedSec = getExpectedRoomRadioSec(curRoom);
          if (!bgmAudio.src) {
            loadTrackById(audioState.trackId, { autoplay: true, seekSec: expectedSec, waitForSwitchSfx: false });
            return;
          }
          if (Number.isFinite(bgmAudio.duration) && bgmAudio.duration > 0) {
            try { bgmAudio.currentTime = expectedSec % bgmAudio.duration; } catch (_) {}
          } else if (expectedSec > 0.35) {
            audioState.pendingSeekSec = expectedSec;
          }
        } else if (!bgmAudio.src) {
          loadTrackById(audioState.trackId, { autoplay: true, waitForSwitchSfx: false });
          return;
        }
        fadeInBgm(fadeMs);
      }
      renderRadioUI();
    };
    if (delayMs > 0) {
      revealResumeTimerId = setTimeout(doResume, delayMs);
      return;
    }
    doResume();
  }

  function syncRadioFromRoom(room, { isInitialJoin = false, triggeredLocally = false, forceWaitSfx = false } = {}) {
    if (!room || state.currentView === 'lobby') {
      stopDrumRoll();
      resumeMusicAfterReveal({ forceClearCompleted: true });
      const wasInHotSeat = audioState.trackId === HOT_SEAT_TRACK.id;
      audioState.syncedRoomCode = '';
      audioState.lastRoomRadioSeq = 0;
      if (wasInHotSeat) {
        loadTrackById(STANDARD_RADIO_TRACKS[0].id, { autoplay: !audioState.paused, waitForSwitchSfx: false });
      } else {
        renderRadioUI();
      }
      return;
    }

    const tracks = getTracksForGameMode(room.gameMode);
    const r = room.radio && typeof room.radio === 'object' ? room.radio : {};
    const valid = tracks.some((t) => t.id === r.trackId);
    const track = findTrackInList(tracks, valid ? r.trackId : tracks[0].id);
    const radio = {
      trackId: track.id,
      paused: Boolean(r.paused),
      shuffle: Boolean(r.shuffle),
      positionSec: Number.isFinite(Number(r.positionSec)) && Number(r.positionSec) >= 0 ? Number(r.positionSec) : 0,
      updatedAt: Number.isFinite(Number(r.updatedAt)) && Number(r.updatedAt) > 0 ? Number(r.updatedAt) : Date.now(),
      seq: Number.isFinite(Number(r.seq)) && Number(r.seq) >= 1 ? Math.floor(Number(r.seq)) : 1,
      reason: typeof r.reason === 'string' ? r.reason : 'sync'
    };

    audioState.shuffle = radio.shuffle;
    const roomChanged = audioState.syncedRoomCode !== room.code;
    const trackChanged = audioState.trackId !== track.id;
    const seqChanged = audioState.lastRoomRadioSeq !== radio.seq;
    const expectedSec = radio.paused
      ? radio.positionSec
      : radio.positionSec + Math.max(0, (Date.now() + (state.serverClockOffsetMs || 0) - radio.updatedAt) / 1000);

    audioState.syncedRoomCode = room.code;
    audioState.lastRoomRadioSeq = radio.seq;

    if (trackChanged || (isInitialJoin && roomChanged)) {
      const waitSfx = Boolean(
        forceWaitSfx ||
        (!isInitialJoin && !triggeredLocally && seqChanged && radio.reason === 'skip' && Date.now() - audioState.localSkipAt > 1500)
      );
      loadTrackById(track.id, {
        autoplay: !radio.paused && !audioState.revealPaused,
        seekSec: expectedSec,
        waitForSwitchSfx: waitSfx
      });
      return;
    }

    if (bgmAudio && !audioState.waitingForSwitchSfx) {
      if (radio.paused && !bgmAudio.paused) {
        audioState.paused = true;
        try { bgmAudio.pause(); } catch (_) {}
        audioState.isPlaying = false;
      } else if (!radio.paused && !audioState.revealPaused && (bgmAudio.paused || !bgmAudio.src)) {
        audioState.paused = false;
        audioState.waitingGesture = false;
        if (!bgmAudio.src) {
          loadTrackById(track.id, { autoplay: true, seekSec: expectedSec, waitForSwitchSfx: false });
          return;
        }
        if (Number.isFinite(bgmAudio.duration) && bgmAudio.duration > 0) {
          try { bgmAudio.currentTime = expectedSec % bgmAudio.duration; } catch (_) {}
        } else if (expectedSec > 0.35) {
          audioState.pendingSeekSec = expectedSec;
        }
        bgmAudio.play().then(() => {
          audioState.isPlaying = !bgmAudio.paused;
          audioState.waitingGesture = false;
          renderRadioUI();
        }).catch(() => {
          audioState.waitingGesture = true;
          bindAutoplayGesture();
          renderRadioUI();
        });
      } else if (!radio.paused && bgmAudio.readyState >= 1 && Number.isFinite(bgmAudio.duration) && bgmAudio.duration > 0) {
        const dur = bgmAudio.duration;
        const targetTime = expectedSec % dur;
        let diff = Math.abs(bgmAudio.currentTime - targetTime);
        if (diff > dur / 2) diff = dur - diff;
        if (diff > 1.1) {
          try { bgmAudio.currentTime = targetTime; } catch (_) {}
        }
      }
    }
    saveRadioPrefs();
    renderRadioUI();
  }

  async function sendRadioAction(action, { waitSfx = false, trackId = null } = {}) {
    if (!state.roomCode) return;
    if (waitSfx) audioState.localSkipAt = Date.now();
    const q = state.playerName ? `?player=${encodeURIComponent(state.playerName)}` : '';
    const payload = { action };
    if (trackId) payload.trackId = trackId;
    try {
      const data = await apiRequest(`/api/rooms/${encodeURIComponent(state.roomCode)}/radio${q}`, {
        method: 'POST',
        body: payload
      });
      if (data && data.room) {
        applyRoomState(data.room, { preserveMyAnswers: true });
        syncRadioFromRoom(state.room, { triggeredLocally: true, forceWaitSfx: waitSfx });
      }
    } catch (err) {
      toast(err.message || 'Could not update radio');
    }
  }

  let radioDriftIntervalId = 0;

  function initAudioRadio() {
    if (!radioDriftIntervalId) {
      radioDriftIntervalId = setInterval(() => {
        if (!state.room || state.currentView === 'lobby') return;
        if (!bgmAudio || audioState.paused || audioState.revealPaused || audioState.waitingForSwitchSfx) return;
        if (bgmAudio.paused || bgmAudio.readyState < 1 || !Number.isFinite(bgmAudio.duration) || bgmAudio.duration <= 0) return;
        const dur = bgmAudio.duration;
        const targetTime = getExpectedRoomRadioSec(state.room) % dur;
        let diff = Math.abs(bgmAudio.currentTime - targetTime);
        if (diff > dur / 2) diff = dur - diff;
        if (diff > 1.1) {
          try { bgmAudio.currentTime = targetTime; } catch (_) {}
        }
      }, 4000);
    }
    loadRadioPrefs();
    bgmAudio = new Audio();
    bgmAudio.preload = 'metadata';
    bgmAudio.addEventListener('loadedmetadata', () => {
      if (audioState.pendingSeekSec !== null && Number.isFinite(bgmAudio.duration) && bgmAudio.duration > 0) {
        try { bgmAudio.currentTime = audioState.pendingSeekSec % bgmAudio.duration; } catch (_) {}
        audioState.pendingSeekSec = null;
      }
    });
    bgmAudio.addEventListener('play', () => {
      if (audioState.pendingSeekSec !== null && Number.isFinite(bgmAudio.duration) && bgmAudio.duration > 0) {
        try { bgmAudio.currentTime = audioState.pendingSeekSec % bgmAudio.duration; } catch (_) {}
        audioState.pendingSeekSec = null;
      }
      audioState.isPlaying = true;
      audioState.waitingGesture = false;
      renderRadioUI();
    });
    bgmAudio.addEventListener('pause', () => {
      audioState.isPlaying = false;
      renderRadioUI();
    });
    bgmAudio.addEventListener('ended', () => {
      if (state.room && state.currentView !== 'lobby') {
        if (state.isOwner) {
          const nextId = pickAdjacentTrackId(getActiveRadioTracks(), audioState.trackId, 'next', audioState.shuffle);
          sendRadioAction('ended', { waitSfx: false, trackId: nextId });
        }
        return;
      }
      const nextId = pickAdjacentTrackId(getActiveRadioTracks(), audioState.trackId, 'next', audioState.shuffle);
      loadTrackById(nextId, { autoplay: true, waitForSwitchSfx: false });
    });

    const prevBtn = $('radioPrevBtn');
    const playBtn = $('radioPlayPauseBtn');
    const nextBtn = $('radioNextBtn');
    const shuffleBtn = $('radioShuffleBtn');
    const muteBtn = $('radioMuteBtn');
    const volWheel = $('radioVolumeWheel');
    const collapseBtn = $('radioCollapseBtn');

    const handleSkip = (dirKey) => {
      cancelBgmFade();
      stopDrumRoll();
      audioState.revealPaused = false;
      audioState.revealPauseKey = '';
      const nextId = pickAdjacentTrackId(getActiveRadioTracks(), audioState.trackId, dirKey, audioState.shuffle);
      if (state.room && state.currentView !== 'lobby') {
        sendRadioAction(dirKey, { waitSfx: true, trackId: nextId });
        return;
      }
      loadTrackById(nextId, { autoplay: true, waitForSwitchSfx: true });
    };

    if (prevBtn) {
      prevBtn.addEventListener('click', () => handleSkip('prev'));
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => handleSkip('next'));
    }
    if (shuffleBtn) {
      shuffleBtn.addEventListener('click', () => {
        playSoundEffect('radioSwitch');
        if (state.room && state.currentView !== 'lobby') {
          sendRadioAction('toggle_shuffle', { waitSfx: false });
          return;
        }
        audioState.shuffle = !audioState.shuffle;
        saveRadioPrefs();
        renderRadioUI();
      });
    }
    if (playBtn) {
      playBtn.addEventListener('click', () => {
        playSoundEffect('boltclick');
        cancelBgmFade();
        stopDrumRoll();
        audioState.revealPaused = false;
        audioState.revealPauseKey = '';
        ++audioState.switchGen;
        audioState.waitingForSwitchSfx = false;
        if (state.room && state.currentView !== 'lobby') {
          sendRadioAction('toggle_pause', { waitSfx: false });
          return;
        }
        if (!bgmAudio) return;
        if (bgmAudio.paused) {
          audioState.paused = false;
          audioState.waitingGesture = false;
          bgmAudio.play().then(() => {
            audioState.isPlaying = !bgmAudio.paused;
            renderRadioUI();
          }).catch(() => {});
        } else {
          audioState.paused = true;
          bgmAudio.pause();
          audioState.isPlaying = false;
          renderRadioUI();
        }
        saveRadioPrefs();
      });
    }
    if (muteBtn) {
      muteBtn.addEventListener('click', () => {
        playSoundEffect('radioSwitch');
        audioState.muted = !audioState.muted;
        applyBgmAudioProperties();
        saveRadioPrefs();
        renderRadioUI();
      });
    }
    if (volWheel) {
      const disablePitchPreserve = (el) => {
        try {
          el.preservesPitch = false;
          if ('mozPreservesPitch' in el) el.mozPreservesPitch = false;
          if ('webkitPreservesPitch' in el) el.webkitPreservesPitch = false;
        } catch (_) {}
      };
      const slidingAudio = new Audio(AUDIO_BASE + SFX_FILES.sliding.file);
      slidingAudio.loop = true;
      slidingAudio.preload = 'auto';
      slidingAudio.volume = SFX_FILES.sliding.volume;
      disablePitchPreserve(slidingAudio);

      let isDragging = false;
      let slidingPlaying = false;
      let smoothedRate = 0;
      let idleStopTimer = null;

      const pauseSliding = (resetTime = false) => {
        if (idleStopTimer) {
          clearTimeout(idleStopTimer);
          idleStopTimer = null;
        }
        slidingPlaying = false;
        audioState.slidingActive = false;
        try {
          slidingAudio.pause();
          if (resetTime) slidingAudio.currentTime = 0;
        } catch (_) {}
      };

      const updateSlidingMotion = (pxPerSec) => {
        const targetRate = Math.max(0.6, Math.min(3.8, 0.55 + pxPerSec / 320));
        smoothedRate = smoothedRate ? (smoothedRate * 0.45 + targetRate * 0.55) : targetRate;
        const rate = Number(smoothedRate.toFixed(3));
        disablePitchPreserve(slidingAudio);
        slidingAudio.playbackRate = rate;
        slidingAudio.volume = Math.min(0.75, SFX_FILES.sliding.volume * (0.85 + Math.min(0.45, pxPerSec / 1200)));
        audioState.lastSlidingRate = rate;
        audioState.slidingActive = true;
        const box = $('musicRadioBox');
        if (box) {
          box.dataset.lastSfx = 'sliding';
          box.dataset.slidingRate = String(rate);
        }
        if (!slidingPlaying) {
          slidingPlaying = true;
          audioState.sfxCounts.sliding = (audioState.sfxCounts.sliding || 0) + 1;
          audioState.lastSfx = 'sliding';
          try { slidingAudio.play().catch(() => {}); } catch (_) {}
        }
        if (idleStopTimer) clearTimeout(idleStopTimer);
        idleStopTimer = setTimeout(() => {
          if (isDragging) pauseSliding(false);
        }, 110);
      };

      const setVolumeFromDial = (nextVol) => {
        audioState.volume = Math.max(0, Math.min(1, Number(nextVol)));
        if (audioState.volume > 0 && audioState.muted) audioState.muted = false;
        applyBgmAudioProperties();
        saveRadioPrefs();
        renderRadioUI();
      };
      volWheel.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        isDragging = true;
        smoothedRate = 0;
        const startX = e.clientX;
        const startY = e.clientY;
        const startVol = audioState.volume;
        let lastX = e.clientX;
        let lastY = e.clientY;
        let lastMoveAt = performance.now();
        if (volWheel.setPointerCapture) {
          try { volWheel.setPointerCapture(e.pointerId); } catch (_) {}
        }
        const onMove = (ev) => {
          if (!isDragging) return;
          const now = performance.now();
          const dt = Math.max(8, now - lastMoveAt);
          const stepDelta = (lastY - ev.clientY) + (ev.clientX - lastX);
          const absMove = Math.abs(stepDelta);
          lastX = ev.clientX;
          lastY = ev.clientY;
          lastMoveAt = now;
          const prevVol = audioState.volume;
          const totalDelta = (startY - ev.clientY + (ev.clientX - startX)) / 140;
          setVolumeFromDial(startVol + totalDelta);
          const volChanged = Math.abs(audioState.volume - prevVol) > 0.0005;
          if (absMove > 0.3 && volChanged) {
            updateSlidingMotion((absMove / dt) * 1000);
          } else if (!volChanged) {
            pauseSliding(false);
          }
        };
        const onUp = () => {
          isDragging = false;
          smoothedRate = 0;
          pauseSliding(true);
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          window.removeEventListener('blur', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        window.addEventListener('blur', onUp);
      });
      volWheel.addEventListener('wheel', (e) => {
        e.preventDefault();
        const step = e.deltaY < 0 ? 0.06 : -0.06;
        setVolumeFromDial(audioState.volume + step);
      }, { passive: false });
      volWheel.addEventListener('keydown', (e) => {
        let nextVol = null;
        if (e.key === 'ArrowUp' || e.key === 'ArrowRight') nextVol = audioState.volume + 0.06;
        else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') nextVol = audioState.volume - 0.06;
        else if (e.key === 'Home') nextVol = 0;
        else if (e.key === 'End') nextVol = 1;
        if (nextVol !== null) {
          e.preventDefault();
          setVolumeFromDial(nextVol);
        }
      });
    }
    if (collapseBtn) {
      collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        playSoundEffect('radioSwitch');
        audioState.collapsed = !audioState.collapsed;
        saveRadioPrefs();
        renderRadioUI();
      });
    }
    const mobileBackdrop = $('radioMobileBackdrop');
    if (mobileBackdrop) {
      mobileBackdrop.addEventListener('click', () => {
        if (!audioState.collapsed) {
          playSoundEffect('radioSwitch');
          audioState.collapsed = true;
          saveRadioPrefs();
          renderRadioUI();
        }
      });
    }
    const radioBox = $('musicRadioBox');
    if (radioBox) {
      radioBox.addEventListener('click', (e) => {
        if (audioState.collapsed && !e.target.closest('#radioCollapseBtn')) {
          playSoundEffect('radioSwitch');
          audioState.collapsed = false;
          saveRadioPrefs();
          renderRadioUI();
        }
      });
    }

    document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest('button');
      if (!btn || btn.disabled) return;
      if (btn.closest('#musicRadioBox')) return;
      playSoundEffect('click');
    }, true);

    loadTrack(audioState.trackIndex, { autoplay: !audioState.paused });
  }

  // ==================== BOOTSTRAP ====================
  async function init() {
    initTheme();
    state.profile = loadProfile();
    syncProfileUI({ forceFillInputs: true });
    bindEvents();
    initAudioRadio();

    const params = new URLSearchParams(window.location.search);
    const urlRoomCode = (params.get('room') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    let saved = loadActiveSession();

    // Enforce 60-second browser-close grace period locally as well
    if (saved && typeof saved.closedAt === 'number' && Number.isFinite(saved.closedAt)) {
      if (Date.now() - saved.closedAt >= CLOSE_GRACE_MS) {
        clearActiveSession();
        if (saved.code) clearRoomPassToken(saved.code);
        if (!urlRoomCode || urlRoomCode === saved.code) {
          setRoomUrlParam(null);
        }
        saved = null;
      } else {
        // Resuming within 60s grace period — clear closedAt stamp
        saveActiveSession(saved.code, saved.playerName);
      }
    }

    // Case 1: URL has ?room=CODE and it matches our saved session -> auto-restore directly into room
    if (urlRoomCode && saved && saved.code === urlRoomCode) {
      state.roomCode = saved.code;
      state.playerName = saved.playerName;
      try {
        await refreshRoomState({ silent: true, seedSeenFeed: true });
        showView('play');
        return;
      } catch (err) {
        clearActiveSession();
        if (err.status === 401 && err.data && err.data.passwordRequired) {
          clearRoomPassToken(urlRoomCode);
          enterLobby({ prefillCode: urlRoomCode, passwordPrompt: true });
          return;
        }
        if (err.status === 404) {
          toast(`Room ${urlRoomCode} no longer exists.`);
          setRoomUrlParam(null);
          enterLobby();
          return;
        }
      }
    }

    // Case 2: URL has ?room=CODE -> open Lobby prefilled for joining
    if (urlRoomCode) {
      enterLobby({ prefillCode: urlRoomCode });
      renderRejoinBanner();
      return;
    }

    // Default (including new tab): ALWAYS land on Main Menu with Rejoin Previous Room button if active
    enterLobby();
    renderRejoinBanner();
  }

  init();
})();
