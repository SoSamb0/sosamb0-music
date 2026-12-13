// Stage src/lib/i18n/en.json with only the keys added since a baseline copy, leaving other pending
// edits to the file unstaged. Run: node scripts/stage-en.mjs <baseline en.json>
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const FILE = 'src/lib/i18n/en.json';
const baseline = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const working = JSON.parse(readFileSync(FILE, 'utf8'));
const head = JSON.parse(execFileSync('git', ['show', `HEAD:${FILE}`], { encoding: 'utf8' }));

let added = 0;
for (const [key, value] of Object.entries(working)) {
	if (!(key in baseline) && !(key in head)) {
		head[key] = value;
		added++;
	}
}
// New keys go at the end, in the order they were added; everything else stays as it was in HEAD.
const text = JSON.stringify(head, null, '\t') + '\n';
const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { input: text, encoding: 'utf8' }).trim();
execFileSync('git', ['update-index', '--cacheinfo', `100644,${blob},${FILE}`]);
console.log(`staged ${FILE} with ${added} new key(s)`);
