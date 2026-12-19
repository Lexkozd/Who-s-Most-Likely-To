# Who Is Most Likely To… — Room Party Quiz

A cozy, hand-drawn-on-paper pixel-art party-quiz web app (inspired by Fibbage, with inline custom pixel-art wallpaper, torn-paper hero ribbon, 9-slice parchment/leather/crimson-gold frames, chalkboard room code plaque, pastel paper player strips, and glowing Ready Up bulbs) built around **shareable Rooms**, **🎨 Drawful 2–style custom drawn, imported & copy/pasteable player icons** (saved on your device with your display name), **✋ Ready Up lobby status**, **🌐 Public Servers with optional room passwords**, **🎉 Synchronized Live Party Mode** (everyone sees the same card together, votes live, sees round scores, and finishes with a full podium scoreboard!) + **🃏 Self-Paced Classic Mode**, **instant Game Pace presets (`⚡ Quick` 60 Qs · 15s/card · 3m game, `🔥 Standard` 100 Qs · 20s/card · 6m game, `🐢 Slow` 240 Qs · 30s/card · 12m game, `🎛️ Custom` 1–300)** with **simultaneous Per-Card + Per-Game timers** and **1-click Time's Up recovery (`+2 Min`, `Restart Timer`, `Remove Limit`)**, **🌿 Cozy & 🌙 Dark Themes**, a **Live Answer Feed**, and a real-time **Results & Leaderboard** dashboard—with **live WebRTC peer-to-peer multiplayer directly on GitHub Pages (zero backend server needed!)**, **Leave Room confirmation with zero room persistence**, and a **60-second browser-close / reconnect grace period**.

## Quick Start (Zero Backend Server!)

### Option A: Host on GitHub Pages (`index.html`) — Recommended for Live Multiplayer!
`index.html` is byte-for-byte identical to `most-likely-to.html` so you can deploy this repository straight to **GitHub Pages** (or Netlify Drop, Vercel, Cloudflare Pages) with zero renaming or build steps.

1. Enable GitHub Pages for the repo root — visitors immediately load **`index.html`**.
2. Choose your **Game Mode** (**🎉 Live Party** round-by-round together or **🃏 Self-Paced**) and pick a **Game Pace** preset:
   - **⚡ Quick** *(default)* — `60 Qs · 15s / card · 3 min game`
   - **🔥 Standard** — `100 Qs · 20s / card · 6 min game`
   - **🐢 Slow** — `240 Qs · 30s / card · 12 min game`
   - **🎛️ Custom** *(or click **⚙️ Customize settings**)* — expand full controls for exact Question Count (`1–300`), independent **⏳ Per-Card Timer** (`Off`, `10s`, `15s`, `20s`, `30s`, or `5–300s`) and **⏱️ Per-Game Timer** (`Off`, `3m`, `5m`, `10m`, `15m`, or `1–120m`), Initial Friends, Anonymous Mode, **🌐 List in Public Servers**, and optional **🔒 Room Password**.
3. Click **Create Room** — your browser becomes the **🟢 Live Host** over WebRTC (PeerJS + public Google STUN servers).
4. Friends can join straight from the Main Menu **🌐 Public Servers** list (entering the password if locked), or via your **Hosted Link (`#room=MLT-...`)**, **Room Invite Code**, or **6-character Room Code** on separate phones, laptops, or Incognito tabs.
5. Keep the **Host tab open** while everyone plays:
   - Players joining appear live on everyone's screen in real time.
   - In **🎉 Live Party** mode, every screen stays locked to the same round card (`Lobby → Voting → Round Reveal → Final Scoreboard`), auto-revealing once everyone votes or the round timer hits `0`!
   - **Strict Host-Side Privacy & Password Auth:** While voter names are hidden (toggled inside **Room & Friends → Owner Controls**), voter names and raw ballots are never transmitted over WebRTC to guests. Room passwords are hashed and verified strictly on the Host (`AUTH_REQUIRED` prompt on Guest) and are never included in invite codes, guest snapshots, or public listings.
   - **Leave Room Confirmation, Zero Persistence & 60s Grace Period:** Clicking **Leave** opens a confirmation modal before deleting the room from `localStorage`, clearing the URL hash, and notifying peers (`LEAVE` / `ROOM_CLOSED`) while keeping your saved profile (`mlt_profile_v1`) and theme (`mlt_theme_v1`) intact. Closing a browser tab grants a **60-second grace period** both locally (`closedAt` checked on reload) and on the Host for disconnected guests (`🟡 Reconnecting…` badge before automatic cleanup after 60s).

