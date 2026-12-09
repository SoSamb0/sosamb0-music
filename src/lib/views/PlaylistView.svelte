<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import DownloadButton from '$lib/components/DownloadButton.svelte';
	import { app, formatDuration, plural } from '$lib/app.svelte';
	import Hero from '$lib/components/Hero.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import SongList from '$lib/components/SongList.svelte';
	import { loader } from '$lib/loader.svelte';
	import { player } from '$lib/player.svelte';
	import { findDuplicates, type Duplicates } from '$lib/duplicates';
	import { describe } from '$lib/smart';
	import { smartPlaylists } from '$lib/smartPlaylists.svelte';

	let { id }: { id: string } = $props();

	// Reloads when tracks are added to or removed from any playlist.
	const playlist = loader(() => {
		app.playlistRevision;
		return app.api!.playlist(id);
	});
	const songs = $derived(playlist.value?.entry ?? []);
	/** Rules of a smart playlist; its tracks come from them, not from editing by hand. */
	const rules = $derived(smartPlaylists.rules(playlist.value));
	const updating = $derived(smartPlaylists.busy.includes(id));
	let checked = false;
	$effect(() => {
		const p = playlist.value;
		if (p && rules && !checked) {
			checked = true;
			smartPlaylists.opened(p);
		}
	});

	/** Show the new order at once, then save it; on failure the reload puts the old order back. */
	let pending = $state<typeof songs | null>(null);
	const shown = $derived(pending ?? songs);

	async function move(order: number[]) {
		const before = songs;
		pending = order.map((i) => before[i]);
		const ok = await app.attempt(async () => {
			await app.api!.reorderPlaylist(id, pending!.map((s) => s.id), before.length);
			return true;
		}, t('Не удалось сохранить порядок треков'));
		if (ok) app.refreshPlaylists();
		else playlist.reload();
	}

	// Clear the optimistic order once the server's copy arrives.
	$effect(() => {
		songs;
		pending = null;
	});

	let list = $state<ReturnType<typeof SongList>>();
	/** Result of the last duplicate scan; cleared when the playlist changes. */
	let dups = $state<Duplicates | null>(null);

	function scan() {
		const found = findDuplicates(shown);
		if (!found.exact.length && !found.similar.length) {
			dups = null;
			app.toast(t('Повторов в плейлисте нет'));
			return;
		}
		dups = found;
	}

	async function removeExact() {
		if (!dups?.exact.length) return;
		const n = dups.exact.length;
		if (!(await app.confirm(t('Убрать из плейлиста повторы: {n}? Первое вхождение каждого трека останется.', { n }), t('Убрать')))) return;
		await remove(dups.exact);
		dups = null;
	}

	$effect(() => {
		songs;
		dups = null;
	});

	async function remove(indexes: number | number[]) {
		const count = [indexes].flat().length;
		const ok = await app.attempt(async () => {
			await app.api!.removeFromPlaylist(id, indexes);
			return true;
		});
		if (ok) {
			app.toast(count === 1 ? t('Трек убран из плейлиста') : t('Убрано из плейлиста: {count}', { count }));
			app.refreshPlaylists();
		}
	}
</script>

<div class="page">
	{#if playlist.value}
		{@const p = playlist.value}
		<Hero cover={p.coverArt ?? songs[0]?.coverArt} kind={rules ? t('Умный плейлист') : t('Плейлист')} title={p.name} icon={rules ? 'sparkle' : 'playlist'}>
			{#snippet meta()}
				<span>{plural(songs.length, 'трек', 'трека', 'треков')}</span>
				{#if songs.length}<span>·</span><span>{formatDuration(songs.reduce((t, s) => t + (s.duration ?? 0), 0))}</span>{/if}
			{/snippet}
			{#snippet actions()}
				<button class="btn primary" onclick={() => player.play(shown)} disabled={!songs.length}><Icon name="play" size={16} />{t('Слушать')}</button>
				<button class="btn" onclick={() => player.play(shown, 0, true)} disabled={!songs.length}><Icon name="shuffle" size={16} />{t('Перемешать')}</button>
				<DownloadButton kind="playlist" id={p.id} name={p.name} coverArt={p.coverArt ?? songs[0]?.coverArt} {songs} />
				{#if rules}
					<button class="btn" onclick={() => app.go({ name: 'smartEdit', id: p.id })}><Icon name="sliders" size={16} />{t('Правила')}</button>
					<button class="btn" onclick={() => smartPlaylists.refresh(p, false)} disabled={updating} title={t('Заново подобрать треки по правилам')}>
						{#if updating}<span class="spinner tiny"></span>{:else}<Icon name="refresh" size={16} />{/if}{t('Обновить')}
					</button>
				{:else}
					<button class="btn" onclick={scan} disabled={songs.length < 2} title={t('Найти треки, которые встречаются в плейлисте больше одного раза')}><Icon name="copy" size={16} />{t('Дубликаты')}</button>
				{/if}
			{/snippet}
		</Hero>
		{#if rules}<p class="rules muted">{describe(rules)}</p>{/if}
		{#if dups}
			<div class="dups" role="status">
				<Icon name="copy" size={18} />
				<div class="grow">
					{#if dups.exact.length}<div><b>{t('Одинаковых треков: {n}', { n: dups.exact.length })}</b> {t('— один и тот же файл добавлен несколько раз.')}</div>{/if}
					{#if dups.similar.length}<div><b>{t('Похожих: {n}', { n: dups.similar.length })}</b> {t('— та же песня из другого альбома, ремастер или живая версия.')}</div>{/if}
				</div>
				{#if dups.exact.length}
					<button class="btn small" onclick={() => list?.selectIndexes(dups!.exact)}>{t('Выделить одинаковые')}</button>
					<button class="btn small primary" onclick={removeExact}>{t('Убрать одинаковые')}</button>
				{/if}
				{#if dups.similar.length}
					<button class="btn small" onclick={() => list?.selectIndexes(dups!.similar)}>{t('Выделить похожие')}</button>
				{/if}
				<button class="icon-btn" onclick={() => (dups = null)} aria-label={t('Закрыть')}><Icon name="x" size={16} /></button>
			</div>
		{/if}
		{#if songs.length}
			{#if rules}
				<SongList bind:this={list} songs={shown} />
			{:else}
				<SongList
					bind:this={list}
					songs={shown}
					extraMenu={(_, i) => [{ label: '', separator: true }, { label: t('Убрать из плейлиста'), icon: 'trash', danger: true, action: () => remove(i) }]}
					onremove={(indexes) => remove(indexes)}
					onreorder={(order) => move(order)}
				/>
			{/if}
		{:else if rules}
			<div class="empty"><p>{updating ? t('Подбираем треки…') : t('Сейчас под правила не подходит ни один трек.')}</p></div>
		{:else}
			<div class="empty"><p>{t('В плейлисте пока пусто. Добавляйте треки через меню «⋯».')}</p></div>
		{/if}
	{:else if playlist.loading}
		<div class="empty"><span class="spinner"></span></div>
	{:else}
		<div class="empty"><p>{t('Не удалось открыть плейлист')}</p></div>
	{/if}
</div>

<style>
	.rules {
		margin: -8px 0 14px;
		font-size: 13.5px;
	}

	.dups {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px 12px;
		margin: -6px 0 16px;
		padding: 12px 14px;
		border-radius: var(--radius);
		background: var(--accent-soft);
		color: var(--text);
		font-size: 13.5px;
	}

	.dups > :global(svg) {
		color: var(--accent);
	}

	.grow {
		flex: 1;
		min-width: 240px;
	}
</style>
