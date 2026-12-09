// Smart playlists made by the user: rules over the whole library ("rock from the 90s I have
// not played for three months", "hi-res only", ...).
//
// Each one is a real playlist on the server. Its rules live in the playlist's comment, so every
// device and every other Subsonic client sees the same playlist, and the app rewrites its tracks
// when the library or the listening changes (`smartPlaylists.svelte.ts`). Pure logic here.

import type { Song } from './types';
import { t } from './i18n.svelte';

export type Field =
	| 'genre'
	| 'artist'
	| 'album'
	| 'title'
	| 'year'
	| 'plays'
	| 'rating'
	| 'starred'
	| 'played'
	| 'added'
	| 'quality'
	| 'duration';

export interface Rule {
	field: Field;
	op: string;
	value: string | number;
}

export type Sort = 'random' | 'plays' | 'played' | 'added' | 'year' | 'rating' | 'artist';

export interface SmartRules {
	v: 1;
	/** All rules must match, or any one of them. */
	match: 'all' | 'any';
	rules: Rule[];
	sort: Sort;
	/** Most tracks in the playlist, 0 for no limit. */
	limit: number;
}

type Input = 'text' | 'number' | 'stars' | 'days' | 'minutes' | 'choice';

// The first operator of each field is the default.
type FieldDef = { label: string; ops: [string, string][]; input: Input; choices?: [string, string][]; value: string | number };

/** What the editor offers for each field (a function, so labels follow the interface language). */
export const fields = (): Record<Field, FieldDef> => ({
	genre: { label: t('Жанр'), ops: [['is', t('это')], ['not', t('не')], ['contains', t('содержит')]], input: 'text', value: '' },
	artist: { label: t('Исполнитель'), ops: [['is', t('это')], ['not', t('не')], ['contains', t('содержит')]], input: 'text', value: '' },
	album: { label: t('Альбом'), ops: [['contains', t('содержит')], ['is', t('это')], ['not', t('не')]], input: 'text', value: '' },
	title: { label: t('Название'), ops: [['contains', t('содержит')], ['not', t('не содержит')]], input: 'text', value: '' },
	year: { label: t('Год'), ops: [['gte', t('не раньше')], ['lte', t('не позже')], ['is', t('ровно')]], input: 'number', value: 2000 },
	plays: { label: t('Прослушиваний'), ops: [['gte', t('не меньше')], ['lte', t('не больше')]], input: 'number', value: 3 },
	rating: { label: t('Оценка'), ops: [['gte', t('не ниже')], ['is', t('ровно')]], input: 'stars', value: 4 },
	starred: { label: t('В избранном'), ops: [['is', '']], input: 'choice', choices: [['yes', t('да')], ['no', t('нет')]], value: 'yes' },
	played: {
		label: t('Слушал'),
		ops: [['within', t('за последние')], ['before', t('давно, больше чем')], ['never', t('ни разу')]],
		input: 'days',
		value: 90
	},
	added: { label: t('Добавлен'), ops: [['within', t('за последние')], ['before', t('раньше чем')]], input: 'days', value: 30 },
	quality: {
		label: t('Качество'),
		ops: [['is', '']],
		input: 'choice',
		choices: [['hires', t('hi-res (больше 16 бит / 48 кГц)')], ['lossless', t('без потерь')], ['lossy', t('с потерями')]],
		value: 'hires'
	},
	duration: { label: t('Длительность'), ops: [['gte', t('не меньше')], ['lte', t('не больше')]], input: 'minutes', value: 5 }
});

export const sorts = (): [Sort, string][] => [
	['random', t('Вперемешку')],
	['plays', t('Сначала самые прослушиваемые')],
	['played', t('Сначала недавно слушанные')],
	['added', t('Сначала новые в библиотеке')],
	['year', t('Сначала свежие по году')],
	['rating', t('Сначала с высокой оценкой')],
	['artist', t('По исполнителю и альбому')]
];

export const LIMITS = [25, 50, 100, 250, 500, 0];

export function defaultRule(field: Field): Rule {
	return { field, op: fields()[field].ops[0][0], value: fields()[field].value };
}

