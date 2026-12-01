<script lang="ts">
	import { activeLine } from '$lib/lyrics';
	import { player } from '$lib/player.svelte';
	import { settings } from '$lib/settings.svelte';
	import { translateLines, type Translation } from '$lib/translate';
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

	// Follow the active line unless the reader has just scrolled away on purpose.
	$effect(() => {
		const i = active;
		if (!box || i < 0 || performance.now() - userScrolledAt < 4000) return;
		const line = box.querySelector<HTMLElement>(`[data-i="${i}"]`);
		if (!line) return;
		box.scrollTo({ top: line.offsetTop - box.clientHeight / 2 + line.offsetHeight / 2, behavior: 'smooth' });
	});

	$effect(() => {
		// New song: back to the top.
		lyrics;
		userScrolledAt = 0;
		box?.scrollTo({ top: 0 });
	});

	// ------------------------------------------------------------- karaoke
	// The sung line is split into words, each with the seconds (from the line's start) over
	// which it fills. Each word is drawn twice — dim, and bright inside a sliding window — and the
	// window moves with transform animations that the compositor plays on its own. Nothing in the
	// page changes per frame: changing a style 60 times a second makes the browser engine pile up
	// discarded styles (over 100 MB a minute) faster than it collects them.

	const look = $derived(settings.data.look);
	const karaoke = $derived(look.lyricsKaraoke && !!lyrics?.synced);
	let activeEl = $state<HTMLElement>();

	interface Piece {
		text: string;
		a: number;
		b: number;
	}

	/** Words with their own timing; a word without an end fills until the next one starts. */
	function timed(words: LyricWord[], start: number, end: number): Piece[] {
		return words.map((w, i) => ({
			text: w.text,
			a: w.time - start,
			b: Math.max(w.time - start + 0.05, (w.end ?? words[i + 1]?.time ?? Math.max(end, w.time + 0.3)) - start)
		}));
	}

	function pieces(line: LyricLine, next: LyricLine | undefined): Piece[] {
		const start = line.time ?? 0;
		const text = line.text || '♪';
		// Fill at a singing pace, not across a long instrumental gap before the next line.
		const letters = text.replace(/\s/g, '').length;
		const end = Math.min((next?.time ?? start + 8) - 0.05, start + Math.max(1.2, letters * 0.11 + 0.5));
		if (line.words?.length) return timed(line.words, start, line.end ?? end);
		const words = text.split(/(?<=\s)/);
		const weights = words.map((w) => w.trim().length + 1);
		const total = weights.reduce((s, w) => s + w, 0);
		const span = Math.max(0.3, end - start);
		let at = 0;
		return words.map((w, i) => {
			const a = (at / total) * span;
			at += weights[i];
			return { text: w, a, b: Math.max(a + 0.05, (at / total) * span) };
		});
	}

	const activePieces = $derived(karaoke && lyrics && active >= 0 ? pieces(lyrics.lines[active], lyrics.lines[active + 1]) : []);
	const activeBg = $derived.by(() => {
		const line = karaoke && lyrics && active >= 0 ? lyrics.lines[active] : null;
		return line?.bg ? timed(line.bg.words, line.time ?? 0, (line.end ?? (line.time ?? 0) + 5)) : [];
	});

	$effect(() => {
		const el = activeEl;
		const line = lyrics?.lines[active];
		const list = [...activePieces, ...activeBg];
		if (!karaoke || !el || !line || !list.length) return;
		const windows = [...el.querySelectorAll<HTMLElement>('.clip')];
		const texts = [...el.querySelectorAll<HTMLElement>('.lit')];
		const anims: Animation[] = [];
		list.forEach((p, k) => {
			const timing: KeyframeAnimationOptions = { duration: Math.max(50, (p.b - p.a) * 1000), delay: p.a * 1000, fill: 'both', easing: 'linear' };
			if (windows[k]) anims.push(windows[k].animate([{ transform: 'translateX(-100%)' }, { transform: 'translateX(0)' }], timing));
			if (texts[k]) anims.push(texts[k].animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], timing));
		});
		const elapsed = () => (player.livePosition() + player.lyricsOffset - (line.time ?? 0)) * 1000;
		// Follow the playback clock: pause with it, and catch up after a seek or a timing change.
		const sync = () => {
			const at = elapsed();
			const running = player.state === 'playing';
			for (const a of anims) {
				if (Math.abs(Number(a.currentTime ?? 0) - at) > 120) a.currentTime = at;
				if (running && a.playState !== 'running' && a.playState !== 'finished') a.play();
				else if (!running && a.playState === 'running') a.pause();
			}
		};
		sync();
		const id = setInterval(sync, 250);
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

