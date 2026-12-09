import type { LyricLine, LyricWord, Lyrics, Song } from './types';
import { t } from './i18n.svelte';

/** Parse LRC text. Text without timestamps comes back as unsynced lines. */
export function parseLrc(text: string): { synced: boolean; lines: LyricLine[] } {
	const timed: LyricLine[] = [];
	const plain: LyricLine[] = [];
	let offset = 0;

	for (const raw of text.split(/\r?\n/)) {
		const meta = raw.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/i);
		if (meta) {
			// LRC offset is in milliseconds; positive values make lyrics appear sooner.
			offset = -Number(meta[1]) / 1000;
			continue;
		}
		const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
		const rest = raw.replace(/\[[^\]]*\]/g, '');
		const words = wordTimes(rest);
		const body = rest.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim();
		if (stamps.length === 0) {
			if (body && !/^\s*\[[a-z]+:/i.test(raw)) plain.push({ text: body });
			continue;
		}
		for (const s of stamps) {
			const fraction = s[3] ? Number(s[3]) / 10 ** s[3].length : 0;
			timed.push({ time: Number(s[1]) * 60 + Number(s[2]) + fraction, text: body, ...(words ? { words } : {}) });
		}
	}

	if (timed.length >= 2) {
		timed.sort((a, b) => a.time! - b.time!);
		return {
			synced: true,
			lines: timed.map((l) => ({
				time: Math.max(0, l.time! + offset),
				text: l.text,
				...(l.words ? { words: l.words.map((w) => ({ time: Math.max(0, w.time + offset), text: w.text })) } : {})
			}))
		};
	}
	return { synced: false, lines: plain.length ? plain : timed.map((l) => ({ text: l.text })) };
}

function stamp(m: RegExpMatchArray): number {
	const fraction = m[3] ? Number(m[3]) / 10 ** m[3].length : 0;
	return Number(m[1]) * 60 + Number(m[2]) + fraction;
}

/** "<00:12.30>Hello <00:12.80>world" → timed words; null when the line has no word timing. */
function wordTimes(text: string): { time: number; text: string }[] | null {
	const tags = [...text.matchAll(/<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g)];
	if (tags.length < 2) return null;
	const words: { time: number; text: string }[] = [];
	tags.forEach((m, i) => {
		const start = m.index! + m[0].length;
		const end = i + 1 < tags.length ? tags[i + 1].index! : text.length;
		const piece = text.slice(start, end);
		// A trailing tag only marks where the last word ends.
		if (piece.trim()) words.push({ time: stamp(m), text: piece });
		else if (words.length) words[words.length - 1].text += piece;
	});
	const lead = text.slice(0, tags[0].index!).trim();
	if (lead && words.length) words[0].text = `${lead} ${words[0].text}`;
	return words.length ? words : null;
}

/** Index of the line being sung at `position`, or -1 before the first line. */
export function activeLine(lines: LyricLine[], position: number): number {
	let lo = 0;
	let hi = lines.length - 1;
	let found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if ((lines[mid].time ?? 0) <= position) {
			found = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return found;
}

/** Look a song up on LRCLIB, a free community lyrics database. */
export async function fetchLrclib(song: Song): Promise<Lyrics | null> {
	if (!song.title || !song.artist) return null;
	const q = new URLSearchParams({ track_name: song.title, artist_name: song.artist });
	if (song.album) q.set('album_name', song.album);
	if (song.duration) q.set('duration', String(Math.round(song.duration)));
	try {
		const response = await fetch(`https://lrclib.net/api/get?${q}`);
		if (!response.ok) return null;
		const body = await response.json();
		const text: string | undefined = body.syncedLyrics || body.plainLyrics;
		if (!text) return null;
		return { ...parseLrc(text), source: 'lrclib' };
	} catch {
		return null;
	}
}

// ------------------------------------------------------------------ word-timed lyrics

interface QSyllable {
	Text: string;
	StartTime: number;
	EndTime?: number;
	IsPartOfWord?: boolean;
}

interface QPart {
	StartTime: number;
	EndTime: number;
	Syllables: QSyllable[];
}

/** Syllables to words: a syllable marked as part of a word is joined to the next one without a space. */
function qWords(part: QPart): LyricWord[] {
	return part.Syllables.map((x, i, all) => ({
		time: x.StartTime,
		end: x.EndTime,
		text: x.Text + (x.IsPartOfWord || i === all.length - 1 ? '' : ' ')
	}));
}

/**
 * Word-by-word lyrics from Qobuzify (free, no key). Its timing matches what the big streaming
 * services show; lookups are by title and artist only, so the result is checked against the
 * track's length to avoid another version (live, remix) of the same song.
 */
export async function fetchQobuzify(song: Song): Promise<Lyrics | null> {
	if (!song.title || !song.artist) return null;
	const q = new URLSearchParams({ name: song.title, artist: song.artist });
	try {
		const r = await fetch(`https://api.qobuzify.app/v2/track?${q}`, { signal: AbortSignal.timeout(8000) });
		if (!r.ok) return null;
		const body = await r.json();
		const data = body?.lyrics?.available ? body.lyrics.data : null;
		if (!data || !Array.isArray(data.Content)) return null;
		let lines: LyricLine[];
		if (data.Type === 'Line') {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			lines = data.Content.map((l: any) => ({ time: l.StartTime, end: l.EndTime, text: String(l.Text ?? '').trim() }));
		} else {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			lines = data.Content.filter((c: any) => c?.Lead?.Syllables?.length).map((c: any) => {
				const words = qWords(c.Lead);
				const line: LyricLine = { time: c.Lead.StartTime, end: c.Lead.EndTime, text: words.map((w) => w.text).join('').trim(), words };
				const bg = Array.isArray(c.Background) ? c.Background.filter((b: QPart) => b?.Syllables?.length) : [];
				if (bg.length) {
					const bw = bg.flatMap((b: QPart, i: number) => qWords(b).map((w, k, all) => (k === all.length - 1 && i < bg.length - 1 ? { ...w, text: w.text + ' ' } : w)));
					line.bg = { text: bw.map((w: LyricWord) => w.text).join('').trim(), words: bw };
				}
				return line;
			});
		}
		lines = lines.filter((l) => l.text).sort((a, b) => a.time! - b.time!);
		if (lines.length < 2) return null;
		// Another version of the song: its lyrics run past the end of ours.
		const last = lines[lines.length - 1];
		if (song.duration && (last.end ?? last.time!) > song.duration + 4) return null;
		return { synced: true, lines, source: 'qobuzify' };
	} catch {
		return null;
	}
}

/** True when at least half the lines carry word timing. */
export function hasWordTiming(l: Lyrics | null): boolean {
	return !!l?.synced && l.lines.filter((x) => x.words?.length).length * 2 >= l.lines.length;
}
