import { app } from './app.svelte';
import { player } from './player.svelte';
import { offline } from './offline.svelte';
import { isMobile } from './platform';
import type { Album, Song } from './types';
import { t } from './i18n.svelte';

export interface MenuItem {
	label: string;
	icon?: string;
	action?: () => void;
	children?: MenuItem[];
	danger?: boolean;
	separator?: boolean;
}

/** What a menu is about, shown on top of the phone's menu sheet. */
export interface MenuHeader {
	title: string;
	subtitle?: string;
	/** Cover art id. */
	cover?: string;
	round?: boolean;
}

class Menu {
	items = $state<MenuItem[]>([]);
	header = $state<MenuHeader | null>(null);
	x = $state(0);
	y = $state(0);
	visible = $state(false);

	open(event: MouseEvent, items: MenuItem[], header: MenuHeader | null = null) {
		event.preventDefault();
		event.stopPropagation();
		this.items = items;
		this.header = header;
		this.x = event.clientX;
		this.y = event.clientY;
		this.visible = true;
	}

	close() {
		this.visible = false;
	}
}

export const menu = new Menu();

/** "Add to playlist" entries. `after` runs once the tracks were added. */
export function playlistItems(songs: () => Promise<Song[]> | Song[], after?: () => void): MenuItem[] {
	const add = async (id: string, name: string) => {
		const list = await songs();
		const ok = await app.attempt(async () => {
			await app.api!.addToPlaylist(id, list.map((s) => s.id));
			return true;
		});
		if (ok) {
			app.toast(list.length === 1 ? t('Добавлено в «{name}»', { name }) : t('Добавлено в «{name}»: {n}', { name, n: list.length }));
			app.refreshPlaylists();
			after?.();
		}
	};
	return [
		{
			label: t('Новый плейлист…'),
			icon: 'plus',
			action: async () => {
				const name = await app.ask(t('Название плейлиста'));
				if (!name?.trim()) return;
				const list = await songs();
				const ok = await app.attempt(async () => {
					await app.api!.createPlaylist(name.trim(), list.map((s) => s.id));
					return true;
				});
				if (ok) {
					app.toast(t('Плейлист «{n}» создан', { n: name.trim() }));
					app.refreshPlaylists();
					after?.();
				}
			}
		},
		// Not the playlist the tracks are being picked from.
		...app.playlists.filter((p) => !onPage('playlist', p.id) && !p.comment?.includes('sosamb0-smart:')).map((p) => ({ label: p.name, action: () => add(p.id, p.name) }))
	];
}

/** The sleep timer's choices; the title says what is set now. */
export function openSleepMenu(e: MouseEvent) {
	const set = (m: number | 'track' | null, label: string): MenuItem => ({
		label,
		icon: 'clock',
		action: () => {
			player.setSleep(m);
			app.toast(m === null ? t('Таймер сна выключен') : t('Таймер сна: {n}', { n: label.toLowerCase() }));
		}
	});
	const left = player.sleepUntil ? Math.max(1, Math.ceil((player.sleepUntil - Date.now()) / 60000)) : 0;
	const on = left > 0 || player.sleepAfterTrack;
	menu.open(
		e,
		[
			set(15, t('15 минут')),
			set(30, t('30 минут')),
			set(45, t('45 минут')),
			set(60, t('1 час')),
			set(90, t('1,5 часа')),
			set('track', t('До конца трека')),
			...(on ? [{ label: '', separator: true }, { ...set(null, t('Выключить таймер')), icon: 'x' }] : [])
		],
		{ title: t('Таймер сна'), subtitle: player.sleepAfterTrack ? t('Остановится в конце трека') : left ? t('Остановится через {left} мин', { left }) : t('Музыка остановится сама') }
	);
}

export const songHeader = (song: Song): MenuHeader => ({
	title: song.title,
	subtitle: [song.artist, song.album].filter(Boolean).join(' · '),
	cover: song.coverArt
});

export const albumHeader = (album: Album): MenuHeader => ({
	title: album.name,
	subtitle: [album.artist, album.year].filter(Boolean).join(' · '),
	cover: album.coverArt
});

/** Whether that page is the one on screen (not merely under the full-screen player). */
const onPage = (name: 'album' | 'artist' | 'playlist', id: string) => {
	if (app.nowPlaying) return false;
	const r = app.route;
	return r.name === name && 'id' in r && r.id === id;
};

/** "Оценить" submenu; `rate` gets 1–5, or 0 to remove the rating. */
function ratingItems(current: number | undefined, rate: (n: number) => void): MenuItem {
	return {
		label: current ? t('Оценка: {n}', { n: '★'.repeat(current) }) : t('Оценить'),
		icon: 'star',
		children: [5, 4, 3, 2, 1]
			.map((n): MenuItem => ({ label: `${'★'.repeat(n)}${'☆'.repeat(5 - n)}`, icon: current === n ? 'check' : undefined, action: () => rate(n) }))
			.concat(current ? [{ label: t('Убрать оценку'), icon: 'x', action: () => rate(0) }] : [])
	};
}

/** Open "Similar by sound" for this track: the side panel, or the player screen on a phone. */
function showSimilar(song: Song) {
	app.similarSeed = player.current?.id === song.id ? null : song;
	app.panel = 'similar';
	if (isMobile) app.nowPlaying = true;
}

