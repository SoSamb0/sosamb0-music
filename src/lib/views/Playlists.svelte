<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app, plural } from '$lib/app.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { SMART, type SmartKind } from '$lib/library.svelte';
	import { menu } from '$lib/menu.svelte';
	import { settings } from '$lib/settings.svelte';
	import { smartPlaylists } from '$lib/smartPlaylists.svelte';

	const mine = $derived(app.playlists.filter((p) => !smartPlaylists.isSmart(p)));
	const smart = $derived(app.playlists.filter((p) => smartPlaylists.isSmart(p)));

	function pinMenu(e: MouseEvent, id: string, title: string) {
		const pinned = settings.isPinned(id);
		menu.open(e, [{ label: pinned ? t('Открепить с главной') : t('Закрепить на главной'), icon: pinned ? 'x' : 'home', action: () => settings.togglePin(id) }], { title });
	}

	async function create() {
		const name = (await app.ask(t('Название плейлиста')))?.trim();
		if (!name) return;
		const ok = await app.attempt(async () => {
			await app.api!.createPlaylist(name, []);
			return true;
		});
		if (ok) app.refreshPlaylists();
	}
</script>

<div class="page">
	<div class="head">
		<h1>{t('Плейлисты')}</h1>
		<button class="btn" onclick={create}><Icon name="plus" size={18} />{t('Новый')}</button>
	</div>

	<h2 class="sub">{t('Умные')}</h2>
	<div class="list">
		{#each Object.entries(SMART) as [id, s] (id)}
			<button class="row" onclick={() => app.go({ name: 'smart', id: id as SmartKind })} oncontextmenu={(e) => pinMenu(e, `smart:${id}`, s.title)}>
				<span class="ico"><Icon name={s.icon} size={20} /></span>
				<span class="grow">
					<span class="ellipsis">{s.title}</span>
					<span class="hint ellipsis">{s.hint}</span>
				</span>
			</button>
		{/each}
		{#each smart as p (p.id)}
			<button class="row" onclick={() => app.go({ name: 'playlist', id: p.id })} oncontextmenu={(e) => pinMenu(e, p.id, p.name)}>
				<span class="ico"><Icon name="sparkle" size={20} /></span>
				<span class="grow">
					<span class="ellipsis">{p.name}</span>
					<span class="hint">{t('Ваши правила{n}', { n: p.songCount !== undefined ? ` · ${plural(p.songCount, 'трек', 'трека', 'треков')}` : '' })}</span>
				</span>
			</button>
		{/each}
		<button class="row" onclick={() => app.go({ name: 'smartEdit' })}>
			<span class="ico"><Icon name="plus" size={20} /></span>
			<span class="grow">
				<span class="ellipsis">{t('Создать умный плейлист')}</span>
				<span class="hint">{t('Свои правила: жанр, годы, качество, сколько и когда слушали')}</span>
			</span>
		</button>
	</div>

	<h2 class="sub">{t('Мои')}</h2>
	<div class="list">
		{#each mine as p (p.id)}
			<button class="row" onclick={() => app.go({ name: 'playlist', id: p.id })} oncontextmenu={(e) => pinMenu(e, p.id, p.name)}>
				<span class="ico"><Icon name="playlist" size={20} /></span>
				<span class="grow">
					<span class="ellipsis">{p.name}</span>
					{#if p.songCount !== undefined}<span class="hint">{plural(p.songCount, 'трек', 'трека', 'треков')}</span>{/if}
				</span>
			</button>
		{:else}
			<p class="muted">{t('Пока нет плейлистов')}</p>
		{/each}
	</div>
</div>

<style>
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}

	/* Phones: clear of the floating sound button in the top corner. */
	:global(html[data-mobile]) .head {
		padding-right: 50px;
	}

	.btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		height: 36px;
		padding: 0 14px;
		border-radius: 999px;
		background: var(--surface-strong);
	}

	.sub {
		margin: 22px 0 6px;
		font-size: 13px;
		color: var(--muted);
		text-transform: uppercase;
		letter-spacing: 0.06em;
	}

	.list {
		display: flex;
		flex-direction: column;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 14px;
		min-height: 60px;
		padding: 6px;
		border-bottom: 1px solid var(--line);
		text-align: left;
	}

	.grow {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
		font-size: 16px;
	}

	.hint {
		font-size: 12.5px;
		color: var(--muted);
	}

	.ico {
		flex: none;
		display: grid;
		place-items: center;
		width: 42px;
		height: 42px;
		border-radius: 10px;
		background: var(--card);
		color: var(--accent);
	}
</style>
