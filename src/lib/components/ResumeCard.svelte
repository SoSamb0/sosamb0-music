<script lang="ts">
	// "Continue from the phone": shown when another device left a newer queue on the server.
	import { app } from '$lib/app.svelte';
	import { queueSync } from '$lib/sync.svelte';
	import Icon from './Icon.svelte';

	const offer = $derived(queueSync.offer);
	const song = $derived(offer ? offer.queue.songs[offer.index] : null);
	const cover = $derived(app.api?.coverUrl(song?.coverArt, 120) ?? '');

	function time(s: number) {
		const m = Math.floor(s / 60);
		return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
	}
</script>

{#if offer && song}
	<div class="resume" role="status">
		{#if cover}<img src={cover} alt="" />{:else}<div class="ph"><Icon name="note" size={20} /></div>{/if}
		<div class="text">
			<div class="from">Продолжить {offer.from}</div>
			<div class="ellipsis strong">{song.title}</div>
			<div class="ellipsis muted">{song.artist ?? ''}{offer.queue.position > 1 ? ` · с ${time(offer.queue.position)}` : ''}</div>
		</div>
		<button class="btn primary" onclick={() => queueSync.accept()}><Icon name="play" size={15} />Продолжить</button>
		<button class="icon-btn" onclick={() => queueSync.dismiss()} aria-label="Не надо"><Icon name="x" size={18} /></button>
	</div>
{/if}

<style>
	.resume {
		position: fixed;
		left: 50%;
		bottom: calc(var(--resume-bottom, 104px) + env(safe-area-inset-bottom, 0px));
		z-index: 40;
		translate: -50% 0;
		display: flex;
		align-items: center;
		gap: 12px;
		width: min(460px, calc(100vw - 32px));
		padding: 10px 10px 10px 10px;
		border-radius: 16px;
		background: rgb(24 24 30 / 0.92);
		border: 1px solid var(--line);
		box-shadow: 0 18px 50px rgb(0 0 0 / 0.5);
		backdrop-filter: blur(30px);
		animation: up 0.3s var(--ease);
	}

	/* Phone: above the mini player and the bottom navigation. */
	:global(html[data-mobile]) .resume {
		bottom: calc(136px + var(--sab, env(safe-area-inset-bottom, 0px)));
	}

	@keyframes up {
		from {
			opacity: 0;
			transform: translateY(14px);
		}
	}

	img,
	.ph {
		width: 48px;
		height: 48px;
		flex: none;
		border-radius: 9px;
		object-fit: cover;
		background: var(--surface);
	}

	.ph {
		display: grid;
		place-items: center;
		color: var(--muted);
	}

	.text {
		flex: 1;
		min-width: 0;
		font-size: 13px;
		line-height: 1.35;
	}

	.from {
		font-size: 11.5px;
		font-weight: 700;
		color: var(--accent);
	}

	.strong {
		font-weight: 600;
	}

	.btn {
		flex: none;
		height: 36px;
	}
</style>
