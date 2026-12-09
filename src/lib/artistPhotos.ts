// Photos of artists the server has no picture for: looked up by name in Deezer's catalogue (through
// the app, see src-tauri/src/photos.rs), remembered on this device.

import { settings } from './settings.svelte';
import { inTauri, invoke } from './tauri';

const KEY = 'lumen.artistPhotos.v1';
/** A name Deezer did not know is asked again after a month (the catalogue grows). */
const RETRY_MISS = 30 * 86_400_000;
const PARALLEL = 3;

/** name (lowercase) → [photo URL or '' when there is none, when it was looked up] */
let cache: Record<string, [string, number]> | null = null;
const pending = new Map<string, Promise<string>>();
let running = 0;
const waiting: (() => void)[] = [];
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function load(): Record<string, [string, number]> {
	if (!cache) {
		try {
			cache = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
		} catch {
			cache = {};
		}
	}
	return cache!;
}

function save() {
	clearTimeout(saveTimer);
	saveTimer = setTimeout(() => {
		try {
			localStorage.setItem(KEY, JSON.stringify(cache));
		} catch {
			// Not remembered: looked up again next time.
		}
	}, 1000);
}

async function slot<T>(fn: () => Promise<T>): Promise<T> {
	if (running >= PARALLEL) await new Promise<void>((r) => waiting.push(r));
	running++;
	try {
		return await fn();
	} finally {
		running--;
		waiting.shift()?.();
	}
}

export function photosEnabled(): boolean {
	return inTauri && settings.data.look.artistPhotos && !settings.data.demo;
}

/** The artist's public photo URL, or '' when there is none (or lookups are off). */
export function artistPhoto(name: string): Promise<string> {
	const key = name.trim().toLowerCase();
	if (!key || !photosEnabled()) return Promise.resolve('');
	const known = load()[key];
	if (known && (known[0] || Date.now() - known[1] < RETRY_MISS)) return Promise.resolve(known[0]);
	let p = pending.get(key);
	if (!p) {
		p = slot(() => invoke<string | null>('artist_photo', { name: name.trim() }))
			.then((url) => url ?? '')
			.catch(() => '')
			.then((url) => {
				load()[key] = [url, Date.now()];
				save();
				pending.delete(key);
				return url;
			});
		pending.set(key, p);
	}
	return p;
}

/**
 * Whether a loaded image is a stand-in rather than a picture: Navidrome answers an artist without an
 * image with a plain light disc, or a grey disc with a person's silhouette. Both are colourless and
 * made of two or three flat shades, which photos and real artwork almost never are. Needs the image
 * loaded with CORS (crossorigin="anonymous"), otherwise its pixels cannot be read and it counts as a
 * real picture.
 */
export function isPlaceholder(img: HTMLImageElement): boolean {
	try {
		const n = 24;
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = n;
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) return false;
		ctx.drawImage(img, 0, 0, n, n);
		const px = ctx.getImageData(0, 0, n, n).data;
		const bins = new Array<number>(16).fill(0);
		let sum = 0;
		let sq = 0;
		let count = 0;
		let chroma = 0;
		for (let i = 0; i < px.length; i += 4) {
			if (px[i + 3] < 128) continue;
			const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
			const l = 0.299 * r + 0.587 * g + 0.114 * b;
			sum += l;
			sq += l * l;
			count++;
			chroma = Math.max(chroma, Math.max(r, g, b) - Math.min(r, g, b));
			bins[Math.min(15, Math.floor(l / 16))]++;
		}
		if (count < 8) return true;
		const mean = sum / count;
		const spread = Math.sqrt(Math.max(0, sq / count - mean * mean));
		// Nearly one flat colour across the whole image.
		if (spread < 6) return true;
		// Grey, low contrast, and almost every pixel in three shades (the disc, the figure, their
		// edge). Black-and-white photos and logos have far more contrast or more shades.
		const top3 = bins.sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
		return chroma < 10 && spread < 12 && top3 / count > 0.98;
	} catch {
		return false;
	}
}

/** "Daft Punk" → "DP", "Скриптонит" → "С", "$uicideboy$" → "U". */
export function initials(name: string): string {
	const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
	const [a = '', b = ''] = words;
	return ((a[0] ?? '') + (b[0] ?? '') || '?').toUpperCase();
}

/** A steady hue per name. */
export function nameHue(name: string): number {
	let h = 0;
	for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) % 360;
	return h;
}
