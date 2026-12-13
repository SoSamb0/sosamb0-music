# AudioMuse-AI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every automatic pick in SoSamb0 Music comes from AudioMuse-AI and says so; add similar-by-sound, text
search, "For you" and live moods.

**Architecture:** One module, `src/lib/audiomuse.svelte.ts`, is the only door for automatic picks. It talks to
AudioMuse two ways: through Navidrome's OpenSubsonic `sonicSimilarity` extension (no setup) and directly through a
Rust command (address + token in Settings; AudioMuse sends no CORS headers). Pure picking logic lives in
`src/lib/audiomuse/pick.ts` and is tested with Node's own test runner.

**Tech Stack:** Svelte 5 + TypeScript, Rust (Tauri 2, `ureq` 3), Kotlin (Android Auto `CarMode.kt`).

**Spec:** `docs/superpowers/specs/2026-12-13-audiomuse-design.md`

## Global Constraints

- `app.lumen.player` and `lumen.*` keys unchanged; new storage keys start with `lumen.audiomuse.`.
- The AudioMuse token is kept with `secret_set`/`secret_get` under the name `audiomuse-token`, never in localStorage.
- Every new interface string through `t()` with English in `src/lib/i18n/en.json`; `node scripts/i18n-check.mjs` 0/0.
- No server address, token, user name or personal path in code, docs, screenshots or commits.
- Commits authored by SoSamb0, no `Co-Authored-By` line. Do not push.
- The uncommitted Android bit-perfect work (MediaBridge.kt, android_media.rs, engine.rs, output_android.rs, one
  hunk each in SoundPanel.svelte and en.json) is never staged. `en.json` is staged with only our keys added
  (`node scripts/stage-en.mjs`, Task 1).
- Labels in the brand blue, quiet text; no glow, no sparkles.

## Review Focus

- A track AudioMuse never analysed: radio still starts, toast says «AudioMuse не знает этот трек — подобрано без
  AudioMuse», queue heading «Дальше — без AudioMuse». (Task 3 test: fallback reason `unknown`.)
- Server without the AudioMuse plugin / older Navidrome: nothing new shows, radio works as before, labelled
  «без AudioMuse». (Task 3: `navidrome === 'off'` path.)
- Phone away from home (AudioMuse unreachable): direct sections say «AudioMuse недоступен», no spinner forever
  (8 s timeout in Rust). (Task 6.)
- Tiny library / few similar tracks: pool smaller than n, per-artist cap would leave almost nothing — the cap
  relaxes instead of returning < 5 songs. (Task 1 test.)
- Old saved queues without `via` restore fine and show the old heading «Дальше — похожие треки». (Task 3.)

---

### Task 1: Pure picking logic, tests, en.json staging helper

**Files:**
- Create: `src/lib/audiomuse/pick.ts`, `src/lib/audiomuse/pick.test.ts`, `scripts/stage-en.mjs`
- Modify: `package.json` (script `"test": "node --test src/lib/audiomuse/"`)

**Interfaces — Produces:**
- `interface Scored { id: string; artist?: string; score: number }` (score 0..1, higher = closer)
- `drawFromPool<T extends Scored>(pool: T[], n: number, opts: { perArtist: number; recent: Set<string>; rand?: () => number }): T[]`
  — weighted sampling without replacement (weight = score², min 0.05), at most `perArtist` per artist, recent ids
  only if not enough others; if the cap leaves fewer than `min(n, 5)`, relax the cap. Result keeps the draw order.
- `isAudioMusePlaylist(name: string): boolean` — `/_automatic$/i` or exactly `Sonic Fingerprint by AudioMuse-AI`.
- `classifyTag(tag: string): { row: 'mood' | 'genre'; label: string } | null` — table of known musicnn tags →
  row + Russian label (translated via `t()` by the caller); unknown tags (decades, "female vocalists") → null.
- `scripts/stage-en.mjs <baseline.json>`: the baseline is a copy of the working `en.json` taken before this work
  (kept in the session scratchpad, not in the repo). Stages HEAD's `en.json` plus every key that is in the working
  copy but not in the baseline, in the same formatting, via `git hash-object -w --stdin` and
  `git update-index --cacheinfo`. The user's pending hunk stays unstaged.

- [ ] Tests: `draw respects n`, `draw caps per artist`, `draw prefers non-recent`, `draw relaxes cap on tiny pools`,
  `draw is weighted (top item first in > 50% of 1000 seeded runs)`, `isAudioMusePlaylist`, `classifyTag sad→mood, rock→genre, 00s→null`.
- [ ] `npm test` fails → implement → passes. Commit.

### Task 2: Navidrome channel in the Subsonic client and demo

**Files:** Modify `src/lib/subsonic.ts`, `src/lib/types.ts`, `src/lib/demo.ts`

