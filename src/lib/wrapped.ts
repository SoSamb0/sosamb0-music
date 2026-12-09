// "Итоги года": a year of listening, computed from the play history (this device's, merged with the
// server's record of every device when that is connected: see serverHistory.svelte.ts).

import type { HistoryEntry } from './player.svelte';
import { t } from './i18n.svelte';

export interface Ranked {
	name: string;
	sub: string;
	plays: number;
	minutes: number;
	coverArt?: string;
}

export interface YearStats {
	year: number;
	plays: number;
	minutes: number;
	tracks: number;
	artists: number;
	topTracks: Ranked[];
	topArtists: Ranked[];
	topAlbums: Ranked[];
	topGenres: Ranked[];
	/** Minutes per hour of day, 0..23. */
	byHour: number[];
	/** Minutes per month, 0..11. */
	byMonth: number[];
	busiestDay: { date: Date; minutes: number } | null;
	/** Artists first heard this year (heard before the year started: not counted). */
	newArtists: number;
	firstTrack: HistoryEntry | null;
	/** Consecutive days with music, longest run in the year. */
	streak: number;
	persona: { title: string; text: string };
}

/**
 * The artists credited on a track. Servers join several artists with "; " (Navidrome) or " / ", and
 * guests often hide in "feat."; commas and "&" are left alone, they are part of many names.
 */
export function splitArtists(artist: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const part of artist.split(/\s*;\s*|\s+•\s+|\s+\/\s+|\s+(?:feat\.?|ft\.|featuring)\s+/i)) {
		const name = part.trim();
		if (name && !seen.has(name.toLowerCase())) (seen.add(name.toLowerCase()), out.push(name));
	}
	return out;
}

const nameKey = (e: HistoryEntry) => `${e.album}\u0000${splitArtists(e.artist)[0] ?? ''}`;

/**
 * Key function for "one album, however its tracks credit artists". Plays logged before album ids
 * were kept have only the album's name: they join the album a newer play of the same name and main
 * artist names, else they group by name and main artist.
 */
export function albumKeys(entries: HistoryEntry[]): (e: HistoryEntry) => string[] {
	const ids = new Map<string, string>();
	for (const e of entries) if (e.album && e.albumId) ids.set(nameKey(e), e.albumId);
	return (e) => {
		if (!e.album) return [];
		const id = e.albumId ?? ids.get(nameKey(e));
		return [id ? `id\u0000${id}` : nameKey(e)];
	};
}

