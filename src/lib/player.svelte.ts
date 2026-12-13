import { app } from './app.svelte';
import { fetchLrclib, fetchQobuzify, hasWordTiming } from './lyrics';
import { settings } from './settings.svelte';
import { SubsonicError, tidyArtists } from './subsonic';
import { SvelteSet } from 'svelte/reactivity';
import { setVizFrame } from './viz';
import { invoke, listen, onEngineEvent, type EngineEvent, type PlayState, type SignalPath, type TrackReq } from './tauri';
import type { Lyrics, Song } from './types';
import { t } from './i18n.svelte';
import { isMobile } from './platform';
import { audiomuse, fallbackNote, type Via } from './audiomuse.svelte';

export interface QueueItem {
	token: number;
	song: Song;
	/** Picked by the player (radio, endless playback, mixes), not by the listener. */
	auto?: boolean;
	/** Where a picked track came from: AudioMuse, or a fallback when AudioMuse couldn't answer. */
	via?: Via;
}

type CacheEvent =
	| { type: 'cached'; key: string }
	| { type: 'failed'; key: string; message: string }
	| { type: 'status'; done: number; total: number; active: string[]; limited: boolean };

export interface HistoryEntry {
	id: string;
	title: string;
	artist: string;
	album: string;
	genre?: string;
	coverArt?: string;
	/** Absent in plays logged before 0.4.1. */
	albumId?: string;
	seconds: number;
	at: number;
}

/**
 * Play history, compact: track details once per track, then one short row per play
 * ([id, unix seconds, seconds played]). Holds years of listening in well under a megabyte.
 */
interface StoredHistory {
	v: 2;
	songs: Record<string, [title: string, artist: string, album: string, genre: string, coverArt: string, albumId?: string]>;
	plays: [string, number, number][];
}

const QUEUE_KEY = 'lumen.queue.v1';
const HISTORY_KEY = 'lumen.history.v2';
const OLD_HISTORY_KEY = 'lumen.history.v1';
const MAX_PLAYS = 50_000;
const LOSSLESS = ['flac', 'alac', 'wav', 'aiff', 'aif', 'ape', 'wv', 'tta', 'dsf'];

/** On a phone's mobile data connection (where the browser engine can tell). */
export function onMobileData(): boolean {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const c = (navigator as any).connection;
	return !!c && (c.type === 'cellular' || c.saveData === true);
}

export function isLossless(song: Song): boolean {
	return LOSSLESS.includes((song.suffix ?? '').toLowerCase());
}

/** "FLAC · 24 бит / 96 кГц" */
export function formatQuality(song: Song): string {
	// DSD is known by its rate as a multiple of 44.1 kHz (DSD64 = 2.8 MHz), not by bits.
	if (/^(dsf|dff)$/i.test(song.suffix ?? '')) {
		const rate = song.samplingRate ?? 0;
		const n = rate % 44100 === 0 ? rate / 44100 : Math.round(rate / 48000);
		return n ? `DSD${n}` : 'DSD';
	}
	const parts = [(song.suffix ?? '').toUpperCase()];
	if (isLossless(song)) {
		const rate = song.samplingRate ? t('{n} кГц', { n: +(song.samplingRate / 1000).toFixed(1) }) : '';
		if (song.bitDepth && rate) parts.push(t('{bitDepth} бит / {rate}', { bitDepth: song.bitDepth, rate }));
		else if (rate) parts.push(rate);
	} else if (song.bitRate) {
		parts.push(t('{bitRate} кбит/с', { bitRate: song.bitRate }));
	}
	return parts.filter(Boolean).join(' · ');
}

class Player {
	queue = $state<QueueItem[]>([]);
	index = $state(-1);
	state = $state<PlayState>('stopped');
	position = $state(0);
	duration = $state(0);
	buffered = $state(0);
	signal = $state<SignalPath | null>(null);
	shuffle = $state(false);
	repeat = $state<'off' | 'all' | 'one'>('off');

	lyrics = $state<Lyrics | null>(null);
	lyricsLoading = $state(false);
	/** Manual timing correction for the current song, in seconds. */
	lyricsOffset = $state(0);

	/** Playing on a network speaker or TV (UPnP / DLNA) instead of this device. */
	castTarget = $state<{ id: string; name: string } | null>(null);
	private castTimer: ReturnType<typeof setInterval> | undefined;
	private castPlayed = false;

	sleepUntil = $state<number | null>(null);
	sleepAfterTrack = $state(false);

	current = $derived<Song | null>(this.queue[this.index]?.song ?? null);
	playing = $derived(this.state === 'playing' || this.state === 'loading' || this.state === 'buffering');

	private positionAt = 0;
	private nextToken = 1;
	private unshuffled: QueueItem[] | null = null;
	private scrobbled = false;
	private listened = 0;
	private failures = 0;
	private failed = new Set<number>();
	private lyricsFor: string | null = null;
	private saveTimer: ReturnType<typeof setTimeout> | undefined;
	private started = false;
	/** A queue from the car that arrived before init (see adopt). */
	private pendingAdopt: [Song[], number, number, boolean] | null = null;
	/** Where to start the current track when playback is next started (a queue taken from another device). */
	private resumeAt = 0;

	/** Called when the queue, track or position changed in a way other devices should hear about. */
	onChange: ((soon?: boolean) => void) | null = null;

