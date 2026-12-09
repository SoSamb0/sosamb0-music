<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	// On the computer: a phone asked to pair — show the code to type on it.
	import { remote } from '$lib/remote.svelte';
	import Icon from './Icon.svelte';
</script>

{#if remote.pairing}
	<div class="veil" role="presentation"></div>
	<div class="dialog" role="dialog" aria-label={t('Подключение телефона')}>
		<Icon name="radio" size={26} />
		<h2>{t('«{device}» хочет управлять плеером', { device: remote.pairing.device })}</h2>
		<p class="muted">{t('Введите этот код на устройстве. Если вы не подключали его — просто закройте окно.')}</p>
		<div class="code tnum">{remote.pairing.code}</div>
		<button class="btn" onclick={() => (remote.pairing = null)}>{t('Закрыть')}</button>
	</div>
{/if}

<style>
	.veil {
		position: fixed;
		inset: 0;
		z-index: 940;
		background: rgb(0 0 0 / 0.5);
	}

	.dialog {
		position: fixed;
		left: 50%;
		top: 50%;
		z-index: 941;
		translate: -50% -50%;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 12px;
		width: min(420px, calc(100vw - 32px));
		padding: 26px;
		border-radius: 18px;
		text-align: center;
		background: rgb(24 24 30 / 0.97);
		border: 1px solid var(--line);
		box-shadow: 0 30px 80px rgb(0 0 0 / 0.6);
		color: var(--accent);
	}

	h2 {
		color: var(--text);
		font-size: 19px;
	}

	.code {
		margin: 6px 0 10px;
		font-size: 54px;
		font-weight: 800;
		letter-spacing: 0.25em;
		color: var(--text);
	}
</style>