### Option B: Double-Click `most-likely-to.html` Locally
Simply double-click **`most-likely-to.html`** (or `index.html`) in any modern browser (Chrome, Edge, Safari, Firefox):

- **All-in-One Single File:** All CSS, inline base64 cozy pixel-art paper assets (zero external image requests), Cozy & Dark themes, Drawful 2–style canvas icon studio, all 300 questions across 8 categories, the deterministic balanced deck engine (`1–300` cards), timers, Live Party state machine + Ready Up, Public Servers PeerJS directory, and WebRTC P2P engine live in one file.
- **Resilient Offline Fallback (`⚪ Offline Mode`):** Loads PeerJS from `unpkg` with an automatic `jsDelivr` fallback; if completely offline, degrades cleanly to local-only mode with zero errors.
- **Offline Vote Sync (Room & Friends tab):** Playing offline or asynchronously? Open **👯 Room & Friends → 📡 Offline Vote Sync** to copy your compact `VOTE-...` code or paste friends' codes to merge into the room.
- **Pass-and-Play (`🔄 Switch Player`):** Sharing one screen or passing a phone around? Click **🔄 Switch Player** in the topbar or Play tab to swap players seamlessly (on the host's device, the live WebRTC host stays active while owner controls stay gated to the owner's seat).
- **Same-Device Multi-Tab Sync:** Multiple tabs in the same browser stay synced automatically via `localStorage` storage events.

## Key Features

- **🎨 Drawful 2–Style Canvas Icon Studio + Copy/Import/Paste (`mlt_profile_v1`):**
  - Compact **Your Profile** bar on the Main Menu auto-syncs your display name into Create & Join Room forms, includes quick **🎨 Draw/Edit**, **📁 Import**, and **📋 Copy** actions, and persists permanently across rooms.
  - Interactive `240×240` square drawing studio (`#avatarModalBackdrop`) with mouse & touch pointer support, 10 vibrant marker colors, Eraser, 3 brush sizes (`S`/`M`/`L`), 3 canvas background fills (White, Cream, Charcoal), Undo, and Clear — plus **📋 Copy Image** (PNG clipboard with automatic `ICON-...` code fallback), **🔗 Copy Code** (`ICON-<base64>`), **⬇ Save PNG**, **📁 Import Image** (center-cropped onto `240×240` with full Undo support so you can doodle right on top of photos!), and **📥 Paste Image / Code** (supports `Ctrl+V` anywhere in the editor plus an inline fallback paste box).
  - Automatically validates & compresses on **Save Icon** (`128×128` WebP/PNG `<= 25KB`) so imported photos broadcast smoothly over WebRTC (`UPDATE_PROFILE`) to appear on every player list, Quick-Pick vote button, podium, and leaderboard!
- **⏱️ Simultaneous Per-Card & Per-Game Timers + Never Lock Out:**
  - Use **⏳ Per-Card Timer** (`cardTimerSeconds`), **⏱️ Per-Game Timer** (`gameTimerSeconds`), both simultaneously, or both off — customizable in Create Room and live anytime in **Room & Friends → Owner Controls**, and encoded cleanly in invite codes (`ct`/`gt` with full legacy `tm`/`ts` backwards compatibility).
  - The Per-Game countdown never starts until gameplay begins, and if it hits `00:00`, the **⏰ Time's Up!** banner gives the Host/solo player immediate 1-click recovery actions (**➕ +2 Min**, **↺ Restart Timer**, **∞ Remove Limit**, and **🏆 View Results**) synced live over WebRTC so players are never stuck.
- **✋ Ready Up Lobby Status:**
  - Every player can toggle **`✋ Ready Up`** ↔ **`✅ Ready!`** in the Live Party Lobby and Play Overview; the Host sees live per-player badges and a summary counter (`2 / 3 Ready` / `🎉 Everyone Ready!`) right beside **Start Live Game**.
- **🎨 Cozy & Dark Theme Toggle (Topbar):**
  - 1-click toggle in the topbar between **🌿 Cozy** and **🌙 Dark** on both the Main Menu and inside rooms, persisted in `localStorage` (`mlt_theme_v1`) and applied before first paint.
  - **🌿 Cozy** *(default)* — Fibbage-inspired sage-emerald damask parlor wallpaper, burgundy torn-paper hero ribbon, bespoke 9-slice hand-drawn pixel-art parchment/stitched-leather/crimson-gold borders, chalkboard + marigold room code plaque, pastel paper player strips with glowing Ready Up bulbs, and `Pixelify Sans` / `Silkscreen` / `Patrick Hand` typography.
  - **🌙 Dark** — Candlelit midnight parlor wallpaper with high-contrast dark sketchbook paper cards (`#231F1B`) and warm antique ochre-gold & crimson parlor frames.
