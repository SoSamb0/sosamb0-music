<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app, plural } from '$lib/app.svelte';
	import AlbumCard from '$lib/components/AlbumCard.svelte';
	import Hero from '$lib/components/Hero.svelte';
	import ArtistImage from '$lib/components/ArtistImage.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import SongList from '$lib/components/SongList.svelte';
	import { loader } from '$lib/loader.svelte';
	import { player } from '$lib/player.svelte';
	import type { Song } from '$lib/types';

	let { id }: { id: string } = $props();

	const artist = loader(() => app.api!.artist(id));
	/** Every track of the artist's albums, loaded once, on demand. */
	let everything: Promise<Song[]> | null = null;
	function allSongs(): Promise<Song[]> {
		everything ??= app.api!.artist(id).then(async (a) => {
			const full = await Promise.all((a.album ?? []).map((al) => app.api!.album(al.id)));
			return full.flatMap((al) => al.song ?? []);
		});
		return everything;
	}
	// "Popular" comes from Last.fm through the server; without it, from this server's own play counts.
	let topFromServer = $state(false);
	const top = loader(async () => {
		const a = await app.api!.artist(id);
		const lastfm = await app.api!.topSongs(a.name, 10).catch(() => [] as Song[]);
		if (lastfm.length) return lastfm;
		const played = (await allSongs().catch(() => [] as Song[])).filter((s) => (s.playCount ?? 0) > 0);
		topFromServer = played.length > 0;
		return played.sort((x, y) => (y.playCount ?? 0) - (x.playCount ?? 0)).slice(0, 10);
	});
	let starred = $state(false);
	$effect(() => {
		starred = !!artist.value?.starred;
	});
	async function toggleStar() {
		starred = !starred;
		const ok = await app.attempt(async () => {
			await app.api!.star('artist', id, starred);
			return true;
		});
		if (!ok) starred = !starred;
	}

	let tracks = $state.raw<Song[] | null>(null);
	let tracksOpen = $state(false);
	async function toggleTracks() {
		tracksOpen = !tracksOpen;
		if (tracksOpen && !tracks) tracks = (await app.attempt(allSongs)) ?? [];
	}
	const info = loader(() => app.api!.artistInfo(id).catch(() => null));
	let bioOpen = $state(false);
	const albums = $derived([...(artist.value?.album ?? [])].sort((a, b) => (b.year ?? 0) - (a.year ?? 0)));
	let showAllTop = $state(false);
	let busy = $state(false);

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
		<Hero cover={a.coverArt} image={info.value?.image ?? ''} artist={a.name} kind={t('Исполнитель')} title={a.name} round icon="artist">
			{#snippet meta()}<span>{plural(albums.length, 'альбом', 'альбома', 'альбомов')}</span>{/snippet}
			{#snippet actions()}
				<button class="btn primary" onclick={() => play(false)} disabled={busy || !albums.length}><Icon name="play" size={16} />{t('Слушать')}</button>
				<button class="btn" onclick={() => play(true)} disabled={busy || !albums.length}><Icon name="shuffle" size={16} />{t('Перемешать')}</button>
				<button class="btn" onclick={radio} disabled={busy || !albums.length}><Icon name="radio" size={16} />{t('Радио')}</button>
				<button class="icon-btn" class:on={starred} onclick={toggleStar} aria-label={starred ? t('Убрать из избранного') : t('В избранное')} title={starred ? t('Убрать из избранного') : t('В избранное')}>
					<Icon name={starred ? 'heartFill' : 'heart'} />
				</button>
			{/snippet}
		</Hero>

		{#if top.value?.length}
			<div class="section-head">
				<div>
					<h2>{t('Популярное')}</h2>
					{#if topFromServer}<div class="faint src">{t('по прослушиваниям на сервере')}</div>{/if}
				</div>
				{#if top.value.length > 5}
					<button class="btn small" onclick={() => (showAllTop = !showAllTop)}>{showAllTop ? t('Свернуть') : t('Показать все')}</button>
				{/if}
			</div>
			<SongList songs={showAllTop ? top.value : top.value.slice(0, 5)} showArtist={false} />
		{/if}

		<div class="section-head"><h2>{t('Альбомы')}</h2></div>
		<div class="grid">
			{#each albums as album (album.id)}<AlbumCard {album} subtitle="year" />{/each}
		</div>

		{#if albums.length}
			<div class="section-head">
				<h2>{t('Все треки')}</h2>
				<button class="btn small" onclick={toggleTracks}>{tracksOpen ? t('Свернуть') : t('Показать')}</button>
			</div>
			{#if tracksOpen}
				{#if tracks}<SongList songs={tracks} showArtist={false} />{:else}<div class="empty"><span class="spinner"></span></div>{/if}
			{/if}
		{/if}

		{#if info.value?.biography}
			<div class="section-head"><h2>{t('Об исполнителе')}</h2></div>
			<div class="bio" class:open={bioOpen}>
				<p>{info.value.biography}</p>
			</div>
			<div class="bio-tools">
				<button class="btn small" onclick={() => (bioOpen = !bioOpen)}>{bioOpen ? t('Свернуть') : t('Читать полностью')}</button>
				<span class="faint">{t('Биография с Last.fm')}</span>
			</div>
		{/if}

		{#if info.value?.similar.length}
			<div class="section-head"><h2>{t('Похожие исполнители')}</h2></div>
			<div class="similar">
				{#each info.value.similar as s (s.id)}
					<button class="artist-card" onclick={() => app.go({ name: 'artist', id: s.id })}>
						<div class="art"><ArtistImage name={s.name} id={s.coverArt} size={300} /></div>
						<div class="name ellipsis">{s.name}</div>
					</button>
				{/each}
			</div>
		{/if}
	{:else if artist.loading}
		<div class="empty"><span class="spinner"></span></div>
	{:else}
		<div class="empty"><p>{t('Не удалось открыть исполнителя')}</p></div>
	{/if}
</div>

<style>
	.src {
		margin-top: 2px;
		font-size: 13px;
		font-weight: 500;
	}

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
