# AudioMuse-AI in SoSamb0 Music — design

## Why

The user's Navidrome server (0.65) runs AudioMuse-AI, which has analysed the whole library by sound, and the
AudioMuse Navidrome plugin is installed and first in `ND_AGENTS` (`audiomuseai,lastfm,deezer`). Today the player
builds track radio, artist radio and endless play from Navidrome's "similar songs" (which mixes AudioMuse with
Last.fm and pads short answers with library songs) and, when that runs short, from genre tags; the home genre
chips are genre tags only. The user wants
everything the player picks by itself to come from AudioMuse, by sound, and to be able to **see** that it did.

## Goals (agreed feature list, in priority order)

1. **Every automatic pick goes through AudioMuse, and says so.** Track radio, endless play (`extend()`) and
   artist radio get their tracks from AudioMuse, as do the new mixes below. Each pick is labelled with its
   source. Mixes that are not recommendations stay as they are: «Случайный микс» (random), «Избранное», the
   smart mixes (often played, long unplayed… — local play data), «Скачанное», in the app and in the car.
2. **"Similar by sound"** for the playing track (and from any track's menu): a list with a match percentage.
3. **Text search** ("calm piano for the evening") over the library, by AudioMuse's CLAP model.
4. **"For you"**: a mix from the listener's play history (AudioMuse "sonic fingerprint").
5. **Moods**: live mood mixes, optionally narrowed by a genre ("sad rock"), different every time they're
   started — not fixed playlists.

Later, not in this work: the "song path" between two tracks (smooth transition A → B), similar artists from
AudioMuse directly.

## Non-goals

- AudioMuse's music map, song alchemy as a user tool, hyperbolic explorer, lyrics similarity, AudioMuse's own
  saved radios, starting clustering or analysis from the player.
- An AudioMuse plugin of our own (AudioMuse's Python plugin catalog, as Lumae does). Everything above is in the
  core AudioMuse API; a plugin would still need AudioMuse's address and token, cannot solve CORS (the auth gate
  runs before plugin code), and would be a second product to release in step with AudioMuse's fast releases.
  Revisit only if a needed feature is missing from the core API.
- Changing how AudioMuse playlists look in Navidrome's web UI or other apps.

## Anti-goals (failure even if it works)

- A pick that did **not** come from AudioMuse but looks as if it did.
- AudioMuse-made lists that sit among the user's own playlists, where they are easy to confuse with them. Radio
  and mixes never become playlists; playlists AudioMuse itself writes to Navidrome (clustering
  `…_automatic`, "Sonic Fingerprint by AudioMuse-AI") are hidden from every regular playlist list.
- Silent fallback to genre tags.
- Needing AudioMuse's address for the basics: similar-by-sound, radio and endless play must work with the
  Navidrome login alone.

## Approaches

1. **Everything directly through AudioMuse's API** (address + API token in settings). One source, full control of
   parameters; but nothing works without setup, and Android Auto with the interface closed (`CarMode.kt`)
   would need a second AudioMuse client in Kotlin.
2. **Mixed** (chosen by the user). Similarity goes through Navidrome's OpenSubsonic `sonicSimilarity` extension
   (`getSonicSimilarTracks`), which only the AudioMuse plugin answers — so its results are AudioMuse's by
   construction, need no extra settings, and reach `CarMode.kt` through the same Subsonic login. A direct
   connection, set up in Settings, adds only what Navidrome cannot give: text search, "For you", moods.
3. Everything through Navidrome first, direct API later instead. The same work done twice.

## How it works

### Two channels

- **Navidrome channel.** On login the player calls `getOpenSubsonicExtensions`. If `sonicSimilarity` is listed,
  `Subsonic.sonicSimilar(id, count)` → `getSonicSimilarTracks?id&count` returns `{song, similarity}[]`.
  Without the extension the channel is "off" and nothing new appears.
- **Direct channel.** Settings → AudioMuse: address (e.g. `http://host:8000`) and API token, with a "Check"
  button. AudioMuse sends no CORS headers, so the interface cannot call it; a Rust command
  `audiomuse(method, path, body)` makes the request with `ureq` (already a dependency), adds
  `Authorization: Bearer <token>`, and only allows paths under `/api/`. The token is kept by the system
  (`secret_set/get`, as the Navidrome password for server history), never in `localStorage`. Results carry
  AudioMuse `item_id`s, which are the Navidrome song ids; the player turns them into full songs with
  `getSong` (batched, a few in parallel) so covers, formats and stars are right.
  In the browser demo (`npm run dev`, `SimEngine`) both channels are simulated from the demo library, so the
  interface can be checked without a server.

### One place that picks tracks

A new module `src/lib/audiomuse.svelte.ts` holds the channel state and is the only door for automatic picks:

```
similar(song, n)  → { songs, via: 'audiomuse' | 'fallback', reason? }
textSearch(query, n)          (direct only)
forYou(n)                     (direct only)
moods() / moodMix(mood, n)    (direct only)
```

`similar()` tries the Navidrome channel, then (if configured) the direct `/api/similar_tracks`. When AudioMuse
cannot answer it falls back, in order, to Navidrome's `getSimilarSongs`, the same genre, random — and returns
`via: 'fallback'` with the reason: `unknown` (AudioMuse doesn't know the track: the plugin/endpoint returns an
error on a 404 for unanalysed tracks), `unavailable` (no extension, network error, AudioMuse down).
Similarity answers are deterministic (the same track gives the same list), and the user wants variety, so
`similar()` asks for a bigger pool (~100), keeps at most 2–3 tracks per artist, prefers tracks not played in
the last few days, and draws from the pool weighted towards the closest matches, so a radio from the same
track starts close to it yet differs from last time. The "Similar by sound" list is shown as is, closest first.
`player.radio()`, `player.extend()`, artist radio and `auto.ts` all call `similar()`; no other code calls
`similarSongs`/genre `randomSongs` for recommendations.

### Showing the source

- `QueueItem` gets `via?: 'audiomuse' | 'fallback'` alongside `auto`. In the queue a run of picked tracks has a
  quiet heading: «Дальше — подобрано AudioMuse» / «Дальше — без AudioMuse». Saved with the queue.
- Toasts say it: «Радио по треку «X» · AudioMuse»; on fallback «AudioMuse не знает этот трек — подобрано без
  AudioMuse» or «AudioMuse недоступен — подобрано без AudioMuse».
- Settings → AudioMuse shows both channels: «Через Navidrome: работает ✓ / не найден» and «Прямое
  подключение: не настроено / работает ✓ / ошибка: …», plus which features each enables.
- No neon, no "AI" sparkle: a small text label in the brand blue is enough.

### Features and where they live

| Feature | Desktop | Phone | Android Auto |
|---|---|---|---|
| Radio / endless / artist radio by sound | as now, now via `similar()` | same | same while the interface is open; `CarMode.kt` (interface closed) has no radio or endless play today and gets none |
| Similar by sound | a tab next to Lyrics / Queue in the now-playing panel, and «Похоже по звучанию» in the track menu: list with %, ▶ play from here, + add to queue | full-screen player sheet, track menu sheet | Home → «Похоже на то, что играет» (works with the interface closed too) |
| Text search | Search view: a «По описанию · AudioMuse» mode next to the normal search; results with %; play all | same | voice search: if the normal search finds nothing and the direct channel is on, ask CLAP (interface open only) |
| For you | Home section «Для вас» (play / shuffle) | same | Home → «Для вас» (interface open only) |
| Moods | Home section «Настроения»: a row of mood chips and a row of genre chips; pick one mood, optionally one genre, ▶ starts a fresh mix | same | Home → one item per mood (no genre picking in the car; interface open only) |

Home: «Настроения» and «Для вас» are new `HomeSection`s, shown only when the direct channel works. The
tag-based genre-mix section stays available in the home editor but leaves the default layout for new installs.

### Moods, live, optionally with a genre

The user ran clustering and found its picks good, but wants mixes made on the spot, not fixed lists: pick a
mood → a fresh mix; or a mood **and** a genre ("sad" + "rock" = sad rock). Every start should sound different.

- **What to pick from.** AudioMuse's mood centroids (`/api/mood_centroids`) are its audio-based tags (musicnn:
  "sad", "happy", "chill", "mellow", "party"… and genres "rock", "metal", "jazz", "electronic"…). The player splits
  them into two rows of chips, **Mood** and **Genre** (an `audiomuseTags.ts` table maps known tags to a row and a
  translated label; unknown tags are left out), keeping tags with enough songs. These genres are AudioMuse's
  hearing of the music, not the files' genre tags.
