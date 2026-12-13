// AudioMuse-AI: the one door for tracks the player picks by itself.
//
// Two ways in:
// - Navidrome: the OpenSubsonic `sonicSimilarity` extension (`getSonicSimilarTracks`). Navidrome
//   only relays it to its AudioMuse plugin, so an answer there is AudioMuse's by construction. No
//   settings needed.
// - Direct: AudioMuse's own API (Settings → AudioMuse: address + token) for what Navidrome cannot
//   relay: text search, "For you", moods. AudioMuse sends no CORS headers, so the requests go
//   through Rust (`audiomuse_request`), which also holds the token.
//
// Every pick says where it came from (`via`): AudioMuse, or a labelled fallback when AudioMuse
// cannot answer (track not analysed, AudioMuse down) — never a silent switch to genre tags.

import { app } from './app.svelte';
import { drawFromPool, classifyTag, type Scored } from './audiomuse/pick';
import { settings } from './settings.svelte';
import { SubsonicError } from './subsonic';
import { invoke, inTauri } from './tauri';
import { i18n, t } from './i18n.svelte';
import type { Song } from './types';

export type Via = 'audiomuse' | 'fallback';
/** Why a pick is not AudioMuse's: it doesn't know the track, or couldn't be asked at all. */
export type Reason = 'unknown' | 'unavailable';

export interface Pick {
	songs: Song[];
	/** Closeness 0..1 per song id, when the source gives one. */
	scores: Map<string, number>;
	via: Via;
	reason?: Reason;
}

export interface Tag {
	id: string;
	label: string;
}

/** The token's name in the system's secret store (Windows Credential Manager / Android Keystore). */
export const TOKEN_SECRET = 'audiomuse-token';

/** A row of an AudioMuse answer: its id is the Navidrome song id. */
interface Row {
	item_id?: string;
	id?: string;
	title?: string;
	author?: string;
	artist?: string;
	distance?: number;
	similarity?: number;
}

const POOL = 100;
const PER_ARTIST = 3;

class AudioMuse {
	/** Navidrome relays AudioMuse (`sonicSimilarity`): 'on'; it doesn't: 'off'. */
	navidrome = $state<'unknown' | 'checking' | 'on' | 'off'>('unknown');
	/** Direct connection to AudioMuse's API. */
	direct = $state<'off' | 'checking' | 'on' | 'error'>('off');
	directError = $state('');
	/** CLAP (text search) answered with "disabled" once: hide the search mode. */
	clapOff = $state(false);

	private checkedFor = '';
	private tagCache: { moods: Tag[]; genres: Tag[] } | null = null;

	/** The demo library pretends to have AudioMuse, so the interface can be seen without a server. */
	private get demo(): boolean {
		return app.api?.id === 'demo';
	}

	get configured(): boolean {
		return this.demo || !!settings.data.audiomuse.url.trim();
	}

	/** Find out what this server offers. Cheap; run on login and when the server changes. */
	async detect(force = false) {
		const api = app.api;
		if (!api) return;
		if (!force && this.checkedFor === api.id) return;
		this.checkedFor = api.id;
		this.tagCache = null;
		this.navidrome = 'checking';
		try {
			const names = (await api.extensions?.()) ?? [];
			this.navidrome = names.includes('sonicSimilarity') && api.sonicSimilar ? 'on' : 'off';
		} catch {
			this.navidrome = 'off';
		}
		if (this.configured) await this.check();
		else this.direct = 'off';
	}

	// ------------------------------------------------------------------ direct API