- **🚀 Clean Main Menu & Game Pace Presets:**
  - Uncluttered Create Room, Join Room, and **🌐 Public Servers** layout (no stale Recent Rooms clutter).
  - Instant **⚡ Quick (60 Qs · 15s/card · 3m game)**, **🔥 Standard (100 Qs · 20s/card · 6m game)**, **🐢 Slow (240 Qs · 30s/card · 12m game)**, and **🎛️ Custom** pace presets with a live 1-line summary pill and expandable **⚙️ Customize settings** drawer.
- **🌐 Public Servers Directory (Zero-Server PeerJS Hub + `localStorage` Mirror):**
  - Toggle **"List in Public Servers (anyone can join)"** in Create Room custom settings or anytime in **Room & Friends → Owner Controls** to publish your lobby live on the Main Menu with search and **↻ Refresh**.
  - Uses a deterministic PeerJS hub (`mlt-public-directory-v1`) with automatic hub election & failover across browsers/Incognito/devices plus instant `localStorage` mirroring (`mlt_public_directory_v1`), 8s heartbeats, and 25s stale-entry expiry.
  - Supports optional **🔒 Room Passwords** enforced strictly on the Host over WebRTC (`AUTH_REQUIRED` modal on mismatch, in-memory session cache for seamless reconnects).
- **🎉 Synchronized Live Party Mode (`lobby → voting → reveal → finished`):**
  - **Lobby:** Shows joined players in real time; Host clicks **🚀 Start Live Game (Round 1 / N)**.
  - **Voting:** Every screen displays the exact same card simultaneously with live voter status pills (`✓ Voted` vs `⏳ Thinking…`, keeping picks secret in Anonymous Mode), optional synced per-question countdown bar, automatic reveal ~400ms after all active players vote, and an instant Host **⏭ Reveal Scores Now** button.
  - **Round Reveal:** Displays the **👑 Round Winner** (or tie), animated vote distribution bars, anonymity-aware voter tags, a compact **Running Leaderboard** strip, and Host **Next Card** + optional **⏩ Auto-next (6s)** toggle.
  - **Final Scoreboard:** Celebratory **🏆 Final Podium (1st / 2nd / 3rd)**, clickable **Complete Final Standings** + expanded **Top Moments**, all **8 Category Champions**, a full **Round-by-Round Recap**, Host **👁️ Reveal All Voters** & **🔄 Play Again (New Deck)** buttons, and CSV/JSON exports!
- **4 Crisp In-Room Tabs:**
  - **🃏 Play:** Live synchronized party stage in **Live Party** mode, or the room overview, 8-category deck chips, 1-card-at-a-time voting (`1–9` shortcuts), and **N-Card Deck Map** drawer in **Self-Paced** mode.
  - **⚡ Live Feed:** Vibrant party reveal cards (`🎯 Picked: Name`), category filters + search, **🕵️ Anonymous** mode by default, and one-click owner **👁️ Reveal Voters** toggle.
  - **🏆 Results:** Room-deck scoped Chaos Crown KPIs, Overall Standings, clickable Friend Spotlight with expanded Top Moments, 8 Category Champions, anonymity-aware Question Breakdown, and client-side **CSV** & **JSON** exports.
  - **👯 Room & Friends:** Copy Room Invite Code (`MLT-...`), Hosted Link (`#room=...`), or 6-char code; **📡 Offline Vote Sync** (`Copy My Votes` & `Import Friend's Votes`); Quick-Pick Friend Roster; Players list; and **👑 Owner Controls** (Anonymity toggle, Title/Subtitle editor, **🌐 Public Listing & Room Password**, **⏱️ Time Limit Settings & Live Controls**, **🎲 Question Count, Game Mode & Apply/Re-roll Deck**, and Delete player votes).

---

## Optional: Self-Hosted Live Server (`server.js` / `server.py`)

If you also want persistent server-side rooms where the host doesn't need to keep a tab open, the zero-dependency Node.js and Python 3 servers are still included in this folder:

### Run with Node.js (zero `npm install` needed)
```bash
node server.js
# or
npm start
```

### Run with Python 3 (100% API-identical fallback)
```bash
python server.py
```

Then open **http://localhost:3000** in your browser (or share the `Network: http://192.168.x.x:3000` URL with friends on the same Wi-Fi). Server room data is atomically persisted to `data/rooms-data.json`.