- **The mix.** `POST /api/alchemy` with one `ADD` item per chosen tag
  (`{id: <tag>, type: 'mood', op: 'ADD'}`), `n` ≈ 150, `temperature` 1 — alchemy samples randomly at
  temperature > 0, so each start differs. The player then plays 50 of them shuffled, at most 2–3 per artist,
  leaving out tracks played in the last few days (local history) when there are enough others.
- **Plan B**, if on the user's server the combined centroids sound wrong: the same chips become a CLAP text
  query ("sad rock music"), with the same pool-and-sample step. The first step of the plan tries both on the
  server and picks one; the chips and the sampling stay the same either way.
- Clustering playlists stay hidden (below); the user may also delete them or switch clustering off in AudioMuse.

### For you

`/api/sonic_fingerprint/generate?n=…` without credentials uses AudioMuse's own Navidrome account (on this
home server, the user's). The result is deterministic for a given play history, so the player asks for a larger
pool (~150) and plays a shuffled 50, seeds included. If AudioMuse needs per-user credentials, the Navidrome
password already kept for server history is passed; without it, the section explains why it is empty.

### AudioMuse playlists stay apart

A playlist whose name ends in `_automatic` (clustering) or is "Sonic Fingerprint by AudioMuse-AI" (Per-User
Sonic Fingerprint plugin) is AudioMuse's. One predicate `isAudioMusePlaylist()` hides them from the sidebar, the
Playlists view, «Добавить в плейлист», Android Auto «Плейлисты» (`auto.ts` and `CarMode.kt`) and the pinned
tiles. They are not shown elsewhere in this work (the moods are live mixes). Exact names are confirmed on the
user's server first; the predicate is the single place to adjust.