	/** A request to AudioMuse's `/api/…`, through Rust. Throws an Error with a readable message. */
	async call<T = unknown>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
		if (this.demo) return demoAnswer(method, path, body) as T;
		const url = settings.data.audiomuse.url.trim().replace(/\/+$/, '');
		if (!url) throw new Error(t('AudioMuse не настроен'));
		if (!inTauri) throw new Error(t('AudioMuse доступен только в приложении'));
		try {
			return await invoke<T>('audiomuse_request', { url, method, path, body: body ?? null });
		} catch (e) {
			const code = String(e);
			if (code === 'unreachable') throw new Error(t('AudioMuse недоступен'));
			if (code === 'auth') throw new Error(t('AudioMuse не принял токен'));
			if (code === 'no-token') throw new Error(t('Не задан токен AudioMuse'));
			throw new Error(code.startsWith('http ') ? t('AudioMuse ответил ошибкой {status}', { status: code.slice(5) }) : code);
		}
	}

	/** Try the direct connection; sets `direct`. */
	async check(): Promise<boolean> {
		if (!this.configured) {
			this.direct = 'off';
			return false;
		}
		this.direct = 'checking';
		try {
			await this.call('GET', '/api/config/defaults');
			this.direct = 'on';
			this.directError = '';
			return true;
		} catch (e) {
			this.direct = 'error';
			this.directError = e instanceof Error ? e.message : String(e);
			return false;
		}
	}

	/** Full songs for AudioMuse's ids (covers, formats, stars come from the server). Misses are dropped. */
	async songs(ids: string[]): Promise<Song[]> {
		const api = app.api;
		if (!api) return [];
		const out: (Song | null)[] = new Array(ids.length).fill(null);
		let next = 0;
		const worker = async () => {
			while (next < ids.length) {
				const i = next++;
				out[i] = await api.song(ids[i]).catch(() => null);
			}
		};
		await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
		return out.filter((s): s is Song => !!s?.id);
	}

	// ------------------------------------------------------------------ similar by sound

	/**
	 * Tracks like `song`. `'mix'`: `n` tracks drawn from a bigger pool (closest more likely, at most
	 * three per artist, lately played left out when possible), so the same seed gives a different
	 * radio each time. `'list'`: the closest `n`, in order.
	 */
	async similar(song: Song, n: number, mode: 'mix' | 'list', recent: Set<string> = new Set()): Promise<Pick> {
		const api = app.api;
		if (!api) return { songs: [], scores: new Map(), via: 'fallback', reason: 'unavailable' };
		await this.detect();
		const want = mode === 'mix' ? POOL : n;
		let reason: Reason = 'unavailable';

		if (this.navidrome === 'on' && api.sonicSimilar) {
			try {
				const found = (await api.sonicSimilar(song.id, want)).filter((m) => m.song.id !== song.id);
				if (found.length) {
					const scores = new Map(found.map((m) => [m.song.id, m.similarity]));
					const pool = found.map((m) => ({ id: m.song.id, artist: m.song.artist, score: m.similarity, song: m.song }));
					const songs = mode === 'mix' ? drawFromPool(pool, n, { perArtist: PER_ARTIST, recent }).map((p) => p.song) : pool.slice(0, n).map((p) => p.song);
					return { songs, scores, via: 'audiomuse' };
				}
				reason = 'unknown';
			} catch (e) {
				reason = sonicFailure(e);
			}
		}

		if (this.direct === 'on' && reason !== 'unknown') {
			try {
				const rows = await this.call<Row[]>('GET', `/api/similar_tracks?item_id=${encodeURIComponent(song.id)}&n=${want}&eliminate_duplicates=true`);
				const pool = ranked(rows).filter((r) => r.id !== song.id);
				if (pool.length) {
					const chosen = mode === 'mix' ? drawFromPool(pool, n, { perArtist: PER_ARTIST, recent }) : pool.slice(0, n);
					return { songs: await this.songs(chosen.map((r) => r.id)), scores: new Map(pool.map((r) => [r.id, r.score])), via: 'audiomuse' };
				}
				reason = 'unknown';
			} catch (e) {
				if (/404/.test(String(e instanceof Error ? e.message : e))) reason = 'unknown';
			}
		}

		return { ...(await fallback(song, n, mode)), via: 'fallback', reason };
	}

	// ------------------------------------------------------------------ direct-only features

	/** Tracks matching a description ("calm piano for the evening"), by AudioMuse's CLAP model. */
	async textSearch(query: string, n = 60): Promise<Pick> {
		let answer: { results?: Row[] };
		try {
			answer = await this.call<{ results?: Row[] }>('POST', '/api/clap/search', { query, limit: n });
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			if (/ 400$| 503$/.test(message)) {
				this.clapOff = true;
				throw new Error(t('В AudioMuse выключен поиск по описанию (CLAP)'));
			}
			throw e;
		}
		const rows = ranked(answer.results ?? []);
		return { songs: await this.songs(rows.map((r) => r.id)), scores: new Map(rows.map((r) => [r.id, r.score])), via: 'audiomuse' };
	}

	/** A mix from the listener's play history (AudioMuse's "sonic fingerprint"), different each time. */
	async forYou(n = 50, recent: Set<string> = new Set()): Promise<Song[]> {
		const rows = await this.call<Row[]>('GET', '/api/sonic_fingerprint/generate?n=150');
		// The fingerprint answers the same way until the history changes: shuffle what it offers.
		const pool = ranked(rows).map((r) => ({ ...r, score: 0.6 }));
		return this.songs(drawFromPool(pool, n, { perArtist: PER_ARTIST, recent }).map((r) => r.id));
	}

	/** Moods and genres AudioMuse can mix (its own audio tags, not the files' genre tags). */
	async tags(): Promise<{ moods: Tag[]; genres: Tag[] }> {
		if (this.tagCache) return this.tagCache;
		const answer = await this.call<unknown>('GET', '/api/mood_centroids');
		const found = new Map<string, Tag & { row: 'mood' | 'genre' }>();
		collectStrings(answer, (s) => {
			const c = classifyTag(s, i18n.lang === 'en' ? 'en' : 'ru');
			const id = s.trim();
			if (c && !found.has(id.toLowerCase())) found.set(id.toLowerCase(), { id, label: c.label, row: c.row });
		});
		const all = [...found.values()];
		this.tagCache = {
			moods: all.filter((x) => x.row === 'mood').map(({ id, label }) => ({ id, label })),
			genres: all.filter((x) => x.row === 'genre').map(({ id, label }) => ({ id, label }))
		};
		return this.tagCache;
	}

	/**
	 * A fresh mix for a mood, optionally narrowed by a genre ("sad" + "rock"). AudioMuse's alchemy
	 * samples at temperature 1, so each start differs; if it refuses, the tags become a text query.
	 */
	async moodMix(tagIds: string[], n = 50, recent: Set<string> = new Set()): Promise<Song[]> {
		let rows: Row[];
		try {
			const answer = await this.call<{ results?: Row[] }>('POST', '/api/alchemy', {
				items: tagIds.map((id) => ({ id, type: 'mood', op: 'ADD' })),
				n: 150,
				temperature: 1
			});
			rows = answer.results ?? [];
			if (!rows.length) throw new Error('empty');
		} catch {
			const answer = await this.call<{ results?: Row[] }>('POST', '/api/clap/search', { query: `${tagIds.join(' ')} music`, limit: 150 });
			rows = answer.results ?? [];
		}
		const pool = ranked(rows);
		return this.songs(drawFromPool(pool, n, { perArtist: PER_ARTIST, recent }).map((r) => r.id));
	}
}

