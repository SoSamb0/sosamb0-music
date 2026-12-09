// Interface translations: what is missing.
//
//   node scripts/i18n-check.mjs            texts each dictionary lacks, and Russian left outside t()
//   node scripts/i18n-check.mjs --keys     every text as JSON (what the dictionaries translate)
//
// Texts are the first argument of t('...') and the word forms of plural(n, 'трек', 'трека', 'треков')
// (key "трек|трека|треков"). See src/lib/i18n.svelte.ts.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('../src/', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const DICTS = ['en'];
const CYR = /[А-Яа-яЁё]/;
// Music content of the demo library, and language names shown in their own language.
const SKIP = ['lib/demo.ts', 'lib/i18n.svelte.ts', 'lib/translate.ts'];

const files = [];
(function walk(dir) {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) walk(path);
		else if (/\.(svelte|ts)$/.test(name)) files.push(path);
	}
})(ROOT);

const STR = String.raw`'((?:[^'\\\n]|\\.)*)'`;
const unescape = (s) => s.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c));

const keys = new Set();
const stray = [];
for (const file of files) {
	const rel = file.slice(ROOT.length).replace(/\\/g, '/');
	if (SKIP.includes(rel)) continue;
	const src = readFileSync(file, 'utf8');
	for (const m of src.matchAll(new RegExp(String.raw`\bt\(\s*` + STR, 'g'))) keys.add(unescape(m[1]));
	// The word forms are the last three arguments of plural(…, 'трек', 'трека', 'треков').
	for (const m of src.matchAll(new RegExp(String.raw`,\s*` + STR + String.raw`,\s*` + STR + String.raw`,\s*` + STR + String.raw`\s*\)`, 'g')))
		keys.add([m[1], m[2], m[3]].map(unescape).join('|'));

	// Russian outside t() and plural(): comments, <style>, regular expressions, the stored names of
	// the built-in EQ presets ('Ровно', 'Свой') and lines marked i18n-ignore do not count.
	let ignoring = false;
	const ignored = src.split('\n').map((line) => {
		if (line.includes('i18n-ignore-start')) ignoring = true;
		const skip = ignoring || /i18n-ignore(?!-)/.test(line);
		if (line.includes('i18n-ignore-end')) ignoring = false;
		return skip;
	});
	const blank = (m) => m.replace(/[^\n]/g, '');
	const code = src
		.replace(/<style[\s\S]*?<\/style>/g, blank)
		.replace(/<!--[\s\S]*?-->/g, blank)
		.replace(/\/\*[\s\S]*?\*\//g, blank)
		.replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
	code.split('\n').forEach((line, i) => {
		if (ignored[i]) return;
		const rest = line
			.replace(/'(Ровно|Свой)'/g, '')
			.replace(/(^|[=(,!&|?:]\s*)\/(?:[^/\n\\]|\\.)+\/[gimsuy]*/g, '$1')
			.replace(new RegExp(String.raw`\bt\(\s*` + STR, 'g'), '')
			.replace(new RegExp(String.raw`,\s*` + STR + String.raw`,\s*` + STR + String.raw`,\s*` + STR + String.raw`\s*\)`, 'g'), ')');
		if (CYR.test(rest)) stray.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
	});
}

if (process.argv.includes('--keys')) {
	console.log(JSON.stringify([...keys].sort(), null, 1));
} else {
	for (const lang of DICTS) {
		const dict = JSON.parse(readFileSync(join(ROOT, `lib/i18n/${lang}.json`), 'utf8'));
		const missing = [...keys].filter((k) => !(k in dict));
		const unused = Object.keys(dict).filter((k) => !keys.has(k));
		console.log(`${lang}: ${keys.size - missing.length}/${keys.size} translated${unused.length ? `, ${unused.length} unused` : ''}`);
		for (const k of missing.slice(0, 30)) console.log(`  missing: ${k}`);
	}
	console.log(`Russian outside t(): ${stray.length}`);
	for (const s of stray) console.log('  ' + s);
	process.exitCode = stray.length ? 1 : 0;
}
