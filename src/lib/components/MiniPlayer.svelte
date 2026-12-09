<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app } from '$lib/app.svelte';
	import { player } from '$lib/player.svelte';
	import { closeWindow, setMiniMode, setPinned } from '$lib/window';
	import { settings } from '$lib/settings.svelte';
	import Disc from './Disc.svelte';
	import Icon from './Icon.svelte';
	import SeekBar from './SeekBar.svelte';

	const song = $derived(player.current);
	const volume = $derived(settings.data.volume);
	// The mini player starts on top of other windows; the pin turns that off and on.
	let pinned = $state(true);

	function togglePin() {
		pinned = !pinned;
		setPinned(pinned);
	}

	// The mouse wheel anywhere over the mini player changes the volume.
	function onWheel(e: WheelEvent) {
		e.preventDefault();
		player.setVolume(Math.max(0, Math.min(1, volume + (e.deltaY < 0 ? 0.05 : -0.05))));
	}

	async function restore() {
		await setMiniMode(false);
		app.mini = false;
	}
</script>

<div class="mini" data-tauri-drag-region onwheel={onWheel}>
	<div class="art" class:round={settings.data.look.coverShape !== 'square'}><Disc id={song?.coverArt} size={200} eager small /></div>
	<div class="body">
		<div class="top">
			<div class="text">
				<div class="title ellipsis">{song?.title ?? t('Ничего не играет')}</div>
				<div class="artist ellipsis">{song?.artist ?? ''}</div>
			</div>
			{#if song}
				<button class="icon-btn" class:on={!!song.starred} onclick={() => player.toggleStar(song)} aria-label={song.starred ? t('Убрать из избранного') : t('В избранное')} title={song.starred ? t('Убрать из избранного') : t('В избранное')}>
					<Icon name={song.starred ? 'heartFill' : 'heart'} size={15} />
				</button>
			{/if}
			<button class="icon-btn" class:on={pinned} onclick={togglePin} aria-label={t('Поверх всех окон')} title={pinned ? t('Поверх всех окон: включено') : t('Поверх всех окон: выключено')}><Icon name="pin" size={15} /></button>
			<button class="icon-btn" onclick={restore} aria-label={t('Развернуть окно')} title={t('Развернуть окно')}><Icon name="max" size={14} /></button>
			<button class="icon-btn" onclick={closeWindow} aria-label={t('Закрыть')} title={t('Закрыть')}><Icon name="x" size={15} /></button>
		</div>
		<div class="controls">
			<button class="icon-btn" onclick={() => player.previous()} disabled={!song} aria-label={t('Предыдущий')}><Icon name="prev" /></button>
			<button class="icon-btn play" onclick={() => player.toggle()} disabled={!song} aria-label={player.playing ? t('Пауза') : t('Играть')}>
				<Icon name={player.playing ? 'pause' : 'play'} size={20} />
			</button>
			<button class="icon-btn" onclick={() => player.next()} disabled={!song} aria-label={t('Следующий')}><Icon name="next" /></button>
			<div class="seek"><SeekBar showTimes={false} /></div>
			<button
				class="icon-btn vol"
				onclick={() => player.setVolume(volume > 0 ? 0 : 1)}
				aria-label={t('Громкость {n}%', { n: Math.round(volume * 100) })}
				title={t('Громкость {n}% — колесо мыши меняет, клик выключает', { n: Math.round(volume * 100) })}
			>
				<Icon name={volume === 0 ? 'mute' : volume < 0.5 ? 'volumeLow' : 'volume'} size={16} />
			</button>
		</div>
	</div>
</div>

<style>
	.mini {
		display: flex;
		align-items: center;
		gap: 14px;
		height: 100vh;
		padding: 14px;
		background: rgb(14 14 18 / 0.6);
	}

	.art {
		flex: none;
		height: 100%;
		aspect-ratio: 1;
		border-radius: 10px;
		overflow: hidden;
		pointer-events: none;
	}

	.art.round {
		border-radius: 50%;
	}

	.body {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		height: 100%;
	}

	.top {
		display: flex;
		align-items: flex-start;
		gap: 6px;
	}

	.text {
		flex: 1;
		min-width: 0;
		pointer-events: none;
	}

	.title {
		font-weight: 650;
	}

	.artist {
		font-size: 12.5px;
		color: var(--muted);
	}

	.controls {
		display: flex;
		align-items: center;
		gap: 2px;
	}

	.play {
		color: var(--text);
	}

	.seek {
		flex: 1;
		margin-left: 8px;
	}
</style>