/** What the listener is told when a pick is not AudioMuse's. */
export function fallbackNote(reason: Reason | undefined): string {
	return reason === 'unknown' ? t('AudioMuse не знает этот трек — подобрано без AudioMuse') : t('AudioMuse недоступен — подобрано без AudioMuse');
}

/** "AudioMuse doesn't know this track" (the plugin passes on AudioMuse's 404) or "couldn't ask". */
function sonicFailure(e: unknown): Reason {
	if (e instanceof SubsonicError && e.unreachable) return 'unavailable';
	const message = e instanceof Error ? e.message : String(e);
	return /404|not found|no similar/i.test(message) ? 'unknown' : 'unavailable';
}

/** AudioMuse rows as scored candidates: its own similarity when given, otherwise by rank. */
function ranked(rows: Row[]): (Scored & { id: string })[] {
	const list = (Array.isArray(rows) ? rows : []).filter((r) => r.item_id ?? r.id);
	return list.map((r, i) => ({
		id: String(r.item_id ?? r.id),
		artist: r.author ?? r.artist,
		score: typeof r.similarity === 'number' ? Math.max(0, Math.min(1, r.similarity)) : 1 - i / Math.max(list.length, 1)
	}));
}

/** Every string and object key in a JSON answer whose shape we don't rely on. */
function collectStrings(value: unknown, visit: (s: string) => void, depth = 0) {
	if (depth > 4 || value === null || value === undefined) return;
	if (typeof value === 'string') return visit(value);
	if (Array.isArray(value)) return value.forEach((v) => collectStrings(v, visit, depth + 1));
	if (typeof value === 'object') {
		for (const [k, v] of Object.entries(value)) {
			visit(k);
			collectStrings(v, visit, depth + 1);
		}
	}
}

/** Without AudioMuse: Navidrome's similar songs (Last.fm and others), then the genre, then anything. */
async function fallback(song: Song, n: number, mode: 'mix' | 'list'): Promise<Omit<Pick, 'via'>> {
	const api = app.api!;
	const seen = new Set([song.id]);
	const out: Song[] = [];
	const add = (list: Song[]) => {
		for (const s of list) if (!seen.has(s.id) && !s.radioUrl) (seen.add(s.id), out.push(s));
	};
	add(await api.similarSongs(song.id, Math.max(n, 40)).catch(() => []));
	if (mode === 'mix' && out.length < 5 && song.genre) add(await api.randomSongs(Math.max(n, 40), song.genre).catch(() => []));
	if (mode === 'mix' && out.length < 5) add(await api.randomSongs(Math.max(n, 40)).catch(() => []));
	return { songs: out.slice(0, n), scores: new Map() };
}

/** The demo library: pretend AudioMuse answers from it. */
async function demoAnswer(method: string, path: string, body: unknown): Promise<unknown> {
	const api = app.api;
	const all = api ? await api.randomSongs(500) : [];
	const rows = (list: Song[]) => list.map((s, i) => ({ item_id: s.id, title: s.title, author: s.artist, similarity: Math.max(0.4, 0.95 - i * 0.01) }));
	await new Promise((r) => setTimeout(r, 300));
	if (path.startsWith('/api/config/defaults')) return {};
	if (path.startsWith('/api/mood_centroids')) return { sad: {}, happy: {}, chill: {}, party: {}, mellow: {}, rock: {}, electronic: {}, jazz: {}, ambient: {}, indie: {} };
	if (path.startsWith('/api/sonic_fingerprint')) return rows(all.slice(0, 150));
	if (path.startsWith('/api/clap/search') || path.startsWith('/api/alchemy')) {
		const query = JSON.stringify(body ?? '').length;
		return { results: rows(all.filter((_, i) => (i + query) % 3 === 0).slice(0, 150)) };
	}
	if (path.startsWith('/api/similar_tracks')) return rows(all.slice(0, 60));
	throw new Error(`demo: ${method} ${path}`);
}

export const audiomuse = new AudioMuse();
