<script lang="ts">
	// "Similar by sound": the tracks AudioMuse finds closest to the playing one (or to the track
	// the menu was opened on), closest first, with how close they are.
	import { t } from '$lib/i18n.svelte';
	import { app } from '$lib/app.svelte';
	import { audiomuse, fallbackNote, type Pick } from '$lib/audiomuse.svelte';
	import { menu, songHeader, songMenu } from '$lib/menu.svelte';
	import { player } from '$lib/player.svelte';
	import { isMobile } from '$lib/platform';
	import type { Song } from '$lib/types';
	import Cover from './Cover.svelte';
	import Icon from './Icon.svelte';

	const seed = $derived(app.similarSeed ?? player.current ?? null);
	const seedId = $derived(seed && !seed.radioUrl ? seed.id : '');

	let pick = $state<Pick | null>(null);
	let loading = $state(false);
	let error = $state('');
	let request = 0;

	$effect(() => {
		const id = seedId;
		const song = seed;
		const mine = ++request;
		pick = null;
		error = '';
		if (!id || !song) return;
		loading = true;
		audiomuse
			.similar(song, 30, 'list')
			.then((p) => mine === request && (pick = p))
			.catch((e) => mine === request && (error = e instanceof Error ? e.message : String(e)))
			.finally(() => mine === request && (loading = false));
	});

	function playFrom(i: number) {
		if (!pick) return;
		player.playPicked(pick.songs.slice(i), pick.via);
	}

	function percent(s: Song): string {
		const v = pick?.scores.get(s.id);
		return v === undefined ? '' : `${Math.round(v * 100)}%`;
	}
</script>

<div class="panel">
	<header>
		<div class="head-text">
			{#if !isMobile}<h2>{t('Похоже по звучанию')}</h2>{/if}
			{#if seed && !seed.radioUrl}
				<p class="muted small ellipsis">{seed.title}{seed.artist ? ` · ${seed.artist}` : ''}</p>
			{/if}
		</div>
		{#if app.similarSeed && player.current && app.similarSeed.id !== player.current.id}
			<button class="btn small" onclick={() => (app.similarSeed = null)}>{t('К текущему')}</button>
		{/if}
	</header>

	{#if !seedId}
		<div class="empty"><Icon name="wave" size={30} /><p>{t('Включите трек — здесь появятся похожие по звучанию.')}</p></div>
	{:else if loading}
		<div class="empty"><span class="spinner"></span></div>
	{:else if error}
		<div class="empty"><p>{error}</p></div>
	{:else if pick}
		<p class="source" class:am={pick.via === 'audiomuse'}>
			{pick.via === 'audiomuse' ? t('Подобрано AudioMuse') : fallbackNote(pick.reason)}
		</p>
		{#if !pick.songs.length}
			<div class="empty"><p>{t('Похожих треков не нашлось.')}</p></div>
		{/if}
		<div class="list" role="list">
			{#each pick.songs as song, i (song.id)}
				<div class="row" class:touch={isMobile} role="listitem" ondblclick={() => playFrom(i)} oncontextmenu={(e) => menu.open(e, songMenu(song), songHeader(song))}>
					<button class="thumb" onclick={() => playFrom(i)} aria-label={t('Играть {title}', { title: song.title })}>
						<Cover id={song.coverArt} size={80} />
						<span class="over-icon"><Icon name="play" size={15} /></span>
					</button>
					<div class="text">
						<div class="title ellipsis">{song.title}</div>
						<div class="artist ellipsis">{song.artist ?? ''}</div>
					</div>
					<span class="pct tnum">{percent(song)}</span>
					<button class="icon-btn add" onclick={() => player.enqueue([song])} aria-label={t('Добавить в очередь')} title={t('Добавить в очередь')}>
						<Icon name="plus" size={16} />
					</button>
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
		padding: 18px 16px 8px 20px;
	}

	.head-text {
		flex: 1;
		min-width: 0;
	}

	.small {
		font-size: 12.5px;
	}

	.source {
		margin: 0 20px 6px;
		font-size: 12px;
		color: var(--faint);
	}

	.source.am {
		color: var(--accent);
	}

	.empty {
		display: grid;
		place-items: center;
		gap: 10px;
		padding: 40px 24px;
		text-align: center;
		color: var(--muted);
	}

	.list {
		flex: 1;
		overflow-y: auto;
		padding: 0 8px 12px;
	}

	.row {
		display: grid;
		grid-template-columns: 40px minmax(0, 1fr) auto 32px;
		align-items: center;
		gap: 10px;
		height: 52px;
		padding: 0 6px;
		border-radius: var(--radius-sm);
	}

	.row.touch {
		height: 58px;
		grid-template-columns: 40px minmax(0, 1fr) auto 40px;
	}

	.row:hover {
		background: var(--surface);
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

	.artist,
	.pct {
		font-size: 12.5px;
		color: var(--muted);
	}

	.add {
		width: 30px;
		height: 30px;
	}
</style>