	/** Cache keys of queue tracks that are fully downloaded. */
	cached = new SvelteSet<string>();
	/** Cache keys being downloaded in the background right now. */
	downloading = new SvelteSet<string>();
	/** The size limit stopped the queue from being cached completely. */
	cacheLimited = $state(false);
	private prefetchTimer: ReturnType<typeof setTimeout> | undefined;

	/** Call whenever a server connection is opened: the first time, and after switching servers. */
	init() {
		if (!this.started) {
			this.started = true;
			onEngineEvent((e) => this.onEvent(e));
			listen<CacheEvent>('cache', (e) => this.onCacheEvent(e));
			window.addEventListener('online', () => this.flushScrobbles());
			// Phone: headphones connected or disconnected. Each output keeps its own sound settings.
			let lastKind = '';
			listen<{ name: string; kind: string }>('audio-route', (e) => {
				if (settings.deviceChanged(e.name)) app.toast(t('Звук для «{name}»', { name: e.name }));
				// Bit-perfect goes straight to the USB DAC, so its coming or going reopens the output.
				const usb = (kind: string) => kind === 'usb';
				if (lastKind && usb(lastKind) !== usb(e.kind) && settings.data.output.exclusive) invoke('player_reroute');
				lastKind = e.kind;
			});
		}
		// Demo and real servers use different engines, so settings are sent again each time.
		this.restore();
		if (this.pendingAdopt) {
			const [songs, index, position, playing] = this.pendingAdopt;
			this.pendingAdopt = null;
			this.adopt(songs, index, position, playing);
		}
		this.flushScrobbles();
		settings.pushAll();
	}

	/** Position right now, extrapolated between engine reports. For smooth lyrics and progress. */
	livePosition(): number {
		if (this.state !== 'playing') return this.position;
		const elapsed = (performance.now() - this.positionAt) / 1000;
		const live = this.position + elapsed;
		return this.duration > 0 ? Math.min(live, this.duration) : live;
	}

	// ----------------------------------------------------------- engine events

	private onEvent(e: EngineEvent) {
		// While a network device plays, the local engine is stopped and its reports do not apply.
		if (this.castTarget && (e.type === 'status' || e.type === 'trackStarted' || e.type === 'ended' || e.type === 'viz')) return;
		switch (e.type) {
			case 'status': {
				const now = performance.now();
				if (this.state === 'playing' && e.state === 'playing') {
					this.listened += Math.min(1, (now - this.positionAt) / 1000);
				}
				const wasState = this.state;
				this.state = e.state;
				// Stopped, with a start point chosen on the seek bar: the engine's 0 does not replace it.
				this.position = e.state === 'stopped' && this.resumeAt > 0 ? this.resumeAt : e.position;
				this.positionAt = now;
				if (e.duration > 0) this.duration = e.duration;
				this.buffered = e.buffered;
				this.maybeScrobble();
				// Driven by the engine's reports, not a timer: Android freezes timers in the background.
				if (isMobile && (wasState !== e.state || this.index !== this.carIndex || Date.now() - this.carSavedAt > 30_000)) {
					this.saveForCar();
				}
				// Real playback start (after loading or buffering) fixes the timer shown in Discord.
				if (wasState !== e.state && (e.state === 'playing' || e.state === 'paused')) this.notifyDiscord();
				if (this.sleepUntil && Date.now() >= this.sleepUntil) {
					this.sleepUntil = null;
					this.pause();
					app.toast(t('Таймер сна: воспроизведение остановлено'));
				}
				break;
			}
			case 'trackStarted': {
				const i = this.queue.findIndex((q) => q.token === e.token);
				if (i < 0) break;
				this.index = i;
				this.failures = 0;
				// A gapless change starts at zero; the next status confirms it.
				this.position = 0;
				this.positionAt = performance.now();
				this.onTrackChange();
				break;
			}
			case 'ended':
				this.state = 'stopped';
				this.position = 0;
				if (this.sleepAfterTrack) {
					this.sleepAfterTrack = false;
					app.toast(t('Таймер сна: воспроизведение остановлено'));
				}
				this.notifyMedia();
				break;
			case 'error': {
				const item = this.queue.find((q) => q.token === e.token);
				app.toast(item ? `«${item.song.title}»: ${e.message}` : e.message, 'error');
				if (e.token === null) break;
				this.failed.add(e.token);
				if (this.queue[this.index]?.token === e.token) {
					// The track being started failed: move on, but not forever.
					if (++this.failures < 4 && this.nextIndex() !== null) this.next();
					else this.stop();
				} else {
					this.syncNext();
				}
				break;
			}
			case 'signal':
				this.signal = e.path;
				if (e.path && settings.deviceChanged(e.path.device.deviceName)) app.toast(t('Звук для «{deviceName}»', { deviceName: e.path.device.deviceName }));
				break;
			case 'viz':
				setVizFrame(e);
				break;
		}
	}

	private onTrackChange() {
		const song = this.current;
		this.scrobbled = false;
		this.listened = 0;
		this.duration = song?.duration ?? 0;
		this.syncNext();
		this.persist();
		this.notifyMedia();
		if (!song) return;
		this.loadLyrics(song);
		if (settings.data.scrobble) app.api?.scrobble(song.id, false).catch(() => {});
	}

	// ---------------------------------------------------------- offline scrobbling
	// A play that cannot reach the server (no connection, server down) is kept on the device with
	// its real time and sent as soon as the server answers again.

