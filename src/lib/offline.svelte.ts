// Albums, playlists and tracks downloaded for offline listening. The files are kept by the native
// side (src-tauri/src/offline.rs); here we remember what was downloaded (track details, which
// album or playlist they came with) so the "Загруженное" page works without the server.

import { SvelteSet } from 'svelte/reactivity';
import { app } from './app.svelte';
import { player } from './player.svelte';
import { settings } from './settings.svelte';
import { inTauri, invoke, listen } from './tauri';
import type { Song } from './types';
import { plural, t } from './i18n.svelte';

const KEY = 'lumen.offline.v1';

export interface OfflineCollection {
	kind: 'album' | 'playlist';
	id: string;
	name: string;
	artist?: string;
	coverArt?: string;
	songIds: string[];
	at: number;
}

interface Stored {
	server: string;
	songs: Record<string, Song>;
	collections: OfflineCollection[];
	/** Tracks downloaded on their own, not as part of an album or playlist. */
	loose: string[];
	/** Which file each track was downloaded as (original or a smaller MP3). */
	files?: Record<string, { cacheKey: string; suffix: string }>;
}

type OfflineEvent =
	| { type: 'done'; key: string }
	| { type: 'failed'; key: string; message: string }
	| { type: 'progress'; key: string; done: number; total: number }
	| { type: 'idle' };

class Offline {
	songs = $state<Record<string, Song>>({});
	collections = $state<OfflineCollection[]>([]);
	loose = $state<string[]>([]);
	/** Which file each track was downloaded as. */
	private files: Record<string, { cacheKey: string; suffix: string }> = {};
	/** Song ids whose file is on disk. */
	done = new SvelteSet<string>();
	/** Song ids waiting or downloading. */
	pending = new SvelteSet<string>();
	/** Bytes of the track downloading right now. */
	current = $state<{ id: string; part: number } | null>(null);
	private server = '';
	private started = false;
	/** Bumped by every init(), so an older one still waiting on disk checks gives up. */
	private generation = 0;

	/** Available here: the real app, connected to a real server. */
	get supported(): boolean {
		return inTauri && !settings.data.demo && !!app.api;
	}

	private key(song: Song) {
		const known = this.files[song.id];
		if (known) return known;
		const v = player.variant(song, 'download');
		return { cacheKey: v.cacheKey, suffix: v.suffix };
	}

	private idOfKey(key: string): string | undefined {
		const prefix = `${this.server}_`;
		// A transcoded download's key ends in "~mp3_192".
		return key.startsWith(prefix) ? key.slice(prefix.length).split('~')[0] : undefined;
	}

	/** Load what was downloaded for the connected server. Called when a connection opens. */
	async init(reload = false) {
		if (!this.started) {
			this.started = true;
			listen<OfflineEvent>('offline', (e) => this.onEvent(e));
			player.offlineFile = (song) => (this.done.has(song.id) ? (this.files[song.id] ?? null) : null);
		}
		const generation = ++this.generation;
		this.server = app.api?.id ?? '';
		this.done.clear();
		this.pending.clear();
		try {
			const all: Stored[] = JSON.parse(localStorage.getItem(KEY) ?? '[]');
			const mine = all.find((s) => s.server === this.server);
			this.songs = mine?.songs ?? {};
			this.collections = mine?.collections ?? [];
			this.loose = mine?.loose ?? [];
			this.files = mine?.files ?? {};
		} catch {
			this.songs = {};
			this.collections = [];
			this.loose = [];
			this.files = {};
		}
		const list = Object.values(this.songs);
		if (!list.length || !this.supported) return;
		// No connection to the server (plane, metro): go straight to what plays without it.
		// Not again when reloading after an id upgrade: the server has just answered.
		const api = app.api;
		if (!reload)
			api?.ping().catch(() => {
				if (app.api !== api) return;
				app.go({ name: 'downloads' });
				app.toast(t('Нет связи с сервером — открыто загруженное'));
			});
		const present = await invoke<boolean[]>('offline_contains', { items: list.map((s) => this.key(s)) }).catch(() => [] as boolean[]);
		if (generation !== this.generation) return;
		const missing: Song[] = [];
		list.forEach((s, i) => {
			if (!present?.[i]) return missing.push(s);
			this.done.add(s.id);
			// Downloads from before stream quality existed are the original files.
			this.files[s.id] ??= this.key(s);
		});
		// Downloads cut short last time carry on.
		if (missing.length) this.queue(missing);
	}

	private save() {
		try {
			const all: Stored[] = JSON.parse(localStorage.getItem(KEY) ?? '[]').filter((s: Stored) => s.server !== this.server);
			all.push({ server: this.server, songs: $state.snapshot(this.songs), collections: $state.snapshot(this.collections), loose: $state.snapshot(this.loose), files: this.files });
			localStorage.setItem(KEY, JSON.stringify(all));
		} catch {
			app.toast(t('Не хватает места, чтобы запомнить список загрузок'), 'error');
		}
	}

