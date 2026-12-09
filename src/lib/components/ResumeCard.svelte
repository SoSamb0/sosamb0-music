<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	// "Continue from the phone": shown when another device left a newer queue on the server.
	import { app } from '$lib/app.svelte';
	import { player } from '$lib/player.svelte';
	import { queueSync } from '$lib/sync.svelte';
	import Icon from './Icon.svelte';

	const offer = $derived(queueSync.offer);
	const song = $derived(offer ? offer.queue.songs[offer.index] : null);
	const cover = $derived(app.api?.coverUrl(song?.coverArt, 120) ?? '');

	// The full card only for a few seconds: after that, or as soon as music plays here, it folds into
	// a small chip in the corner that covers nothing; a click opens it again.
	let folded = $state(false);
	$effect(() => {
		if (!offer) return;
		folded = false;
		const t = setTimeout(() => (folded = true), 12_000);
		return () => clearTimeout(t);
	});
	$effect(() => {
		if (player.playing) folded = true;
	});

	function time(s: number) {
		const m = Math.floor(s / 60);
		return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
	}
</script>

{#if offer && song && folded}
	<button class="chip-resume" onclick={() => (folded = false)} title={t('Продолжить {from}: {title}', { from: offer.from, title: song.title })}>
		{#if cover}<img src={cover} alt="" />{:else}<Icon name="note" size={16} />{/if}
		<span>{t('Продолжить {from}', { from: offer.from })}</span>
	</button>
{:else if offer && song}
	<div class="resume" role="status">
		{#if cover}<img src={cover} alt="" />{:else}<div class="ph"><Icon name="note" size={20} /></div>{/if}
		<div class="text">
			<div class="from">{t('Продолжить {from}', { from: offer.from })}</div>
			<div class="ellipsis strong">{song.title}</div>
			<div class="ellipsis muted">{song.artist ?? ''}{offer.queue.position > 1 ? t(' · с {n}', { n: time(offer.queue.position) }) : ''}</div>
		</div>
		<button class="btn primary" onclick={() => queueSync.accept()}><Icon name="play" size={15} />{t('Продолжить')}</button>
		<button class="icon-btn" onclick={() => queueSync.dismiss()} aria-label={t('Не надо')}><Icon name="x" size={18} /></button>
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

	.chip-resume {
		position: fixed;
		right: 16px;
		bottom: calc(var(--resume-bottom, 104px) + env(safe-area-inset-bottom, 0px));
		z-index: 40;
		display: flex;
		align-items: center;
		gap: 8px;
		max-width: 260px;
		height: 36px;
		padding: 0 14px 0 4px;
		border-radius: 999px;
		background: rgb(24 24 30 / 0.92);
		border: 1px solid var(--line);
		box-shadow: 0 10px 30px rgb(0 0 0 / 0.45);
		backdrop-filter: blur(30px);
		font-size: 12.5px;
		font-weight: 600;
		color: var(--accent);
		white-space: nowrap;
		animation: up 0.3s var(--ease);
	}

	.chip-resume img {
		width: 28px;
		height: 28px;
		border-radius: 50%;
	}

	.chip-resume span {
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* Phone: above the mini player and the bottom navigation. */
	:global(html[data-mobile]) .chip-resume,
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
