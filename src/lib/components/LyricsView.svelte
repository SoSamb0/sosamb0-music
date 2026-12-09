<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { activeLine } from '$lib/lyrics';
	import { player } from '$lib/player.svelte';
	import { settings } from '$lib/settings.svelte';
	import { needsRomanization, romanizeLines, translateLines, type Translation } from '$lib/translate';
	import type { LyricLine, LyricWord } from '$lib/types';
	import Icon from './Icon.svelte';

	let { large = false }: { large?: boolean } = $props();

	let box = $state<HTMLElement>();
	let active = $state(-1);
	let userScrolledAt = 0;

	const lyrics = $derived(player.lyrics);

	// Poll the playback clock; cheap, and only while this view is on screen.
	$effect(() => {
		if (!lyrics?.synced) {
			active = -1;
			return;
		}
		const lines = lyrics.lines;
		const update = () => (active = activeLine(lines, player.livePosition() + player.lyricsOffset + 0.15));
		update();
		const id = setInterval(update, 120);
		return () => clearInterval(id);
	});

	// Follow the active line unless the reader has just scrolled away on purpose. Lyrics that just
	// appeared (a new song, or the view opened mid-song) jump straight to the line being sung.
	let shown: typeof lyrics | undefined;
	$effect(() => {
		const i = active;
		const fresh = lyrics !== shown;
		if (fresh) {
			shown = lyrics;
			userScrolledAt = 0;
		}
		if (!box) return;
		const line = i >= 0 ? box.querySelector<HTMLElement>(`[data-i="${i}"]`) : null;
		if (!line) {
			if (fresh) box.scrollTo({ top: 0 });
			return;
		}
		if (!fresh && performance.now() - userScrolledAt < 4000) return;
		box.scrollTo({ top: line.offsetTop - box.clientHeight / 2 + line.offsetHeight / 2, behavior: fresh ? 'instant' : 'smooth' });
	});

	// ------------------------------------------------------------- karaoke
	// The sung line is split into words, each with the seconds (from the line's start) over
	// which it fills. Each word is drawn twice — dim, and bright inside a sliding window — and the
	// window moves with transform animations that the compositor plays on its own. Nothing in the
	// page changes per frame: changing a style 60 times a second makes the browser engine pile up
	// discarded styles (over 100 MB a minute) faster than it collects them.

	const look = $derived(settings.data.look);
	/** Word fill is on and these lyrics have word timing; lines without it are simply highlighted. */
	const karaoke = $derived(look.lyricsKaraoke && !!lyrics?.synced);

	interface Piece {
		a: number;
		b: number;
	}

	/** Seconds (from the line's start) over which each word fills; a word without an end fills until the next. */
	function timed(words: LyricWord[], start: number, end: number): Piece[] {
		return words.map((w, i) => ({
			a: w.time - start,
			b: Math.max(w.time - start + 0.05, (w.end ?? words[i + 1]?.time ?? Math.max(end, w.time + 0.3)) - start)
		}));
	}

	/** "Hello " -> ["Hello", " "]: the space stays outside the word's box, so centred lines stay centred. */
	function split(text: string): [string, string] {
		const m = /^([\s\S]*?)(\s*)$/.exec(text);
		return m ? [m[1], m[2]] : [text, ''];
	}

	/** Timed pieces grouped into whole words: a word sung in syllables ("e", "nough") must not wrap inside. */
	function wordsOf(pieces: LyricWord[]): { parts: string[]; space: string }[] {
		const out: { parts: string[]; space: string }[] = [];
		let parts: string[] = [];
		for (const p of pieces) {
			const [word, space] = split(p.text);
			parts.push(word);
			if (space) {
				out.push({ parts, space });
				parts = [];
			}
		}
		if (parts.length) out.push({ parts, space: '' });
		return out;
	}

	$effect(() => {
		const i = active;
		const line = lyrics?.lines[i];
		if (!karaoke || !box || !line?.words?.length) return;
		const el = box.querySelector<HTMLElement>(`.line[data-i="${i}"]`);
		if (!el) return;
		const start = line.time ?? 0;
		const next = lyrics?.lines[i + 1]?.time;
		const end = line.end ?? Math.min((next ?? start + 8) - 0.05, start + 8);
		const list = [...timed(line.words, start, end), ...(line.bg?.words.length ? timed(line.bg.words, start, end) : [])];
		const windows = [...el.querySelectorAll<HTMLElement>('.clip')];
		const texts = [...el.querySelectorAll<HTMLElement>('.lit')];
		const anims: Animation[] = [];
		list.forEach((p, k) => {
			const timing: KeyframeAnimationOptions = { duration: Math.max(50, (p.b - p.a) * 1000), delay: p.a * 1000, fill: 'both', easing: 'linear' };
			if (windows[k]) anims.push(windows[k].animate([{ transform: 'translateX(-100%)' }, { transform: 'translateX(0)' }], timing));
			if (texts[k]) anims.push(texts[k].animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], timing));
		});
		const elapsed = () => (player.livePosition() + player.lyricsOffset - start) * 1000;
		// Follow the playback clock: pause with it, and catch up after a seek or a timing change.
		// Small differences are left alone — nudging the animations on every tick makes them stutter.
		const sync = (force = false) => {
			const at = elapsed();
			const running = player.state === 'playing';
			for (const a of anims) {
				if (force || Math.abs(Number(a.currentTime ?? 0) - at) > 300) a.currentTime = at;
				if (running && a.playState !== 'running' && a.playState !== 'finished') a.play();
				else if (!running && a.playState === 'running') a.pause();
			}
		};
		sync(true);
		const id = setInterval(() => sync(), 400);
		return () => {
			clearInterval(id);
			for (const a of anims) a.cancel();
		};
	});

	// ------------------------------------------------------------- translation

	let translation = $state<Translation | null>(null);
	const target = $derived(look.lyricsTranslate);

	$effect(() => {
		const l = lyrics;
		const song = player.current;
		const to = target;
		translation = null;
		if (!l || !to || !song || !l.lines.length) return;
		let stale = false;
		translateLines(song.id, l.lines.map((x) => x.text), to).then((t) => {
			if (!stale) translation = t;
		});
		return () => {
			stale = true;
		};
	});

	/** Translation for line `i`, unless the lyrics are already in that language or it says the same. */
	function translated(i: number): string {
		if (!translation || translation.from === target) return '';
		const t = translation.lines[i];
		return t && t.toLowerCase() !== lyrics?.lines[i]?.text.trim().toLowerCase() ? t : '';
	}

	// ------------------------------------------------------------- transliteration

	let romaji = $state<string[] | null>(null);
	const canRomanize = $derived(!!lyrics && needsRomanization(lyrics.lines.map((l) => l.text)));

	$effect(() => {
		const l = lyrics;
		const song = player.current;
		const on = look.lyricsRomaji && canRomanize;
		romaji = null;
		if (!l || !song || !on) return;
		let stale = false;
		romanizeLines(song.id, l.lines.map((x) => x.text)).then((r) => {
			if (!stale) romaji = r;
		});
		return () => {
			stale = true;
		};
	});

	function toggleRomaji() {
		settings.data.look.lyricsRomaji = !look.lyricsRomaji;
		settings.save();
	}

	/** Blur for a line by how far it is from the sung one (the "blur far lines" option). */
	function blurOf(i: number): string | undefined {
		if (!look.lyricsBlur || active < 0) return undefined;
		const d = Math.min(4, Math.abs(i - active));
		return d ? `blur(${(d * 0.7).toFixed(1)}px)` : undefined;
	}

	function toggleTranslate() {
		settings.data.look.lyricsTranslate = target ? '' : look.lyricsTranslateTo || 'ru';
		settings.save();
	}

	function seekTo(time: number | undefined) {
		if (time === undefined) return;
		userScrolledAt = 0;
		player.seek(Math.max(0, time - player.lyricsOffset));
	}
