// Pure helpers for AudioMuse-AI picks: no imports, so Node's own test runner can load this file
// (`npm test`, scripts/audiomuse-pick.test.ts).

/** A candidate track: `score` 0..1, higher = closer to what was asked for. */
export interface Scored {
	id: string;
	artist?: string;
	score: number;
}

export interface DrawOptions {
	/** At most this many tracks by one artist (relaxed when it would leave too few). */
	perArtist: number;
	/** Played lately: used only when there are not enough others. */
	recent: Set<string>;
	rand?: () => number;
}

/**
 * Pick `n` tracks from a pool, without repeats, favouring the closest ones: each draw is weighted by
 * score² (at least 0.05, so far matches still get a chance). AudioMuse answers the same question
 * the same way every time; drawing from a bigger pool makes each mix different while it stays close.
 * Result in draw order.
 */
export function drawFromPool<T extends Scored>(pool: T[], n: number, opts: DrawOptions): T[] {
	const rand = opts.rand ?? Math.random;
	const seen = new Set<string>();
	const unique = pool.filter((p) => !seen.has(p.id) && (seen.add(p.id), true));
	const fresh = unique.filter((p) => !opts.recent.has(p.id));
	// Recently played tracks only fill in when the rest can't make up the mix.
	const candidates = fresh.length >= Math.min(n, unique.length) ? fresh : unique;
	const want = Math.min(n, candidates.length);
	const floor = Math.min(want, 5);

	const draw = (cap: number): T[] => {
		const left = [...candidates];
		const perArtist = new Map<string, number>();
		const out: T[] = [];
		while (out.length < want && left.length) {
			const weights = left.map((p) => Math.max(p.score * p.score, 0.05));
			let r = rand() * weights.reduce((a, b) => a + b, 0);
			let i = 0;
			while (i < left.length - 1 && r >= weights[i]) r -= weights[i++];
			const [p] = left.splice(i, 1);
			const artist = (p.artist ?? '').toLowerCase();
			const count = perArtist.get(artist) ?? 0;
			if (artist && count >= cap) continue;
			perArtist.set(artist, count + 1);
			out.push(p);
		}
		return out;
	};

	let cap = Math.max(1, opts.perArtist);
	let out = draw(cap);
	// A small library or a one-artist pool: loosen the cap rather than return almost nothing.
	while (out.length < floor && cap < want) out = draw((cap *= 2));
	return out;
}

const FINGERPRINT_PLAYLIST = 'sonic fingerprint by audiomuse-ai';

/** A playlist AudioMuse wrote to the server itself (clustering, Per-User Sonic Fingerprint). */
export function isAudioMusePlaylist(name: string): boolean {
	const n = name.trim().toLowerCase();
	return n.endsWith('_automatic') || n === FINGERPRINT_PLAYLIST;
}

/** AudioMuse's tags (musicnn's, plus its six mood features) that make sense as a mood or a genre. */
const TAGS: Record<string, ['mood' | 'genre', string]> = {
	sad: ['mood', 'Грустное'],
	happy: ['mood', 'Весёлое'],
	chill: ['mood', 'Спокойное'],
	chillout: ['mood', 'Чилаут'],
	relaxed: ['mood', 'Расслабленное'],
	mellow: ['mood', 'Мягкое'],
	beautiful: ['mood', 'Красивое'],
	party: ['mood', 'Для вечеринки'],
	danceable: ['mood', 'Танцевальное'],
	aggressive: ['mood', 'Агрессивное'],
	catchy: ['mood', 'Цепляющее'],
	sexy: ['mood', 'Чувственное'],
	'easy listening': ['mood', 'Лёгкое'],
	rock: ['genre', 'Рок'],
	'alternative rock': ['genre', 'Альтернативный рок'],
	'classic rock': ['genre', 'Классический рок'],
	'hard rock': ['genre', 'Хард-рок'],
	'indie rock': ['genre', 'Инди-рок'],
	'progressive rock': ['genre', 'Прогрессив-рок'],
	punk: ['genre', 'Панк'],
	metal: ['genre', 'Метал'],
	'heavy metal': ['genre', 'Хеви-метал'],
	pop: ['genre', 'Поп'],
	'indie pop': ['genre', 'Инди-поп'],
	alternative: ['genre', 'Альтернатива'],
	indie: ['genre', 'Инди'],
	electronic: ['genre', 'Электроника'],
	electro: ['genre', 'Электро'],
	house: ['genre', 'Хаус'],
	dance: ['genre', 'Дэнс'],
	ambient: ['genre', 'Эмбиент'],
	experimental: ['genre', 'Экспериментальное'],
	'hip-hop': ['genre', 'Хип-хоп'],
	rnb: ['genre', 'R&B'],
	soul: ['genre', 'Соул'],
	funk: ['genre', 'Фанк'],
	jazz: ['genre', 'Джаз'],
	blues: ['genre', 'Блюз'],
	folk: ['genre', 'Фолк'],
	country: ['genre', 'Кантри'],
	acoustic: ['genre', 'Акустика'],
	instrumental: ['genre', 'Инструментал']
};

/** Which row a tag goes in and its (Russian, pass through `t()`) label; null for tags left out (decades, voices). */
export function classifyTag(tag: string): { row: 'mood' | 'genre'; label: string } | null {
	const hit = TAGS[tag.trim().toLowerCase()];
	return hit ? { row: hit[0], label: hit[1] } : null;
}