**Produces (on `MusicApi`, optional so other APIs compile):**
- `extensions?(): Promise<string[]>` — `getOpenSubsonicExtensions` names.
- `sonicSimilar?(id: string, count: number): Promise<{ song: Song; similarity: number }[]>` —
  `getSonicSimilarTracks?id&count`, reads `sonicMatch[]` (`entry`, `similarity`); throws `SubsonicError` on error.
- Demo: `extensions` returns `['sonicSimilarity']`; `sonicSimilar` returns same-genre demo songs with made-up
  similarity; one demo song id (the first of the last album) throws, to show the "unknown" path.
- [ ] `npm run check` passes. Commit.

### Task 3: `audiomuse.svelte.ts`, `similar()`, labels in player and queue

**Files:** Create `src/lib/audiomuse.svelte.ts`; modify `src/lib/player.svelte.ts`, `src/lib/views/ArtistView.svelte`,
`src/lib/components/QueuePanel.svelte`, `src/lib/app.svelte.ts` (call `audiomuse.detect()` after login).

**Produces:**
- `type Via = 'audiomuse' | 'fallback'`; `type Reason = 'unknown' | 'unavailable'`
- `audiomuse.navidrome: 'unknown' | 'on' | 'off'` ($state), `audiomuse.detect(): Promise<void>`
- `audiomuse.similar(song: Song, n: number, mode: 'mix' | 'list'): Promise<{ songs: Song[]; scores: Map<string, number>; via: Via; reason?: Reason }>`
  — order: Navidrome sonic (pool 100) → direct `/api/similar_tracks` if configured (Task 6) → fallback
  `similarSongs` → genre → random. `mode 'mix'` runs `drawFromPool` (perArtist 3, recent = ids played in the last
  3 days from `player.history()`); `'list'` keeps server order. A sonic error whose message mentions 404 or
  "not found" → `unknown`, anything else → `unavailable`; empty answer → `unknown`.
- `QueueItem.via?: Via` persisted with the queue (`lumen.queue.v1` gains `via: (Via|null)[]`, optional on read).
- `player.radio()`, `player.extend()`, ArtistView radio use `audiomuse.similar(…, 'mix')`; toasts:
  «Радио по треку «{title}» · AudioMuse», fallback «{why} — подобрано без AudioMuse» where why is
  «AudioMuse не знает этот трек» / «AudioMuse недоступен».
- QueuePanel heading: `via === 'audiomuse'` → «Дальше — подобрано AudioMuse»; `'fallback'` → «Дальше — без
  AudioMuse»; no `via` → old text. Heading also when `via` changes between consecutive auto items.
- [ ] `npm run check`; demo in the browser pane: radio on a normal demo song → AudioMuse toast + heading; on the
  throwing song → fallback toast + heading. Commit.

### Task 4: AudioMuse playlists apart

**Files:** Modify `src/lib/app.svelte.ts` (filter where `this.playlists = list`), `src/lib/auto.ts` (`playlists`
case), `CarMode.kt` (its playlists list; same rule: name ends with `_automatic` ignoring case, or equals
`Sonic Fingerprint by AudioMuse-AI`).
- [ ] Demo gets one `Calm_Electronic_automatic` playlist; it does not appear in sidebar, Playlists, menus. Commit.

### Task 5: "Similar by sound" panel and menu item

**Files:** Create `src/lib/components/SimilarPanel.svelte`; modify `src/lib/app.svelte.ts` (`panel` gains
`'similar'`), `src/lib/components/PlayerBar.svelte` (button, icon `radio`), `src/routes/+page.svelte` (render, key
`S`/`ы`), `src/lib/components/mobile/MobilePlayer.svelte` (button + view), `src/lib/menu.svelte.ts`
(«Похоже по звучанию» on a track: opens the panel for that track).
- Panel: title «Похоже по звучанию — «{title}»», rows: % (round(score*100)), title — artist, ▶ (play this + rest
  after it), + (enqueue). Footer label «AudioMuse» or the fallback reason. Uses `similar(song, 30, 'list')`.
  Follows the playing track unless opened for a specific track.
- [ ] Check desktop and mobile layout in the pane (demo). Commit.

### Task 6: Direct channel: Rust command and Settings

**Files:** Create `src-tauri/src/audiomuse.rs`; modify `src-tauri/src/lib.rs` (register), `src/lib/settings.svelte.ts`
(`audiomuse: { url: string }` in data), `src/lib/views/Settings.svelte` (section «AudioMuse»),
`src/lib/audiomuse.svelte.ts`, `src/lib/tauri.ts` (SimEngine/demo answer for `audiomuse_request`).