</script>

<div class="lyrics size-{settings.data.look.lyricsSize}" class:large class:center={settings.data.look.lyricsAlign === 'center'} class:glow={look.lyricsGlow}>
	{#if player.lyricsLoading}
		<div class="empty"><span class="spinner"></span></div>
	{:else if !lyrics || lyrics.lines.length === 0}
		<div class="empty">
			<Icon name="lyrics" size={30} />
			<p>{player.current ? t('Текст для этой песни не найден') : t('Включите музыку, и здесь появится текст')}</p>
		</div>
	{:else}
		<div
			class="scroll"
			role="group"
			aria-label={t('Текст песни')}
			bind:this={box}
			onwheel={() => (userScrolledAt = performance.now())}
			ontouchmove={() => (userScrolledAt = performance.now())}
		>
			<div class="pad"></div>
			{#each lyrics.lines as line, i (i)}
				{@const tr = translated(i)}
				{#if lyrics.synced}
					{@const fill = karaoke && !!line.words?.length}
					<!-- The same element before, while and after the line is sung: only the fill is added, so nothing
					     around it moves when it becomes active. -->
					<button class="line" class:active={i === active} class:past={i < active} class:karaoke={fill && i === active} style:filter={blurOf(i)} data-i={i} onclick={() => seekTo(line.time)}>
						{#if fill}
							{#each wordsOf(line.words!) as g, k (k)}<span class="nb">{#each g.parts as word, n (n)}<span class="w">{word}{#if i === active}<span class="clip" aria-hidden="true"><span class="lit">{word}</span></span>{/if}</span>{/each}</span>{g.space}{/each}
						{:else}
							{line.text || '♪'}
						{/if}
						{#if line.bg}
							<span class="bgv">
								{#if fill && line.bg.words.length}
									{#each wordsOf(line.bg.words) as g, k (k)}<span class="nb">{#each g.parts as word, n (n)}<span class="w">{word}{#if i === active}<span class="clip" aria-hidden="true"><span class="lit">{word}</span></span>{/if}</span>{/each}</span>{g.space}{/each}
								{:else}
									{line.bg.text}
								{/if}
							</span>
						{/if}
						{#if romaji?.[i]}<span class="romaji">{romaji[i]}</span>{/if}
						{#if tr}<span class="tr">{tr}</span>{/if}
					</button>
				{:else}
					<p class="line plain">{line.text}{#if romaji?.[i]}<span class="romaji">{romaji[i]}</span>{/if}{#if tr}<span class="tr">{tr}</span>{/if}</p>
				{/if}
			{/each}
			<div class="pad"></div>
		</div>
		<div class="tools">
			<span class="faint">{lyrics.source === 'lrclib' ? 'LRCLIB' : lyrics.source === 'qobuzify' ? 'Qobuzify' : t('С сервера')}{lyrics.synced ? (lyrics.lines.some((l) => l.words?.length) ? t(' · слово в слово') : '') : t(' · без синхронизации')}</span>
			{#if canRomanize}
				<button class="chip tiny" class:on={look.lyricsRomaji} onclick={toggleRomaji} title={t('Латиница под строкой')}>{t('Латиница')}</button>
			{/if}
			<button class="chip tiny" class:on={!!target} onclick={toggleTranslate} title={t('Перевод строк (Google Переводчик)')}>
				{t('Перевод{n}', { n: target && translation?.from === target ? t(' · уже на этом языке') : '' })}
			</button>
			{#if lyrics.synced}
				<span class="offset">
					<button class="icon-btn" onclick={() => player.setLyricsOffset(player.lyricsOffset - 0.5)} aria-label={t('Текст позже')} title={t('Текст позже')}>−</button>
					<button class="value tnum" onclick={() => player.setLyricsOffset(0)} title={t('Сбросить сдвиг')}>
						{t('{n}{n2} с', { n: player.lyricsOffset > 0 ? '+' : '', n2: player.lyricsOffset.toFixed(1) })}
					</button>
					<button class="icon-btn" onclick={() => player.setLyricsOffset(player.lyricsOffset + 0.5)} aria-label={t('Текст раньше')} title={t('Текст раньше')}>+</button>
				</span>
			{/if}
		</div>
	{/if}
</div>

<style>
	.lyrics {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}

	.scroll {
		flex: 1;
		overflow-y: auto;
		padding: 0 22px;
		scrollbar-width: none;
		mask-image: linear-gradient(transparent, #000 14%, #000 86%, transparent);
	}

	.scroll::-webkit-scrollbar {
		display: none;
	}

	.pad {
		height: 38%;
	}

	.line {
		display: block;
		width: 100%;
		margin: 0;
		padding: 7px 0;
		text-align: left;
		font: 650 20px/1.35 'Segoe UI Variable Display', 'Segoe UI', system-ui, sans-serif;
		letter-spacing: -0.01em;
		color: rgb(255 255 255 / 0.32);
		transform-origin: left center;
		transition:
			color 0.35s,
			transform 0.35s var(--ease),
			filter 0.35s;
		user-select: text;
	}

	button.line:hover {
		color: rgb(255 255 255 / 0.7);
	}

	.line.past {
		color: rgb(255 255 255 / 0.22);
	}

	.line.active {
		color: #fff;
		transform: scale(1.04);
	}

	/* Karaoke: each word fills from left to right as it is sung. */
	.nb {
		white-space: nowrap;
	}

	.w {
		position: relative;
		display: inline-block;
		white-space: pre;
	}

	/* The sung line: words not reached yet stay dim until their fill passes over them. */
	.line.karaoke {
		color: rgb(255 255 255 / 0.4);
	}

	/* The window reaches a little above, below and past the word, so tall letters, descenders
	   and accents are filled completely; the bright copy is offset by the same amount. */
	.clip {
		position: absolute;
		top: -0.3em;
		bottom: -0.3em;
		left: 0;
		right: -0.08em;
		overflow: hidden;
		transform: translateX(-100%);
		will-change: transform;
	}

	.lit {
		display: block;
		padding: 0.3em 0.08em 0.3em 0;
		white-space: pre;
		color: #fff;
		transform: translateX(100%);
		will-change: transform;
	}

	.romaji {
		display: block;
		margin-top: 2px;
		font-size: 0.6em;
		font-weight: 500;
		font-style: italic;
		letter-spacing: 0.01em;
		color: rgb(255 255 255 / 0.55);
	}

	.line.active .romaji {
		color: rgb(255 255 255 / 0.8);
	}

	/* The "glow" option: a soft light around what is being sung. */
	.glow .line.active:not(.karaoke),
	.glow .lit {
		text-shadow:
			0 0 14px rgb(255 255 255 / 0.55),
			0 0 30px rgb(var(--accent-rgb) / 0.45);
	}

	.line {
		transition:
			color 0.35s,
			transform 0.35s var(--ease),
			filter 0.45s;
	}

	/* Background vocals: smaller, under the line. */
	.bgv {
		display: block;
		margin-top: 2px;
		font-size: 0.66em;
		font-weight: 600;
		opacity: 0.85;
	}

	.tr {
		display: block;
		margin-top: 2px;
		font-size: 0.62em;
		font-weight: 500;
		letter-spacing: 0;
		color: rgb(255 255 255 / 0.5);
	}

	.line.active .tr {
		color: rgb(255 255 255 / 0.72);
	}

	.chip.tiny {
		height: 24px;
		padding: 0 10px;
		font-size: 11.5px;
	}

	.line.plain {
		color: rgb(255 255 255 / 0.82);
		font-weight: 500;
		font-size: 16px;
		padding: 3px 0;
	}

	.large .line {
		font-size: 30px;
		padding: 10px 0;
	}

	.size-s .line {
		font-size: 16px;
	}

	.size-l .line {
		font-size: 24px;
	}

	.size-s.large .line {
		font-size: 23px;
	}

	.size-l.large .line {
		font-size: 38px;
	}

	.center .line {
		text-align: center;
		transform-origin: center;
	}

	.large .line.plain {
		font-size: 20px;
		padding: 4px 0;
	}

	.tools {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 6px 14px 10px 22px;
		font-size: 12px;
	}

	.offset {
		display: inline-flex;
		align-items: center;
	}

	.offset .icon-btn {
		width: 26px;
		height: 26px;
		font-size: 16px;
	}

	.value {
		min-width: 54px;
		color: var(--muted);
	}

	.value:hover {
		color: var(--text);
	}
</style>
