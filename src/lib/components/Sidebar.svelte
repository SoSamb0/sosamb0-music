<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app, type Route } from '$lib/app.svelte';
	import { SMART, type SmartKind } from '$lib/library.svelte';
	import { menu, playlistPlayItems } from '$lib/menu.svelte';
	import Icon from './Icon.svelte';
	import LogoMark from './LogoMark.svelte';

	const NAV: { route: Route; label: string; icon: string; match: string[] }[] = [
		{ route: { name: 'home' }, label: t('Главная'), icon: 'home', match: ['home'] },
		{ route: { name: 'albums' }, label: t('Альбомы'), icon: 'album', match: ['albums', 'album'] },
		{ route: { name: 'songs' }, label: t('Треки'), icon: 'note', match: ['songs'] },
		{ route: { name: 'artists' }, label: t('Исполнители'), icon: 'artist', match: ['artists', 'artist'] },
		{ route: { name: 'genres' }, label: t('Жанры'), icon: 'genre', match: ['genres', 'genre'] },
		{ route: { name: 'favorites' }, label: t('Избранное'), icon: 'heart', match: ['favorites'] },
		{ route: { name: 'downloads' }, label: t('Загруженное'), icon: 'download', match: ['downloads'] },
		{ route: { name: 'radio' }, label: t('Интернет-радио'), icon: 'radio', match: ['radio'] },
		{ route: { name: 'stats' }, label: t('Статистика'), icon: 'stats', match: ['stats'] }
	];

	const current = $derived(app.route);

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
	</div>

	<div class="head"><span>{t('Умные плейлисты')}</span></div>
	<div class="links">
		{#each Object.entries(SMART) as [id, s] (id)}
			<button class="link small" class:active={current.name === 'smart' && current.id === id} onclick={() => app.go({ name: 'smart', id: id as SmartKind })} title={s.hint}>
				<Icon name={s.icon} size={16} />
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
				class="link small"
				class:active={current.name === 'playlist' && current.id === p.id}
				onclick={() => app.go({ name: 'playlist', id: p.id })}
				oncontextmenu={(e) => playlistMenu(e, p.id, p.name)}
			>
				<span class="ellipsis">{p.name}</span>
			</button>
		{:else}
			<p class="none faint">{t('Пока нет плейлистов')}</p>
		{/each}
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

	.link.small {
		height: 32px;
		font-weight: 450;
		font-size: 13.5px;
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

	.playlists {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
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