/** Ready-made starting points for the editor. */
export const templates = (): { title: string; rules: SmartRules }[] => [
	{
		title: t('Давно не слушал'),
		rules: { v: 1, match: 'all', rules: [{ field: 'plays', op: 'gte', value: 3 }, { field: 'played', op: 'before', value: 90 }], sort: 'plays', limit: 100 }
	},
	{
		title: t('Любимое за год'),
		rules: { v: 1, match: 'all', rules: [{ field: 'played', op: 'within', value: 365 }, { field: 'plays', op: 'gte', value: 3 }], sort: 'plays', limit: 100 }
	},
	{ title: t('Только hi-res'), rules: { v: 1, match: 'all', rules: [{ field: 'quality', op: 'is', value: 'hires' }], sort: 'random', limit: 250 } },
	{ title: t('Новое за месяц'), rules: { v: 1, match: 'all', rules: [{ field: 'added', op: 'within', value: 30 }], sort: 'added', limit: 0 } },
	{
		title: t('Ни разу не слушал'),
		rules: { v: 1, match: 'all', rules: [{ field: 'played', op: 'never', value: 0 }], sort: 'random', limit: 100 }
	}
];

// ------------------------------------------------------------------ stored in the comment

const MARK = 'sosamb0-smart:';

export function readRules(comment: string | undefined): SmartRules | null {
	const at = comment?.lastIndexOf(MARK) ?? -1;
	if (!comment || at < 0) return null;
	try {
		const r = JSON.parse(comment.slice(at + MARK.length).trim());
		if (r?.v !== 1 || !Array.isArray(r.rules)) return null;
		return {
			v: 1,
			match: r.match === 'any' ? 'any' : 'all',
			rules: r.rules.filter((x: Rule) => x && x.field in fields()),
			sort: sorts().some(([s]) => s === r.sort) ? r.sort : 'random',
			limit: Math.max(0, Number(r.limit) || 0)
		};
	} catch {
		return null;
	}
}

/** A comment people can read in any client, with the rules at the end for the app. */
export function writeComment(rules: SmartRules): string {
	return `${t('Умный плейлист SoSamb0 Music: {n}. Треки обновляет приложение.', { n: describe(rules) })}\n${MARK}${JSON.stringify(rules)}`;
}

export function describeRule(r: Rule): string {
	const f = fields()[r.field];
	const op = f.ops.find(([o]) => o === r.op)?.[1] ?? '';
	if (r.field === 'played' && r.op === 'never') return t('ни разу не слушал');
	let value = String(r.value);
	if (f.input === 'choice') value = f.choices?.find(([c]) => c === r.value)?.[1] ?? value;
	if (f.input === 'days') value = t('{value} дн.', { value: r.value });
	if (f.input === 'minutes') value = t('{value} мин', { value: r.value });
	if (f.input === 'stars') value = `${r.value} ★`;
	if (f.input === 'text') value = `«${r.value}»`;
	return [f.label.toLowerCase(), op, value].filter(Boolean).join(' ');
}

export function describe(rules: SmartRules): string {
	const parts = rules.rules.map(describeRule);
	const what = parts.length ? parts.join(rules.match === 'all' ? ', ' : t(' или ')) : t('вся библиотека');
	const sort = sorts().find(([s]) => s === rules.sort)?.[1].toLowerCase() ?? '';
	return `${what}; ${sort}${rules.limit ? t('; до {limit} треков', { limit: rules.limit }) : ''}`;
}

// ------------------------------------------------------------------ picking the tracks

const LOSSLESS = new Set(['flac', 'alac', 'wav', 'aif', 'aiff', 'ape', 'wv', 'tta', 'dsf', 'dff', 'shn']);
const DAY = 86_400_000;
const time = (iso?: string) => (iso ? Date.parse(iso) || 0 : 0);
const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase();

/** Plays and last play, from the server or (when it does not report them) from this device. */
export interface Listening {
	plays(s: Song): number;
	played(s: Song): number;
}

export function listening(songs: Song[], local: { id: string; at: number }[]): Listening {
	const serverCounts = songs.some((s) => s.playCount !== undefined);
	const counts = new Map<string, number>();
	const last = new Map<string, number>();
	for (const h of local) {
		counts.set(h.id, (counts.get(h.id) ?? 0) + 1);
		last.set(h.id, Math.max(last.get(h.id) ?? 0, h.at));
	}
	return {
		plays: (s) => (serverCounts ? (s.playCount ?? 0) : (counts.get(s.id) ?? 0)),
		played: (s) => Math.max(time(s.played), last.get(s.id) ?? 0)
	};
}