export function songMenu(song: Song, extra: MenuItem[] = []): MenuItem[] {
	return [
		{ label: t('Играть следующим'), icon: 'next', action: () => player.playNext([song]) },
		{ label: t('Добавить в очередь'), icon: 'queue', action: () => player.enqueue([song]) },
		{ label: t('Радио по треку'), icon: 'radio', action: () => player.radio(song) },
		{ label: t('Похоже по звучанию'), icon: 'wave', action: () => showSimilar(song) },
		{ label: '', separator: true },
		{ label: song.starred ? t('Убрать из избранного') : t('В избранное'), icon: 'heart', action: () => player.toggleStar(song) },
		{ label: t('Добавить в плейлист'), icon: 'playlist', children: playlistItems(() => [song]) },
		ratingItems(song.userRating, (n) => player.rate(song, n)),
		...(offline.supported && !offline.done.has(song.id) ? [{ label: t('Скачать'), icon: 'download', action: () => offline.downloadSongs([song]) }] : []),
		{ label: '', separator: true },
		// Not the page that is already open.
		...(song.albumId && !onPage('album', song.albumId) ? [{ label: t('Перейти к альбому'), icon: 'album', action: () => app.go({ name: 'album', id: song.albumId! }) }] : []),
		...(song.artistId && !onPage('artist', song.artistId) ? [{ label: t('Перейти к исполнителю'), icon: 'artist', action: () => app.go({ name: 'artist', id: song.artistId! }) }] : []),
		...extra
	];
}

/** Actions for several selected tracks at once. */
export function songsMenu(songs: Song[], extra: MenuItem[] = [], after?: () => void): MenuItem[] {
	const n = songs.length;
	const then = (fn: () => unknown) => () => {
		fn();
		after?.();
	};
	return [
		{ label: t('Играть выбранные ({n})', { n }), icon: 'play', action: then(() => player.play(songs)) },
		{ label: t('Играть следующими'), icon: 'next', action: then(() => player.playNext(songs)) },
		{ label: t('Добавить в очередь'), icon: 'queue', action: then(() => player.enqueue(songs)) },
		{ label: '', separator: true },
		{ label: t('В избранное'), icon: 'heart', action: then(() => player.starMany(songs, true)) },
		{ label: t('Убрать из избранного'), icon: 'heart', action: then(() => player.starMany(songs, false)) },
		{ label: t('Добавить в плейлист'), icon: 'playlist', children: playlistItems(() => songs, after) },
		...(offline.supported ? [{ label: t('Скачать'), icon: 'download', action: then(() => offline.downloadSongs(songs)) }] : []),
		...extra
	];
}

export function albumMenu(album: Album): MenuItem[] {
	const songs = async () => album.song ?? (await app.api!.album(album.id)).song ?? [];
	return [
		{ label: t('Воспроизвести'), icon: 'play', action: async () => player.play(await songs()) },
		{ label: t('Перемешать'), icon: 'shuffle', action: async () => player.play(await songs(), 0, true) },
		{ label: t('Играть следующим'), icon: 'next', action: async () => player.playNext(await songs()) },
		{ label: t('Добавить в очередь'), icon: 'queue', action: async () => player.enqueue(await songs()) },
		{ label: '', separator: true },
		{
			label: album.starred ? t('Убрать из избранного') : t('В избранное'),
			icon: 'heart',
			action: async () => {
				const on = !album.starred;
				const ok = await app.attempt(async () => {
					await app.api!.star('album', album.id, on);
					return true;
				});
				if (ok) {
					album.starred = on ? new Date().toISOString() : undefined;
					app.toast(on ? t('Альбом в избранном') : t('Альбом убран из избранного'));
				}
			}
		},
		{ label: t('Добавить в плейлист'), icon: 'playlist', children: playlistItems(songs) },
		ratingItems(album.userRating, async (n) => {
			const ok = await app.attempt(async () => {
				await app.api!.setRating(album.id, n);
				return true;
			});
			if (ok) album.userRating = n || undefined;
		}),
		...(offline.supported
			? [{ label: t('Скачать'), icon: 'download', action: async () => offline.download({ kind: 'album', id: album.id, name: album.name, artist: album.artist, coverArt: album.coverArt }, await songs()) }]
			: []),
		...(album.artistId && !onPage('artist', album.artistId) ? [{ label: '', separator: true }, { label: t('Перейти к исполнителю'), icon: 'artist', action: () => app.go({ name: 'artist', id: album.artistId! }) }] : [])
	];
}

/** Play, queue and download actions of a playlist known only by id (the sidebar's list). */
export function playlistPlayItems(id: string, name: string): MenuItem[] {
	const songs = async () => (await app.api!.playlist(id)).entry ?? [];
	const run = (fn: (list: Song[]) => void) => async () => {
		const list = await app.attempt(songs);
		if (list?.length) fn(list);
		else if (list) app.toast(t('Плейлист пуст'));
	};
	return [
		{ label: t('Воспроизвести'), icon: 'play', action: run((l) => player.play(l)) },
		{ label: t('Перемешать'), icon: 'shuffle', action: run((l) => player.play(l, 0, true)) },
		{ label: t('Добавить в очередь'), icon: 'queue', action: run((l) => player.enqueue(l)) },
		...(offline.supported ? [{ label: t('Скачать'), icon: 'download', action: run((l) => offline.download({ kind: 'playlist', id, name }, l)) }] : []),
		{ label: '', separator: true }
	];
}
