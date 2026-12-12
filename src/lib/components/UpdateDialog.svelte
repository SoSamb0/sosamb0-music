<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { isMobile, updateKind } from '$lib/platform';
	import { updates } from '$lib/updates.svelte';

	const r = $derived(updates.available);
	const busy = $derived(updates.progress !== null);

	/** Release notes are Markdown; show them as plain lines with bullets, without the download list. */
	const lines = $derived.by(() => {
		if (!r) return [];
		const text = r.notes.replace(/\r/g, '');
		const start = text.search(/\*\*(Что нового|What's new)\*\*/); // i18n-ignore
		const body = start >= 0 ? text.slice(start) : text;
		return body
			.split('\n')
			.map((l) => l.trim())
			.filter(Boolean)
			.map((l) => ({ bullet: /^[-*] /.test(l), text: l.replace(/^[-*] /, '').replace(/\*\*/g, '').replace(/`/g, '') }));
	});

	const size = (bytes: number | undefined) => (bytes ? t('{n} МБ', { n: (bytes / 1024 ** 2).toFixed(1) }) : '');
</script>

{#if updates.open && r}
	<div class="veil" onclick={() => !busy && (updates.open = false)} role="presentation"></div>
	<div class="dialog" role="dialog" aria-label={t('Обновление')}>
		<div class="head">
			<div class="badge hi">{t('Новая версия')}</div>
			<h2>SoSamb0 Music {r.version}</h2>
			<p class="muted">{t('Сейчас установлена {current}', { current: updates.current })}</p>
		</div>
		<div class="notes">
			{#each lines as line, i (i)}
				{#if line.bullet}<p class="li">{line.text}</p>{:else}<p class="p">{line.text}</p>{/if}
			{/each}
		</div>

		{#if busy}
			<div class="progress"><div class="fill" style:width="{Math.round((updates.progress ?? 0) * 100)}%"></div></div>
			<p class="hint">
				{isMobile
					? t('Скачиваем и проверяем APK… Потом Android предложит установить его.')
					: updateKind === 'appimage'
						? t('Скачиваем и проверяем AppImage… Потом плеер закроется и откроется уже новой версией.')
						: t('Скачиваем и проверяем установщик… Потом плеер закроется, обновится и откроется сам.')}
			</p>
		{:else}
			<p class="hint">
				{#if updateKind === 'manual'}
					{t('Эта копия плеера не может обновиться сама: она установлена из пакета .deb или лежит в папке без права записи. Скачайте новую версию со страницы релиза.')}
				{:else if updateKind === 'appimage'}
					{t('Плеер скачает AppImage ({n}), проверит его контрольную сумму, поставит на место старого файла и откроется снова. Настройки, вход и кэш сохранятся.', { n: size(r.appimage?.size) })}
				{:else if isMobile}
					{t('Плеер скачает APK ({n}), проверит его контрольную сумму, и Android предложит установить новую версию поверх старой. Настройки, вход и история сохранятся. В первый раз Android попросит разрешить установку из SoSamb0 Music.', { n: size(r.apk?.size) })}
				{:else}
					{t('Плеер скачает установщик ({n}), проверит его контрольную сумму, обновится и откроется снова. Настройки, вход и кэш сохранятся.', { n: size(r.setup?.size) })}
				{/if}
			</p>
		{/if}

		<div class="actions">
			<button class="btn link" onclick={() => updates.skip()} disabled={busy}>{t('Пропустить версию')}</button>
			<span class="grow"></span>
			<button class="btn" onclick={() => (updates.open = false)} disabled={busy}>{t('Позже')}</button>
			<button class="btn primary" onclick={() => updates.install()} disabled={busy}>
				{#if busy}<span class="spinner tiny"></span>{/if}{updateKind === 'manual' ? t('Открыть страницу релиза') : t('Обновить')}
			</button>
		</div>
	</div>
{/if}

<style>
	.veil {
		position: fixed;
		inset: 0;
		z-index: 930;
		background: rgb(0 0 0 / 0.5);
		animation: fade 0.2s;
	}

	@keyframes fade {
		from {
			opacity: 0;
		}
	}

	.dialog {
		position: fixed;
		left: 50%;
		top: 50%;
		z-index: 931;
		translate: -50% -50%;
		display: flex;
		flex-direction: column;
		gap: 14px;
		width: min(480px, calc(100vw - 32px));
		max-height: calc(100dvh - 48px);
		padding: 22px;
		border-radius: 18px;
		background: rgb(24 24 30 / 0.97);
		border: 1px solid var(--line);
		box-shadow: 0 30px 80px rgb(0 0 0 / 0.6);
		animation: pop 0.25s var(--ease);
	}

	@keyframes pop {
		from {
			opacity: 0;
			transform: scale(0.97);
		}
	}

	.head h2 {
		margin-top: 8px;
		font-size: 22px;
	}

	.head .badge {
		width: fit-content;
	}

	.notes {
		overflow-y: auto;
		min-height: 0;
		font-size: 14px;
		line-height: 1.5;
	}

	.notes .p {
		margin: 8px 0 4px;
		font-weight: 600;
	}

	.notes .li {
		position: relative;
		margin: 4px 0;
		padding-left: 16px;
		color: var(--muted);
	}

	.notes .li::before {
		content: '';
		position: absolute;
		left: 2px;
		top: 0.62em;
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--accent);
	}

	.hint {
		font-size: 12.5px;
		color: var(--muted);
		line-height: 1.4;
	}

	.progress {
		height: 6px;
		border-radius: 3px;
		background: var(--surface-strong);
		overflow: hidden;
	}

	.fill {
		height: 100%;
		background: var(--accent);
		transition: width 0.2s;
	}

	.actions {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.grow {
		flex: 1;
	}

	.btn.link {
		padding-inline: 4px;
		background: none;
		color: var(--muted);
		font-size: 13px;
	}

	.spinner.tiny {
		width: 14px;
		height: 14px;
		border-width: 2px;
	}
</style>