	private scrobbleKey() {
		return `lumen.scrobbleQueue.${app.api?.id ?? 'x'}`;
	}

	private pendingScrobbles(): [string, number][] {
		try {
			return JSON.parse(localStorage.getItem(this.scrobbleKey()) ?? '[]');
		} catch {
			return [];
		}
	}

	private storeScrobbles(list: [string, number][]) {
		try {
			if (list.length) localStorage.setItem(this.scrobbleKey(), JSON.stringify(list.slice(-5000)));
			else localStorage.removeItem(this.scrobbleKey());
		} catch {
			// Storage full: these plays are lost, as before offline scrobbling existed.
		}
	}

	/** Plays waiting to be sent. */
	get unsentScrobbles(): number {
		return this.pendingScrobbles().length;
	}

	private async submitScrobble(id: string, at: number) {
		const api = app.api;
		if (!api) return;
		try {
			await api.scrobble(id, true, at);
			this.flushScrobbles();
		} catch {
			this.storeScrobbles([...this.pendingScrobbles(), [id, at]]);
		}
	}

	private flushing = false;

	/** Send plays kept while offline, oldest first; stops at the first failure. */
	async flushScrobbles() {
		const api = app.api;
		if (!api || this.flushing || settings.data.demo) return;
		let list = this.pendingScrobbles();
		if (!list.length) return;
		this.flushing = true;
		try {
			while (list.length) {
				const [id, at] = list[0];
				try {
					await api.scrobble(id, true, at);
				} catch (e) {
					// The server refused this one (deleted track…): drop it rather than block the rest.
					if (!(e instanceof SubsonicError && e.unreachable)) list = list.slice(1);
					else break;
					continue;
				}
				list = list.slice(1);
				this.storeScrobbles(list);
			}
			this.storeScrobbles(list);
		} finally {
			this.flushing = false;
		}
	}

	private maybeScrobble() {
		const song = this.current;
		if (!song || this.scrobbled || !this.duration) return;
		// Last.fm rule: half the track or four minutes, whichever comes first.
		if (this.listened < Math.min(this.duration / 2, 240)) return;
		this.scrobbled = true;
		if (settings.data.scrobble) this.submitScrobble(song.id, Date.now());
		this.logHistory(song);
	}

	private async loadLyrics(song: Song) {
		if (this.lyricsFor === song.id) return;
		if (song.radioUrl) {
			this.lyricsFor = song.id;
			this.lyrics = null;
			this.lyricsLoading = false;
			return;
		}
		this.lyricsFor = song.id;
		this.lyrics = null;
		this.lyricsLoading = true;
		this.lyricsOffset = Number(localStorage.getItem(`lumen.lyricsOffset.${song.id}`) ?? 0) || 0;
		let found = (await app.api?.lyrics(song).catch(() => null)) ?? null;
		const online = !settings.data.demo;
		// Word-by-word timing, unless the server's own lyrics already have it.
		if (online && settings.data.lyricsWords && !hasWordTiming(found)) {
			const words = await fetchQobuzify(song);
			if (words && (hasWordTiming(words) || !found?.synced)) found = words;
		}
		// The community database is consulted only when nothing has timed lyrics.
		if (!found?.synced && settings.data.lrclib && online) {
			const lrc = await fetchLrclib(song);
			if (lrc && (lrc.synced || !found)) found = lrc;
		}
		if (this.lyricsFor !== song.id) return;
		this.lyrics = found;
		this.lyricsLoading = false;
	}

	setLyricsOffset(seconds: number) {
		this.lyricsOffset = Math.round(seconds * 10) / 10;
		const song = this.current;
		if (!song) return;
		const key = `lumen.lyricsOffset.${song.id}`;
		if (this.lyricsOffset) localStorage.setItem(key, String(this.lyricsOffset));
		else localStorage.removeItem(key);
	}

	// ---------------------------------------------------------------- transport

	/** Hook from the offline store: the downloaded copy of a track, which always wins. */
	offlineFile: ((song: Song) => { cacheKey: string; suffix: string } | null) | null = null;

	/**
	 * Which file to fetch for a track: the original, or a smaller MP3 when a bitrate limit applies
	 * (mobile data, or the download setting). Each version is cached under its own key, so a
	 * transcoded copy is never mistaken for the lossless one.
	 */
	variant(song: Song, purpose: 'play' | 'download' = 'play'): { url: string; cacheKey: string; suffix: string; kbps: number } {
		const s = settings.data.stream;
		let kbps = purpose === 'download' ? s.downloads : onMobileData() ? s.mobile : s.wifi;
		// Already that small (an MP3 at 128 kbit/s, say): transcoding would only lose quality.
		if (kbps && song.bitRate && song.bitRate <= kbps) kbps = 0;
		const base = `${app.api?.id ?? 'x'}_${song.id}`;
		return {
			url: app.api?.streamUrl(song, kbps || undefined) ?? '',
			cacheKey: kbps ? `${base}~mp3_${kbps}` : base,
			suffix: kbps ? 'mp3' : (song.suffix ?? ''),
			kbps
		};
	}

	cacheKey(song: Song): string {
		return this.offlineFile?.(song)?.cacheKey ?? this.variant(song).cacheKey;
	}

