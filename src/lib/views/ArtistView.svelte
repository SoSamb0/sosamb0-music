<script lang="ts">
	import { app, plural } from '$lib/app.svelte';
	import AlbumCard from '$lib/components/AlbumCard.svelte';
	import Hero from '$lib/components/Hero.svelte';
	import Cover from '$lib/components/Cover.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import SongList from '$lib/components/SongList.svelte';
	import { loader } from '$lib/loader.svelte';
	import { player } from '$lib/player.svelte';
	import type { Song } from '$lib/types';

	let { id }: { id: string } = $props();

	const artist = loader(() => app.api!.artist(id));
	const top = loader(async () => {
		const a = await app.api!.artist(id);
		return app.api!.topSongs(a.name, 10).catch(() => [] as Song[]);
	});
	const info = loader(() => app.api!.artistInfo(id).catch(() => null));
	let bioOpen = $state(false);
	const albums = $derived([...(artist.value?.album ?? [])].sort((a, b) => (b.year ?? 0) - (a.year ?? 0)));
	let showAllTop = $state(false);
	let busy = $state(false);

	async function allSongs(): Promise<Song[]> {
		const full = await Promise.all(albums.map((a) => app.api!.album(a.id)));
		return full.flatMap((a) => a.song ?? []);
	}

	async function play(shuffled: boolean) {
		busy = true;
		const songs = await app.attempt(allSongs);
		busy = false;
		if (songs?.length) player.play(songs, 0, shuffled);
	}

	async function radio() {
		const seed = top.value?.[0] ?? (await app.attempt(allSongs))?.[0];
		if (seed) player.radio(seed);
	}
</script>

<div class="page">
	{#if artist.value}
		{@const a = artist.value}
		<Hero cover={a.coverArt} image={info.value?.image ?? ''} kind="Исполнитель" title={a.name} round icon="artist">
			{#snippet meta()}<span>{plural(albums.length, 'альбом', 'альбома', 'альбомов')}</span>{/snippet}
			{#snippet actions()}
				<button class="btn primary" onclick={() => play(false)} disabled={busy || !albums.length}><Icon name="play" size={16} />Слушать</button>
				<button class="btn" onclick={() => play(true)} disabled={busy || !albums.length}><Icon name="shuffle" size={16} />Перемешать</button>
				<button class="btn" onclick={radio} disabled={busy || !albums.length}><Icon name="radio" size={16} />Радио</button>
			{/snippet}
		</Hero>

		{#if top.value?.length}
			<div class="section-head">
				<h2>Популярное</h2>
				{#if top.value.length > 5}
					<button class="btn small" onclick={() => (showAllTop = !showAllTop)}>{showAllTop ? 'Свернуть' : 'Показать все'}</button>
				{/if}
			</div>
			<SongList songs={showAllTop ? top.value : top.value.slice(0, 5)} showArtist={false} />
		{/if}

		<div class="section-head"><h2>Альбомы</h2></div>
		<div class="grid">
			{#each albums as album (album.id)}<AlbumCard {album} subtitle="year" />{/each}
		</div>

		{#if info.value?.biography}
			<div class="section-head"><h2>Об исполнителе</h2></div>
			<div class="bio" class:open={bioOpen}>
				<p>{info.value.biography}</p>
			</div>
			<div class="bio-tools">
				<button class="btn small" onclick={() => (bioOpen = !bioOpen)}>{bioOpen ? 'Свернуть' : 'Читать полностью'}</button>
				<span class="faint">Биография с Last.fm</span>
			</div>
		{/if}

		{#if info.value?.similar.length}
			<div class="section-head"><h2>Похожие исполнители</h2></div>
			<div class="similar">
				{#each info.value.similar as s (s.id)}
					<button class="artist-card" onclick={() => app.go({ name: 'artist', id: s.id })}>
						<div class="art"><Cover id={s.coverArt} size={300} round icon="artist" /></div>
						<div class="name ellipsis">{s.name}</div>
					</button>
				{/each}
			</div>
		{/if}
	{:else if artist.loading}
		<div class="empty"><span class="spinner"></span></div>
	{:else}
		<div class="empty"><p>Не удалось открыть исполнителя</p></div>
	{/if}
</div>

<style>
	.bio {
		position: relative;
		max-width: 820px;
		max-height: 6.6em;
		overflow: hidden;
		line-height: 1.6;
		color: var(--muted);
		white-space: pre-line;
	}

	/* Fade the collapsed text out over any background (the page shows the blurred cover). */
	.bio:not(.open) {
		mask-image: linear-gradient(#000 55%, transparent);
	}

	.bio.open {
		max-height: none;
	}

	.bio-tools {
		display: flex;
		align-items: center;
		gap: 12px;
		margin: 10px 0 8px;
		font-size: 12px;
	}

	.similar {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
		gap: 18px;
	}

	.artist-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		min-width: 0;
		text-align: center;
	}

	.artist-card .art {
		width: 100%;
	}

	.artist-card .name {
		max-width: 100%;
		font-weight: 600;
		font-size: 14px;
	}
</style>
