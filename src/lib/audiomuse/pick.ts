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

/**
 * AudioMuse's tags (musicnn's, plus its six mood features) that make sense as a mood or a genre, with
 * their labels in both interface languages (this file has no imports, so no t()).
 */
// i18n-ignore-start
const TAGS: Record<string, ['mood' | 'genre', string, string]> = {
	sad: ['mood', 'Грустное', 'Sad'],
	happy: ['mood', 'Весёлое', 'Happy'],
	chill: ['mood', 'Спокойное', 'Calm'],
	chillout: ['mood', 'Чилаут', 'Chillout'],
	relaxed: ['mood', 'Расслабленное', 'Relaxed'],
	mellow: ['mood', 'Мягкое', 'Mellow'],
	beautiful: ['mood', 'Красивое', 'Beautiful'],
	party: ['mood', 'Для вечеринки', 'Party'],
	danceable: ['mood', 'Танцевальное', 'Danceable'],
	aggressive: ['mood', 'Агрессивное', 'Aggressive'],
	catchy: ['mood', 'Цепляющее', 'Catchy'],
	sexy: ['mood', 'Чувственное', 'Sensual'],
	'easy listening': ['mood', 'Лёгкое', 'Easy listening'],
	rock: ['genre', 'Рок', 'Rock'],
	'alternative rock': ['genre', 'Альтернативный рок', 'Alternative rock'],
	'classic rock': ['genre', 'Классический рок', 'Classic rock'],
	'hard rock': ['genre', 'Хард-рок', 'Hard rock'],
	'indie rock': ['genre', 'Инди-рок', 'Indie rock'],
	'progressive rock': ['genre', 'Прогрессив-рок', 'Progressive rock'],
	punk: ['genre', 'Панк', 'Punk'],
	metal: ['genre', 'Метал', 'Metal'],
	'heavy metal': ['genre', 'Хеви-метал', 'Heavy metal'],
	pop: ['genre', 'Поп', 'Pop'],
	'indie pop': ['genre', 'Инди-поп', 'Indie pop'],
	alternative: ['genre', 'Альтернатива', 'Alternative'],
	indie: ['genre', 'Инди', 'Indie'],
	electronic: ['genre', 'Электроника', 'Electronic'],
	electro: ['genre', 'Электро', 'Electro'],
	house: ['genre', 'Хаус', 'House'],
	dance: ['genre', 'Дэнс', 'Dance'],
	ambient: ['genre', 'Эмбиент', 'Ambient'],
	experimental: ['genre', 'Экспериментальное', 'Experimental'],
	'hip-hop': ['genre', 'Хип-хоп', 'Hip-hop'],
	rnb: ['genre', 'R&B', 'R&B'],
	soul: ['genre', 'Соул', 'Soul'],
	funk: ['genre', 'Фанк', 'Funk'],
	jazz: ['genre', 'Джаз', 'Jazz'],
	blues: ['genre', 'Блюз', 'Blues'],
	folk: ['genre', 'Фолк', 'Folk'],
	country: ['genre', 'Кантри', 'Country'],
	acoustic: ['genre', 'Акустика', 'Acoustic'],
	instrumental: ['genre', 'Инструментал', 'Instrumental']
};

/** Which row a tag goes in and its label; null for tags left out (decades, voices). */
export function classifyTag(tag: string, lang: 'ru' | 'en' = 'ru'): { row: 'mood' | 'genre'; label: string } | null {
	const hit = TAGS[tag.trim().toLowerCase()];
	return hit ? { row: hit[0], label: lang === 'en' ? hit[2] : hit[1] } : null;
}
