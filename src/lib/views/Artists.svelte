<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app, plural } from '$lib/app.svelte';
	import ArtistImage from '$lib/components/ArtistImage.svelte';
	import { loader } from '$lib/loader.svelte';

	const artists = loader(() => app.api!.artists());
	let filter = $state('');

	const shown = $derived.by(() => {
		const q = filter.trim().toLowerCase();
		const list = artists.value ?? [];
		return q ? list.filter((a) => a.name.toLowerCase().includes(q)) : list;
	});

	// Alphabet strip: the first artist of each letter ("#" for digits and symbols). Accents fold into
	// their letter (É → E, Ø → O), and the letters go in a fixed order — #, Latin, Cyrillic, the rest —
	// whatever order the server sorted the artists in.
	const FOLD: Record<string, string> = { Ø: 'O', Ł: 'L', Æ: 'A', Œ: 'O', Đ: 'D', Ð: 'D', Þ: 'T', Ё: 'Е' }; // i18n-ignore
	// The articles Navidrome sorts without ("La Femme" goes under F), so the strip agrees with its order.
	const ARTICLE = /^(the|el|la|los|las|le|les|os|as|o|a)\s+(?=\S)/i;
	const letterOf = (name: string) => {
		const c = name.trim().replace(ARTICLE, '')[0]?.toUpperCase() ?? '#';
		if (!/\p{L}/u.test(c)) return '#';
		if (FOLD[c] || /[А-Я]/.test(c)) return FOLD[c] ?? c;
		return c.normalize('NFD')[0];
	};
	const script = (l: string) => (l === '#' ? 0 : /[A-Z]/.test(l) ? 1 : /[А-Я]/.test(l) ? 2 : 3);
	const letters = $derived.by(() => {
		const out = new Map<string, string>();
		for (const a of shown) {
			const l = letterOf(a.name);
			if (!out.has(l)) out.set(l, a.id);
		}
		return [...out].sort(([a], [b]) => script(a) - script(b) || a.localeCompare(b, 'ru'));
	});
	function jump(id: string) {
		document.getElementById(`artist-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}
</script>

<div class="page">
	<div class="head">
		<h1>{t('Исполнители')}</h1>
		<input class="field filter" bind:value={filter} placeholder={t('Фильтр')} aria-label={t('Фильтр исполнителей')} onkeydown={(e) => e.stopPropagation()} />
	</div>

	{#if artists.loading}
		<div class="empty"><span class="spinner"></span></div>
	{:else if shown.length === 0}
		<div class="empty"><p>{t('Никого не найдено')}</p></div>
	{:else}
		{#if letters.length > 3}
			<nav class="az" aria-label={t('По буквам')}>
				{#each letters as [l, id] (l)}<button onclick={() => jump(id)}>{l}</button>{/each}
			</nav>
		{/if}
		<div class="grid">
			{#each shown as artist (artist.id)}
				<button class="artist" id="artist-{artist.id}" onclick={() => app.go({ name: 'artist', id: artist.id })}>
					<div class="art"><ArtistImage name={artist.name} id={artist.coverArt} size={300} /></div>
					<div class="name ellipsis">{artist.name}</div>
					{#if artist.albumCount}<div class="sub">{plural(artist.albumCount, 'альбом', 'альбома', 'альбомов')}</div>{/if}
				</button>
			{/each}
		</div>
	{/if}
</div>

<style>
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		margin-bottom: 22px;
	}

	.az {
		position: sticky;
		top: var(--sticky-top, 0px);
		z-index: 5;
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
		margin: -8px 0 14px;
		padding: 6px 0;
		background: linear-gradient(180deg, rgb(12 12 16 / 0.85), rgb(12 12 16 / 0.6));
		backdrop-filter: blur(16px);
		border-radius: 10px;
	}

	.az button {
		min-width: 28px;
		height: 28px;
		padding: 0 6px;
		border-radius: 7px;
		font-size: 12.5px;
		font-weight: 600;
		color: var(--muted);
	}

	.az button:hover {
		background: var(--surface-hover);
		color: var(--text);
	}

	.artist {
		scroll-margin-top: calc(var(--sticky-top, 0px) + 56px);
	}

	.filter {
		width: 220px;
		min-width: 0;
		height: 36px;
		border-radius: 999px;
	}

	/* Phones: the strip is one row that scrolls sideways and stays under the floating buttons. */
	:global(html[data-mobile]) .az {
		--sticky-top: calc(var(--sat, env(safe-area-inset-top, 0px)) + 52px);
		flex-wrap: nowrap;
		overflow-x: auto;
		scrollbar-width: none;
		margin-inline: -4px;
		padding-inline: 4px;
	}

	:global(html[data-mobile]) .az button {
		flex: none;
		min-width: 32px;
		height: 32px;
		font-size: 13.5px;
	}

	:global(html[data-mobile]) .head {
		flex-wrap: wrap;
	}

	:global(html[data-mobile]) .filter {
		flex: 1 1 160px;
	}

	.artist {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		min-width: 0;
		padding: 12px 8px;
		border-radius: var(--radius);
		text-align: center;
		transition: background 0.15s;
		content-visibility: auto;
		contain-intrinsic-size: auto 230px;
	}

	.artist:hover {
		background: var(--surface);
	}

	.art {
		width: 82%;
		margin-bottom: 10px;
		border-radius: 50%;
		box-shadow: 0 8px 24px rgb(0 0 0 / 0.35);
	}

	.name {
		max-width: 100%;
		font-weight: 600;
	}

	.sub {
		font-size: 13px;
		color: var(--muted);
	}
</style>