	private onEvent(e: OfflineEvent) {
		if (e.type === 'idle') {
			this.current = null;
			return;
		}
		const id = this.idOfKey(e.key);
		if (!id) return;
		if (e.type === 'progress') this.current = { id, part: e.total ? e.done / e.total : 0 };
		else if (e.type === 'done') {
			this.pending.delete(id);
			this.done.add(id);
			if (this.current?.id === id) this.current = null;
		} else {
			this.pending.delete(id);
			if (this.current?.id === id) this.current = null;
			const title = this.songs[id]?.title ?? t('Трек');
			app.toast(t('«{title}» не скачан: {message}', { title, message: e.message }), 'error');
		}
	}

	private queue(songs: Song[]) {
		const todo = songs.filter((s) => !this.done.has(s.id) && !this.pending.has(s.id));
		if (!todo.length) return;
		todo.forEach((s) => this.pending.add(s.id));
		// Each track in the version the download setting asks for (original or a smaller MP3).
		const versions = todo.map((s) => player.variant(s, 'download'));
		todo.forEach((s, i) => (this.files[s.id] = { cacheKey: versions[i].cacheKey, suffix: versions[i].suffix }));
		this.save();
		invoke('offline_download', {
			tracks: todo.map((s, i) => ({
				token: 0,
				url: versions[i].url,
				cacheKey: versions[i].cacheKey,
				suffix: versions[i].suffix,
				duration: s.duration ?? 0,
				albumId: s.albumId ?? '',
				replayGain: {}
			}))
		});
	}

	private remember(songs: Song[]) {
		for (const s of songs) this.songs[s.id] = $state.snapshot(s) as Song;
	}

	/** Download an album or playlist (adding tracks that appeared in it since). */
	download(collection: Omit<OfflineCollection, 'songIds' | 'at'>, songs: Song[]) {
		if (!this.supported) return app.toast(settings.data.demo ? t('В демо-режиме скачивание недоступно') : t('Скачивание работает в приложении'), 'error');
		if (!songs.length) return;
		this.remember(songs);
		const entry: OfflineCollection = { ...collection, songIds: songs.map((s) => s.id), at: Date.now() };
		this.collections = [entry, ...this.collections.filter((c) => !(c.kind === entry.kind && c.id === entry.id))];
		this.save();
		this.queue(songs);
		const left = songs.filter((s) => !this.done.has(s.id)).length;
		app.toast(left ? t('Скачиваем: {n}', { n: plural(left, 'трек', 'трека', 'треков') }) : t('Уже скачано'));
	}

	/** Download separate tracks (from a selection or a track's menu). */
	downloadSongs(songs: Song[]) {
		if (!this.supported) return app.toast(settings.data.demo ? t('В демо-режиме скачивание недоступно') : t('Скачивание работает в приложении'), 'error');
		this.remember(songs);
		this.loose = [...new Set([...this.loose, ...songs.map((s) => s.id)])];
		this.save();
		this.queue(songs);
		app.toast(songs.length === 1 ? t('Скачиваем трек') : t('Скачиваем: {n}', { n: songs.length }));
	}

	collection(kind: OfflineCollection['kind'], id: string): OfflineCollection | undefined {
		return this.collections.find((c) => c.kind === kind && c.id === id);
	}

	/** 'done', 'downloading' or 'none' for a list of tracks. */
	stateOf(ids: string[]): 'done' | 'downloading' | 'none' {
		if (!ids.length) return 'none';
		if (ids.every((id) => this.done.has(id))) return 'done';
		if (ids.some((id) => this.pending.has(id) || this.done.has(id))) return 'downloading';
		return 'none';
	}

	/** Every downloaded track, newest collection first. */
	allSongs(): Song[] {
		const order = [...this.collections.flatMap((c) => c.songIds), ...this.loose];
		return [...new Set(order)].filter((id) => this.done.has(id)).map((id) => this.songs[id]).filter(Boolean);
	}

	songsOf(c: OfflineCollection): Song[] {
		return c.songIds.map((id) => this.songs[id]).filter(Boolean);
	}

	/** Remove an album or playlist; tracks still needed by another one stay. */
	removeCollection(kind: OfflineCollection['kind'], id: string) {
		this.collections = this.collections.filter((c) => !(c.kind === kind && c.id === id));
		this.cleanup();
	}

	removeSongs(ids: string[]) {
		const drop = new Set(ids);
		this.loose = this.loose.filter((id) => !drop.has(id));
		this.collections = this.collections.map((c) => ({ ...c, songIds: c.songIds.filter((id) => !drop.has(id)) })).filter((c) => c.songIds.length);
		this.cleanup();
	}

	removeAll() {
		this.collections = [];
		this.loose = [];
		invoke('offline_cancel');
		this.cleanup();
	}

	/** Delete files no collection or loose track refers to any more. */
	private cleanup() {
		const keep = new Set([...this.collections.flatMap((c) => c.songIds), ...this.loose]);
		const gone = Object.values(this.songs).filter((s) => !keep.has(s.id));
		if (gone.length) invoke('offline_remove', { items: gone.map((s) => this.key(s)) });
		for (const s of gone) {
			delete this.files[s.id];
			delete this.songs[s.id];
			this.done.delete(s.id);
			this.pending.delete(s.id);
		}
		this.save();
	}

	async usage(): Promise<number> {
		const info = await invoke<{ bytes: number }>('offline_usage').catch(() => null);
		return info?.bytes ?? 0;
	}
}

export const offline = new Offline();
