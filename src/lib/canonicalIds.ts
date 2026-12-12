// Navidrome 0.64 re-encoded every id to one canonical shape: 22 base62 characters holding a
// 128-bit value. Ids saved on this device before the upgrade (downloads, queue, history, plays
// waiting to be sent) still carry the old shapes. The change is a fixed function of the old id
// (navidrome/navidrome db/migrations/20260720015443_uniform_canonical_ids.go), so they can be
// translated here without asking the server.

import { md5 } from './md5';
import type { Song } from './types';

/** Go's big.Int base-62 digits. */
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const MAX = (1n << 128n) - 1n;

function fromBase62(s: string): bigint | null {
	let v = 0n;
	for (const c of s) {
		const d = DIGITS.indexOf(c);
		if (d < 0) return null;
		v = v * 62n + BigInt(d);
	}
	return v;
}

/** The canonical 22-character id of a 128-bit value. */
function encode(v: bigint): string {
	let s = '';
	do {
		s = DIGITS[Number(v % 62n)] + s;
		v /= 62n;
	} while (v > 0n);
	return s.padStart(22, '0');
}

const HEX32 = /^[0-9a-fA-F]{32}$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Map any historical Navidrome id to its canonical form; anything else comes back unchanged. */
export function canonicalId(id: string): string {
	if (id.length === 22) {
		const v = fromBase62(id);
		if (v === null || v <= MAX) return id;
		// Random ids too large for 128 bits were replaced by the MD5 of the old id.
		return encode(BigInt('0x' + md5(id)));
	}
	if (HEX32.test(id)) return encode(BigInt('0x' + id));
	if (UUID.test(id)) return encode(BigInt('0x' + id.replaceAll('-', '')));
	return id;
}

/** Cover art ids embed an item id: "al-<id>_<stamp>", "mf-<id>_<stamp>", or a bare id. */
export function canonicalCover(cover: string): string {
	const m = /^([a-z]{2})-(.+)_([0-9a-f]+)$/.exec(cover);
	if (m) return `${m[1]}-${canonicalId(m[2])}_${m[3]}`;
	return canonicalId(cover);
}

function maybe<T extends string | undefined>(id: T): T {
	return (id ? canonicalId(id) : id) as T;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function people(list: any): any {
	return Array.isArray(list) ? list.map((p) => (p && typeof p.id === 'string' ? { ...p, id: canonicalId(p.id) } : p)) : list;
}

/** A saved track with every id it carries translated. */
export function canonicalSong<T extends Song>(song: T): T {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const s: any = { ...song, id: canonicalId(song.id) };
	s.albumId = maybe(s.albumId);
	s.artistId = maybe(s.artistId);
	s.parent = maybe(s.parent);
	if (s.coverArt) s.coverArt = canonicalCover(s.coverArt);
	s.artists = people(s.artists);
	s.albumArtists = people(s.albumArtists);
	return s;
}

/** Re-key a record by translated ids. */
export function canonicalKeys<V>(rec: Record<string, V>, value: (v: V) => V = (v) => v): Record<string, V> {
	const out: Record<string, V> = {};
	for (const [k, v] of Object.entries(rec)) out[canonicalId(k)] = value(v);
	return out;
}

/** "0.65.0 (b2debbb3)" → whether this Navidrome already uses canonical ids (0.64 and later). */
export function usesCanonicalIds(serverVersion: string | undefined): boolean {
	const m = /^(\d+)\.(\d+)/.exec(serverVersion ?? '');
	if (!m) return false;
	const [major, minor] = [Number(m[1]), Number(m[2])];
	return major > 0 || minor >= 64;
}
