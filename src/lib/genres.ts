// Tidying the server's genre list: one tile per genre however it is spelled, and chart or
// playlist tags ("Billboard Hot 100") kept apart from real genres.

import type { Genre } from './types';

/** Joins the spellings of one genre in a route id ("Hip-Hop␟Hip Hop"). */
export const GENRE_SEP = '\u001f';

export interface MergedGenre {
	/** The most used spelling, shown as the name. */
	name: string;
	/** Every spelling, most used first: the route id is these joined by GENRE_SEP. */
	values: string[];
	songCount: number;
	albumCount: number;
}

/** "Hip-Hop", "hip hop", "HipHop" and "Hip_Hop" are the same genre; "R&B" and "RnB" too. */
export function genreKey(name: string): string {
	return name
		.toLowerCase()
		.replace(/\s*(&|'n'|’n’| n | and )\s*/g, 'n')
		.replace(/[\s\-_./]+/g, '')
		.trim();
}

/** Tags that name a chart, a year list or a playlist rather than a kind of music. */
const TAG = /\b(chart|charts|billboard|hot\s*100|top\s*\d+|officielle|single|singles|best of|\d{4}s? hits|playlist|favorites|favourites)\b/i;

export function isTag(name: string): boolean {
	return TAG.test(name);
}

/** Merged genres, most tracks first, split into real genres and other tags. */
export function mergeGenres(list: Genre[]): { genres: MergedGenre[]; tags: MergedGenre[] } {
	const map = new Map<string, MergedGenre & { counts: Map<string, number> }>();
	for (const g of list) {
		const name = g.value.trim();
		if (!name) continue;
		const key = genreKey(name) || name.toLowerCase();
		const row = map.get(key) ?? { name, values: [], songCount: 0, albumCount: 0, counts: new Map<string, number>() };
		row.counts.set(g.value, (row.counts.get(g.value) ?? 0) + (g.songCount ?? 0));
		row.songCount += g.songCount ?? 0;
		row.albumCount += g.albumCount ?? 0;
		map.set(key, row);
	}
	const all = [...map.values()].map(({ counts, ...row }) => {
		const values = [...counts].sort((a, b) => b[1] - a[1]).map(([v]) => v);
		return { ...row, name: values[0].trim(), values };
	});
	all.sort((a, b) => b.songCount - a.songCount);
	return { genres: all.filter((g) => !isTag(g.name)), tags: all.filter((g) => isTag(g.name)) };
}
