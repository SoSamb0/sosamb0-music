// Android Auto: the library on the car's screen.
//
// The car asks the phone's LibraryService (Kotlin) for the items under some id; MediaBridge passes
// the question here as a "browse:<request>:<id>" action, the answer goes back with `auto_items`.
// Picking a track arrives as "auto-play:<id>", a voice request as "auto-search:<words>".
//
// Ids: root tabs "home", "playlists", "albums", "artists"; containers "pl:<id>", "al:<id>",
// "ar:<id>", "mix:random", "mix:fav", "smart:<kind>", "dl", "q:<words>"; a track inside a
// container is "<container>|<song id>", and "<container>|*" plays it shuffled. AudioMuse's mixes
// ("am:similar", "am:foryou", "am:mood:<tag>") are picked anew each time they are played.

import { app } from './app.svelte';
import { audiomuse } from './audiomuse.svelte';
import { isAudioMusePlaylist } from './audiomuse/pick';
import { library, SMART, smartList, type SmartKind } from './library.svelte';
import { offline } from './offline.svelte';
import { player } from './player.svelte';
import { invoke } from './tauri';
import type { Album, Song } from './types';
import { t } from './i18n.svelte';

interface Item {
	id: string;
	title: string;
	subtitle?: string;
	/** http(s) picture; the phone hands it to the car. */
	art?: string;
	browsable?: boolean;
	playable?: boolean;
	/** Heading the car groups items under. */
	group?: string;
	/** Show as a grid of covers (albums) rather than a list. */
	grid?: boolean;
}

const MAX = 400;

function art(coverArt: string | undefined): string | undefined {
	const url = coverArt ? app.api?.coverUrl(coverArt, 300) : undefined;
	return url && /^https?:/.test(url) ? url : undefined;
}

const songItem = (container: string, s: Song): Item => ({
	id: `${container}|${s.id}`,
	title: s.title,
	subtitle: [s.artist, s.album].filter(Boolean).join(' — '),
	art: art(s.coverArt),
	playable: true
});

const albumItem = (a: Album, group?: string): Item => ({
	id: `al:${a.id}`,
	title: a.name,
	subtitle: a.artist,
	art: art(a.coverArt),
	browsable: true,
	grid: true,
	group
});

const shuffleItem = (container: string): Item => ({ id: `${container}|*`, title: t('Перемешать'), playable: true });

function localPlays(): Map<string, number> {
	const m = new Map<string, number>();
	for (const h of player.history()) m.set(h.id, (m.get(h.id) ?? 0) + 1);
	return m;
}

/** The tracks of a playable container, in order. */
async function songsOf(container: string): Promise<Song[]> {
	const api = app.api!;
	const [kind, ...rest] = container.split(':');
	const id = rest.join(':');
	switch (kind) {
		case 'pl':
			return (await api.playlist(id)).entry ?? [];
		case 'al':
			return (await api.album(id)).song ?? [];
		case 'mix':
			return id === 'fav' ? (await api.starred()).songs : await api.randomSongs(100);
		case 'smart': {
			const all = await library.load();
			return all ? smartList(id as SmartKind, all, 100, localPlays()) : [];
		}
		case 'dl':
			return offline.allSongs();
		case 'q':
			return (await api.search(id)).songs;
	}
	return [];
}

/** The car's "AudioMuse" group: only what AudioMuse itself can answer, nothing picked by tags. */
async function audiomuseItems(): Promise<Item[]> {
	await audiomuse.detect().catch(() => {});
	const group = 'AudioMuse';
	const items: Item[] = [];
	const seed = player.current;
	if (seed && !seed.radioUrl && (audiomuse.navidrome === 'on' || audiomuse.direct === 'on'))
		items.push({ id: 'am:similar', title: t('Похоже на «{title}»', { title: seed.title }), subtitle: t('По звучанию'), art: art(seed.coverArt), playable: true, group });
	if (audiomuse.direct !== 'on') return items;
	items.push({ id: 'am:foryou', title: t('Для вас'), subtitle: t('Микс по вашим прослушиваниям'), playable: true, group });
	const tags = await audiomuse.tags().catch(() => null);
	for (const m of tags?.moods.slice(0, 8) ?? []) items.push({ id: `am:mood:${m.id}`, title: m.label, subtitle: t('Настроение'), playable: true, group });
	return items;
}

/** Play one of AudioMuse's mixes; the phone says where the tracks came from. */
async function playAudioMuse(id: string) {
	const recent = player.recentIds();
	try {
		if (id === 'am:similar') {
			if (player.current) await player.radio(player.current);
			return;
		}
		const mood = id.startsWith('am:mood:') ? id.slice(8) : null;
		const songs = mood ? await audiomuse.moodMix([mood], 50, recent) : await audiomuse.forYou(50, recent);
		if (!songs.length) return app.toast(t('AudioMuse ничего не подобрал'), 'error');
		player.playPicked(songs, 'audiomuse');
	} catch (e) {
		app.toast(`${t('AudioMuse не ответил')}: ${(e as Error).message}`, 'error');
	}
}

