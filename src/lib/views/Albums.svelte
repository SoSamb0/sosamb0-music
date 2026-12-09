<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { untrack } from 'svelte';
	import { app } from '$lib/app.svelte';
	import AlbumCard from '$lib/components/AlbumCard.svelte';
	import { GENRE_SEP } from '$lib/genres';
	import type { Album, AlbumListType } from '$lib/types';

	// One genre, or several spellings of one ("Hip-Hop", "Hip Hop") joined by GENRE_SEP, the first shown.
	let { genre }: { genre?: string } = $props();
	const genres = $derived(genre ? genre.split(GENRE_SEP) : []);
	/** Next offset of each genre's list; -1 once that list has ended. */
	let offsets: number[] = [];

	const SORTS: { type: AlbumListType; label: string }[] = [
		{ type: 'newest', label: t('Новые') },
		{ type: 'alphabeticalByName', label: t('По алфавиту') },
		{ type: 'frequent', label: t('Часто слушаемые') },
		{ type: 'recent', label: t('Недавно слушали') },
		{ type: 'random', label: t('Случайные') }
	];
	const PAGE = 60;

	let sort = $state<AlbumListType>('newest');
	let albums = $state<Album[]>([]);
	let loading = $state(false);
	let done = $state(false);
	let sentinel = $state<HTMLElement>();
	let run = 0;

	const type = $derived<AlbumListType>(genre ? 'byGenre' : sort);

	async function more() {
		if (loading || done) return;
		loading = true;
		const mine = run;
		const page = genres.length
			? await app.attempt(async () => {
					const parts = await Promise.all(
						genres.map((g, i) => (offsets[i] < 0 ? Promise.resolve([] as Album[]) : app.api!.albumList('byGenre', PAGE, offsets[i], g)))
					);
					parts.forEach((p, i) => (offsets[i] = offsets[i] < 0 || p.length < PAGE ? -1 : offsets[i] + p.length));
					return parts.flat();
				})
			: await app.attempt(() => app.api!.albumList(type, PAGE, albums.length));
		if (mine !== run) return;
		loading = false;
		if (!page || (genres.length ? offsets.every((o) => o < 0) : page.length < PAGE)) done = true;
		if (page) {
			// Random pages repeat albums, and an album tagged with two spellings of a genre comes in both
			// lists of the same page: keep each one once.
			const seen = new Set(albums.map((a) => a.id));
			albums.push(...page.filter((a) => !seen.has(a.id) && (seen.add(a.id), true)));
		}
	}

	// Start over when the sort order or genre changes.
	$effect(() => {
		type;
		genre;
		// Only the sort order and genre should restart the list, not the paging state.
		untrack(() => {
			run++;
			offsets = genres.map(() => 0);
			albums = [];
			done = false;
			loading = false;
			more();
		});
	});

	// Load the next page as the end of the grid approaches.
	$effect(() => {
		if (!sentinel) return;
		const observer = new IntersectionObserver((entries) => entries[0].isIntersecting && more(), { rootMargin: '600px' });
		observer.observe(sentinel);
		return () => observer.disconnect();
	});
</script>

<div class="page">
	<h1>{genres[0] ?? t('Альбомы')}</h1>
	{#if !genre}
		<div class="sorts">
			{#each SORTS as s (s.type)}
				<button class="chip" class:on={sort === s.type} onclick={() => (sort = s.type)}>{s.label}</button>
			{/each}
		</div>
	{/if}

	<div class="grid">
		{#each albums as album (album.id)}<AlbumCard {album} />{/each}
	</div>
	{#if !loading && done && albums.length === 0}
		<div class="empty"><p>{t('Здесь пока нет альбомов')}</p></div>
	{/if}
	<div bind:this={sentinel} class="sentinel">{#if loading}<span class="spinner"></span>{/if}</div>
</div>

<style>
	.sorts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin: 16px 0 4px;
	}

	.grid {
		margin-top: 20px;
	}

	.sentinel {
		display: grid;
		place-items: center;
		height: 70px;
	}
</style>