	private onCacheEvent(e: CacheEvent) {
		if (e.type === 'cached') {
			this.cached.add(e.key);
			this.downloading.delete(e.key);
		} else if (e.type === 'failed') {
			this.downloading.delete(e.key);
		} else {
			this.downloading.clear();
			e.active.forEach((k) => this.downloading.add(k));
			this.cacheLimited = e.limited;
		}
	}

	private schedulePrefetch() {
		clearTimeout(this.prefetchTimer);
		this.prefetchTimer = setTimeout(() => this.syncPrefetch(), 700);
	}

	/** Tell the native side which queue tracks to download in the background, in play order. */
	async syncPrefetch() {
		clearTimeout(this.prefetchTimer);
		const limitMb = settings.data.options.cacheLimitMb;
		const items = [...this.queue];
		if (!items.length || !app.api || settings.data.demo) {
			this.cached.clear();
			return invoke('cache_prefetch', { tracks: [], limitMb });
		}
		const flags = await invoke<boolean[]>('cache_contains', {
			items: items.map((q) => {
				const v = this.offlineFile?.(q.song) ?? this.variant(q.song);
				return { cacheKey: v.cacheKey, suffix: v.suffix };
			})
		}).catch(() => undefined);
		this.cached.clear();
		flags?.forEach((on, i) => on && this.cached.add(this.cacheKey(items[i].song)));
		if (!settings.data.cache.prefetch) return invoke('cache_prefetch', { tracks: [], limitMb });

		// The playing track first (so seeking within it never waits), then what follows.
		const start = Math.max(0, this.index);
		let order = [...items.slice(start), ...(this.repeat === 'all' ? items.slice(0, start) : [])];
		const ahead = settings.data.cache.ahead;
		if (ahead > 0) order = order.slice(0, ahead + 1);
		const seen = new Set<string>();
		const tracks = order
			.filter((q) => !q.song.radioUrl)
			.filter((q) => {
				const key = this.cacheKey(q.song);
				if (this.cached.has(key) || seen.has(key)) return false;
				seen.add(key);
				return true;
			})
			.map((q) => this.request(q));
		return invoke('cache_prefetch', { tracks, limitMb });
	}

	private request(item: QueueItem): TrackReq {
		const song = item.song;
		if (song.radioUrl) {
			return { token: item.token, url: song.radioUrl, cacheKey: '', suffix: '', duration: 0, albumId: '', replayGain: {}, live: true };
		}
		const v = this.variant(song);
		// A downloaded copy plays from disk whatever the stream setting says.
		const off = this.offlineFile?.(song);
		return {
			token: item.token,
			url: v.url,
			cacheKey: off?.cacheKey ?? v.cacheKey,
			suffix: off?.suffix ?? v.suffix,
			duration: song.duration ?? 0,
			albumId: song.albumId ?? '',
			replayGain: { ...(song.replayGain ?? {}) },
			sim: { bits: song.bitDepth, rate: song.samplingRate, lossless: isLossless(song) }
		};
	}

	private nextIndex(): number | null {
		if (this.queue.length === 0 || this.index < 0) return null;
		if (this.repeat === 'one') return this.index;
		for (let step = 1; step <= this.queue.length; step++) {
			let i = this.index + step;
			if (i >= this.queue.length) {
				if (this.repeat !== 'all') return null;
				i %= this.queue.length;
			}
			if (!this.failed.has(this.queue[i].token)) return i;
		}
		return null;
	}

	/** Tell the engine what follows the current track, so it can preload it for gapless. */
	private syncNext() {
		const i = this.sleepAfterTrack ? null : this.nextIndex();
		invoke('player_set_next', { track: i === null ? null : this.request(this.queue[i]) });
		// The last track started: find what comes after it while it plays, so it follows gaplessly.
		if (i === null && !this.sleepAfterTrack) this.extend();
	}

	private extending = false;

	/** The queue ran out: carry on with songs like the one playing (Settings → «Бесконечное воспроизведение»). */
	private async extend() {
		const song = this.current;
		const api = app.api;
		if (!settings.data.endless || !song || song.radioUrl || !api || this.repeat !== 'off' || this.extending) return;
		this.extending = true;
		try {
			const seen = new Set(this.queue.slice(-300).map((q) => q.song.id));
			const pick = await audiomuse.similar(song, 40, 'mix', this.recentIds());
			const found = pick.songs.filter((s) => !seen.has(s.id) && !s.radioUrl);
			// Something else started meanwhile, or the listener changed the queue: decide again later.
			if (!found.length || this.current !== song || this.nextIndex() !== null) return;
			if (pick.via === 'fallback') app.toast(fallbackNote(pick.reason));
			this.queue.push(...found.slice(0, 25).map((s) => ({ token: this.nextToken++, song: s, auto: true, via: pick.via })));
			this.unshuffled = null;
			this.syncNext();
			this.persist();
		} finally {
			this.extending = false;
		}
	}

	private playAt(i: number) {
		const item = this.queue[i];
		if (!item) return;
		this.resumeAt = 0;
		this.index = i;
		this.state = 'loading';
		this.position = 0;
		this.positionAt = performance.now();
		this.duration = item.song.duration ?? 0;
		if (this.castTarget) {
			this.castPlay(item.song);
			this.loadLyrics(item.song);
			this.persist();
			return;
		}
		invoke('player_play', { track: this.request(item) });
		this.syncNext();
		this.loadLyrics(item.song);
		this.persist();
	}

