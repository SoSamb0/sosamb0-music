import { t } from './i18n.svelte';
// Lyrics translation through Google Translate's free endpoint (the one its web widget uses).
// Only the lyric lines are sent, and only when the user turns translation on.

const URL = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t';
/** Characters per request; longer lyrics go in several. */
const CHUNK = 3500;

export interface Translation {
	/** Language the lyrics were detected in ("en", "ja", …). */
	from: string;
	/** One entry per input line; '' where there was nothing to translate. */
	lines: string[];
}

export const LANGUAGES: [string, string][] = [
	['ru', 'Русский'],
	['en', 'English'],
	['uk', 'Українська'],
	['de', 'Deutsch'],
	['es', 'Español'],
	['fr', 'Français']
];

const cache = new Map<string, Promise<Translation | null>>();

async function request(text: string, target: string): Promise<{ from: string; text: string }> {
	const body = new URLSearchParams({ q: text });
	const r = await fetch(`${URL}&tl=${encodeURIComponent(target)}`, { method: 'POST', body });
	if (!r.ok) throw new Error(String(r.status));
	const data = await r.json();
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const out = (data[0] ?? []).map((s: any) => s?.[0] ?? '').join('');
	return { from: String(data[2] ?? ''), text: out };
}

/** Translate lyric lines to `target`. `key` identifies the song, so each is translated once. */
export function translateLines(key: string, lines: string[], target: string): Promise<Translation | null> {
	const id = `${key}|${target}`;
	let job = cache.get(id);
	if (!job) {
		job = run(lines, target).catch(() => null);
		cache.set(id, job);
		// A failure (offline) may succeed later.
		job.then((t) => t ?? cache.delete(id));
	}
	return job;
}

async function run(lines: string[], target: string): Promise<Translation | null> {
	// Only lines with words are sent; the rest stay empty.
	const idx = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
	if (!idx.length) return null;
	const out = lines.map(() => '');
	let from = '';
	let batch: number[] = [];
	let size = 0;
	const flush = async () => {
		if (!batch.length) return;
		const r = await request(batch.map((i) => lines[i].trim()).join('\n'), target);
		from ||= r.from;
		const got = r.text.split('\n');
		// The service keeps line breaks; if it ever merges lines, skip this batch rather than misalign.
		if (got.length === batch.length) batch.forEach((i, k) => (out[i] = got[k].trim()));
		batch = [];
		size = 0;
	};
	for (const i of idx) {
		if (size + lines[i].length > CHUNK) await flush();
		batch.push(i);
		size += lines[i].length + 1;
	}
	await flush();
	return { from, lines: out };
}

// ------------------------------------------------------------------ transliteration

/** Scripts worth spelling out in Latin letters: Japanese, Chinese, Korean. */
const NON_LATIN = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const SEP = ' \u2042 ';

export function needsRomanization(lines: string[]): boolean {
	return lines.some((l) => NON_LATIN.test(l));
}

const romanCache = new Map<string, Promise<string[] | null>>();

/**
 * Latin spelling of each line ("忘れといてよ" -> "wasure toite yo"), '' for lines that need none.
 * One request per song: lines are joined with a mark the service keeps, then split back.
 */
export function romanizeLines(key: string, lines: string[]): Promise<string[] | null> {
	let job = romanCache.get(key);
	if (!job) {
		job = romanize(lines).catch(() => null);
		romanCache.set(key, job);
		job.then((r) => r ?? romanCache.delete(key));
	}
	return job;
}

async function romanize(lines: string[]): Promise<string[] | null> {
	const idx = lines.map((l, i) => (NON_LATIN.test(l) ? i : -1)).filter((i) => i >= 0);
	if (!idx.length) return null;
	const out = lines.map(() => '');
	for (let start = 0; start < idx.length; start += 40) {
		const batch = idx.slice(start, start + 40);
		const body = new URLSearchParams({ q: batch.map((i) => lines[i].replaceAll('\u2042', ' ').trim()).join(SEP) });
		const r = await fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=rm', { method: 'POST', body });
		if (!r.ok) return null;
		const data = await r.json();
		const parts = data?.[0];
		const text: string = Array.isArray(parts) ? (parts[parts.length - 1]?.[3] ?? '') : '';
		const got = text.split('\u2042').map((t) => t.trim());
		// If the service merged lines, leave this batch out rather than misalign it.
		if (got.length === batch.length) batch.forEach((i, k) => (out[i] = got[k].charAt(0).toLowerCase() + got[k].slice(1)));
	}
	return out;
}
