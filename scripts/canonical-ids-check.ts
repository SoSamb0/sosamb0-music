// Checks the Navidrome 0.64 id translation (src/lib/canonicalIds.ts) against the golden values in
// Navidrome's own tests, and the one-time rewrite of saved data (src/lib/idMigration.ts).
// Run: npx tsx scripts/canonical-ids-check.ts

const store = new Map<string, string>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).localStorage = {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => void store.set(k, v),
	removeItem: (k: string) => void store.delete(k),
	key: (i: number) => [...store.keys()][i] ?? null,
	get length() {
		return store.size;
	}
};
const { canonicalId, usesCanonicalIds } = await import('../src/lib/canonicalIds');
const { migrateStorage } = await import('../src/lib/idMigration');

const checks: [string, boolean][] = [];
const check = (name: string, ok: boolean) => checks.push([name, ok]);

// navidrome db/migrations/uniform_canonical_ids_test.go and model/id/id_test.go
const golden: [string, string][] = [
	['5cLJPkLA5DK2BADhoeotPk', '5cLJPkLA5DK2BADhoeotPk'],
	['zzzzzzzzzzzzzzzzzzzzzz', '3LyqmwQBm5IRqlVjNYASwb'],
	['e3b7fc2ae9447bbec37a13bf916e3cf6', '6VHl3uR4kss6sUPKA8Cwnk'],
	['f47ac10b-58cc-4372-a567-0e02b2c3d479', '7rke2SAWaicSeSYzkhww6R'],
	['ffffffffffffffffffffffffffffffff', '7N42dgm5tFLK9N8MT7fHC7'],
	['00000000000000000000000000000000', '0000000000000000000000'],
	['radio:1', 'radio:1']
];
for (const [from, to] of golden) {
	check(`id ${from}`, canonicalId(from) === to);
	check(`id ${to} stays`, canonicalId(to) === to);
}
check('version gate', usesCanonicalIds('0.65.0 (b2debbb3)') && usesCanonicalIds('0.64.0') && !usesCanonicalIds('0.61.2 (aa84e645)') && !usesCanonicalIds(undefined));

const S = 'srv1';
const OLD = 'zzzzzzzzzzzzzzzzzzzzzz';
const NEW = '3LyqmwQBm5IRqlVjNYASwb';
const KEEP = '5cLJPkLA5DK2BADhoeotPk';
const HEX = 'e3b7fc2ae9447bbec37a13bf916e3cf6';
const HEXN = '6VHl3uR4kss6sUPKA8Cwnk';
const song = (id: string) => ({ id, title: 't', albumId: HEX, artistId: KEEP, coverArt: `mf-${id}_abc`, artists: [{ id: KEEP, name: 'a' }] });
const put = (k: string, v: unknown) => store.set(k, JSON.stringify(v));
put('lumen.queue.v1', { server: S, songs: [song(OLD), song(KEEP)], index: 1 });
put('lumen.history.v2', { v: 2, songs: { [OLD]: ['t', 'a', 'al', 'g', `al-${HEX}_1`, HEX] }, plays: [[OLD, 1, 2], [KEEP, 3, 4]] });
put('lumen.offline.v1', [
	{
		server: S,
		songs: { [OLD]: song(OLD) },
		collections: [{ kind: 'album', id: HEX, name: 'x', coverArt: `al-${HEX}_9`, songIds: [OLD], at: 1 }],
		loose: [OLD],
		files: { [OLD]: { cacheKey: `${S}_${OLD}`, suffix: 'flac' } }
	},
	{ server: 'other', songs: { [OLD]: song(OLD) }, collections: [], loose: [OLD] }
]);
put(`lumen.scrobbleQueue.${S}`, [[OLD, 5]]);
put(`lumen.serverHistory.${S}`, { v: 1, last: 7, plays: [[OLD, 1]], songs: { [OLD]: ['t', 'a', 'al', 'g', '', HEX, 100], gone: null } });
put('lumen.queueSync.sent.v1', [{ server: S, current: OLD, position: 1, count: 2 }]);
put('lumen.smartRefreshed', { 'f47ac10b-58cc-4372-a567-0e02b2c3d479': 1 });
store.set(`lumen.lyricsOffset.${OLD}`, '0.5');
put('lumen.settings.v1', { server: { token: HEX } });

migrateStorage(S);
const get = (k: string) => JSON.parse(store.get(k)!);
const queue = get('lumen.queue.v1');
check('queue', queue.songs[0].id === NEW && queue.songs[1].id === KEEP && queue.songs[0].albumId === HEXN && queue.songs[0].coverArt === `mf-${NEW}_abc`);
const history = get('lumen.history.v2');
check('history', history.plays[0][0] === NEW && history.songs[NEW][4] === `al-${HEXN}_1` && history.songs[NEW][5] === HEXN);
const [mine, other] = get('lumen.offline.v1');
check('downloads', mine.songs[NEW]?.id === NEW && mine.loose[0] === NEW && mine.collections[0].id === HEXN && mine.collections[0].songIds[0] === NEW);
check('downloaded file keeps its name', mine.files[NEW].cacheKey === `${S}_${OLD}`);
check('other server untouched', !!other.songs[OLD]);
check('plays waiting to be sent', get(`lumen.scrobbleQueue.${S}`)[0][0] === NEW);
const server = get(`lumen.serverHistory.${S}`);
check('server history', server.plays[0][0] === NEW && server.songs[NEW][6] === 100 && server.last === 7);
check('queue sync', get('lumen.queueSync.sent.v1')[0].current === NEW);
check('smart playlists', get('lumen.smartRefreshed')['7rke2SAWaicSeSYzkhww6R'] === 1);
check('lyrics timing', store.get(`lumen.lyricsOffset.${NEW}`) === '0.5' && !store.has(`lumen.lyricsOffset.${OLD}`));
check('password token untouched', get('lumen.settings.v1').server.token === HEX);
const before = JSON.stringify([...store]);
migrateStorage(S);
check('second run changes nothing', JSON.stringify([...store]) === before);

const failed = checks.filter(([, ok]) => !ok);
for (const [name] of failed) console.log('FAIL', name);
console.log(failed.length ? `${failed.length} of ${checks.length} failed` : `all ${checks.length} checks pass`);
process.exit(failed.length ? 1 : 0);