	/** Rewrite the tracks in the queue in place (same order, same playback), then save it. */
	remapSongs(change: (song: Song) => Song) {
		if (!this.queue.length) return;
		this.queue = this.queue.map((q) => ({ ...q, song: change($state.snapshot(q.song) as Song) }));
		this.persist();
	}

	private wrap(songs: Song[]): QueueItem[] {
		return songs.map((song) => ({ token: this.nextToken++, song }));
	}

	/** Tune in to an internet radio station. */
	playRadio(station: { id: string; name: string; streamUrl: string; homePageUrl?: string }) {
		this.play([{ id: `radio:${station.id}`, title: station.name, artist: t('Интернет-радио'), album: station.homePageUrl ?? '', radioUrl: station.streamUrl, duration: 0 }]);
	}

	/**
	 * Take over a queue the car played while the interface was closed (Android Auto's car mode),
	 * at the same track and second, playing or paused as it was.
	 */
	adopt(songs: (Song & { via?: Via })[], index: number, position: number, playing: boolean) {
		// Before the engine is set up (init), wait for it: init brings the saved queue back first.
		if (!this.started) {
			this.pendingAdopt = [songs, index, position, playing];
			return;
		}
		// Tracks the car mode had AudioMuse pick come with `via`: keep that label in the queue.
		const via = songs.map((s) => s.via);
		for (const s of songs) delete s.via;
		tidyArtists(songs);
		this.load(songs, index, position, playing);
		via.forEach((v, i) => {
			const q = this.queue[i];
			if (v && q) (q.auto = true), (q.via = v);
		});
		if (via.some(Boolean)) this.persist();
	}

	/** Replace the queue and start playing at `start`. */
	play(songs: Song[], start = 0, shuffled = false) {
		if (songs.length === 0) return;
		this.failed.clear();
		this.failures = 0;
		let items = this.wrap(songs);
		this.unshuffled = null;
		if (shuffled) this.shuffle = true;
		if (this.shuffle) {
			this.unshuffled = items;
			const first = shuffled ? [] : [items[start]];
			const rest = items.filter((_, i) => shuffled || i !== start);
			items = [...first, ...shuffleArray(rest)];
			start = 0;
		}
		this.queue = items;
		this.playAt(start);
	}

	playNext(songs: Song[]) {
		if (this.queue.length === 0) return this.play(songs);
		this.queue.splice(this.index + 1, 0, ...this.wrap(songs));
		this.unshuffled = null;
		this.syncNext();
		this.persist();
		app.toast(songs.length === 1 ? t('Будет играть следующим') : t('Добавлено следующими: {n}', { n: songs.length }));
	}

	enqueue(songs: Song[]) {
		if (this.queue.length === 0) return this.play(songs);
		this.queue.push(...this.wrap(songs));
		this.unshuffled = null;
		this.syncNext();
		this.persist();
		app.toast(songs.length === 1 ? t('Добавлено в очередь') : t('Добавлено в очередь: {n}', { n: songs.length }));
	}

	jump(i: number) {
		this.failures = 0;
		this.playAt(i);
	}

	toggle() {
		if (this.state === 'stopped') {
			if (this.queue.length) {
				const at = this.resumeAt;
				this.playAt(Math.max(0, this.index));
				if (at > 1) this.seek(at);
			}
		} else if (this.state === 'paused') {
			this.state = 'playing';
			this.positionAt = performance.now();
			if (this.castTarget) this.castControl('resume');
			else invoke('player_resume');
		} else {
			this.pause();
		}
		this.notifyMedia();
	}

	pause() {
		if (this.state === 'stopped' || this.state === 'paused') return;
		this.position = this.livePosition();
		this.state = 'paused';
		if (this.castTarget) this.castControl('pause');
		else invoke('player_pause');
		this.notifyMedia();
		this.onChange?.(true);
	}

	stop() {
		this.state = 'stopped';
		this.position = 0;
		if (this.castTarget) this.castControl('stop');
		else invoke('player_stop');
		this.notifyMedia();
	}

	next() {
		// A manual skip ignores "repeat one".
		const saved = this.repeat;
		if (saved === 'one') this.repeat = 'all';
		const i = this.nextIndex();
		this.repeat = saved;
		if (i === null) this.stop();
		else this.playAt(i);
	}

	previous() {
		if (this.livePosition() > 3 || this.index <= 0) this.seek(0);
		else this.playAt(this.index - 1);
	}

	seek(seconds: number) {
		if (!this.current) return;
		const target = Math.max(0, Math.min(seconds, Math.max(0, this.duration - 0.5)));
		if (this.state === 'stopped') {
			// Nothing loaded yet (a queue brought back after a restart): play will start from here.
			this.position = this.resumeAt = target;
			this.positionAt = performance.now();
			return;
		}
		this.position = target;
		this.positionAt = performance.now();
		if (this.castTarget) this.castControl('seek', target);
		else invoke('player_seek', { position: target });
		// Also moves the lock-screen progress bar (and updates Discord).
		this.notifyMedia();
		this.onChange?.();
	}

	/** Before playback starts: make play begin `position` seconds into the current track. */
	resumeFrom(position: number) {
		if (this.state !== 'stopped' || !this.current || position < 1) return;
		this.position = position;
		this.resumeAt = position;
	}

