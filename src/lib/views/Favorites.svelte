<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app, plural } from '$lib/app.svelte';
	import AlbumCard from '$lib/components/AlbumCard.svelte';
	import ArtistImage from '$lib/components/ArtistImage.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import SongList from '$lib/components/SongList.svelte';
	import { loader } from '$lib/loader.svelte';
	import { player } from '$lib/player.svelte';

	const starred = loader(() => app.api!.starred());
	const songs = $derived(starred.value?.songs ?? []);
	const albums = $derived(starred.value?.albums ?? []);
	const artists = $derived(starred.value?.artists ?? []);
	let tab = $state<'songs' | 'albums' | 'artists'>('songs');
	// Open the first tab that has something.
	$effect(() => {
		if (starred.value && !songs.length) tab = albums.length ? 'albums' : artists.length ? 'artists' : 'songs';
	});
</script>

<div class="page">
	<div class="head">
		<div>
			<h1>{t('Избранное')}</h1>
			<p class="muted">
				{[plural(songs.length, 'трек', 'трека', 'треков'), albums.length && plural(albums.length, 'альбом', 'альбома', 'альбомов'), artists.length && plural(artists.length, 'исполнитель', 'исполнителя', 'исполнителей')].filter(Boolean).join(' · ')}
			</p>
		</div>
		<div class="actions">
			<button class="btn primary" onclick={() => player.play(songs)} disabled={!songs.length}><Icon name="play" size={16} />{t('Слушать')}</button>
			<button class="btn" onclick={() => player.play(songs, 0, true)} disabled={!songs.length}><Icon name="shuffle" size={16} />{t('Перемешать')}</button>
		</div>
	</div>

	{#if starred.loading}
		<div class="empty"><span class="spinner"></span></div>
	{:else if !songs.length && !albums.length && !artists.length}
		<div class="empty"><Icon name="heart" size={30} /><p>{t('Отмечайте сердечком треки, альбомы и исполнителей — они появятся здесь')}</p></div>
	{:else}
		<div class="tabs" role="tablist">
			<button class="chip" class:on={tab === 'songs'} role="tab" aria-selected={tab === 'songs'} onclick={() => (tab = 'songs')}>{t('Треки · {n}', { n: songs.length })}</button>
			<button class="chip" class:on={tab === 'albums'} role="tab" aria-selected={tab === 'albums'} onclick={() => (tab = 'albums')}>{t('Альбомы · {n}', { n: albums.length })}</button>
			<button class="chip" class:on={tab === 'artists'} role="tab" aria-selected={tab === 'artists'} onclick={() => (tab = 'artists')}>{t('Исполнители · {n}', { n: artists.length })}</button>
		</div>
		{#if tab === 'songs'}
			{#if songs.length}<SongList {songs} />{:else}<div class="empty"><p>{t('Нет избранных треков — сердечко есть у каждого трека.')}</p></div>{/if}
		{:else if tab === 'albums'}
			{#if albums.length}
				<div class="grid">{#each albums as album (album.id)}<AlbumCard {album} />{/each}</div>
			{:else}<div class="empty"><p>{t('Нет избранных альбомов — сердечко есть на странице альбома.')}</p></div>{/if}
		{:else if artists.length}
			<div class="people">
				{#each artists as a (a.id)}
					<button class="person" onclick={() => app.go({ name: 'artist', id: a.id })}>
						<div class="art"><ArtistImage name={a.name} id={a.coverArt} size={300} /></div>
						<div class="ellipsis name">{a.name}</div>
					</button>
				{/each}
			</div>
		{:else}<div class="empty"><p>{t('Нет избранных исполнителей — сердечко есть на странице исполнителя.')}</p></div>{/if}
	{/if}
</div>

<style>
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		justify-content: space-between;
		gap: 12px 16px;
		margin-bottom: 20px;
	}

	.actions {
		display: flex;
		gap: 8px;
	}

	.tabs {
		display: flex;
		gap: 6px;
		margin-bottom: 16px;
	}

	.people {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
		gap: 8px;
	}

	.person {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 10px;
		min-width: 0;
		padding: 12px 8px;
		border-radius: var(--radius);
	}

	.person:hover {
		background: var(--surface);
	}

	.person .art {
		width: 82%;
		border-radius: 50%;
		box-shadow: 0 8px 24px rgb(0 0 0 / 0.35);
	}

	.name {
		max-width: 100%;
		font-weight: 600;
		font-size: 13.5px;
	}
</style>
