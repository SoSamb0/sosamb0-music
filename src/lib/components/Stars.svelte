<script lang="ts">
	// A 1–5 star rating; clicking the current rating again clears it.
	let { value = 0, onchange, size = 18 }: { value?: number; onchange: (rating: number) => void; size?: number } = $props();

	let hover = $state(0);
	const shown = $derived(hover || value);
</script>

<div class="stars" role="group" aria-label="Оценка" onmouseleave={() => (hover = 0)}>
	{#each [1, 2, 3, 4, 5] as n (n)}
		<button
			class="star"
			class:on={n <= shown}
			role="radio"
			aria-checked={n === value}
			aria-label="{n} из 5"
			title={n === value ? 'Убрать оценку' : `${n} из 5`}
			onmouseenter={() => (hover = n)}
			onclick={(e) => {
				e.stopPropagation();
				onchange(n === value ? 0 : n);
			}}
		>
			<svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8Z" /></svg>
		</button>
	{/each}
</div>

<style>
	.stars {
		display: inline-flex;
		gap: 2px;
	}

	.star {
		display: grid;
		place-items: center;
		padding: 2px;
		color: rgb(255 255 255 / 0.28);
		transition:
			color 0.12s,
			transform 0.12s;
	}

	.star svg {
		fill: currentColor;
	}

	.star.on {
		color: #f5c26b;
	}

	.star:hover {
		transform: scale(1.15);
	}
</style>
