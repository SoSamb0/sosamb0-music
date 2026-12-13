<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app, type Route } from '$lib/app.svelte';
	import { SMART, type SmartKind } from '$lib/library.svelte';
	import { menu, playlistPlayItems } from '$lib/menu.svelte';
	import Cover from './Cover.svelte';
	import Icon from './Icon.svelte';
	import LogoMark from './LogoMark.svelte';

	const NAV: { route: Route; label: string; icon: string; match: string[] }[] = [
		{ route: { name: 'home' }, label: t('Главная'), icon: 'home', match: ['home'] },
		{ route: { name: 'albums' }, label: t('Альбомы'), icon: 'album', match: ['albums', 'album'] },
		{ route: { name: 'songs' }, label: t('Треки'), icon: 'note', match: ['songs'] },
		{ route: { name: 'artists' }, label: t('Исполнители'), icon: 'artist', match: ['artists', 'artist'] },
		{ route: { name: 'genres' }, label: t('Жанры'), icon: 'genre', match: ['genres', 'genre'] },
		{ route: { name: 'favorites' }, label: t('Избранное'), icon: 'heart', match: ['favorites'] },
	];
	// Used now and then: behind "More", which opens by itself when one of them is the current page.
	const MORE: typeof NAV = [
		{ route: { name: 'downloads' }, label: t('Загруженное'), icon: 'download', match: ['downloads'] },
		{ route: { name: 'radio' }, label: t('Интернет-радио'), icon: 'radio', match: ['radio'] },
		{ route: { name: 'stats' }, label: t('Статистика'), icon: 'stats', match: ['stats'] }
	];

	const current = $derived(app.route);

	/** A section of the sidebar that folds away; remembered between launches. */
	function foldable(key: string, initial: boolean) {
		let open = $state(localStorage.getItem(key) === null ? initial : localStorage.getItem(key) === '1');
		return {
			get open() {
				return open;
			},
			toggle() {
				open = !open;
				localStorage.setItem(key, open ? '1' : '0');
			}
		};
	}
	const more = foldable('lumen.sidebarMoreOpen', false);
	const smart = foldable('lumen.sidebarSmartOpen', true);
	const moreShown = $derived(more.open || MORE.some((m) => m.match.includes(current.name)));

	// The playlist list can be folded away; remembered between launches.
	const FOLD_KEY = 'lumen.sidebarPlaylistsFolded';
	let folded = $state(localStorage.getItem(FOLD_KEY) === '1');
	function toggleFold() {
		folded = !folded;
		localStorage.setItem(FOLD_KEY, folded ? '1' : '0');
	}

	async function create() {
		const name = await app.ask(t('Название плейлиста'));
		if (!name?.trim()) return;
		const ok = await app.attempt(async () => {
			await app.api!.createPlaylist(name.trim(), []);
			return true;
		});
		if (ok) app.refreshPlaylists();
	}

	function playlistMenu(e: MouseEvent, id: string, name: string) {
		menu.open(e, [
			...playlistPlayItems(id, name),
			{ label: t('Открыть'), icon: 'playlist', action: () => app.go({ name: 'playlist', id }) },
			{
				label: t('Переименовать…'),
				icon: 'lyrics',
				action: async () => {
					const next = (await app.ask(t('Новое название'), name))?.trim();
					if (!next || next === name) return;
					const ok = await app.attempt(async () => {
						await app.api!.renamePlaylist(id, next);
						return true;
					});
					if (ok) app.refreshPlaylists();
				}
			},
			{
				label: t('Удалить плейлист'),
				icon: 'trash',
				danger: true,
				action: async () => {
					if (!(await app.confirm(t('Удалить плейлист «{name}»?', { name })))) return;
					const ok = await app.attempt(async () => {
						await app.api!.deletePlaylist(id);
						return true;
					});
					if (!ok) return;
					app.toast(t('Плейлист «{name}» удалён', { name }));
					if (current.name === 'playlist' && current.id === id) app.go({ name: 'home' });
					app.refreshPlaylists();
				}
			}
		]);
	}
</script>