**Produces:**
- Rust `#[tauri::command] async fn audiomuse_request(url: String, method: String, path: String, body: Option<serde_json::Value>) -> Result<serde_json::Value, String>`
  — reads token via `secrets::imp::get("audiomuse-token")`, rejects paths not starting with `/api/`, 8 s timeout,
  `Authorization: Bearer`; errors as `"http <code>"` or `"unreachable"`; a 3xx or HTML body → `"auth"`.
  Rust unit test: path check (`/api/x` ok, `/plugins/x`, `../`, `http://` rejected).
- TS: `audiomuse.direct: 'off' | 'checking' | 'on' | 'error'`, `audiomuse.directError: string`,
  `audiomuse.call(method, path, body?)`, `audiomuse.check()` (GET `/api/config/defaults`), `audiomuse.songs(ids: string[]): Promise<Song[]>` (getSong, 6 in parallel, drops misses).
- Settings section: two status lines («Через Navidrome: работает ✓ / не найден»; «Прямое подключение: не настроено /
  работает ✓ / ошибка: …»), address field, token field (password input, saved with `secret_set`), «Проверить».
  One line under each saying what it enables.
- [ ] `cargo test --lib audiomuse`, `npm run check`. Commit.

### Task 7: Text search

**Files:** Modify `src/lib/views/Search.svelte`, `src/lib/audiomuse.svelte.ts`.
- `audiomuse.textSearch(query: string, n = 60): Promise<{ songs: Song[]; scores: Map<string, number> }>` —
  `POST /api/clap/search {query, limit}`; 400 → error «В AudioMuse выключен поиск по описанию (CLAP)».
- Search view: when direct is on, a toggle «Обычный / По описанию · AudioMuse» above results; description mode
  lists tracks with % and a «Играть всё» button. Remembers the mode in `lumen.audiomuse.searchMode`.
- [ ] Demo answers a few tracks. Check both layouts. Commit.

### Task 8: «Для вас» and «Настроения» on Home

**Files:** Modify `src/lib/settings.svelte.ts` (`HomeSection` gains `'foryou' | 'moods'`; default order
`['pinned','mixes','foryou','moods','newest',…]`; for new installs `hidden: ['genres']`; saved layouts get the new
sections appended visible), `src/lib/components/HomeEditor.svelte` (labels), `src/lib/views/Home.svelte`,
`src/lib/audiomuse.svelte.ts`.
- `audiomuse.forYou(n = 50): Promise<Song[]>` — `GET /api/sonic_fingerprint/generate?n=150`, then shuffled draw
  of n (`drawFromPool` with equal scores, perArtist 3).
- `audiomuse.tags(): Promise<{ moods: Tag[]; genres: Tag[] }>` with `Tag = { id: string; label: string }` from
  `/api/mood_centroids` + `classifyTag`, cached for the session.
- `audiomuse.moodMix(tags: string[], n = 50): Promise<Song[]>` — `POST /api/alchemy {items: tags.map(id => ({id,
  type:'mood', op:'ADD'})), n: 150, temperature: 1}`, then `drawFromPool` (perArtist 3, recent). If alchemy errors,
  plan B: `textSearch(tags.join(' ') + ' music', 150)` then the same draw.
- Home: sections show only when direct is on. «Для вас»: Play / Shuffle tiles. «Настроения»: mood chips, genre
  chips (one of each selectable, genre optional), ▶. Toast «Настроение: {labels} · AudioMuse». Queue items get
  `via: 'audiomuse'`.
- [ ] Verify on the real server with the user's token: mood list, mixes differ between two starts. Commit.

### Task 9: Android Auto

**Files:** Modify `src/lib/auto.ts`, `CarMode.kt`, `src/lib/player.svelte.ts` (`adopt` takes `via`).
- `auto.ts` home group «AudioMuse»: `am:similar` («Похоже на то, что играет», needs a current song and
  `navidrome === 'on'`), `am:foryou`, `am:mood:<tag>` (direct on). Subtitles «AudioMuse». AudioMuse only: on failure
  browse returns one item «AudioMuse не знает этот трек» / «AudioMuse недоступен» and play does nothing.
- Voice search: no normal results and direct on → `textSearch(words)`.
- `CarMode.kt`: `am:similar` via `getSonicSimilarTracks` with the saved server; same failure item; handoff JSON
  gains `via` per song.
- [ ] Android build, DHU check of the new items (memory: DHU testing). Commit.

### Task 10: Whole check

- [ ] `npm run check`, `node scripts/i18n-check.mjs` (0/0), `npm test`, `cd src-tauri && cargo test --lib`.
- [ ] `build-all.ps1 -Only both` from the Bash tool; desktop + phone layout in the pane; touch on the phone.
- [ ] Real server: radio by sound labelled AudioMuse, an unanalysed track labelled fallback, AudioMuse playlists
  hidden (confirm clustering names), similar panel, text search, For you, moods.