	/**
	 * Replace the queue with one saved elsewhere, positioned at `index` / `position` seconds.
	 * With `autoplay` it starts right away; otherwise the next press of play starts there.
	 */
	load(songs: Song[], index: number, position: number, autoplay = false) {
		if (!songs.length) return;
		if (this.state !== 'stopped') this.stop();
		this.failed.clear();
		this.failures = 0;
		this.unshuffled = null;
		this.queue = this.wrap(songs);
		const i = Math.max(0, Math.min(index, this.queue.length - 1));
		if (autoplay) {
			this.playAt(i);
			if (position > 1) this.seek(position);
			return;
		}
		this.index = i;
		this.duration = this.current?.duration ?? 0;
		this.position = position;
		this.resumeAt = position;
		this.loadLyrics(this.queue[i].song);
		this.persist();
		this.notifyMedia();
	}

	setVolume(volume: number) {
		settings.data.volume = Math.max(0, Math.min(1, volume));
		if (this.castTarget) this.castControl('volume', settings.data.volume);
		else settings.pushVolume();
	}

	// ---------------------------------------------------------- network speakers (DLNA)

	private static MIME: Record<string, string> = {
		flac: 'audio/flac',
		mp3: 'audio/mpeg',
		m4a: 'audio/mp4',
		alac: 'audio/mp4',
		aac: 'audio/aac',
		ogg: 'audio/ogg',
		opus: 'audio/ogg',
		wav: 'audio/wav',
		aiff: 'audio/aiff',
		aif: 'audio/aiff',
		dsf: 'audio/dsd',
		wv: 'audio/x-wavpack'
	};

	private castControl(action: string, value = 0) {
		const target = this.castTarget;
		if (target) invoke('cast_control', { id: target.id, action, value }).catch((e) => app.toast(`«${target.name}»: ${e}`, 'error'));
	}

	private async castPlay(song: Song) {
		const target = this.castTarget;
		if (!target) return;
		this.castPlayed = false;
		const v = this.variant(song);
		const url = song.radioUrl ?? v.url;
		const mime = song.radioUrl ? 'audio/mpeg' : (Player.MIME[(v.suffix || '').toLowerCase()] ?? 'audio/mpeg');
		try {
			await invoke('cast_play', {
				id: target.id,
				url,
				mime,
				title: song.title,
				artist: song.artist ?? '',
				album: song.album ?? '',
				cover: app.api?.coverUrl(song.coverArt, 600) ?? '',
				duration: song.duration ?? 0
			});
			this.notifyMedia();
		} catch (e) {
			app.toast(t('«{name}» не может это воспроизвести: {e}', { name: target.name, e }), 'error');
			this.state = 'stopped';
		}
	}

	private async castPoll() {
		const t = this.castTarget;
		if (!t) return;
		const s = await invoke<{ state: string; position: number; duration: number }>('cast_status', { id: t.id }).catch(() => null);
		if (!s || this.castTarget !== t) return;
		const wasPlaying = this.castPlayed;
		if (s.duration > 0) this.duration = s.duration;
		this.position = s.position;
		this.positionAt = performance.now();
		if (s.state === 'PLAYING') {
			this.castPlayed = true;
			this.state = 'playing';
		} else if (s.state === 'PAUSED_PLAYBACK') this.state = 'paused';
		else if (s.state === 'TRANSITIONING') this.state = 'buffering';
		else if (this.state !== 'paused') {
			// Stopped after playing: the track ended on the device, go on with the queue.
			if (wasPlaying && this.state !== 'stopped') {
				this.castPlayed = false;
				const i = this.nextIndex();
				if (i === null) this.state = 'stopped';
				else this.playAt(i);
			}
		}
		this.maybeScrobble();
	}

	/** Play on a network device, or (`null`) back on this one, continuing from the same moment. */
	async castTo(target: { id: string; name: string } | null) {
		const at = this.livePosition();
		const wasPlaying = this.playing;
		const current = this.queue[this.index];
		if (this.castTarget) {
			this.castControl('stop');
			clearInterval(this.castTimer);
		} else if (this.state !== 'stopped') {
			invoke('player_stop');
		}
		this.castTarget = target;
		if (target) {
			this.castTimer = setInterval(() => this.castPoll(), 1000);
			if (current && (wasPlaying || this.state !== 'stopped')) {
				this.state = 'loading';
				await this.castPlay(current.song);
				// Pick up where it was, once the device has started.
				if (at > 2 && !current.song.radioUrl) setTimeout(() => this.castTarget === target && this.castControl('seek', at), 1500);
			}
			app.toast(t('Играет на «{name}»', { name: target.name }));
		} else {
			this.state = 'stopped';
			this.resumeFrom(at);
			if (wasPlaying && current) this.toggle();
			app.toast(t('Играет на этом устройстве'));
		}
	}

	toggleShuffle() {
		this.shuffle = !this.shuffle;
		const current = this.queue[this.index];
		if (this.shuffle) {
			this.unshuffled = [...this.queue];
			const rest = this.queue.filter((_, i) => i !== this.index);
			this.queue = current ? [current, ...shuffleArray(rest)] : shuffleArray(rest);
			this.index = current ? 0 : -1;
		} else if (this.unshuffled) {
			this.queue = this.unshuffled;
			this.unshuffled = null;
			this.index = current ? this.queue.findIndex((q) => q.token === current.token) : -1;
		}
		this.syncNext();
		this.persist();
	}

	cycleRepeat() {
		this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
		this.syncNext();
		this.persist();
	}