### Android Auto

- New Home items: «Похоже на то, что играет», «Для вас», one per mood. Subtitles say «AudioMuse».
- In the car there is no room for a fallback notice, so car items are **AudioMuse only**: if AudioMuse can't
  answer, the item plays nothing and the car shows a one-line error item («AudioMuse не знает этот трек» /
  «AudioMuse недоступен»), the same pattern `auto.ts` uses for «Сервер недоступен».
- With the interface closed, `CarMode.kt` offers only «Похоже на то, что играет» (`getSonicSimilarTracks` with
  the saved `car-server` login), same rule, no Kotlin fallback chain. «Для вас» and moods need the direct
  channel and are listed only while the interface answers the car.
- `handoff()` carries `via` per song, so tracks the car picked keep their label when the app opens.

## Constraints

- `app.lumen.player` and `lumen.*` keys unchanged; new keys `lumen.audiomuse.*`.
- All new text through `t()` with English in `en.json`; `i18n-check` 0/0. Rust/Kotlin messages via `tr()`.
- Both builds after the change (`build-all.ps1`), desktop and phone layout checked, touch too.
- No server address, token or username in the repository, screenshots or commits.
- AudioMuse reachable only on the home network, like Navidrome; on mobile data the direct features say
  «AudioMuse недоступен», the Navidrome channel behaves as Navidrome does.
- The uncommitted Android bit-perfect work in the tree is not touched.

## Open, to verify on the user's server (first step of the plan)

- `getOpenSubsonicExtensions` lists `sonicSimilarity`; shape of `getSonicSimilarTracks` and its error on an
  unanalysed track (to tell `unknown` from `unavailable`).
- Direct API with the Bearer token: `/api/similar_tracks`, `/api/clap/search` (CLAP enabled?),
  `/api/sonic_fingerprint/generate`, `/api/mood_centroids`, `/api/alchemy` with a mood.
- Names of the playlists clustering created.

If `sonicSimilarity` is missing, or its errors can't tell "unknown track" from "AudioMuse down", the builder
stops there and brings the findings back to the user before building (the chosen approach rests on it).

## Left to the builder

Component layout and styling within the existing design language; batching of `getSong`; timeouts and retry;
how many tracks each mix asks for; caching of the mood list; Kotlin details of `CarMode.kt`'s sonic call.
