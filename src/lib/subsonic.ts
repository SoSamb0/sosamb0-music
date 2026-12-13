import { md5 } from './md5';
import { parseLrc } from './lyrics';
import { os } from './platform';
import type { Album, AlbumListType, Artist, ArtistInfo, Genre, Lyrics, MusicApi, Playlist, RadioStation, SavedQueue, Song } from './types';
import { t } from './i18n.svelte';

export interface ServerConfig {
	url: string;
	username: string;
	/** md5(password + salt). The password itself is never stored. */
	token: string;
	salt: string;
}

// The device is part of the client name, so a queue saved on the server says where it came from.
const CLIENT = { windows: 'SoSamb0 Music Windows', linux: 'SoSamb0 Music Linux', android: 'SoSamb0 Music Android' }[os];
const API_VERSION = '1.16.1';

export function makeServerConfig(url: string, username: string, password: string): ServerConfig {
	const salt = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
	let clean = url.trim().replace(/\/+$/, '');
	if (!/^https?:\/\//i.test(clean)) clean = 'http://' + clean;
	return { url: clean, username: username.trim(), token: md5(password + salt), salt };
}

export class SubsonicError extends Error {
	/** The server could not be reached at all (as opposed to refusing the request). */
	unreachable = false;
	/** Subsonic error code from the server's answer, if it gave one. */
	code?: number;
}

function list<T>(value: T[] | T | undefined): T[] {
	if (value === undefined || value === null) return [];
	return Array.isArray(value) ? value : [value];
}

/**
 * Several artists in one tag come as "A; B; C" from some files and as "A • B" from Navidrome's own
 * multi-artist tags. Show them one way everywhere: with the dot.
 */
export function tidyArtists(value: unknown): void {
	if (Array.isArray(value)) {
		for (const v of value) tidyArtists(v);
	} else if (value && typeof value === 'object') {
		const o = value as Record<string, unknown>;
		for (const key in o) {
			const v = o[key];
			if ((key === 'artist' || key === 'displayArtist' || key === 'displayAlbumArtist') && typeof v === 'string') {
				if (v.includes(';')) o[key] = v.split(/\s*;\s*/).filter(Boolean).join(' • ');
			} else if (v && typeof v === 'object') tidyArtists(v);
		}
	}
}

export class Subsonic implements MusicApi {
	readonly id: string;
	/** As the server reports it, e.g. "0.65.0 (b2debbb3)"; empty until the first answer. */
	serverVersion = '';

	constructor(private cfg: ServerConfig) {
		this.id = md5(cfg.url + '|' + cfg.username).slice(0, 10);
	}

	private query(params: Record<string, string | number | boolean | undefined | (string | number)[]>): string {
		const q = new URLSearchParams({
			u: this.cfg.username,
			t: this.cfg.token,
			s: this.cfg.salt,
			v: API_VERSION,
			c: CLIENT,
			f: 'json'
		});
		for (const [key, value] of Object.entries(params)) {
			if (value === undefined) continue;
			if (Array.isArray(value)) value.forEach((v) => q.append(key, String(v)));
			else q.set(key, String(value));
		}
		return q.toString();
	}

	private url(endpoint: string, params: Record<string, string | number | boolean | undefined | (string | number)[]> = {}) {
		return `${this.cfg.url}/rest/${endpoint}?${this.query(params)}`;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private async call(endpoint: string, params: Record<string, string | number | boolean | undefined | (string | number)[]> = {}, post = false): Promise<any> {
		let response: Response;
		try {
			// POST keeps long parameter lists (a whole queue) out of the URL.
			const body = post ? this.query(params) : '';
			response = post
				? await fetch(`${this.cfg.url}/rest/${endpoint}`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
						body,
						// Lets a queue save finish while the app closes; browsers cap such bodies at 64 KB.
						keepalive: body.length < 60_000
					})
				: await fetch(this.url(endpoint, params));
		} catch {
			const error = new SubsonicError(t('Сервер недоступен. Проверьте адрес и подключение.'));
			error.unreachable = true;
			throw error;
		}
		if (!response.ok) throw new SubsonicError(t('Сервер ответил ошибкой {status}', { status: response.status }));
		const body = (await response.json())['subsonic-response'];
		if (!body) throw new SubsonicError(t('Это не похоже на сервер Navidrome / Subsonic.'));
		if (typeof body.serverVersion === 'string') this.serverVersion = body.serverVersion;
		if (body.status !== 'ok') {
			const code = body.error?.code;
			if (code === 40 || code === 41) throw new SubsonicError(t('Неверный логин или пароль.'));
			const error = new SubsonicError(body.error?.message ?? t('Неизвестная ошибка сервера'));
			if (typeof code === 'number') error.code = code;
			throw error;
		}
		tidyArtists(body);
		return body;
	}

	async ping() {
		await this.call('ping');
	}

	/** Address and user name, for Navidrome's own (non-Subsonic) API. */
	get server() {
		return { url: this.cfg.url, username: this.cfg.username };
	}

	async song(id: string): Promise<Song> {
		return (await this.call('getSong', { id })).song;
	}

	async albumList(type: AlbumListType, size: number, offset = 0, genre?: string): Promise<Album[]> {
		const body = await this.call('getAlbumList2', { type, size, offset, genre });
		return list(body.albumList2?.album);
	}

	async album(id: string): Promise<Album> {
		const album = (await this.call('getAlbum', { id })).album;
		album.song = list(album.song);
		return album;
	}

	async artists(): Promise<Artist[]> {
		const body = await this.call('getArtists');
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return list<any>(body.artists?.index).flatMap((index) => list<Artist>(index.artist));
	}

	async artist(id: string): Promise<Artist> {
		const artist = (await this.call('getArtist', { id })).artist;
		artist.album = list(artist.album);
		return artist;
	}

	async artistInfo(id: string): Promise<ArtistInfo | null> {
		const i = (await this.call('getArtistInfo2', { id, count: 12 })).artistInfo2;
		if (!i) return null;
		// Last.fm hands out a grey star as the picture of artists it has none for.
		const image = String(i.largeImageUrl || i.mediumImageUrl || '');
		const placeholder = /2a96cbd8b46e442fc41c2b86b821562f/.test(image);
		const biography = String(i.biography ?? '')
			.replace(/<a [^>]*>.*?<\/a>\.?/gi, '')
			.replace(/<[^>]+>/g, '')
			.replace(/&quot;/g, '"')
			.replace(/&amp;/g, '&')
			.replace(/&#39;/g, "'")
			.trim();
		return { biography, image: placeholder ? '' : image, lastFmUrl: i.lastFmUrl, similar: list<Artist>(i.similarArtist).filter((a) => a.id) };
	}

	async topSongs(artist: string, count = 10): Promise<Song[]> {
		return list((await this.call('getTopSongs', { artist, count })).topSongs?.song);
	}

	async similarSongs(id: string, count = 50): Promise<Song[]> {
		return list((await this.call('getSimilarSongs2', { id, count })).similarSongs2?.song);
	}

	/** Names of the OpenSubsonic extensions the server offers (empty for plain Subsonic servers). */
	async extensions(): Promise<string[]> {
		const body = await this.call('getOpenSubsonicExtensions');
		return list<{ name?: string }>(body.openSubsonicExtensions)
			.map((e) => e.name ?? '')
			.filter(Boolean);
	}

	/**
	 * Tracks that sound like this one (OpenSubsonic `sonicSimilarity`). Navidrome only relays the
	 * question to a plugin, so on this server the answer is AudioMuse-AI's own.
	 */
	async sonicSimilar(id: string, count: number): Promise<{ song: Song; similarity: number }[]> {
		const body = await this.call('getSonicSimilarTracks', { id, count });
		return list<{ entry?: Song; similarity?: number }>(body.sonicMatch)
			.filter((m) => m.entry?.id)
			.map((m) => ({ song: m.entry!, similarity: Number(m.similarity) || 0 }));
	}

	async randomSongs(size: number, genre?: string): Promise<Song[]> {
		return list((await this.call('getRandomSongs', { size, genre })).randomSongs?.song);
	}

	async playlists(): Promise<Playlist[]> {
		return list((await this.call('getPlaylists')).playlists?.playlist);
	}

	async playlist(id: string): Promise<Playlist> {
		const playlist = (await this.call('getPlaylist', { id })).playlist;
		playlist.entry = list(playlist.entry);
		return playlist;
	}

	async createPlaylist(name: string, songIds: string[]) {
		await this.call('createPlaylist', { name, songId: songIds });
	}

	async addToPlaylist(id: string, songIds: string[]) {
		await this.call('updatePlaylist', { playlistId: id, songIdToAdd: songIds });
	}

	async removeFromPlaylist(id: string, indexes: number | number[]) {
		await this.call('updatePlaylist', { playlistId: id, songIndexToRemove: indexes });
	}

	async reorderPlaylist(id: string, songIds: string[], oldLength: number) {
		// Subsonic has no "move": remove every entry and add them back in the new order. The
		// server applies both in one request, so the playlist is never left half-written.
		await this.call('updatePlaylist', {
			playlistId: id,
			songIndexToRemove: [...Array(oldLength).keys()],
			songIdToAdd: songIds
		});
	}

	async songs(query: string, count: number, offset: number): Promise<Song[]> {
		// An empty query ("") makes Navidrome return the whole library.
		const body = await this.call('search3', {
			query: query.trim() || '""',
			songCount: count,
			songOffset: offset,
			albumCount: 0,
			artistCount: 0
		});
		return list(body.searchResult3?.song);
	}

	async writePlaylist(id: string | null, name: string, comment: string, songIds: string[]): Promise<string> {
		if (id === null) {
			const made = await this.call('createPlaylist', { name, songId: songIds }, true);
			// Servers on API 1.14+ answer with the new playlist; older ones need a look.
			id = made.playlist?.id ?? (await this.playlists()).filter((p) => p.name === name).at(-1)?.id;
			if (!id) throw new SubsonicError(t('Сервер не сообщил, какой плейлист создан'));
			await this.call('updatePlaylist', { playlistId: id, comment }, true);
			return id;
		}
		const old = (await this.playlist(id)).entry?.length ?? 0;
		// Removing every entry and adding the new list happens in one request, like reordering.
		await this.call(
			'updatePlaylist',
			{ playlistId: id, name, comment, songIndexToRemove: [...Array(old).keys()], songIdToAdd: songIds },
			true
		);
		return id;
	}

	async renamePlaylist(id: string, name: string) {
		await this.call('updatePlaylist', { playlistId: id, name });
	}

	async deletePlaylist(id: string) {
		await this.call('deletePlaylist', { id });
	}

	async starred() {
		const s = (await this.call('getStarred2')).starred2 ?? {};
		return { songs: list<Song>(s.song), albums: list<Album>(s.album), artists: list<Artist>(s.artist) };
	}

	async star(kind: 'song' | 'album' | 'artist', id: string, on: boolean) {
		const key = kind === 'song' ? 'id' : kind === 'album' ? 'albumId' : 'artistId';
		await this.call(on ? 'star' : 'unstar', { [key]: id });
	}

	async setRating(id: string, rating: number) {
		await this.call('setRating', { id, rating: Math.max(0, Math.min(5, Math.round(rating))) });
	}

	async search(query: string) {
		const r = (await this.call('search3', { query, songCount: 50, albumCount: 24, artistCount: 12 })).searchResult3 ?? {};
		return { songs: list<Song>(r.song), albums: list<Album>(r.album), artists: list<Artist>(r.artist) };
	}

	async radioStations(): Promise<RadioStation[]> {
		return list<RadioStation>((await this.call('getInternetRadioStations')).internetRadioStations?.internetRadioStation).filter((s) => s.streamUrl);
	}

	async genres(): Promise<Genre[]> {
		return list((await this.call('getGenres')).genres?.genre);
	}

	async scrobble(id: string, submission: boolean, time = Date.now()) {
		await this.call('scrobble', { id, submission, time });
	}

	async savePlayQueue(ids: string[], current: string | undefined, positionMs: number) {
		const params = { id: ids, current, position: Math.max(0, Math.round(positionMs)) };
		try {
			await this.call('savePlayQueue', params, true);
		} catch (e) {
			// Servers without form POST: a shorter queue fits in the URL.
			if (e instanceof SubsonicError && e.unreachable) throw e;
			const at = current ? Math.max(0, ids.indexOf(current)) : 0;
			const start = Math.max(0, at - 50);
			await this.call('savePlayQueue', { ...params, id: ids.slice(start, start + 150) });
		}
	}

	async playQueue(): Promise<SavedQueue | null> {
		const q = (await this.call('getPlayQueue')).playQueue;
		const songs = list<Song>(q?.entry);
		if (!q || !songs.length) return null;
		return {
			songs,
			current: q.current !== undefined ? String(q.current) : undefined,
			position: (Number(q.position) || 0) / 1000,
			changed: Date.parse(q.changed ?? '') || 0,
			changedBy: String(q.changedBy ?? '')
		};
	}

	async lyrics(song: Song): Promise<Lyrics | null> {
		// OpenSubsonic: timed lyrics embedded in the file or stored next to it.
		try {
			const body = await this.call('getLyricsBySongId', { id: song.id });
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const all = list<any>(body.lyricsList?.structuredLyrics);
			const best = all.find((l) => l.synced) ?? all[0];
			if (best) {
				const offset = (best.offset ?? 0) / 1000;
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				const lines = list<any>(best.line)
					.map((l) => ({
						time: best.synced && l.start !== undefined ? Math.max(0, l.start / 1000 + offset) : undefined,
						text: String(l.value ?? '').trim()
					}))
					.filter((l) => best.synced || l.text);
				if (lines.length) return { synced: !!best.synced, lines, source: 'server' };
			}
		} catch {
			// Older servers do not have this endpoint; fall through.
		}
		try {
			const body = await this.call('getLyrics', { artist: song.artist, title: song.title });
			const text: string | undefined = body.lyrics?.value;
			if (text?.trim()) {
				const parsed = parseLrc(text);
				return { ...parsed, source: 'server' };
			}
		} catch {
			// No lyrics on the server.
		}
		return null;
	}

	coverUrl(id: string | undefined, size = 300): string {
		if (!id) return '';
		return this.url('getCoverArt', { id, size });
	}

	streamUrl(song: Song, maxKbps?: number): string {
		// format=raw: the server sends the original file, untouched. A bitrate asks for a smaller MP3
		// (on mobile data); the player's decoder handles MP3 everywhere.
		if (maxKbps) return this.url('stream', { id: song.id, format: 'mp3', maxBitRate: maxKbps });
		return this.url('stream', { id: song.id, format: 'raw' });
	}
}
