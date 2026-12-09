<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	// Internet radio stations configured on the Navidrome server.
	import { app, plural } from '$lib/app.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { loader } from '$lib/loader.svelte';
	import { player } from '$lib/player.svelte';
	import type { RadioStation } from '$lib/types';

	const stations = loader(() => app.api!.radioStations());
	const playingId = $derived(player.current?.radioUrl ? player.current.id : '');

	function host(url?: string) {
		try {
			return url ? new URL(url).host.replace(/^www\./, '') : '';
		} catch {
			return '';
		}
	}

	function play(s: RadioStation) {
		if (playingId === `radio:${s.id}`) player.toggle();
		else player.playRadio(s);
	}
</script>

<div class="page">
	<div class="head">
		<div>
			<h1>{t('Интернет-радио')}</h1>
			<p class="muted">{stations.value ? plural(stations.value.length, 'станция', 'станции', 'станций') : ''}</p>
		</div>
	</div>

	{#if stations.loading}
		<div class="empty"><span class="spinner"></span></div>
	{:else if !stations.value?.length}
		<div class="empty">
			<Icon name="radio" size={30} />
			<p>{t('На сервере нет радиостанций. Их добавляют в веб-интерфейсе Navidrome: меню → «Радио» (нужны права администратора).')}</p>
		</div>
	{:else}
		<div class="stations">
			{#each stations.value as s (s.id)}
				{@const on = playingId === `radio:${s.id}`}
				<button class="station" class:on onclick={() => play(s)}>
					<span class="tile"><Icon name={on && player.playing ? 'pause' : 'radio'} size={24} /></span>
					<span class="text">
						<b class="ellipsis">{s.name}</b>
						<span class="muted ellipsis">{host(s.homePageUrl) || host(s.streamUrl)}</span>
					</span>
					{#if on}<span class="live">{t('В эфире')}</span>{/if}
				</button>
			{/each}
		</div>
		<p class="hint faint">{t('Радио играет через тот же звуковой движок: с эквалайзером, эффектами и визуализатором. Перемотки в эфире нет.')}</p>
	{/if}
</div>

<style>
	.head {
		margin-bottom: 20px;
	}

	.stations {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
		gap: 10px;
	}

	.station {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 12px;
		border-radius: 14px;
		background: var(--surface);
		text-align: left;
		transition: background 0.15s;
	}

	.station:hover {
		background: var(--surface-strong);
	}

	.station.on {
		background: rgb(var(--accent-rgb) / 0.16);
	}

	.tile {
		display: grid;
		place-items: center;
		width: 52px;
		height: 52px;
		flex: none;
		border-radius: 12px;
		color: var(--accent);
		background: rgb(var(--accent-rgb) / 0.14);
	}

	.text {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
		font-size: 13px;
	}

	.text b {
		font-size: 15px;
	}

	.live {
		flex: none;
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 700;
		text-transform: uppercase;
		color: #ff6b6b;
		background: rgb(255 107 107 / 0.12);
	}

	.hint {
		margin-top: 16px;
		font-size: 12.5px;
	}
</style>