/** Artists on every track of the group ("Dr. Dre" for 2001), else the most frequent main artist. */
export function commonArtist(list: HistoryEntry[]): string {
	let common: string[] | null = null;
	for (const e of list) {
		const names = splitArtists(e.artist);
		common = common ? common.filter((a) => names.includes(a)) : names;
	}
	if (common?.length) return common.join(', ');
	const count = new Map<string, number>();
	for (const e of list) {
		const a = splitArtists(e.artist)[0];
		if (a) count.set(a, (count.get(a) ?? 0) + 1);
	}
	return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/** Plays grouped by key; a play counts once for each of its keys (each artist of a duet). */
export function groupPlays(entries: HistoryEntry[], keys: (e: HistoryEntry) => string[]): Map<string, HistoryEntry[]> {
	const map = new Map<string, HistoryEntry[]>();
	for (const e of entries) {
		for (const k of keys(e)) {
			if (!k) continue;
			const list = map.get(k);
			if (list) list.push(e);
			else map.set(k, [e]);
		}
	}
	return map;
}

export const trackKey = (e: HistoryEntry) => [`${e.title}\u0000${e.artist}`];
export const artistKeys = (e: HistoryEntry) => splitArtists(e.artist);

function rank(
	entries: HistoryEntry[],
	keys: (e: HistoryEntry) => string[],
	name: (key: string, list: HistoryEntry[]) => string,
	sub: (list: HistoryEntry[]) => string,
	limit = 5
): Ranked[] {
	return [...groupPlays(entries, keys)]
		.map(([k, list]) => ({
			name: name(k, list),
			sub: sub(list),
			plays: list.length,
			minutes: list.reduce((m, e) => m + e.seconds / 60, 0),
			coverArt: list.find((e) => e.coverArt)?.coverArt
		}))
		.sort((a, b) => b.plays - a.plays || b.minutes - a.minutes)
		.slice(0, limit);
}

const dayKey = (t: number) => {
	const d = new Date(t);
	return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

function persona(byHour: number[], total: number): { title: string; text: string } {
	const share = (from: number, to: number) => byHour.slice(from, to).reduce((s, m) => s + m, 0) / Math.max(1, total);
	const night = share(0, 5) + byHour[23] / Math.max(1, total);
	const morning = share(5, 11);
	const evening = share(18, 23);
	if (night > 0.25) return { title: t('Ночная сова'), text: t('Четверть музыки — после полуночи. Лучшие треки звучат, когда все спят.') };
	if (morning > 0.35) return { title: t('Жаворонок'), text: t('Утро начинается с музыки: больше трети прослушиваний — до 11 часов.') };
	if (evening > 0.4) return { title: t('Вечерний слушатель'), text: t('Главное время для музыки — вечер, когда дела позади.') };
	return { title: t('Музыка весь день'), text: t('Слушаешь с утра до ночи — музыка просто всегда рядом.') };
}

export function yearStats(all: HistoryEntry[], year: number): YearStats {
	const start = new Date(year, 0, 1).getTime();
	const end = new Date(year + 1, 0, 1).getTime();
	const entries = all.filter((e) => e.at >= start && e.at < end).sort((a, b) => a.at - b.at);
	const minutes = entries.reduce((s, e) => s + e.seconds, 0) / 60;

	const byHour = new Array(24).fill(0);
	const byMonth = new Array(12).fill(0);
	const days = new Map<string, number>();
	for (const e of entries) {
		const d = new Date(e.at);
		byHour[d.getHours()] += e.seconds / 60;
		byMonth[d.getMonth()] += e.seconds / 60;
		days.set(dayKey(e.at), (days.get(dayKey(e.at)) ?? 0) + e.seconds / 60);
	}
	let busiestDay: YearStats['busiestDay'] = null;
	for (const [k, m] of days) {
		if (!busiestDay || m > busiestDay.minutes) {
			const [y, mo, da] = k.split('-').map(Number);
			busiestDay = { date: new Date(y, mo, da), minutes: m };
		}
	}

	// Longest run of consecutive days with at least one play.
	let streak = 0;
	let run = 0;
	for (let t = start; t < end; t += 86_400_000) {
		if (days.has(dayKey(t + 43_200_000))) streak = Math.max(streak, ++run);
		else run = 0;
	}

	const before = new Set(all.filter((e) => e.at < start).flatMap(artistKeys));
	const newArtists = before.size ? new Set(entries.flatMap(artistKeys).filter((a) => !before.has(a))).size : 0;

	return {
		year,
		plays: entries.length,
		minutes,
		tracks: new Set(entries.map((e) => e.id)).size,
		artists: new Set(entries.flatMap(artistKeys)).size,
		topTracks: rank(entries, trackKey, (_, l) => l[0].title, (l) => l[0].artist),
		topArtists: rank(entries, artistKeys, (k) => k, () => ''),
		topAlbums: rank(entries, albumKeys(all), (_, l) => l[0].album, commonArtist),
		topGenres: rank(entries, (e) => [e.genre ?? ''], (k) => k, () => ''),
		byHour,
		byMonth,
		busiestDay,
		newArtists,
		firstTrack: entries[0] ?? null,
		streak,
		persona: persona(byHour, minutes)
	};
}

/** Years that have any plays, newest first. */
export function historyYears(all: HistoryEntry[]): number[] {
	return [...new Set(all.map((e) => new Date(e.at).getFullYear()))].sort((a, b) => b - a);
}
