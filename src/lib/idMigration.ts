// After the server moves to Navidrome 0.64+ (new id format, see canonicalIds.ts), translate the
// ids this device saved before, once per server: downloads, queue, history, plays waiting to be
// sent, lyrics timing, pinned playlists. Downloaded files keep their old names on disk; the
// download list simply points the new ids at them, so nothing is fetched again.

import { canonicalCover, canonicalId, canonicalKeys, canonicalSong, usesCanonicalIds } from './canonicalIds';
import type { Song } from './types';

const doneKey = (server: string) => `lumen.canonicalIds.${server}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rewrite(key: string, change: (value: any) => any) {
	try {
		const raw = localStorage.getItem(key);
		if (raw === null) return;
		const next = change(JSON.parse(raw));
		if (next !== undefined) localStorage.setItem(key, JSON.stringify(next));
	} catch {
		// Damaged or full: that piece just keeps its old ids.
	}
}

/** [title, artist, album, genre, coverArt, albumId, …] in the history stores. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function details(d: any) {
	if (!Array.isArray(d)) return d;
	const out = [...d];
	if (typeof out[4] === 'string' && out[4]) out[4] = canonicalCover(out[4]);
	if (typeof out[5] === 'string' && out[5]) out[5] = canonicalId(out[5]);
	return out;
}

/** Translate everything saved for `server`. Exported for tests; the app calls `upgradeSavedIds`. */
export function migrateStorage(server: string) {
	rewrite('lumen.queue.v1', (q) => (q?.server === server && Array.isArray(q.songs) ? { ...q, songs: q.songs.map((s: Song) => canonicalSong(s)) } : undefined));

	rewrite('lumen.history.v2', (h) =>
		h?.v === 2
			? {
					...h,
					songs: canonicalKeys(h.songs ?? {}, details),
					plays: (h.plays ?? []).map((p: [string, number, number]) => [canonicalId(p[0]), p[1], p[2]])
				}
			: undefined
	);

	rewrite('lumen.offline.v1', (all) =>
		Array.isArray(all)
			? all.map((s) =>
					s?.server !== server
						? s
						: {
								...s,
								songs: canonicalKeys(s.songs ?? {}, (song: Song) => canonicalSong(song)),
								// eslint-disable-next-line @typescript-eslint/no-explicit-any
								collections: (s.collections ?? []).map((c: any) => ({
									...c,
									id: canonicalId(c.id),
									coverArt: c.coverArt ? canonicalCover(c.coverArt) : c.coverArt,
									songIds: (c.songIds ?? []).map(canonicalId)
								})),
								loose: (s.loose ?? []).map(canonicalId),
								// Same file on disk, now found under the new id.
								files: canonicalKeys(s.files ?? {})
							}
				)
			: undefined
	);

	rewrite(`lumen.scrobbleQueue.${server}`, (list) => (Array.isArray(list) ? list.map((p: [string, number]) => [canonicalId(p[0]), p[1]]) : undefined));

	rewrite(`lumen.serverHistory.${server}`, (c) =>
		c?.v === 1
			? { ...c, plays: (c.plays ?? []).map((p: [string, number]) => [canonicalId(p[0]), p[1]]), songs: canonicalKeys(c.songs ?? {}, details) }
			: undefined
	);

	rewrite('lumen.queueSync.sent.v1', (list) =>
		Array.isArray(list) ? list.map((s) => (s?.server === server && typeof s.current === 'string' ? { ...s, current: canonicalId(s.current) } : s)) : undefined
	);

	rewrite('lumen.smartRefreshed', (rec) => (rec && typeof rec === 'object' ? canonicalKeys(rec) : undefined));

	const prefix = 'lumen.lyricsOffset.';
	const offsets: string[] = [];
	for (let i = 0; i < localStorage.length; i++) {
		const key = localStorage.key(i);
		if (key?.startsWith(prefix)) offsets.push(key);
	}
	for (const key of offsets) {
		const id = key.slice(prefix.length);
		const next = canonicalId(id);
		if (next === id) continue;
		const value = localStorage.getItem(key);
		localStorage.removeItem(key);
		if (value !== null) localStorage.setItem(prefix + next, value);
	}
}

/**
 * Once per server, as soon as it answers: if it runs Navidrome 0.64 or later, translate saved ids
 * and refresh what is already in memory.
 */
export async function upgradeSavedIds() {
	const { app } = await import('./app.svelte');
	const api = app.api;
	if (!api || !('serverVersion' in api)) return;
	const server = api.id;
	if (localStorage.getItem(doneKey(server))) return;
	try {
		await api.ping();
	} catch {
		return; // No connection now: try again next time.
	}
	if (app.api !== api) return;
	const version = (api as { serverVersion?: string }).serverVersion;
	if (!usesCanonicalIds(version)) return;

	migrateStorage(server);

	const [{ player }, { offline }, { settings }, { serverHistory }] = await Promise.all([
		import('./player.svelte'),
		import('./offline.svelte'),
		import('./settings.svelte'),
		import('./serverHistory.svelte')
	]);
	player.remapSongs(canonicalSong);
	const pinned = settings.data.home.pinned;
	const nextPinned = pinned.map(canonicalId);
	if (nextPinned.some((id, i) => id !== pinned[i])) {
		settings.data.home.pinned = nextPinned;
		settings.save();
	}
	serverHistory.forgetLoadedCache();
	await offline.init(true);
	localStorage.setItem(doneKey(server), String(Date.now()));
}
