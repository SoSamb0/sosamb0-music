<script lang="ts">
	import { player } from '$lib/player.svelte';
	import { settings } from '$lib/settings.svelte';
	import Cover from './Cover.svelte';

	// Album art drawn in the shape chosen in the settings: square, round, or a spinning record.
	let {
		id,
		size = 300,
		eager = false,
		small = false
	}: { id?: string; size?: number; eager?: boolean; small?: boolean } = $props();

	const look = $derived(settings.data.look);
	const shape = $derived(small && !look.vinylEverywhere && look.coverShape === 'vinyl' ? 'square' : look.coverShape);
	/** Each shape turns when asked to (small round ones only if "everywhere"). */
	const turns = $derived((shape === 'vinyl' && look.vinylSpin) || (shape === 'round' && look.roundSpin && (!small || look.vinylEverywhere)));

	/** Spinning up when the music starts takes this long; slowing to a stop on pause, this long. */
	const SPIN_UP_MS = 600;
	const SPIN_DOWN_MS = 1600;

	let face = $state<HTMLElement>();
	/** The animation already set up; a new one (just shown) takes its state at once. */
	let known: Animation | null = null;

	// Like a turntable: the record does not freeze on pause, it slows down and stops, and it
	// gets back up to speed when the music starts again.
	$effect(() => {
		const on = player.playing;
		if (!turns || !face) return;
		const anim = face.getAnimations()[0];
		if (!anim) return;
		if (anim !== known) {
			known = anim;
			anim.playbackRate = 1;
			if (!on) anim.pause();
			return;
		}
		const from = anim.playState === 'running' ? anim.playbackRate : 0;
		const to = on ? 1 : 0;
		if (from === to) {
			if (!on) anim.pause();
			return;
		}
		if (on) anim.play();
		const span = on ? SPIN_UP_MS : SPIN_DOWN_MS;
		const t0 = performance.now();
		let raf = 0;
		const step = (now: number) => {
			const p = Math.min(1, (now - t0) / span);
			// Even friction slows it evenly; the motor pulls it up quickly, then eases in.
			anim.playbackRate = on ? from + (to - from) * (1 - (1 - p) ** 2) : from + (to - from) * p;
			if (p < 1) raf = requestAnimationFrame(step);
			else if (!on) anim.pause();
		};
		raf = requestAnimationFrame(step);
		return () => cancelAnimationFrame(raf);
	});
</script>

<div class="disc {shape}" class:small class:turns style:--turn="{look.vinylSeconds}s">
	<div class="face" bind:this={face}>
		<Cover {id} {size} {eager} round={shape !== 'square'} />
	</div>
	<!-- Outside the turning face: grooves look the same at any angle, and the light on a record
	     stays where the lamp is. Turning fine rings also shimmers (moiré) on some screens. -->
	{#if shape === 'vinyl'}
		<div class="grooves" aria-hidden="true"></div>
		<div class="hole" aria-hidden="true"></div>
	{/if}
</div>

<style>
	.disc {
		width: 100%;
		border-radius: inherit;
	}

	.disc.round,
	.disc.vinyl {
		border-radius: 50%;
	}

	.disc.vinyl {
		position: relative;
	}

	.face {
		position: relative;
		border-radius: inherit;
		overflow: hidden;
	}

	.turns .face {
		/* Runs forever; its speed (and stopping) is driven from the script above. */
		animation: spin var(--turn) linear infinite;
	}

	.vinyl .face {
		box-shadow:
			0 0 0 2px rgb(0 0 0 / 0.6),
			inset 0 0 0 1px rgb(255 255 255 / 0.06);
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.grooves {
		position: absolute;
		inset: 0;
		border-radius: 50%;
		pointer-events: none;
		background:
			radial-gradient(circle, transparent 0 17%, rgb(0 0 0 / 0.55) 17.4% 18.4%, transparent 18.8%),
			repeating-radial-gradient(circle, rgb(0 0 0 / 0) 0 3px, rgb(0 0 0 / 0.16) 3px 4px),
			conic-gradient(from 30deg, rgb(255 255 255 / 0.13), transparent 12%, transparent 45%, rgb(255 255 255 / 0.1) 52%, transparent 62%);
		mix-blend-mode: multiply;
	}

	.small .grooves {
		background:
			radial-gradient(circle, transparent 0 17%, rgb(0 0 0 / 0.55) 18% 21%, transparent 22%),
			conic-gradient(from 30deg, rgb(255 255 255 / 0.15), transparent 15%, transparent 45%, rgb(255 255 255 / 0.12) 52%, transparent 65%);
	}

	.hole {
		position: absolute;
		left: 50%;
		top: 50%;
		width: 7%;
		height: 7%;
		min-width: 5px;
		min-height: 5px;
		border-radius: 50%;
		transform: translate(-50%, -50%);
		background: #0a0a0d;
		box-shadow: 0 0 0 2px rgb(255 255 255 / 0.12);
	}
</style>
