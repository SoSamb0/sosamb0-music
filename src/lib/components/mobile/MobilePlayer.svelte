<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { castMenu } from '$lib/cast';
	import Stars from '../Stars.svelte';
	import { app } from '$lib/app.svelte';
	import { menu, songHeader, songMenu, openSleepMenu } from '$lib/menu.svelte';
	import { formatQuality, player } from '$lib/player.svelte';
	import { settings } from '$lib/settings.svelte';
	import Disc from '../Disc.svelte';
	import Icon from '../Icon.svelte';
	import LyricsView from '../LyricsView.svelte';
	import QueuePanel from '../QueuePanel.svelte';
	import SimilarPanel from '../SimilarPanel.svelte';
	import SeekBar from '../SeekBar.svelte';

	const song = $derived(player.current);
	const signal = $derived(player.signal);
	const art = $derived(app.api?.coverUrl(song?.coverArt, 600) ?? '');
	const bg = $derived(settings.data.look.npBackground);
	const sleeping = $derived(player.sleepUntil !== null || player.sleepAfterTrack);

	// Things used now and then share one button (as on the desktop bar).
	function more(e: MouseEvent) {
		menu.open(e, [
			{ label: t('Звук и эквалайзер'), icon: 'sliders', action: () => (app.soundOpen = true) },
			{ label: player.castTarget ? t('Играет на «{name}»', { name: player.castTarget.name }) : t('Где играть'), icon: 'cast', action: () => castMenu(e) },
			{ label: sleeping ? t('Таймер сна включён') : t('Таймер сна'), icon: 'moon', action: () => openSleepMenu(e) }
		]);
	}

	/** What fills the middle: the cover, the lyrics or the queue (app.panel). */
	const view = $derived(app.panel ?? 'cover');

	const verdict = $derived.by(() => {
		if (!signal) return null;
		if (signal.bitPerfect) return { text: 'Bit-perfect', cls: 'perfect' };
		if (signal.source.lossless) return { text: 'Lossless', cls: 'lossless' };
		return { text: signal.source.codec.toUpperCase(), cls: '' };
	});

	function show(panel: 'lyrics' | 'queue' | 'similar') {
		if (panel === 'similar' && app.panel !== 'similar') app.similarSeed = null;
		app.panel = app.panel === panel ? null : panel;
	}

	// Pull the cover down to close the player.
	let startY: number | null = null;
	let pull = $state(0);
	function down(e: PointerEvent) {
		// Lists scroll and the seek bar seeks; everything else can be pulled down.
		if ((e.target as HTMLElement).closest('.scroll, .seek, input')) return;
		startY = e.clientY;
	}
	function move(e: PointerEvent) {
		if (startY !== null) pull = Math.max(0, e.clientY - startY);
	}
	function up() {
		if (pull > 90) close();
		startY = null;
		pull = 0;
	}

	function close() {
		app.nowPlaying = false;
		app.panel = null;
	}

</script>

<div
	class="mp bg-{bg}"
	style:--np-strength={settings.data.look.npStrength}
	style:--np-blur="{settings.data.look.npBlur}px"
	style:translate="0 {pull}px"
	class:pulling={pull > 0}
	onpointerdown={down}
	onpointermove={move}
	onpointerup={up}
	onpointercancel={up}
	role="dialog"
	aria-label={t('Сейчас играет')}
	tabindex="-1"