function quality(s: Song): 'hires' | 'lossless' | 'lossy' {
	const lossless = LOSSLESS.has(norm(s.suffix)) || (s.bitDepth ?? 0) > 0;
	if (!lossless) return 'lossy';
	return (s.bitDepth ?? 0) > 16 || (s.samplingRate ?? 0) > 48_000 ? 'hires' : 'lossless';
}

function text(have: string | undefined, r: Rule): boolean {
	const a = norm(have);
	const b = norm(String(r.value));
	if (!b) return true;
	if (r.op === 'contains') return a.includes(b);
	if (r.op === 'not') return r.field === 'title' ? !a.includes(b) : a !== b;
	return a === b;
}

function number(have: number, r: Rule): boolean {
	const v = Number(r.value) || 0;
	if (r.op === 'gte') return have >= v;
	if (r.op === 'lte') return have <= v;
	return have === v;
}

export function matches(s: Song, r: Rule, l: Listening, now: number): boolean {
	switch (r.field) {
		case 'genre':
			// Tags like "Rock; Indie" count as both genres for "is".
			if (r.op === 'is') return norm(s.genre).split(/\s*[;,/]\s*/).includes(norm(String(r.value))) || text(s.genre, r);
			return text(s.genre, r);
		case 'artist':
			return text(s.artist, r);
		case 'album':
			return text(s.album, r);
		case 'title':
			return text(s.title, r);
		case 'year':
			return !!s.year && number(s.year, r);
		case 'plays':
			return number(l.plays(s), r);
		case 'rating':
			return number(s.userRating ?? 0, r);
		case 'starred':
			return !!s.starred === (r.value === 'yes');
		case 'played': {
			const at = l.played(s);
			if (r.op === 'never') return !at && !l.plays(s);
			const recent = !!at && now - at <= (Number(r.value) || 0) * DAY;
			return r.op === 'within' ? recent : !!at && !recent;
		}
		case 'added': {
			const at = time(s.created);
			const recent = !!at && now - at <= (Number(r.value) || 0) * DAY;
			return r.op === 'within' ? recent : !!at && !recent;
		}
		case 'quality':
			return quality(s) === r.value;
		case 'duration':
			return number((s.duration ?? 0) / 60, r);
	}
	return false;
}

function shuffle<T>(list: T[]): T[] {
	for (let i = list.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[list[i], list[j]] = [list[j], list[i]];
	}
	return list;
}

/** The tracks the rules pick, in playlist order. */
export function pick(rules: SmartRules, songs: Song[], l: Listening, now = Date.now()): Song[] {
	const ok = (s: Song) =>
		!rules.rules.length || (rules.match === 'all' ? rules.rules.every((r) => matches(s, r, l, now)) : rules.rules.some((r) => matches(s, r, l, now)));
	const found = songs.filter((s) => !s.radioUrl && ok(s));
	const by = (key: (s: Song) => number) => (a: Song, b: Song) => key(b) - key(a);
	switch (rules.sort) {
		case 'random':
			shuffle(found);
			break;
		case 'plays':
			found.sort((a, b) => l.plays(b) - l.plays(a) || l.played(b) - l.played(a));
			break;
		case 'played':
			found.sort(by(l.played));
			break;
		case 'added':
			found.sort(by((s) => time(s.created)));
			break;
		case 'year':
			found.sort(by((s) => s.year ?? 0));
			break;
		case 'rating':
			found.sort((a, b) => (b.userRating ?? 0) - (a.userRating ?? 0) || l.plays(b) - l.plays(a));
			break;
		case 'artist':
			found.sort(
				(a, b) =>
					norm(a.artist).localeCompare(norm(b.artist)) ||
					(a.year ?? 0) - (b.year ?? 0) ||
					norm(a.album).localeCompare(norm(b.album)) ||
					(a.discNumber ?? 1) - (b.discNumber ?? 1) ||
					(a.track ?? 0) - (b.track ?? 0)
			);
			break;
	}
	return rules.limit ? found.slice(0, rules.limit) : found;
}
