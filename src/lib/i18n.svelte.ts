// Interface languages.
//
// The Russian text in the code is the key: `t('Плейлисты')` shows "Playlists" in English. Values
// go in with `{name}` placeholders: `t('Плейлист «{name}» создан', { name })`. A text missing from a
// dictionary stays Russian, so nothing ever shows a bare key. `scripts/i18n-check.mjs` lists the
// texts each dictionary lacks.

import { invoke } from '@tauri-apps/api/core';
import en from './i18n/en.json';

export type Lang = 'ru' | 'en';

/** Each language under its own name, for the picker. */
export const LANGS: [Lang, string][] = [
	['ru', 'Русский'],
	['en', 'English']
];

const DICTS: Record<Exclude<Lang, 'ru'>, Record<string, string>> = { en };
const KEY = 'lumen.lang';

function initial(): Lang {
	try {
		const saved = localStorage.getItem(KEY);
		if (LANGS.some(([l]) => l === saved)) return saved as Lang;
	} catch {
		// No storage: follow the system.
	}
	const system = (typeof navigator !== 'undefined' ? navigator.language : 'ru').toLowerCase();
	if (/^(ru|be|kk|ky|uz|tg|hy|az|ka)/.test(system)) return 'ru';
	return 'en';
}

class I18n {
	lang = $state<Lang>(initial());

	/** For dates and numbers. */
	get locale(): string {
		return this.lang === 'ru' ? 'ru-RU' : 'en-GB';
	}

	set(lang: Lang) {
		this.lang = lang;
		try {
			localStorage.setItem(KEY, lang);
		} catch {
			// Not remembered: the next start follows the system again.
		}
		document.documentElement.lang = lang;
		tellNative(lang);
	}
}

/** The tray, notification, Android Auto and native error messages follow the language too (i18n.rs). */
function tellNative(lang: Lang) {
	if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) invoke('set_language', { lang }).catch(() => {});
}

export const i18n = new I18n();
if (typeof document !== 'undefined') document.documentElement.lang = i18n.lang;
tellNative(i18n.lang);

/** The text in the chosen language, with `{name}` placeholders filled in. */
export function t(ru: string, vars?: Record<string, unknown>): string {
	const lang = i18n.lang;
	let text = lang === 'ru' ? ru : (DICTS[lang][ru] ?? ru);
	if (vars) text = text.replace(/\{(\w+)\}/g, (all, name) => (name in vars ? String(vars[name]) : all));
	return text;
}

/** "5 треков" / "5 tracks": the number with the right form of the word. */
export function plural(n: number, one: string, few: string, many: string): string {
	const lang = i18n.lang;
	const forms = lang === 'ru' ? [one, few, many] : DICTS[lang][`${one}|${few}|${many}`]?.split('|');
	if (!forms) return `${n} ${slavic(n, one, few, many)}`;
	// English: "track|tracks".
	return `${n} ${n === 1 ? forms[0] : (forms[1] ?? forms[0])}`;
}

function slavic(n: number, one: string, few: string, many: string): string {
	const mod10 = n % 10;
	const mod100 = n % 100;
	return mod10 === 1 && mod100 !== 11 ? one : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
}

/** A number written for the chosen language: 12 345 / 12,345. */
export function num(n: number): string {
	return n.toLocaleString(i18n.locale);
}
