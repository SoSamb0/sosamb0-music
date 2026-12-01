<script lang="ts">
	import { activeLine } from '$lib/lyrics';
	import { player } from '$lib/player.svelte';
	import { settings } from '$lib/settings.svelte';
	import { translateLines, type Translation } from '$lib/translate';
	import type { LyricLine } from '$lib/types';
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
	// which it fills. The fill itself is CSS driven by one variable, --p, set every frame.

	const look = $derived(settings.data.look);
	const karaoke = $derived(look.lyricsKaraoke && !!lyrics?.synced);
	let activeEl = $state<HTMLElement>();

	interface Piece {
		text: string;
		a: number;
		b: number;
	}

	function pieces(line: LyricLine, next: LyricLine | undefined): Piece[] {
		const start = line.time ?? 0;
		const text = line.text || '♪';
		// Fill at a singing pace, not across a long instrumental gap before the next line.
		const letters = text.replace(/\s/g, '').length;
		const end = Math.min((next?.time ?? start + 8) - 0.05, start + Math.max(1.2, letters * 0.11 + 0.5));
		if (line.words?.length) {
			return line.words.map((w, i) => ({
				text: w.text,
				a: w.time - start,
				b: Math.max(w.time - start + 0.05, (line.words![i + 1]?.time ?? Math.max(end, w.time + 0.3)) - start)
			}));
		}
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

	$effect(() => {
		const el = activeEl;
		const line = lyrics?.lines[active];
		if (!karaoke || !el || !line) return;
		let raf = 0;
		const frame = () => {
			raf = requestAnimationFrame(frame);
			el.style.setProperty('--p', String(player.livePosition() + player.lyricsOffset - (line.time ?? 0)));
		};
		frame();
		return () => cancelAnimationFrame(raf);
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
							{#each activePieces as w, k (k)}<span class="w" style:--a={w.a} style:--b={w.b}>{w.text}</span>{/each}
							{#if tr}<span class="tr">{tr}</span>{/if}
						</button>
					{:else}
						<button class="line" class:active={i === active} class:past={i < active} data-i={i} onclick={() => seekTo(line.time)}>
							{line.text || '♪'}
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
			<span class="faint">{lyrics.source === 'lrclib' ? 'LRCLIB' : 'С сервера'}{lyrics.synced ? '' : ' · без синхронизации'}</span>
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
		--f: clamp(0, (var(--p, 0) - var(--a)) / (var(--b) - var(--a)), 1);
		background: linear-gradient(90deg, #fff calc(var(--f) * 100%), rgb(255 255 255 / 0.36) calc(var(--f) * 100%));
		-webkit-background-clip: text;
		background-clip: text;
		color: transparent;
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