>
	{#if art && (bg === 'blur' || bg === 'motion')}
		<div class="art-bg" aria-hidden="true">
			{#key art}
				<img class="layer a" src={art} alt="" />
				{#if bg === 'motion'}<img class="layer b" src={art} alt="" />{/if}
			{/key}
		</div>
	{/if}

	<header>
		<button class="icon-btn" onclick={close} aria-label={t('Свернуть')}><Icon name="down" size={24} /></button>
		<span class="head muted">
			{#if view === 'lyrics'}{t('Текст')}{:else if view === 'queue'}{t('Очередь')}{:else if view === 'similar'}{t('Похоже по звучанию')}{:else}{t('Сейчас играет')}{/if}
		</span>
		<button class="icon-btn" onclick={(e) => song && menu.open(e, songMenu(song), songHeader(song))} disabled={!song} aria-label={t('Ещё')}><Icon name="more" size={22} /></button>
	</header>

	<div class="middle">
		{#if view === 'lyrics'}
			<div class="scroll"><LyricsView large /></div>
		{:else if view === 'queue'}
			<div class="scroll"><QueuePanel /></div>
		{:else if view === 'similar'}
			<div class="scroll"><SimilarPanel /></div>
		{:else if song}
			<div class="art" class:round={settings.data.look.coverShape !== 'square'}><Disc id={song.coverArt} size={800} eager /></div>
		{/if}
	</div>

	{#if song}
		<div class="info">
			<div class="text">
				<h1 class="ellipsis">{song.title}</h1>
				<button class="artist ellipsis" onclick={() => song.artistId && app.go({ name: 'artist', id: song.artistId })}>{song.artist ?? ''}</button>
			</div>
			<button class="icon-btn" class:on={!!song.starred} onclick={() => player.toggleStar(song)} aria-label={song.starred ? t('Убрать из избранного') : t('В избранное')}>
				<Icon name={song.starred ? 'heartFill' : 'heart'} size={24} />
			</button>
		</div>
		<div class="rating"><Stars value={song.userRating ?? 0} onchange={(r) => player.rate(song, r)} size={22} /></div>
		<div class="quality">
			<button class="signal {verdict?.cls ?? ''}" onclick={() => (app.soundOpen = true)}>
				{#if verdict}<span class="dot"></span><span>{verdict.text}</span><span aria-hidden="true">·</span>{/if}<span>{formatQuality(song)}</span>
			</button>
		</div>
	{/if}

	<div class="seek"><SeekBar /></div>

	<div class="controls">
		<button class="icon-btn" class:on={player.shuffle} onclick={() => player.toggleShuffle()} aria-label={t('Перемешать')} aria-pressed={player.shuffle}>
			<Icon name="shuffle" size={22} />
		</button>
		<button class="icon-btn skip" onclick={() => player.previous()} disabled={!song} aria-label={t('Предыдущий')}><Icon name="prev" size={30} /></button>
		<button class="main" onclick={() => player.toggle()} disabled={!song} aria-label={player.playing ? t('Пауза') : t('Играть')}>
			{#if player.state === 'loading' || player.state === 'buffering'}
				<span class="spinner dark"></span>
			{:else}
				<Icon name={player.playing ? 'pause' : 'play'} size={32} />
			{/if}
		</button>
		<button class="icon-btn skip" onclick={() => player.next()} disabled={!song} aria-label={t('Следующий')}><Icon name="next" size={30} /></button>
		<button class="icon-btn" class:on={player.repeat !== 'off'} onclick={() => player.cycleRepeat()} aria-label={t('Повтор')}>
			<Icon name={player.repeat === 'one' ? 'repeat1' : 'repeat'} size={22} />
		</button>
	</div>

	<div class="tools">
		<button class="icon-btn" class:on={view === 'lyrics'} onclick={() => show('lyrics')} aria-label={t('Текст песни')}><Icon name="lyrics" size={22} /></button>
		<button class="icon-btn" onclick={() => song && player.radio(song)} disabled={!song || !!song.radioUrl} aria-label={t('Радио по треку')}><Icon name="radio" size={22} /></button>
		<button class="icon-btn" class:on={view === 'queue'} onclick={() => show('queue')} aria-label={t('Очередь')}><Icon name="queue" size={22} /></button>
		<button class="icon-btn" class:on={!!player.castTarget || sleeping} onclick={more} aria-label={t('Ещё: звук, где играть, таймер сна')}><Icon name="more" size={22} /></button>
	</div>
</div>

<style>
	/* Under the title, aligned with it. */
	.rating {
		display: flex;
		justify-content: flex-start;
		margin: -4px 0 0 -3px;
	}

	.mp {
		touch-action: none;
		position: fixed;
		inset: 0;
		z-index: 40;
		display: flex;
		flex-direction: column;
		padding: calc(var(--sat, env(safe-area-inset-top, 0px)) + 8px) 22px calc(var(--sab, env(safe-area-inset-bottom, 0px)) + 18px);
		background: #0a0a0d;
		overflow: hidden;
		isolation: isolate;
		animation: rise 0.3s var(--ease);
		transition: translate 0.25s var(--ease);
	}

	.mp.pulling {
		transition: none;
	}

	@keyframes rise {
		from {
			transform: translateY(40px);
			opacity: 0;
		}
	}

	/* Backgrounds, as chosen in the settings (same choices as the desktop player). */
	.bg-dim {
		background: rgb(10 10 13 / calc(1 - var(--np-strength, 0.7) * 0.6));
		backdrop-filter: blur(40px) saturate(1.5);
	}

	.art-bg {
		position: absolute;
		inset: 0;
		z-index: -1;
		overflow: hidden;
	}

	/* Darkening over the cover; "Яркость фона" lightens it. */
	.art-bg::after {
		content: '';
		position: absolute;
		inset: 0;
		background: linear-gradient(180deg, rgb(10 10 13 / 0.15), rgb(10 10 13 / 0.45) 55%, rgb(10 10 13 / 0.85));
		opacity: calc(1.35 - var(--np-strength, 0.7));
	}

	/* Always there, whatever the sliders say: keeps the top bar and the controls readable. */
	.art-bg::before {
		content: '';
		position: absolute;
		inset: 0;
		z-index: 1;
		background: linear-gradient(
			180deg,
			rgb(10 10 13 / 0.45) 0,
			transparent 16%,
			transparent 50%,
			rgb(10 10 13 / 0.55) 68%,
			rgb(10 10 13 / 0.8) 100%
		);
	}

	.art-bg .layer.a {
		opacity: calc(0.35 + var(--np-strength, 0.7) * 0.65);
	}

	.layer {
		position: absolute;
		left: 50%;
		top: 50%;
		/* Oversized only as much as the blur needs to hide its soft edges. */
		width: calc(100% + var(--np-blur, 60px) * 4);
		height: calc(100% + var(--np-blur, 60px) * 4);
		object-fit: cover;
		translate: -50% -50%;
		filter: blur(var(--np-blur, 60px)) saturate(1.4) brightness(0.9);
		animation: fade-in 0.8s ease;
	}

	@keyframes fade-in {
		from {
			opacity: 0;
		}
	}

	/* "Живой фон": two copies drifting slowly; only transforms move, so the GPU does the work. */
	.bg-motion .layer {
		will-change: transform;
	}

	.bg-motion .a {
		animation:
			fade-in 0.8s ease,
			drift-a 38s ease-in-out infinite alternate;
	}

	.bg-motion .b {
		opacity: 0.55;
		mix-blend-mode: screen;
		animation:
			fade-in 0.8s ease,
			drift-b 52s ease-in-out infinite alternate;
	}

	@keyframes drift-a {
		to {
			transform: rotate(40deg) scale(1.25);
		}
	}

	@keyframes drift-b {
		from {
			transform: rotate(180deg) scale(1.3);
		}
		to {
			transform: rotate(120deg) scale(1);
		}
	}

	:global(html[data-motion='off']) .bg-motion .layer {
		animation: none;
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		height: 48px;
		margin: 0 -10px;
	}

	.head {
		font-size: 13px;
		font-weight: 600;
		letter-spacing: 0.02em;
	}

	.middle {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 0;
		margin: 8px 0 18px;
	}

	.art {
		width: min(100%, 52vh);
		border-radius: 14px;
		overflow: hidden;
		box-shadow: 0 24px 60px rgb(0 0 0 / 0.55);
	}

	.art.round {
		border-radius: 50%;
	}

	.scroll {
		touch-action: pan-y;
		align-self: stretch;
		width: 100%;
		overflow-y: auto;
		margin: 0 -22px;
		padding: 0 6px;
	}

	.info {
		display: flex;
		align-items: center;
		gap: 12px;
	}

	.text {
		flex: 1;
		min-width: 0;
	}

	h1 {
		font-size: 22px;
		line-height: 1.25;
	}

	.artist {
		max-width: 100%;
		font-size: 16px;
		color: var(--muted);
		text-align: left;
	}

	.quality {
		margin-top: 8px;
	}

	.signal {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 26px;
		padding: 0 10px;
		border-radius: 999px;
		font-size: 12px;
		color: var(--muted);
		background: rgb(255 255 255 / 0.07);
	}

	.dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: currentColor;
	}

	.signal.lossless {
		color: var(--accent);
	}

	.signal.perfect {
		color: var(--good, #5fd38d);
	}

	.seek {
		margin-top: 14px;
	}

	.controls {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-top: 8px;
	}

	.skip {
		width: 56px;
		height: 56px;
	}

	.main {
		display: grid;
		place-items: center;
		width: 72px;
		height: 72px;
		border-radius: 50%;
		background: var(--text, #fff);
		color: #0b0b10;
	}

	.tools {
		display: flex;
		justify-content: space-between;
		margin-top: 18px;
	}
</style>