async function children(parent: string): Promise<Item[]> {
	const api = app.api;
	if (!api) return [{ id: 'none', title: t('Войдите в SoSamb0 Music на телефоне') }];
	switch (parent) {
		case 'root':
			return [
				{ id: 'home', title: t('Главная'), browsable: true },
				{ id: 'playlists', title: t('Плейлисты'), browsable: true },
				{ id: 'albums', title: t('Альбомы'), browsable: true },
				{ id: 'artists', title: t('Артисты'), browsable: true }
			];
		case 'home': {
			const mixes: Item[] = [
				{ id: 'mix:random', title: t('Случайный микс'), subtitle: t('100 треков из библиотеки'), playable: true, group: t('Миксы') },
				{ id: 'mix:fav', title: t('Избранное'), playable: true, group: t('Миксы') },
				...Object.entries(SMART).map(([kind, s]) => ({ id: `smart:${kind}`, title: s.title, subtitle: s.hint, playable: true, group: t('Миксы') }))
			];
			if (offline.allSongs().length) mixes.push({ id: 'dl', title: t('Скачанное'), subtitle: t('Играет без интернета'), playable: true, group: t('Миксы') });
			const [picked, recent] = await Promise.all([audiomuseItems(), api.albumList('recent', 12).catch(() => [])]);
			return [...picked, ...mixes, ...recent.map((a) => albumItem(a, t('Недавно слушали')))];
		}
		case 'playlists':
			return (await api.playlists()).filter((p) => !isAudioMusePlaylist(p.name)).map((p) => ({
				id: `pl:${p.id}`,
				title: p.name,
				subtitle: p.songCount !== undefined ? t('Треков: {songCount}', { songCount: p.songCount }) : undefined,
				art: art(p.coverArt),
				browsable: true
			}));
		case 'albums': {
			const [recent, frequent, newest] = await Promise.all([
				api.albumList('recent', 20).catch(() => []),
				api.albumList('frequent', 20).catch(() => []),
				api.albumList('newest', 20).catch(() => [])
			]);
			return [
				...recent.map((a) => albumItem(a, t('Недавно слушали'))),
				...frequent.map((a) => albumItem(a, t('Часто слушаете'))),
				...newest.map((a) => albumItem(a, t('Новые в библиотеке')))
			];
		}
		case 'artists':
			return (await api.artists()).slice(0, MAX).map((a) => ({ id: `ar:${a.id}`, title: a.name, art: art(a.coverArt), browsable: true }));
	}
	if (parent.startsWith('ar:')) return ((await api.artist(parent.slice(3))).album ?? []).map((a) => albumItem(a));
	if (parent.startsWith('search:')) {
		const q = parent.slice(7);
		const found = await api.search(q);
		return [
			...found.songs.slice(0, 30).map((s) => ({ ...songItem(`q:${q}`, s), group: t('Треки') })),
			...found.albums.slice(0, 20).map((a) => albumItem(a, t('Альбомы')))
		];
	}
	if (/^(pl|al):/.test(parent)) {
		const songs = (await songsOf(parent)).slice(0, MAX);
		return songs.length > 1 ? [shuffleItem(parent), ...songs.map((s) => songItem(parent, s))] : songs.map((s) => songItem(parent, s));
	}
	return [];
}

async function browse(request: number, parent: string) {
	let items: Item[] = [];
	try {
		items = await children(parent);
	} catch {
		items = [{ id: 'none', title: t('Сервер недоступен'), subtitle: t('Проверьте интернет на телефоне') }];
	}
	invoke('auto_items', { request, items }).catch(() => {});
}

async function play(id: string) {
	if (id.startsWith('am:')) return playAudioMuse(id);
	const [container, pick = ''] = id.split('|');
	const songs = (await songsOf(container).catch(() => [])).filter((s) => !s.radioUrl);
	if (!songs.length) return app.toast(t('Здесь нечего играть'), 'error');
	const start = Math.max(0, songs.findIndex((s) => s.id === pick));
	player.play(songs, pick === '*' ? 0 : start, pick === '*' || container === 'mix:random');
}

/** "Play … on SoSamb0 Music": an artist, an album or a track, whichever fits the words best. */
async function search(words: string) {
	const api = app.api;
	if (!api) return;
	const q = words.trim();
	if (!q) return play('mix:random');
	const found = await api.search(q).catch(() => null);
	if (!found) return;
	const same = (name: string | undefined) => name?.trim().toLowerCase() === q.toLowerCase();
	const artist = found.artists.find((a) => same(a.name));
	if (artist) {
		const top = await api.topSongs(artist.name, 50).catch(() => []);
		if (top.length) return player.play(top);
	}
	const album = found.albums.find((a) => same(a.name));
	if (album) return play(`al:${album.id}`);
	if (found.songs.length) return player.play(found.songs);
	if (found.albums.length) return play(`al:${found.albums[0].id}`);
	// Nothing by that name: words like "calm piano" describe the sound, so ask AudioMuse.
	if (audiomuse.direct === 'on') {
		const pick = await audiomuse.textSearch(q, 50).catch(() => null);
		if (pick?.songs.length) {
			player.playPicked(pick.songs, pick.via);
			app.toast(t('«{query}» · AudioMuse', { query: q }));
		} else app.toast(pick ? t('AudioMuse ничего не нашёл по этому описанию.') : t('AudioMuse не ответил'), 'error');
	}
}

/** The car played on its own while the app was closed (CarMode.kt): carry on from there. */
function handoff(json: string) {
	try {
		const { songs, index, position, playing } = JSON.parse(json) as { songs: (Song & { via?: 'audiomuse' })[]; index: number; position: number; playing: boolean };
		if (Array.isArray(songs) && songs.length) player.adopt(songs, index, position, playing);
	} catch {
		// Malformed: keep the queue the interface restored.
	}
}

/** Handle the Android Auto actions; false for anything else. */
export function autoAction(action: string): boolean {
	if (action.startsWith('browse:')) {
		const [, request, ...parent] = action.split(':');
		browse(Number(request), parent.join(':'));
	} else if (action.startsWith('auto-play:')) play(action.slice(10));
	else if (action.startsWith('auto-search:')) search(action.slice(12));
	else if (action.startsWith('car-handoff:')) handoff(action.slice(12));
	else return false;
	return true;
}

/** Tell the phone the interface can answer the car now. */
export function initAuto() {
	invoke('auto_ready').catch(() => {});
}