<nav class="sidebar">
	<div class="brand" data-tauri-drag-region>
		<LogoMark size={26} />
		<span class="name">SoSamb0 Music</span>
	</div>

	<div class="links">
		{#each NAV as item (item.label)}
			<button class="link" class:active={item.match.includes(current.name)} onclick={() => app.go(item.route)}>
				<Icon name={item.icon} size={18} />
				<span>{item.label}</span>
			</button>
		{/each}
		<button class="link more" onclick={more.toggle} aria-expanded={moreShown}>
			<Icon name="more" size={18} />
			<span>{t('Ещё')}</span>
			<span class="caret" class:folded={!moreShown} aria-hidden="true"><Icon name="down" size={13} /></span>
		</button>
		{#if moreShown}
			{#each MORE as item (item.label)}
				<button class="link sub" class:active={item.match.includes(current.name)} onclick={() => app.go(item.route)}>
					<Icon name={item.icon} size={17} />
					<span>{item.label}</span>
				</button>
			{/each}
		{/if}
	</div>

	<!-- Smart and own playlists scroll together, so a long list never squeezes either. -->
	<div class="lists">
	<div class="head">
		<button class="fold" onclick={smart.toggle} aria-expanded={smart.open} title={smart.open ? t('Свернуть умные плейлисты') : t('Показать умные плейлисты')}>
			<span>{t('Умные плейлисты')}</span>
			<span class="caret" class:folded={!smart.open} aria-hidden="true"><Icon name="down" size={13} /></span>
		</button>
	</div>
	<div class="links" hidden={!smart.open}>
		{#each Object.entries(SMART) as [id, s] (id)}
			<button class="link pl" class:active={current.name === 'smart' && current.id === id} onclick={() => app.go({ name: 'smart', id: id as SmartKind })} title={s.hint}>
				<span class="thumb smart"><Icon name={s.icon} size={17} /></span>
				<span class="ellipsis">{s.title}</span>
			</button>
		{/each}
	</div>

	<div class="head">
		<button class="fold" onclick={toggleFold} aria-expanded={!folded} title={folded ? t('Показать плейлисты') : t('Свернуть плейлисты')}>
			<span>{t('Плейлисты')}</span>
			<span class="caret" class:folded aria-hidden="true"><Icon name="down" size={13} /></span>
		</button>
		<button class="icon-btn add" onclick={create} aria-label={t('Новый плейлист')} title={t('Новый плейлист')}><Icon name="plus" size={16} /></button>
	</div>
	<div class="playlists" hidden={folded}>
		{#each app.playlists as p (p.id)}
			<button
				class="link pl"
				class:active={current.name === 'playlist' && current.id === p.id}
				onclick={() => app.go({ name: 'playlist', id: p.id })}
				oncontextmenu={(e) => playlistMenu(e, p.id, p.name)}
			>
				<span class="thumb"><Cover id={p.coverArt} size={96} icon="playlist" /></span>
				<span class="pl-text">
					<span class="ellipsis">{p.name}</span>
					{#if p.songCount !== undefined}<small>{t('{songCount} тр.', { songCount: p.songCount })}</small>{/if}
				</span>
			</button>
		{:else}
			<p class="none faint">{t('Пока нет плейлистов')}</p>
		{/each}
	</div>
	</div>

	<button class="link bottom" class:active={current.name === 'settings'} onclick={() => app.go({ name: 'settings' })}>
		<Icon name="settings" size={18} />
		<span>{t('Настройки')}</span>
	</button>
</nav>

<style>
	.sidebar {
		display: flex;
		flex-direction: column;
		width: 228px;
		min-height: 0;
		padding: 0 10px 10px;
		background: rgb(0 0 0 / 0.22);
		border-right: 1px solid var(--line);
	}

	.brand {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 52px;
		padding: 0 10px;
		flex: none;
	}

	.name {
		font: 700 17px/1 'Segoe UI Variable Display', 'Segoe UI', system-ui, sans-serif;
		letter-spacing: -0.01em;
		pointer-events: none;
	}

	.links[hidden] {
		display: none;
	}

	.link.more .caret {
		margin-left: auto;
	}

	.link.sub {
		height: 34px;
		padding-left: 22px;
		font-size: 13.5px;
	}

	.links {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding-top: 4px;
	}

	.link {
		display: flex;
		align-items: center;
		gap: 12px;
		height: 38px;
		padding: 0 12px;
		border-radius: var(--radius-sm);
		color: var(--muted);
		font-weight: 550;
		text-align: left;
		transition:
			background 0.12s,
			color 0.12s;
	}

	.link:hover {
		background: var(--surface);
		color: var(--text);
	}

	.link.active {
		background: var(--surface-hover);
		color: var(--text);
	}

	.link.active :global(svg) {
		color: var(--accent);
	}

	/* Playlists, smart and your own: a picture and a name, big enough to tell apart at a glance. */
	.link.pl {
		height: 44px;
		gap: 10px;
		padding: 0 8px;
		font-weight: 500;
		font-size: 13.5px;
	}

	.thumb {
		flex: none;
		width: 32px;
		height: 32px;
		border-radius: 6px;
		overflow: hidden;
		background: var(--surface);
	}

	.thumb.smart {
		display: grid;
		place-items: center;
		background: var(--accent-soft);
		color: var(--accent);
	}

	.pl-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
		line-height: 1.25;
	}

	.pl-text small {
		font-size: 11.5px;
		color: var(--faint);
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin: 22px 0 4px;
		padding: 0 4px 0 12px;
		font-size: 11.5px;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--faint);
	}

	.fold {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 0;
		font: inherit;
		letter-spacing: inherit;
		text-transform: inherit;
		color: inherit;
		background: none;
		border: 0;
		cursor: pointer;
	}

	.fold:hover {
		color: var(--muted);
	}

	.caret {
		display: flex;
		transition: transform 0.15s;
	}

	.caret.folded {
		transform: rotate(-90deg);
	}

	.playlists[hidden] {
		display: none;
	}

	.add {
		width: 28px;
		height: 28px;
	}

	.lists {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		margin: 0 -4px;
		padding: 0 4px;
		scrollbar-width: thin;
	}

	.playlists {
		display: flex;
		flex-direction: column;
		gap: 1px;
		margin: 0 -4px;
		padding: 0 4px;
	}

	.none {
		padding: 6px 12px;
		font-size: 13px;
	}

	.bottom {
		flex: none;
		margin-top: 8px;
	}
</style>
