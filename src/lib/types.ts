export interface ReplayGain {
	trackGain?: number;
	albumGain?: number;
	trackPeak?: number;
	albumPeak?: number;
}

export interface Song {
	id: string;
	title: string;
	artist?: string;
	artistId?: string;
	album?: string;
	albumId?: string;
	coverArt?: string;
	duration?: number;
	track?: number;
	discNumber?: number;
	year?: number;
	genre?: string;
	suffix?: string;
	bitRate?: number;
	bitDepth?: number;
	samplingRate?: number;
	channelCount?: number;
	/** 1–5 stars given by the user (OpenSubsonic/Subsonic userRating), absent when unrated. */
	/** Internet radio: the station's stream (the "song" is the station). */
	radioUrl?: string;
	userRating?: number;
	starred?: string;
	replayGain?: ReplayGain;
	/** How many times it was played (server-wide). */
	playCount?: number;
	/** When it was last played (OpenSubsonic, ISO date). */
	played?: string;
	/** When it was added to the library (ISO date). */
	created?: string;
}

export interface Album {
	id: string;
	name: string;
	/** MusicBrainz release id (OpenSubsonic). */
	musicBrainzId?: string;
	artist?: string;
	artistId?: string;
	coverArt?: string;
	songCount?: number;
	duration?: number;
	year?: number;
	genre?: string;
	starred?: string;
	userRating?: number;
	song?: Song[];
}

export interface Artist {
	id: string;
	name: string;
	coverArt?: string;
	artistImageUrl?: string;
	albumCount?: number;
	starred?: string;
	album?: Album[];
}

export interface Playlist {
	id: string;
	name: string;
	songCount?: number;
	duration?: number;
	coverArt?: string;
	owner?: string;
	comment?: string;
	entry?: Song[];
}

export interface Genre {
	value: string;
	songCount?: number;
	albumCount?: number;
}

export interface LyricLine {
	/** Seconds from the start of the track; undefined for unsynced text. */
	time?: number;
	text: string;
	/** Word timing (enhanced LRC or a word-timed provider). `end` is known only from providers. */
	words?: LyricWord[];
	/** When the line stops being sung, if known. */
	end?: number;
	/** Background vocals sung over the line (word-timed providers). */
	bg?: { text: string; words: LyricWord[] };
}

export interface LyricWord {
	time: number;
	end?: number;
	/** The word with the space that follows it ("Hello "), or a syllable joined to the next one. */
	text: string;
}

export interface Lyrics {
	synced: boolean;
	lines: LyricLine[];
	source: 'server' | 'lrclib' | 'qobuzify';
}

export type AlbumListType = 'newest' | 'recent' | 'frequent' | 'random' | 'alphabeticalByName' | 'starred' | 'byGenre';

/** Everything the UI needs from a music server. Implemented by Subsonic and by the demo library. */
/** The play queue as last saved on the server by any device. */
export interface SavedQueue {
	songs: Song[];
	current?: string;
	/** Seconds into the current track. */
	position: number;
	/** When it was saved (ms since epoch, server clock). */
	changed: number;
	/** Client name of the device that saved it. */
	changedBy: string;
}

/** What the server knows about an artist beyond the library (from Last.fm / Spotify via Navidrome). */
export interface ArtistInfo {
	biography: string;
	image: string;
	lastFmUrl?: string;
	/** Similar artists that are in the library. */
	similar: Artist[];
}

export interface RadioStation {
	id: string;
	name: string;
	streamUrl: string;
	homePageUrl?: string;
}

export interface MusicApi {
	readonly id: string;
	ping(): Promise<void>;
	albumList(type: AlbumListType, size: number, offset?: number, genre?: string): Promise<Album[]>;
	album(id: string): Promise<Album>;
	artists(): Promise<Artist[]>;
	artist(id: string): Promise<Artist>;
	artistInfo(id: string): Promise<ArtistInfo | null>;
	topSongs(artist: string, count?: number): Promise<Song[]>;
	similarSongs(id: string, count?: number): Promise<Song[]>;
	randomSongs(size: number, genre?: string): Promise<Song[]>;
	/** One track by id. */
	song(id: string): Promise<Song>;
	/** OpenSubsonic extension names; absent on APIs that have none. */
	extensions?(): Promise<string[]>;
	/** Tracks that sound alike, with similarity 0..1 (OpenSubsonic `sonicSimilarity`). */
	sonicSimilar?(id: string, count: number): Promise<{ song: Song; similarity: number }[]>;
	playlists(): Promise<Playlist[]>;
	playlist(id: string): Promise<Playlist>;
	createPlaylist(name: string, songIds: string[]): Promise<void>;
	addToPlaylist(id: string, songIds: string[]): Promise<void>;
	/** Remove entries by their position in the playlist. */
	removeFromPlaylist(id: string, indexes: number | number[]): Promise<void>;
	deletePlaylist(id: string): Promise<void>;
	renamePlaylist(id: string, name: string): Promise<void>;
	/**
	 * Create (`id` null) or overwrite a playlist: its name, comment and whole track list in one
	 * go. Returns its id. Used by smart playlists.
	 */
	writePlaylist(id: string | null, name: string, comment: string, songIds: string[]): Promise<string>;
	/** Replace the playlist's track order. `oldLength` is the current number of entries. */
	reorderPlaylist(id: string, songIds: string[], oldLength: number): Promise<void>;
	/** All tracks of the library, or those matching `query`, a page at a time. */
	songs(query: string, count: number, offset: number): Promise<Song[]>;
	starred(): Promise<{ songs: Song[]; albums: Album[]; artists: Artist[] }>;
	star(kind: 'song' | 'album' | 'artist', id: string, on: boolean): Promise<void>;
	/** 1–5 stars, 0 removes the rating. */
	setRating(id: string, rating: number): Promise<void>;
	search(query: string): Promise<{ songs: Song[]; albums: Album[]; artists: Artist[] }>;
	genres(): Promise<Genre[]>;
	radioStations(): Promise<RadioStation[]>;
	/** `time`: when the track was played (ms since epoch), for plays sent later. */
	scrobble(id: string, submission: boolean, time?: number): Promise<void>;
	savePlayQueue(ids: string[], current: string | undefined, positionMs: number): Promise<void>;
	playQueue(): Promise<SavedQueue | null>;
	lyrics(song: Song): Promise<Lyrics | null>;
	coverUrl(id: string | undefined, size?: number): string;
	/** The original file, or (with `maxKbps`) an MP3 the server transcodes on the fly. */
	streamUrl(song: Song, maxKbps?: number): string;
}