<div class="lyrics size-{settings.data.look.lyricsSize}" class:large class:center={settings.data.look.lyricsAlign === 'center'}>
	{#if player.lyricsLoading}
		<div class="empty"><span class="spinner"></span></div>
	{:else if !lyrics || lyrics.lines.length === 0}
		<div class="empty">
			<Icon name="lyrics" size={30} />
			<p>{player.current ? 'Текст для этой песни не найден' : 'Включите музыку, и здесь появится текст'}</p>
		</div>
	{:else}
		<div
			class="scroll"
			role="group"
			aria-label="Текст песни"
			bind:this={box}
			onwheel={() => (userScrolledAt = performance.now())}
			ontouchmove={() => (userScrolledAt = performance.now())}
		>
			<div class="pad"></div>
			{#each lyrics.lines as line, i (i)}
				{@const tr = translated(i)}
				{#if lyrics.synced}
					{#if karaoke && i === active}
						<button class="line active karaoke" data-i={i} bind:this={activeEl} onclick={() => seekTo(line.time)}>
							{#each activePieces as w, k (k)}<span class="w">{w.text}<span class="clip" aria-hidden="true"><span class="lit">{w.text}</span></span></span>{/each}
							{#if activeBg.length}<span class="bgv">{#each activeBg as w, k (k)}<span class="w">{w.text}<span class="clip" aria-hidden="true"><span class="lit">{w.text}</span></span></span>{/each}</span>{/if}
							{#if tr}<span class="tr">{tr}</span>{/if}
						</button>
					{:else}
						<button class="line" class:active={i === active} class:past={i < active} data-i={i} onclick={() => seekTo(line.time)}>
							{line.text || '♪'}
							{#if line.bg}<span class="bgv">{line.bg.text}</span>{/if}
							{#if tr}<span class="tr">{tr}</span>{/if}
						</button>
					{/if}
				{:else}
					<p class="line plain">{line.text}{#if tr}<span class="tr">{tr}</span>{/if}</p>
				{/if}
			{/each}
			<div class="pad"></div>
		</div>
		<div class="tools">
			<span class="faint">{lyrics.source === 'lrclib' ? 'LRCLIB' : lyrics.source === 'qobuzify' ? 'Qobuzify' : 'С сервера'}{lyrics.synced ? (lyrics.lines.some((l) => l.words?.length) ? ' · слово в слово' : '') : ' · без синхронизации'}</span>
			<button class="chip tiny" class:on={!!target} onclick={toggleTranslate} title="Перевод строк (Google Переводчик)">
				Перевод{target && translation?.from === target ? ' · уже на этом языке' : ''}
			</button>
			{#if lyrics.synced}
				<span class="offset">
					<button class="icon-btn" onclick={() => player.setLyricsOffset(player.lyricsOffset - 0.5)} aria-label="Текст позже" title="Текст позже">−</button>
					<button class="value tnum" onclick={() => player.setLyricsOffset(0)} title="Сбросить сдвиг">
						{player.lyricsOffset > 0 ? '+' : ''}{player.lyricsOffset.toFixed(1)} с
					</button>
					<button class="icon-btn" onclick={() => player.setLyricsOffset(player.lyricsOffset + 0.5)} aria-label="Текст раньше" title="Текст раньше">+</button>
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
	.w {
		position: relative;
		display: inline-block;
		white-space: pre;
		color: rgb(255 255 255 / 0.36);
	}

	.clip {
		position: absolute;
		inset: 0;
		overflow: hidden;
		transform: translateX(-100%);
		will-change: transform;
	}

	.lit {
		display: block;
		color: #fff;
		transform: translateX(100%);
		will-change: transform;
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
