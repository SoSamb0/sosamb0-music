// "Итоги года": a year of listening, computed from this device's play history.

import type { HistoryEntry } from './player.svelte';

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

function rank(entries: HistoryEntry[], key: (e: HistoryEntry) => string, sub: (e: HistoryEntry) => string, limit = 5): Ranked[] {
	const map = new Map<string, Ranked>();
	for (const e of entries) {
		const k = key(e);
		if (!k) continue;
		const row = map.get(k) ?? { name: k.split('\u0000')[0], sub: sub(e), plays: 0, minutes: 0, coverArt: e.coverArt };
		row.plays++;
		row.minutes += e.seconds / 60;
		if (!row.coverArt && e.coverArt) row.coverArt = e.coverArt;
		map.set(k, row);
	}
	return [...map.values()].sort((a, b) => b.plays - a.plays || b.minutes - a.minutes).slice(0, limit);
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
	if (night > 0.25) return { title: 'Ночная сова', text: 'Четверть музыки — после полуночи. Лучшие треки звучат, когда все спят.' };
	if (morning > 0.35) return { title: 'Жаворонок', text: 'Утро начинается с музыки: больше трети прослушиваний — до 11 часов.' };
	if (evening > 0.4) return { title: 'Вечерний слушатель', text: 'Главное время для музыки — вечер, когда дела позади.' };
	return { title: 'Музыка весь день', text: 'Слушаешь с утра до ночи — музыка просто всегда рядом.' };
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

	const before = new Set(all.filter((e) => e.at < start).map((e) => e.artist));
	const newArtists = before.size ? new Set(entries.map((e) => e.artist).filter((a) => a && !before.has(a))).size : 0;

	return {
		year,
		plays: entries.length,
		minutes,
		tracks: new Set(entries.map((e) => e.id)).size,
		artists: new Set(entries.map((e) => e.artist).filter(Boolean)).size,
		topTracks: rank(entries, (e) => `${e.title}\u0000${e.artist}`, (e) => e.artist),
		topArtists: rank(entries, (e) => e.artist, () => ''),
		topAlbums: rank(entries, (e) => (e.album ? `${e.album}\u0000${e.artist}` : ''), (e) => e.artist),
		topGenres: rank(entries, (e) => e.genre ?? '', () => ''),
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
