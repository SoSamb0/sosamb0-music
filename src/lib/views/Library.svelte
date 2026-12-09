<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app, type Route } from '$lib/app.svelte';
	import Icon from '$lib/components/Icon.svelte';

	const ITEMS: { route: Route; label: string; icon: string }[] = [
		{ route: { name: 'albums' }, label: t('Альбомы'), icon: 'album' },
		{ route: { name: 'songs' }, label: t('Треки'), icon: 'note' },
		{ route: { name: 'artists' }, label: t('Исполнители'), icon: 'artist' },
		{ route: { name: 'genres' }, label: t('Жанры'), icon: 'genre' },
		{ route: { name: 'favorites' }, label: t('Избранное'), icon: 'heart' },
		{ route: { name: 'downloads' }, label: t('Загруженное'), icon: 'download' },
		{ route: { name: 'radio' }, label: t('Интернет-радио'), icon: 'radio' },
		{ route: { name: 'remote' }, label: t('Пульт для компьютера'), icon: 'computer' },
		{ route: { name: 'wrapped' }, label: t('Итоги года'), icon: 'sparkle' },
		{ route: { name: 'stats' }, label: t('Статистика'), icon: 'stats' },
		{ route: { name: 'settings' }, label: t('Настройки'), icon: 'settings' }
	];
</script>

<div class="page">
	<h1>{t('Библиотека')}</h1>
	<div class="list">
		{#each ITEMS as item (item.label)}
			<button class="row" onclick={() => app.go(item.route)}>
				<span class="ico"><Icon name={item.icon} size={20} /></span>
				<span class="grow">{item.label}</span>
				<Icon name="right" size={16} />
			</button>
		{/each}
	</div>
</div>

<style>
	.list {
		display: flex;
		flex-direction: column;
		margin-top: 12px;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 14px;
		height: 56px;
		padding: 0 6px;
		border-bottom: 1px solid var(--line);
		font-size: 16px;
		text-align: left;
		color: var(--faint);
	}

	.row .grow {
		flex: 1;
		color: var(--text);
	}

	.ico {
		display: grid;
		place-items: center;
		width: 38px;
		height: 38px;
		border-radius: 10px;
		background: var(--surface);
		color: var(--accent);
	}
</style>