	remove(i: number) {
		if (i === this.index) return;
		this.queue.splice(i, 1);
		if (i < this.index) this.index--;
		this.unshuffled = null;
		this.syncNext();
		this.persist();
	}

	move(from: number, to: number) {
		if (from === to || from < 0 || to < 0 || from >= this.queue.length || to >= this.queue.length) return;
		const current = this.queue[this.index];
		const [item] = this.queue.splice(from, 1);
		this.queue.splice(to, 0, item);
		this.index = current ? this.queue.findIndex((q) => q.token === current.token) : -1;
		this.unshuffled = null;
		this.syncNext();
		this.persist();
	}

	/** Drop everything except the track that is playing. */
	clearUpcoming() {
		const current = this.queue[this.index];
		this.queue = current ? [current] : [];
		this.index = current ? 0 : -1;
		this.unshuffled = null;
		this.syncNext();
		this.persist();
	}

	// ------------------------------------------------------------------- extras

	/** Radio from `song`: tracks that sound like it, from AudioMuse (or a labelled fallback). */
	async radio(song: Song) {
		if (!app.api) return;
		const pick = await audiomuse.similar(song, 50, 'mix', this.recentIds());
		const rest = pick.songs.filter((s) => s.id !== song.id);
		const wasShuffle = this.shuffle;
		this.shuffle = false;
		this.play([song, ...rest], 0);
		this.shuffle = wasShuffle;
		this.mark(1, pick.via);
		app.toast(
			pick.via === 'audiomuse'
				? t('Радио по треку «{title}» · AudioMuse', { title: song.title })
				: `${t('Радио по треку «{title}»', { title: song.title })}. ${fallbackNote(pick.reason)}`
		);
	}

	/** Play a mix the player picked (moods, "For you"): every track is marked with its source. */
	playPicked(songs: Song[], via: Via, shuffled = false) {
		if (!songs.length) return;
		this.play(songs, 0, shuffled);
		this.mark(0, via);
	}

	/** Mark the queue from `from` on as picked by the player. */
	private mark(from: number, via: Via) {
		for (const q of this.queue.slice(from)) (q.auto = true), (q.via = via);
		this.persist();
	}

	/** Tracks played in the last `days` days: mixes leave them out when they can. */
	recentIds(days = 3): Set<string> {
		const since = Date.now() - days * 86_400_000;
		const out = new Set<string>();
		for (const h of this.history()) if (h.at >= since) out.add(h.id);
		return out;
	}

	/** Star or unstar several tracks. */
	async starMany(songs: Song[], on: boolean) {
		const todo = songs.filter((s) => !!s.starred !== on);
		const value = on ? new Date().toISOString() : undefined;
		for (const song of todo) {
			song.starred = value;
			for (const q of this.queue) if (q.song.id === song.id) q.song.starred = value;
		}
		const ok = await app.attempt(async () => {
			await Promise.all(todo.map((s) => app.api!.star('song', s.id, on)));
			return true;
		}, t('Не удалось изменить избранное'));
		if (ok) app.toast(on ? t('В избранное: {n}', { n: songs.length }) : t('Убрано из избранного: {n}', { n: songs.length }));
	}

	/** Give a track 1–5 stars (0 clears), everywhere it appears. */
	async rate(song: Song, rating: number) {
		const value = rating || undefined;
		song.userRating = value;
		for (const q of this.queue) if (q.song.id === song.id) q.song.userRating = value;
		const ok = await app.attempt(async () => {
			await app.api!.setRating(song.id, rating);
			return true;
		}, t('Не удалось сохранить оценку'));
		if (ok) app.toast(rating ? t('Оценка: {n}{n2}', { n: '★'.repeat(rating), n2: '☆'.repeat(5 - rating) }) : t('Оценка убрана'));
	}

	async toggleStar(song: Song) {
		const on = !song.starred;
		const value = on ? new Date().toISOString() : undefined;
		song.starred = value;
		for (const q of this.queue) if (q.song.id === song.id) q.song.starred = value;
		await app.attempt(() => app.api!.star('song', song.id, on), t('Не удалось изменить избранное'));
	}

	setSleep(minutes: number | 'track' | null) {
		this.sleepUntil = null;
		this.sleepAfterTrack = false;
		if (minutes === 'track') this.sleepAfterTrack = true;
		else if (minutes) this.sleepUntil = Date.now() + minutes * 60_000;
		this.syncNext();
	}

	private albumMbids = new Map<string, string>();
	private discordTimer: ReturnType<typeof setTimeout> | undefined;

	/** Send what is playing to Discord. Debounced; the native side also rate-limits. */
	notifyDiscord() {
		clearTimeout(this.discordTimer);
		this.discordTimer = setTimeout(async () => {
			const song = this.current;
			if (!settings.data.discord.enabled || settings.data.demo) return;
			if (!song || this.state === 'stopped') return invoke('discord_update', { now: null });
			let mbid = song.albumId ? this.albumMbids.get(song.albumId) : '';
			if (mbid === undefined && song.albumId) {
				const album = await app.api?.album(song.albumId).catch(() => null);
				mbid = album?.musicBrainzId ?? '';
				this.albumMbids.set(song.albumId, mbid);
			}
			if (song !== this.current) return;
			invoke('discord_update', {
				now: {
					title: song.title,
					artist: song.artist ?? '',
					album: song.album ?? '',
					albumMbid: mbid ?? '',
					duration: this.duration || song.duration || 0,
					position: this.livePosition(),
					playing: this.state !== 'paused'
				}
			});
		}, 400);
	}

