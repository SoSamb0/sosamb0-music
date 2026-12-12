// Play history of the whole account, from the server: Navidrome (0.64 and newer) records every
// scrobble with its time, from every device and every player. "Итоги года" merge it with this
// device's own history, so the computer and the phone show the same year.
//
// Navidrome serves that history only through its own API, which needs a sign-in with the
// password. The password is kept by the operating system (Windows Credential Manager, the
// Linux keyring, Android Keystore), never in the app's storage; the plays themselves are cached here and fetched
// incrementally.

import type { HistoryEntry } from './player.svelte';
import { Subsonic, SubsonicError } from './subsonic';
import { inTauri, invoke } from './tauri';
import { t } from './i18n.svelte';

type Status = 'off' | 'syncing' | 'ready' | 'password' | 'old' | 'error';

type Details = [title: string, artist: string, album: string, genre: string, coverArt: string, albumId: string, seconds: number];

interface Cache {
	v: 1;
	/** Newest submission time fetched, unix seconds. */
	last: number;
	/** [media file id, unix seconds] */
	plays: [string, number][];
	/** Track details; null: the track is no longer on the server. */
	songs: Record<string, Details | null>;
}

const PAGE = 1000;
/** A play logged on this device and the server's record of the same play are this close in time. */
const SAME_PLAY_SECS = 180;
const PARALLEL = 8;

export const passwordName = (serverId: string) => `navidrome-password:${serverId}`;
const cacheKey = (serverId: string) => `lumen.serverHistory.${serverId}`;

class WrongPassword extends Error {}
class TooOld extends Error {}

/**
 * Plays on the server that this device did not log, as history entries. A server play matches a
 * local one when it is the same track within a few minutes (the scrobble this device sent).
 */
export function mergeHistory(local: HistoryEntry[], plays: [string, number][], songs: Record<string, Details | null>): HistoryEntry[] {
	const mine = new Map<string, number[]>();
	for (const e of local) {
		const list = mine.get(e.id);
		const at = e.at / 1000;
		if (list) list.push(at);
		else mine.set(e.id, [at]);
	}
	const extra: HistoryEntry[] = [];
	for (const [id, t] of plays) {
		const times = mine.get(id);
		const i = times ? times.findIndex((at) => Math.abs(at - t) <= SAME_PLAY_SECS) : -1;
		if (i >= 0) {
			times!.splice(i, 1); // each local play stands for one server play
			continue;
		}
		const d = songs[id];
		if (!d) continue;
		const [title, artist, album, genre, coverArt, albumId, seconds] = d;
		extra.push({ id, title, artist, album, genre: genre || undefined, coverArt: coverArt || undefined, albumId: albumId || undefined, seconds, at: t * 1000 });
	}
	if (!extra.length) return local;
	return [...local, ...extra].sort((a, b) => a.at - b.at);
}

class ServerHistory {
	status = $state<Status>('off');
	/** What is happening or what went wrong, for the interface. */
	message = $state('');
	/** Changes whenever the cached plays do, so views recompute. */
	version = $state(0);

	private api: Subsonic | null = null;
	private jwt: string | null = null;
	private cache: Cache | null = null;
	private running: Promise<void> | null = null;

	/** Whether this server can offer it at all (a real Navidrome server, in the app). */
	available(api: unknown): api is Subsonic {
		return inTauri && api instanceof Subsonic;
	}

	/** Pick up the stored password, if any, and bring the plays up to date. */
	async refresh(api: unknown, local: HistoryEntry[]) {
		if (!this.available(api)) {
			this.status = 'off';
			return;
		}
		if (this.api !== api) {
			this.api = api;
			this.jwt = null;
			this.cache = null;
		}
		const password = await this.password();
		if (!password) {
			this.status = 'off';
			return;
		}
		await this.sync(password, local);
	}

	/** Sign in for the first time (or after the password changed). Returns an error text or null. */
	async connect(api: unknown, password: string, local: HistoryEntry[]): Promise<string | null> {
		if (!this.available(api)) return t('Нужен сервер Navidrome.');
		this.api = api;
		this.jwt = null;
		try {
			await this.login(password);
		} catch (e) {
			return e instanceof WrongPassword ? t('Неверный пароль.') : e instanceof Error ? e.message : String(e);
		}
		try {
			await invoke('secret_set', { name: passwordName(api.id), value: password });
		} catch (e) {
			return t('Не удалось сохранить пароль: {e}', { e });
		}
		await this.sync(password, local);
		return this.status === 'old' || this.status === 'error' ? this.message : null;
	}

	/** Stop using the server's history and forget the password and the cached plays. */
	async disconnect(serverId?: string) {
		const id = serverId ?? this.api?.id;
		this.jwt = null;
		this.cache = null;
		this.status = 'off';
		this.version++;
		if (!id) return;
		localStorage.removeItem(cacheKey(id));
		if (inTauri) await invoke('secret_delete', { name: passwordName(id) }).catch(() => {});
	}

	/** This device's history together with the server's plays (only this device's when off). */
	merged(local: HistoryEntry[]): HistoryEntry[] {
		if (this.status === 'off' || this.status === 'password' || this.status === 'old' || !this.cache) return local;
		return mergeHistory(local, this.cache.plays, this.cache.songs);
	}

	// ------------------------------------------------------------------ internals

