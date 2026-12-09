<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app, formatDuration, plural } from '$lib/app.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { player, type HistoryEntry } from '$lib/player.svelte';
	import { albumKeys, artistKeys, commonArtist, groupPlays, trackKey } from '$lib/wrapped';

	const RANGES = [
		{ days: 7, label: t('7 дней') },
		{ days: 30, label: t('30 дней') },
		{ days: 365, label: t('Год') },
		{ days: 0, label: t('Всё время') }
	];

	let days = $state(30);
	const all = player.history();

	const entries = $derived(days ? all.filter((e) => e.at >= Date.now() - days * 86_400_000) : all);

	/** Top ten groups of plays, most played first. */
	function top(keys: (e: HistoryEntry) => string[], name: (key: string, list: HistoryEntry[]) => string, sub: (list: HistoryEntry[]) => string) {
		return [...groupPlays(entries, keys)]
			.map(([k, list]) => ({ key: k, name: name(k, list), sub: sub(list), plays: list.length, seconds: list.reduce((s, e) => s + e.seconds, 0) }))
			.sort((a, b) => b.plays - a.plays || b.seconds - a.seconds)
			.slice(0, 10);
	}

	const tracks = $derived(top(trackKey, (_, l) => l[0].title, (l) => l[0].artist));
	const artists = $derived(top(artistKeys, (k) => k, () => ''));
	const albums = $derived(top(albumKeys(all), (_, l) => l[0].album, commonArtist));
	const total = $derived(entries.reduce((sum, e) => sum + e.seconds, 0));
</script>

<div class="page">
	<div class="title-row">
		<h1>{t('Статистика')}</h1>
		<button class="btn wrapped" onclick={() => app.go({ name: 'wrapped' })}><Icon name="sparkle" size={16} />{t('Итоги года')}</button>
	</div>
	<div class="ranges">
		{#each RANGES as r (r.days)}
			<button class="chip" class:on={days === r.days} onclick={() => (days = r.days)}>{r.label}</button>
		{/each}
	</div>

	{#if entries.length === 0}
		<div class="empty">
			<Icon name="stats" size={30} />
			<p>{t('Пока нечего показать. Статистика собирается на этом компьютере по мере прослушивания.')}</p>
			<button class="btn" onclick={() => app.go({ name: 'home' })}>{t('На главную')}</button>
		</div>
	{:else}
		<div class="totals">
			<div class="total"><b>{plural(entries.length, 'прослушивание', 'прослушивания', 'прослушиваний')}</b><span>{t('за период')}</span></div>
			<div class="total"><b>{formatDuration(total) || t('меньше минуты')}</b><span>{t('музыки')}</span></div>
			<div class="total"><b>{plural(new Set(entries.flatMap(artistKeys)).size, 'исполнитель', 'исполнителя', 'исполнителей')}</b><span>{t('разных')}</span></div>
		</div>

		<div class="columns">
			{#each [{ title: t('Треки'), rows: tracks }, { title: t('Исполнители'), rows: artists }, { title: t('Альбомы'), rows: albums }] as col (col.title)}
				<section>
					<h2>{col.title}</h2>
					{#each col.rows as row, i (row.key)}
						<div class="rank">
							<span class="n tnum">{i + 1}</span>
							<div class="text">
								<div class="ellipsis name">{row.name}</div>
								{#if row.sub}<div class="ellipsis sub">{row.sub}</div>{/if}
							</div>
							<span class="plays tnum">{row.plays}</span>
							<div class="bar" style:width="{(row.plays / col.rows[0].plays) * 100}%"></div>
						</div>
					{/each}
				</section>
			{/each}
		</div>
	{/if}
</div>

<style>
	.title-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex-wrap: wrap;
	}

	.btn.wrapped {
		background: linear-gradient(135deg, rgb(var(--accent-rgb) / 0.85), rgb(var(--accent-rgb) / 0.35));
		color: #fff;
	}

	.ranges {
		display: flex;
		gap: 6px;
		margin: 16px 0 22px;
	}

	.totals {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
		gap: 12px;
		margin-bottom: 28px;
	}

	.total {
		display: flex;
		flex-direction: column;
		padding: 16px 18px;
		border-radius: var(--radius);
		background: var(--surface);
	}

	.total b {
		font: 650 20px/1.3 'Segoe UI Variable Display', 'Segoe UI', system-ui, sans-serif;
	}

	.total span {
		font-size: 13px;
		color: var(--muted);
	}

	.columns {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
		gap: 28px;
	}

	section h2 {
		margin-bottom: 10px;
	}

	.rank {
		position: relative;
		display: grid;
		grid-template-columns: 24px minmax(0, 1fr) auto;
		align-items: center;
		gap: 10px;
		height: 48px;
		padding: 0 10px;
		border-radius: var(--radius-sm);
		overflow: hidden;
		isolation: isolate;
	}

	.bar {
		position: absolute;
		inset: 0 auto 0 0;
		background: var(--accent-soft);
		z-index: -1;
		border-radius: var(--radius-sm);
	}

	.n {
		color: var(--faint);
		font-size: 13px;
		text-align: center;
	}

	.text {
		min-width: 0;
	}

	.name {
		font-weight: 550;
	}

	.sub {
		font-size: 12.5px;
		color: var(--muted);
	}

	.plays {
		font-size: 13px;
		color: var(--muted);
	}
</style>
