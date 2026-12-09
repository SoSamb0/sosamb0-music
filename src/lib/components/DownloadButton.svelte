<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	// "Скачать" for an album or playlist: download for offline listening, show progress, remove.
	import { app } from '$lib/app.svelte';
	import { offline, type OfflineCollection } from '$lib/offline.svelte';
	import type { Song } from '$lib/types';
	import Icon from './Icon.svelte';

	let { kind, id, name, artist, coverArt, songs }: { kind: OfflineCollection['kind']; id: string; name: string; artist?: string; coverArt?: string; songs: Song[] } = $props();

	const saved = $derived(offline.collection(kind, id));
	// Tracks added to the playlist since it was downloaded count as not downloaded yet.
	const state = $derived(saved ? offline.stateOf(songs.map((s) => s.id)) : 'none');
	const ready = $derived(songs.filter((s) => offline.done.has(s.id)).length);

	async function click() {
		if (saved && state === 'done') {
			if (await app.confirm(t('Удалить «{name}» с устройства?', { name }))) offline.removeCollection(kind, id);
			return;
		}
		offline.download({ kind, id, name, artist, coverArt }, songs);
	}
</script>

{#if offline.supported}
	<button
		class="btn"
		class:done={state === 'done'}
		onclick={click}
		disabled={!songs.length}
		title={state === 'done' ? t('Скачано — нажмите, чтобы удалить с устройства') : t('Скачать, чтобы слушать без интернета')}
	>
		{#if state === 'downloading'}
			<span class="spinner tiny"></span>{t('{ready} из {n}', { ready, n: songs.length })}
		{:else if state === 'done'}
			<Icon name="check" size={16} />{t('Скачано')}
		{:else}
			<Icon name="download" size={16} />{t('Скачать')}
		{/if}
	</button>
{/if}

<style>
	.btn.done {
		color: var(--good);
	}

	.spinner.tiny {
		width: 14px;
		height: 14px;
		border-width: 2px;
	}
</style>
