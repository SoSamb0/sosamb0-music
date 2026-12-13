// Run: npm test (node --test; Node strips the types itself).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTag, drawFromPool, isAudioMusePlaylist, type Scored } from '../src/lib/audiomuse/pick.ts';

/** Deterministic random numbers for repeatable draws. */
function seeded(seed: number) {
	return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

const pool = (n: number, artists = n): Scored[] =>
	Array.from({ length: n }, (_, i) => ({ id: `s${i}`, artist: `a${i % artists}`, score: 1 - i / n }));

test('draw respects n', () => {
	const out = drawFromPool(pool(100), 50, { perArtist: 3, recent: new Set(), rand: seeded(1) });
	assert.equal(out.length, 50);
	assert.equal(new Set(out.map((s) => s.id)).size, 50);
});

test('draw caps per artist', () => {
	const out = drawFromPool(pool(100, 10), 30, { perArtist: 2, recent: new Set(), rand: seeded(2) });
	const counts = new Map<string, number>();
	for (const s of out) counts.set(s.artist!, (counts.get(s.artist!) ?? 0) + 1);
	assert.ok([...counts.values()].every((c) => c <= 2));
	assert.equal(out.length, 20);
});

test('draw prefers non-recent', () => {
	const recent = new Set(['s0', 's1', 's2']);
	const out = drawFromPool(pool(100), 20, { perArtist: 3, recent, rand: seeded(3) });
	assert.ok(out.every((s) => !recent.has(s.id)));
});

test('draw uses recent tracks when nothing else is left', () => {
	const recent = new Set(['s0', 's1', 's2', 's3', 's4', 's5']);
	const out = drawFromPool(pool(8), 8, { perArtist: 3, recent, rand: seeded(4) });
	assert.equal(out.length, 8);
});

test('draw relaxes cap on tiny pools', () => {
	const out = drawFromPool(pool(12, 1), 10, { perArtist: 3, recent: new Set(), rand: seeded(5) });
	assert.ok(out.length >= 5);
});

test('draw is weighted towards the closest', () => {
	const rand = seeded(6);
	let firstIsTop = 0;
	for (let i = 0; i < 1000; i++) {
		const out = drawFromPool(pool(100), 10, { perArtist: 3, recent: new Set(), rand });
		if (Number(out[0].id.slice(1)) < 20) firstIsTop++;
	}
	assert.ok(firstIsTop > 350, `top-20 first in ${firstIsTop}/1000 draws`);
});

test('isAudioMusePlaylist', () => {
	assert.ok(isAudioMusePlaylist('Rock_Fast_automatic'));
	assert.ok(isAudioMusePlaylist('Sonic Fingerprint by AudioMuse-AI'));
	assert.ok(!isAudioMusePlaylist('Мой рок'));
	assert.ok(!isAudioMusePlaylist('automatic love'));
});

test('classifyTag', () => {
	assert.deepEqual(classifyTag('sad'), { row: 'mood', label: 'Грустное' });
	assert.equal(classifyTag('sad', 'en')?.label, 'Sad');
	assert.equal(classifyTag('Rock')?.row, 'genre');
	assert.equal(classifyTag('00s'), null);
	assert.equal(classifyTag('female vocalists'), null);
});
