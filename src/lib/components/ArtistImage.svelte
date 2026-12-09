<script lang="ts">
	// An artist's picture: the server's, else a public photo found by name, else initials.
	import { app } from '$lib/app.svelte';
	import { artistPhoto, initials, isPlaceholder, nameHue, photosEnabled } from '$lib/artistPhotos';

	let { name, id, size = 300, eager = false }: { name: string; id?: string; size?: number; eager?: boolean } = $props();

	const server = $derived(app.api?.coverUrl(id, size) ?? '');
	/** 'server' (trying the server's picture, with CORS so it can be checked), 'plain' (the same
	 * without CORS: the server sends no CORS headers), 'photo', 'letters'. */
	let stage = $state<'server' | 'plain' | 'photo' | 'letters'>('server');
	let photo = $state('');
	let loaded = $state(false);

	$effect(() => {
		server;
		name;
		stage = server ? 'server' : 'letters';
		photo = '';
		loaded = false;
		if (!server) external();
	});

	async function external() {
		if (!photosEnabled()) return void (stage = 'letters');
		stage = 'letters';
		const want = name;
		const url = await artistPhoto(name);
		if (want !== name) return;
		if (url) {
			photo = url;
			loaded = false;
			stage = 'photo';
		}
	}

	function onServerLoad(e: Event) {
		if (isPlaceholder(e.currentTarget as HTMLImageElement)) external();
		else loaded = true;
	}
</script>

<div class="artist-image" style:--h={nameHue(name)}>
	{#if stage === 'server'}
		<img src={server} alt="" crossorigin="anonymous" loading={eager ? 'eager' : 'lazy'} decoding="async" draggable="false" class:loaded onload={onServerLoad} onerror={() => (stage = 'plain')} />
	{:else if stage === 'plain'}
		<img src={server} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" draggable="false" class:loaded onload={() => (loaded = true)} onerror={external} />
	{:else if stage === 'photo'}
		<img src={photo} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" draggable="false" class:loaded onload={() => (loaded = true)} onerror={() => (stage = 'letters')} />
	{:else}
		<div class="letters" style:font-size="{Math.max(14, Math.min(64, size / 6))}px">{initials(name)}</div>
	{/if}
</div>

<style>
	.artist-image {
		position: relative;
		width: 100%;
		aspect-ratio: 1;
		border-radius: 50%;
		overflow: hidden;
		background: hsl(var(--h) 30% 22%);
	}

	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
		opacity: 0;
		transition: opacity 0.3s;
	}

	img.loaded {
		opacity: 1;
	}

	.letters {
		display: grid;
		place-items: center;
		width: 100%;
		height: 100%;
		font-weight: 650;
		letter-spacing: 0.02em;
		color: hsl(var(--h) 60% 85%);
		background: linear-gradient(135deg, hsl(var(--h) 38% 32%), hsl(calc(var(--h) + 40) 34% 18%));
	}
</style>