	private async password(): Promise<string | null> {
		if (!this.api) return null;
		return invoke<string | null>('secret_get', { name: passwordName(this.api.id) }).catch(() => null);
	}

	private async login(password: string) {
		const { url, username } = this.api!.server;
		let response: Response;
		try {
			response = await fetch(`${url}/auth/login`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ username, password })
			});
		} catch {
			throw new Error(t('Сервер недоступен.'));
		}
		if (response.status === 401 || response.status === 403) throw new WrongPassword();
		if (!response.ok) throw new Error(t('Сервер ответил ошибкой {status}.', { status: response.status }));
		const body = await response.json().catch(() => null);
		if (!body?.token) throw new Error(t('Это не похоже на сервер Navidrome.'));
		this.jwt = body.token;
	}

	/** GET from Navidrome's own API, signing in again once if the session ran out. */
	private async get<T>(path: string, password: string): Promise<T> {
		const { url } = this.api!.server;
		for (let attempt = 0; ; attempt++) {
			if (!this.jwt) await this.login(password);
			let response: Response;
			try {
				response = await fetch(`${url}/api${path}`, { headers: { 'x-nd-authorization': `Bearer ${this.jwt}` } });
			} catch {
				throw new Error(t('Сервер недоступен.'));
			}
			if (response.status === 401 && attempt === 0) {
				this.jwt = null;
				continue;
			}
			if (response.status === 404 || response.status === 405) throw new TooOld();
			if (!response.ok) throw new Error(t('Сервер ответил ошибкой {status}.', { status: response.status }));
			return response.json();
		}
	}

	/** Drop the copy in memory so the next use reads the stored one again. */
	forgetLoadedCache() {
		this.cache = null;
	}

	private loadCache(): Cache {
		if (this.cache) return this.cache;
		try {
			const saved = JSON.parse(localStorage.getItem(cacheKey(this.api!.id)) ?? 'null');
			if (saved?.v === 1) return (this.cache = saved);
		} catch {
			// Damaged: fetch everything again.
		}
		return (this.cache = { v: 1, last: 0, plays: [], songs: {} });
	}

	private saveCache() {
		try {
			localStorage.setItem(cacheKey(this.api!.id), JSON.stringify(this.cache));
		} catch {
			// Storage full: keep it in memory for this session.
		}
	}

	private sync(password: string, local: HistoryEntry[]): Promise<void> {
		this.running ??= this.doSync(password, local).finally(() => (this.running = null));
		return this.running;
	}

	private async doSync(password: string, local: HistoryEntry[]) {
		const cache = this.loadCache();
		if (cache.plays.length) this.version++;
		this.status = 'syncing';
		this.message = t('Загружаю историю с сервера…');
		try {
			// New plays since the last time, oldest first.
			const known = new Set(cache.plays.filter((p) => p[1] === cache.last).map((p) => p[0]));
			for (let start = 0; ; start += PAGE) {
				const page = await this.get<{ mediaFileId: string; submissionTime: number }[]>(
					`/scrobble?_sort=submission_time&_order=ASC&_start=${start}&_end=${start + PAGE}&from=${cache.last}`,
					password
				);
				for (const s of page) {
					if (s.submissionTime === cache.last && known.has(s.mediaFileId)) continue;
					cache.plays.push([s.mediaFileId, s.submissionTime]);
				}
				if (page.length < PAGE) break;
			}
			cache.last = cache.plays.reduce((m, p) => Math.max(m, p[1]), cache.last);

			// Names of the tracks played elsewhere. Most are known from this device's history.
			for (const e of local) {
				if (cache.songs[e.id] === undefined && e.title) {
					cache.songs[e.id] = [e.title, e.artist, e.album, e.genre ?? '', e.coverArt ?? '', e.albumId ?? '', e.seconds];
				}
			}
			const missing = [...new Set(cache.plays.map((p) => p[0]))].filter((id) => cache.songs[id] === undefined);
			let done = 0;
			const api = this.api!;
			const worker = async () => {
				while (missing.length) {
					const id = missing.pop()!;
					try {
						const s = await api.song(id);
						cache.songs[id] = [s.title, s.artist ?? '', s.album ?? '', s.genre ?? '', s.coverArt ?? '', s.albumId ?? '', s.duration ?? 0];
					} catch (e) {
						// Unreachable: try again next time. Gone from the server: remember that.
						if (e instanceof SubsonicError && e.unreachable) throw e;
						cache.songs[id] = null;
					}
					done++;
					if (done % 25 === 0) this.message = t('Загружаю названия треков: {done} из {n}…', { done, n: done + missing.length });
				}
			};
			await Promise.all(Array.from({ length: PARALLEL }, worker));
			this.saveCache();
			this.status = 'ready';
			this.message = '';
		} catch (e) {
			this.saveCache();
			if (e instanceof WrongPassword) {
				this.status = 'password';
				this.message = t('Пароль от сервера изменился — введите новый.');
			} else if (e instanceof TooOld) {
				this.status = 'old';
				this.message = t('Для этого нужен Navidrome 0.64 или новее.');
			} else {
				this.status = 'error';
				this.message = t('{n} Показаны сохранённые данные.', { n: e instanceof Error ? e.message : e });
			}
		}
		this.version++;
	}
}

export const serverHistory = new ServerHistory();
