<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app } from '$lib/app.svelte';
	import AlbumCard from '$lib/components/AlbumCard.svelte';
	import ArtistImage from '$lib/components/ArtistImage.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import SongList from '$lib/components/SongList.svelte';
	import { loader } from '$lib/loader.svelte';
	import { audiomuse } from '$lib/audiomuse.svelte';
	import { player } from '$lib/player.svelte';
	import { untrack } from 'svelte';

	let { q }: { q: string } = $props();

	// Search by description ("calm piano for the evening") through AudioMuse, when it is connected.
	const MODE_KEY = 'lumen.audiomuse.searchMode';
	let mode = $state<'text' | 'sound'>(localStorage.getItem(MODE_KEY) === 'sound' ? 'sound' : 'text');
	const canDescribe = $derived(audiomuse.direct === 'on' && !audiomuse.clapOff);
	const describing = $derived(canDescribe && mode === 'sound');
	$effect(() => untrack(() => void audiomuse.detect()));
	function setMode(m: 'text' | 'sound') {
		mode = m;
		localStorage.setItem(MODE_KEY, m);
	}

	// The phone's search tab opens with an empty query: show a hint instead of searching for nothing.
	const result = loader(() => (q.trim() && !describing ? app.api!.search(q) : Promise.resolve(null)));
	const r = $derived(result.value);
	const empty = $derived(!!r && !r.songs.length && !r.albums.length && !r.artists.length);

	// The page follows every keystroke; AudioMuse is asked only once typing pauses.
	const described = loader(async () => {
		const query = q.trim();
		if (!query || !describing) return null;
		await new Promise((done) => setTimeout(done, 600));
		if (query !== q.trim()) return null;
		return audiomuse.textSearch(query, 60);
	});
</script>

<div class="page">
	{#if !q.trim()}
		<div class="empty"><Icon name="search" size={30} /><p>{t('Что будем слушать?')}</p></div>
	{:else}
	<h1>«{q}»</h1>
	{/if}
	{#if canDescribe}
		<div class="modes" role="tablist">
			<button role="tab" class:on={mode === 'text'} aria-selected={mode === 'text'} onclick={() => setMode('text')}>{t('По названию')}</button>
			<button role="tab" class:on={mode === 'sound'} aria-selected={mode === 'sound'} onclick={() => setMode('sound')}>{t('По описанию · AudioMuse')}</button>
		</div>
	{/if}
	{#if describing}
		{#if !q.trim()}
			<p class="muted">{t('Опишите звучание, лучше по-английски — так AudioMuse понимает точнее: «classical relaxed piano», «sad hard rock male vocal».')}</p>
		{:else if described.loading && !described.value}
			<div class="empty"><span class="spinner"></span></div>
		{:else if described.failed}
			<div class="empty"><p>{t('Не получилось спросить AudioMuse.')}</p></div>
		{:else if described.value && !described.value.songs.length}
			<div class="empty"><p>{t('AudioMuse ничего не нашёл по этому описанию.')}</p></div>
		{:else if described.value}
			<div class="section-head">
				<h2>{t('Подобрано AudioMuse')}</h2>
				<button class="btn" onclick={() => described.value && player.playPicked(described.value.songs, 'audiomuse')}><Icon name="play" size={16} />{t('Играть всё')}</button>
			</div>
			<SongList songs={described.value.songs} />
		{/if}
	{:else if result.loading && !r}
		<div class="empty"><span class="spinner"></span></div>
	{:else if empty}
		<div class="empty"><Icon name="search" size={30} /><p>{t('Ничего не найдено. Попробуйте другое написание.')}</p></div>
	{:else if r}
		{#if r.artists.length}
			<div class="section-head"><h2>{t('Исполнители')}</h2></div>
			<div class="artists">
				{#each r.artists as artist (artist.id)}
					<button class="artist" onclick={() => app.go({ name: 'artist', id: artist.id })}>
						<span class="art"><ArtistImage name={artist.name} id={artist.coverArt} size={120} /></span>
						<span class="ellipsis">{artist.name}</span>
					</button>
				{/each}
			</div>
		{/if}
		{#if r.albums.length}
			<div class="section-head"><h2>{t('Альбомы')}</h2></div>
			<div class="grid">{#each r.albums as album (album.id)}<AlbumCard {album} />{/each}</div>
		{/if}
		{#if r.songs.length}
			<div class="section-head"><h2>{t('Треки')}</h2></div>
			<SongList songs={r.songs} />
		{/if}
	{/if}
</div>

<style>
	.modes {
		display: inline-flex;
		gap: 4px;
		margin: 0 0 18px;
		padding: 3px;
		border-radius: 999px;
		background: var(--surface);
	}

	.modes button {
		padding: 6px 14px;
		border-radius: 999px;
		font-size: 13px;
		color: var(--muted);
	}

	.modes button.on {
		background: var(--accent-soft);
		color: var(--accent);
		font-weight: 600;
	}

	.artists {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}

	.artist {
		display: flex;
		align-items: center;
		gap: 10px;
		max-width: 260px;
		height: 52px;
		padding: 0 18px 0 6px;
		border-radius: 999px;
		background: var(--surface);
		font-weight: 600;
		transition: background 0.15s;
	}

	.artist:hover {
		background: var(--surface-hover);
	}

	.art {
		flex: none;
		width: 40px;
	}
</style>