	private notifyMedia() {
		this.notifyDiscord();
		const song = this.current;
		invoke('media_update', {
			info: {
				title: song?.title ?? '',
				artist: song?.artist ?? '',
				album: song?.album ?? '',
				coverUrl: song && !settings.data.demo ? (app.api?.coverUrl(song.coverArt, 600) ?? '') : '',
				duration: this.duration,
				position: this.livePosition(),
				state: this.state === 'stopped' ? 'stopped' : this.state === 'paused' ? 'paused' : 'playing'
			}
		}).catch(() => {});
	}

	// -------------------------------------------------------------- persistence

	private persist() {
		this.schedulePrefetch();
		this.onChange?.();
		clearTimeout(this.saveTimer);
		this.saveTimer = setTimeout(() => {
			try {
				const kept = this.queue.slice(0, 1000);
				const songs = kept.map((q) => $state.snapshot(q.song));
				// Which tracks the player picked, and from where (older saves have none).
				const picked = kept.map((q) => (q.auto ? (q.via ?? 'auto') : null));
				localStorage.setItem(
					QUEUE_KEY,
					JSON.stringify({ server: app.api?.id, songs, picked, index: Math.min(this.index, songs.length - 1), repeat: this.repeat, shuffle: this.shuffle })
				);
			} catch {
				// Queue is too large for storage; it simply will not be restored.
			}
			this.saveForCar();
		}, 400);
	}

	/**
	 * Android Auto picks up from here when the car starts, even if the app isn't running then
	 * (CarMode.kt reads the file): the queue around the current track, and the position.
	 */
	private carSavedAt = 0;
	private carIndex = -1;

	private saveForCar() {
		this.carSavedAt = Date.now();
		this.carIndex = this.index;
		if (!isMobile || !app.api || !this.current || this.current.radioUrl) return;
		const from = Math.max(0, this.index - 50);
		const songs = this.queue.slice(from, from + 300).map((q) => $state.snapshot(q.song));
		const queue = JSON.stringify({ server: app.api.id, songs, index: this.index - from, position: this.livePosition() });
		invoke('car_queue_save', { queue }).catch(() => {});
	}

	/** Bring back the last queue for the server we are connected to (without starting playback). */
	restore() {
		try {
			const saved = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? 'null');
			if (!saved || saved.server !== app.api?.id || !Array.isArray(saved.songs)) return;
			tidyArtists(saved.songs);
			this.queue = this.wrap(saved.songs);
			if (Array.isArray(saved.picked))
				this.queue.forEach((q, i) => {
					const p = saved.picked[i];
					if (!p) return;
					q.auto = true;
					if (p === 'audiomuse' || p === 'fallback') q.via = p;
				});
			this.index = Math.max(0, Math.min(saved.index ?? 0, this.queue.length - 1));
			this.repeat = saved.repeat ?? 'off';
			this.shuffle = !!saved.shuffle;
			this.duration = this.current?.duration ?? 0;
			if (this.current) this.loadLyrics(this.current);
			this.schedulePrefetch();
		} catch {
			// Corrupt saved queue: start empty.
		}
	}

	reset() {
		this.stop();
		this.queue = [];
		this.index = -1;
		this.lyrics = null;
		this.lyricsFor = null;
	}

	private readHistory(): StoredHistory {
		try {
			const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? 'null');
			if (saved?.v === 2) return saved;
		} catch {
			// Damaged: start over below.
		}
		// The first version kept whole objects; move them over once.
		const fresh: StoredHistory = { v: 2, songs: {}, plays: [] };
		try {
			const old: HistoryEntry[] = JSON.parse(localStorage.getItem(OLD_HISTORY_KEY) ?? '[]');
			for (const e of old) {
				fresh.songs[e.id] ??= [e.title, e.artist, e.album, '', ''];
				fresh.plays.push([e.id, Math.round(e.at / 1000), Math.round(e.seconds)]);
			}
		} catch {
			// Nothing to move.
		}
		return fresh;
	}

	private logHistory(song: Song) {
		try {
			const h = this.readHistory();
			h.songs[song.id] = [song.title, song.artist ?? '', song.album ?? '', song.genre ?? '', song.coverArt ?? '', song.albumId ?? ''];
			h.plays.push([song.id, Math.round(Date.now() / 1000), Math.round(song.duration ?? 0)]);
			if (h.plays.length > MAX_PLAYS) {
				h.plays = h.plays.slice(-MAX_PLAYS);
				const used = new Set(h.plays.map((p) => p[0]));
				for (const id of Object.keys(h.songs)) if (!used.has(id)) delete h.songs[id];
			}
			localStorage.setItem(HISTORY_KEY, JSON.stringify(h));
			localStorage.removeItem(OLD_HISTORY_KEY);
		} catch {
			// History is a convenience; losing an entry is harmless.
		}
	}

	history(): HistoryEntry[] {
		const h = this.readHistory();
		return h.plays.map(([id, at, seconds]) => {
			const [title, artist, album, genre, coverArt, albumId] = h.songs[id] ?? ['', '', '', '', ''];
			return { id, title, artist, album, genre: genre || undefined, coverArt: coverArt || undefined, albumId: albumId || undefined, seconds, at: at * 1000 };
		});
	}
}

function shuffleArray<T>(items: T[]): T[] {
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

export const player = new Player();
