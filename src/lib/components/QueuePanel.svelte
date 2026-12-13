<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { formatDuration, formatTime, plural } from '$lib/app.svelte';
	import { menu, songHeader, songMenu } from '$lib/menu.svelte';
	import { player } from '$lib/player.svelte';
	import { settings } from '$lib/settings.svelte';
	import Cover from './Cover.svelte';
	import Icon from './Icon.svelte';
	import { isMobile } from '$lib/platform';
	import { gapToIndex, touchReorder } from '$lib/touchdrag';

	let dragFrom = $state<number | null>(null);
	let dragOver = $state<number | null>(null);
	let list = $state<HTMLElement>();
	/** Where a row dragged by finger would land (insert before this index). */
	let touchGap = $state<number | null>(null);

	const upcoming = $derived(player.queue.length - player.index - 1);
	const cachedCount = $derived(player.queue.filter((q) => player.cached.has(player.cacheKey(q.song))).length);
	const remaining = $derived(player.queue.slice(player.index + 1).reduce((sum, q) => sum + (q.song.duration ?? 0), 0));

	// Open on the track that is playing.
	$effect(() => {
		const i = player.index;
		queueMicrotask(() => list?.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' }));
	});

	// Phones: swipe a row to the left to take it out of the queue.
	let swipe = $state<{ i: number; dx: number } | null>(null);
	function swipeStart(e: PointerEvent, i: number) {
		if (!isMobile || i === player.index || e.pointerType === 'mouse' || (e.target as HTMLElement).closest('.grip')) return;
		const x0 = e.clientX;
		const y0 = e.clientY;
		let sideways: boolean | null = null;
		const move = (m: PointerEvent) => {
			const dx = m.clientX - x0;
			const dy = m.clientY - y0;
			if (sideways === null && Math.hypot(dx, dy) > 10) sideways = Math.abs(dx) > Math.abs(dy) * 1.3;
			if (sideways) swipe = { i, dx: Math.min(0, dx) };
		};
		const end = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', end);
			window.removeEventListener('pointercancel', end);
			const gone = swipe?.i === i && swipe.dx < -90;
			swipe = null;
			if (gone) player.remove(i);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', end);
		window.addEventListener('pointercancel', end);
	}

	function drop(to: number) {
		if (dragFrom !== null) player.move(dragFrom, to);
		dragFrom = dragOver = null;
	}
</script>

<div class="panel">
	<header>
		<div class="head-text">
			<!-- On a phone the player's top bar already says "Очередь". -->
			{#if !isMobile}<h2>{t('Очередь')}</h2>{/if}
			<p class="muted small">
				{#if upcoming > 0}{t('{n} впереди · {n2}', { n: plural(upcoming, 'трек', 'трека', 'треков'), n2: formatDuration(remaining) })}{:else}{t('Дальше пусто')}{/if}
			</p>
			{#if player.queue.length && !settings.data.demo}
				<p class="muted small cache" title={t('Скачанные треки переключаются мгновенно и играют без сети')}>
					<Icon name="download" size={13} />
					<span>{t('В кэше {cachedCount} из {n}', { cachedCount, n: player.queue.length })}{#if player.downloading.size} {t('· качается…')}{/if}{#if player.cacheLimited} {t('· кэш заполнен')}{/if}</span>
				</p>
			{/if}
		</div>
		<button class="btn small" onclick={() => player.clearUpcoming()} disabled={upcoming <= 0}>{t('Очистить')}</button>
	</header>

	{#if player.queue.length === 0}
		<div class="empty">
			<Icon name="queue" size={30} />
			<p>{t('Очередь пуста. Включите альбом или плейлист.')}</p>
		</div>
	{:else}
		<div class="list" bind:this={list} role="list">
			{#each player.queue as item, i (item.token)}
				{@const key = player.cacheKey(item.song)}
				{@const prev = player.queue[i - 1]}
				{#if item.auto && i > player.index && (i === player.index + 1 || !prev?.auto || prev.via !== item.via)}
					<p class="auto-note" class:am={item.via === 'audiomuse'}>
						{item.via === 'audiomuse' ? t('Дальше — подобрано AudioMuse') : item.via === 'fallback' ? t('Дальше — без AudioMuse') : t('Дальше — похожие треки')}
					</p>
				{/if}
				<div
					class="row"
					class:current={i === player.index}
					class:played={i < player.index}
					class:over={(dragOver === i && dragFrom !== i) || touchGap === i}
					class:over-end={touchGap === player.queue.length && i === player.queue.length - 1}
					class:touch={isMobile}
					data-i={i}
					role="listitem"
					draggable={isMobile ? undefined : "true"}
					ondragstart={(e) => {
						dragFrom = i;
						e.dataTransfer!.effectAllowed = 'move';
					}}
					ondragover={(e) => {
						e.preventDefault();
						dragOver = i;
					}}
					ondrop={(e) => (e.preventDefault(), drop(i))}
					ondragend={() => (dragFrom = dragOver = null)}
					ondblclick={() => player.jump(i)}
					onpointerdown={(e) => swipeStart(e, i)}
					style:transform={swipe?.i === i ? `translateX(${swipe.dx}px)` : undefined}
					style:opacity={swipe?.i === i ? Math.max(0.3, 1 + swipe.dx / 250) : undefined}
					oncontextmenu={(e) =>
						menu.open(e, songMenu(item.song, i === player.index ? [] : [{ label: '', separator: true }, { label: t('Убрать из очереди'), icon: 'x', action: () => player.remove(i) }]), songHeader(item.song))}
				>
					<button class="thumb" onclick={() => (i === player.index ? player.toggle() : player.jump(i))} aria-label={t('Играть {title}', { title: item.song.title })}>
						<Cover id={item.song.coverArt} size={80} />
						<span class="over-icon"><Icon name={i === player.index && player.playing ? 'pause' : 'play'} size={15} /></span>
					</button>
					<div class="text">
						<div class="title ellipsis">{item.song.title}</div>
						<div class="artist ellipsis">{item.song.artist ?? ''}</div>
					</div>
					<span class="cache-state">
						{#if player.cached.has(key)}
							<span class="ok" title={t('Скачан — играет без сети')}><Icon name="saved" size={14} /></span>
						{:else if player.downloading.has(key)}
							<span class="spinner tiny" title={t('Скачивается')}></span>
						{/if}
					</span>
					<span class="dur tnum">{formatTime(item.song.duration)}</span>
					<!-- On a phone the space goes to the title; a row is removed by swiping it left or from the long-press menu. -->
					{#if isMobile}
						<span></span>
					{:else if i !== player.index}
						<button class="icon-btn remove" onclick={() => player.remove(i)} aria-label={t('Убрать из очереди')}><Icon name="x" size={15} /></button>
					{/if}
					{#if isMobile}
						<button
							class="grip"
							onpointerdown={(e) => touchReorder(e, i, (g) => (touchGap = g), (from, gap) => player.move(from, gapToIndex(from, gap)))}
							aria-label={t('Перетащить {title}', { title: item.song.title })}
						>
							<Icon name="grip" size={20} />
						</button>
					{/if}
				</div>
			{/each}
		</div>
	{/if}
</div>

<style>
	.panel {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 18px 16px 12px 20px;
	}

	.small {
		font-size: 12.5px;
	}

	.head-text {
		flex: 1;
		min-width: 0;
	}

	.cache {
		display: flex;
		align-items: flex-start;
		gap: 5px;
		margin-top: 2px;
		line-height: 1.35;
	}

	.cache :global(svg) {
		flex: none;
		margin-top: 2px;
	}

	.cache-state {
		display: grid;
		place-items: center;
	}

	.ok {
		color: rgb(var(--accent-rgb) / 0.75);
		display: grid;
	}

	.spinner.tiny {
		width: 12px;
		height: 12px;
		border-width: 2px;
	}

	.list {
		flex: 1;
		overflow-y: auto;
		padding: 0 8px 12px;
	}

	.auto-note {
		margin: 10px 12px 4px;
		font-size: 12px;
		color: var(--faint);
	}

	.auto-note.am {
		color: var(--accent);
	}

	.row {
		position: relative;
		display: grid;
		grid-template-columns: 40px minmax(0, 1fr) 16px auto 28px;
		align-items: center;
		gap: 10px;
		height: 52px;
		padding: 0 6px;
		border-radius: var(--radius-sm);
		content-visibility: auto;
		contain-intrinsic-size: auto 52px;
	}

	.row:hover {
		background: var(--surface);
	}

	.row.current {
		background: var(--accent-soft);
	}

	.row.played {
		opacity: 0.5;
	}

	.row.touch {
		grid-template-columns: 40px minmax(0, 1fr) 16px auto 0 40px;
		height: 58px;
		/* Vertical moves scroll the list; sideways ones are the remove swipe. */
		touch-action: pan-y;
	}

	.row.over-end::after {
		content: '';
		position: absolute;
		inset: auto 6px -1px;
		height: 2px;
		border-radius: 2px;
		background: var(--accent);
	}

	.row.over::before {
		content: '';
		position: absolute;
		inset: -1px 6px auto;
		height: 2px;
		border-radius: 2px;
		background: var(--accent);
	}

	.thumb {
		position: relative;
		width: 40px;
		border-radius: 6px;
		overflow: hidden;
	}

	.over-icon {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		background: rgb(0 0 0 / 0.55);
		opacity: 0;
	}

	.row:hover .over-icon {
		opacity: 1;
	}

	.text {
		min-width: 0;
	}

	.title {
		font-weight: 550;
	}

	.current .title {
		color: var(--accent);
	}

	.artist {
		font-size: 12.5px;
		color: var(--muted);
	}

	.dur {
		font-size: 12.5px;
		color: var(--muted);
	}

	.remove {
		width: 28px;
		height: 28px;
		opacity: 0;
	}

	.row:hover .remove,
	.remove:focus-visible {
		opacity: 1;
	}
</style>
