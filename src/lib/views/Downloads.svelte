<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app, plural } from '$lib/app.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import SongList from '$lib/components/SongList.svelte';
	import { offline, type OfflineCollection } from '$lib/offline.svelte';
	import { player } from '$lib/player.svelte';

	const songs = $derived(offline.allSongs());
	const waiting = $derived(offline.pending.size);
	let bytes = $state(0);

	// Size on disk, refreshed as downloads finish.
	$effect(() => {
		offline.done.size;
		offline.usage().then((b) => (bytes = b));
	});

	const size = (b: number) => (b >= 1024 ** 3 ? t('{n} ГБ', { n: (b / 1024 ** 3).toFixed(2) }) : t('{n} МБ', { n: Math.round(b / 1024 ** 2) }));

	function ready(c: OfflineCollection) {
		return c.songIds.filter((id) => offline.done.has(id)).length;
	}

	function play(c: OfflineCollection, shuffled = false) {
		const list = offline.songsOf(c).filter((s) => offline.done.has(s.id));
		if (list.length) player.play(list, 0, shuffled);
	}

	async function remove(c: OfflineCollection) {
		if (await app.confirm(t('Удалить загрузку «{name}»?', { name: c.name }))) offline.removeCollection(c.kind, c.id);
	}

	async function removeAll() {
		if (await app.confirm(t('Удалить все загруженные треки с этого устройства?'), t('Удалить всё'))) offline.removeAll();
	}
</script>

<div class="page">
	<div class="head">
		<div>
			<h1>{t('Загруженное')}</h1>
			<p class="muted">
				{t('{n}{n2} — играют без интернета', { n: plural(songs.length, 'трек', 'трека', 'треков'), n2: bytes ? ` · ${size(bytes)}` : '' })}
			</p>
		</div>
		<div class="actions">
			<!-- Nothing to play yet: no buttons that do nothing. -->
			{#if songs.length}
				<button class="btn primary" onclick={() => player.play(songs)}><Icon name="play" size={16} />{t('Слушать')}</button>
				<button class="btn" onclick={() => player.play(songs, 0, true)}><Icon name="shuffle" size={16} />{t('Перемешать')}</button>
			{/if}
			{#if offline.collections.length || offline.loose.length}
				<button class="icon-btn" onclick={removeAll} aria-label={t('Удалить всё')} title={t('Удалить всё')}><Icon name="trash" size={18} /></button>
			{/if}
		</div>
	</div>

	{#if waiting}
		<div class="progress-card">
			<span class="spinner tiny"></span>
			<div class="grow">
				<div class="strong">{t('Скачивается: осталось {waiting}', { waiting })}</div>
				{#if offline.current}
					<div class="bar"><div class="fill" style:width="{Math.round(offline.current.part * 100)}%"></div></div>
				{/if}
			</div>
		</div>
	{/if}

	{#if !offline.supported && !songs.length}
		<div class="empty">
			<Icon name="download" size={30} />
			<p>{t('Скачивание работает в приложении, подключённом к вашему серверу.')}</p>
		</div>
	{:else if !offline.collections.length && !offline.loose.length}
		<div class="empty">
			<Icon name="download" size={30} />
			<p>{t('Нажмите «Скачать» на странице альбома или плейлиста — он будет играть и без интернета')}</p>
		</div>
	{:else}
		{#if offline.collections.length}
			<div class="section-head"><h2>{t('Альбомы и плейлисты')}</h2></div>
			<div class="collections">
				{#each offline.collections as c (c.kind + c.id)}
					{@const n = ready(c)}
					<div class="collection">
						<button class="cover" onclick={() => play(c)} aria-label={t('Слушать {name}', { name: c.name })}>
							{#if c.coverArt && app.api}<img src={app.api.coverUrl(c.coverArt, 160)} alt="" loading="lazy" onerror={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = 'hidden')} />{/if}
							<Icon name={c.kind === 'album' ? 'album' : 'playlist'} size={22} />
						</button>
						<div class="info">
							<button class="name ellipsis" onclick={() => app.go({ name: c.kind, id: c.id })}>{c.name}</button>
							<div class="muted ellipsis">
								{c.kind === 'album' ? (c.artist ?? t('Альбом')) : t('Плейлист')} ·
								{n === c.songIds.length ? plural(n, 'трек', 'трека', 'треков') : t('{n} из {n2}', { n, n2: c.songIds.length })}
							</div>
						</div>
						<button class="icon-btn" onclick={() => play(c, true)} aria-label={t('Перемешать')} title={t('Перемешать')}><Icon name="shuffle" size={18} /></button>
						<button class="icon-btn" onclick={() => remove(c)} aria-label={t('Удалить загрузку')} title={t('Удалить с устройства')}><Icon name="trash" size={18} /></button>
					</div>
				{/each}
			</div>
		{/if}
		{#if songs.length}
			<div class="section-head"><h2>{t('Все треки')}</h2></div>
			<SongList {songs} onremove={(indexes) => offline.removeSongs(indexes.map((i) => songs[i].id))} />
		{/if}
	{/if}
</div>

<style>
	.head {
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 16px;
		margin-bottom: 20px;
	}

	.actions {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.progress-card {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-bottom: 18px;
		padding: 12px 16px;
		border-radius: var(--radius);
		background: var(--surface);
	}

	.grow {
		flex: 1;
		min-width: 0;
	}

	.strong {
		font-weight: 600;
		font-size: 14px;
	}

	.bar {
		height: 4px;
		margin-top: 8px;
		border-radius: 2px;
		background: var(--surface-strong);
		overflow: hidden;
	}

	.fill {
		height: 100%;
		background: var(--accent);
		transition: width 0.3s;
	}

	.spinner.tiny {
		width: 16px;
		height: 16px;
		border-width: 2px;
	}

	.collections {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
		gap: 8px;
		margin-bottom: 8px;
	}

	.collection {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 8px 8px 8px;
		border-radius: 12px;
		background: var(--surface);
	}

	.cover {
		position: relative;
		display: grid;
		place-items: center;
		width: 56px;
		height: 56px;
		flex: none;
		overflow: hidden;
		border-radius: 8px;
		background: var(--surface-strong);
		color: var(--faint);
	}

	.cover img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.info {
		flex: 1;
		min-width: 0;
		font-size: 13px;
	}

	.name {
		display: block;
		max-width: 100%;
		font-size: 14.5px;
		font-weight: 600;
		text-align: left;
	}

	.name:hover {
		text-decoration: underline;
	}
</style>
