<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	// "Пульт": control the player on a computer from this device.
	import { app } from '$lib/app.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { remote, type Computer, type RemoteState } from '$lib/remote.svelte';

	let current = $state<Computer | null>(remote.computers[0] ?? null);
	let info = $state<RemoteState | null>(null);
	let offline = $state(false);
	let now = $state(Date.now());

	// Pairing flow.
	let pairWith = $state<{ host: string; port: number; name: string } | null>(null);
	let code = $state('');
	let busy = $state(false);
	let manual = $state('');

	// Poll the computer while this page is open.
	$effect(() => {
		const c = current;
		if (!c) return;
		let stop = false;
		const tick = async () => {
			try {
				const s = await remote.state(c);
				if (stop) return;
				info = s;
				offline = false;
			} catch (e) {
				if (stop) return;
				offline = true;
				if (e instanceof Error && e.message === 'unpaired') {
					remote.remove(c);
					current = remote.computers[0] ?? null;
					app.toast(t('Компьютер отключил это устройство — подключитесь заново'), 'error');
				}
			}
		};
		tick();
		const id = setInterval(tick, 1000);
		const clock = setInterval(() => (now = Date.now()), 250);
		return () => {
			stop = true;
			clearInterval(id);
			clearInterval(clock);
		};
	});

	$effect(() => {
		if (!remote.computers.length) remote.discover();
	});

	const position = $derived.by(() => {
		if (!info) return 0;
		const p = (info.position ?? 0) + (info.playing && info.at ? Math.max(0, (now - info.at) / 1000) : 0);
		return Math.min(p, info.duration ?? p);
	});
	const cover = $derived(info?.coverArt && app.api && info.server === app.api.id ? app.api.coverUrl(info.coverArt, 600) : '');

	const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

	async function send(action: string) {
		if (!current) return;
		await remote.send(current, action).catch(() => (offline = true));
		// Show the result without waiting for the next poll.
		setTimeout(async () => {
			if (current) info = await remote.state(current).catch(() => info);
		}, 150);
	}

	async function begin(c: { host: string; port: number; name: string }) {
		busy = true;
		try {
			await remote.startPairing(c);
			pairWith = c;
			code = '';
		} catch {
			app.toast(t('Компьютер не ответил. Проверьте, что «Управление с телефона» включено в его настройках'), 'error');
		} finally {
			busy = false;
		}
	}

	async function finish() {
		if (!pairWith) return;
		busy = true;
		try {
			current = await remote.finishPairing(pairWith, code.trim());
			pairWith = null;
		} catch (e) {
			app.toast(e instanceof Error ? e.message : t('Не удалось подключиться'), 'error');
		} finally {
			busy = false;
		}
	}

	function addManual() {
		const [host, port] = manual.trim().split(':');
		if (host) begin({ host, port: Number(port) || 47800, name: host });
	}
</script>

<div class="page remote">
	<h1>{t('Пульт')}</h1>

	{#if pairWith}
		<div class="card pair">
			<p class="strong">{t('Подключение к «{name}»', { name: pairWith.name })}</p>
			<p class="muted">{t('На экране компьютера появился четырёхзначный код. Введите его здесь.')}</p>
			<!-- svelte-ignore a11y_autofocus -->
			<input class="field code tnum" inputmode="numeric" maxlength="4" bind:value={code} autofocus placeholder="0000" onkeydown={(e) => e.key === 'Enter' && finish()} />
			<div class="row">
				<button class="btn" onclick={() => (pairWith = null)}>{t('Отмена')}</button>
				<button class="btn primary" onclick={finish} disabled={busy || code.trim().length !== 4}>{t('Подключить')}</button>
			</div>
		</div>
	{:else if current}
		<div class="tabs">
			{#each remote.computers as c (c.host)}
				<button class="chip" class:on={c === current} onclick={() => (current = c)}><Icon name="display" size={14} />{c.name}</button>
			{/each}
			<button class="chip" onclick={() => ((current = null), remote.discover())}><Icon name="plus" size={14} />{t('Ещё')}</button>
		</div>

		<div class="player" class:dim={offline}>
			<div class="art">
				{#if cover}<img src={cover} alt="" />{:else}<Icon name="note" size={48} />{/if}
			</div>
			<div class="meta">
				<h2 class="ellipsis">{info?.title ?? (offline ? t('Нет связи с компьютером') : '…')}</h2>
				<p class="muted ellipsis">{info?.artist ?? ''}</p>
			</div>
			{#if info?.duration}
				<input
					class="seek"
					type="range"
					min="0"
					max={info.duration}
					step="1"
					value={position}
					style:--fill="{(position / info.duration) * 100}%"
					onchange={(e) => send(`seek:${e.currentTarget.value}`)}
					aria-label={t('Позиция')}
				/>
				<div class="times tnum"><span>{time(position)}</span><span>{time(info.duration)}</span></div>
			{/if}
			<div class="controls">
				<button class="icon-btn big" onclick={() => send('previous')} aria-label={t('Предыдущий')}><Icon name="prev" size={30} /></button>
				<button class="play" onclick={() => send('toggle')} aria-label={info?.playing ? t('Пауза') : t('Играть')}><Icon name={info?.playing ? 'pause' : 'play'} size={34} /></button>
				<button class="icon-btn big" onclick={() => send('next')} aria-label={t('Следующий')}><Icon name="next" size={30} /></button>
			</div>
			<label class="volume">
				<Icon name="volume" size={18} />
				<input
					type="range"
					min="0"
					max="1"
					step="0.02"
					value={info?.volume ?? 1}
					style:--fill="{(info?.volume ?? 1) * 100}%"
					onchange={(e) => send(`volume:${e.currentTarget.value}`)}
					aria-label={t('Громкость на компьютере')}
				/>
			</label>
			{#if offline}<p class="hint">{t('Компьютер не отвечает: проверьте, что он включён и в той же сети.')}</p>{/if}
			<button class="link" onclick={() => current && (remote.remove(current), (current = remote.computers[0] ?? null))}>{t('Отключить «{name}»', { name: current.name })}</button>
		</div>
	{:else}
		<div class="card">
			<p class="strong">{t('Управляйте плеером на компьютере')}</p>
			<p class="muted">{t('На компьютере: Настройки → «Управление с телефона». Компьютер и это устройство должны быть в одной сети.')}</p>
			<button class="btn" onclick={() => remote.discover()} disabled={remote.searching}>
				{#if remote.searching}<span class="spinner tiny"></span>{:else}<Icon name="refresh" size={16} />{/if}{t('Найти компьютер')}
			</button>
			{#each remote.found as f (f.host)}
				<button class="found" onclick={() => begin(f)} disabled={busy}>
					<Icon name="display" size={20} />
					<span class="grow"><b>{f.name}</b><span class="muted">{f.host}</span></span>
					<span class="go">{t('Подключить')}</span>
				</button>
			{/each}
			{#if !remote.searching && !remote.found.length}
				<p class="hint">{t('Не нашли? Введите адрес компьютера (виден в его настройках):')}</p>
				<div class="row">
					<input class="field" bind:value={manual} placeholder="192.168.1.20" onkeydown={(e) => e.key === 'Enter' && addManual()} />
					<button class="btn" onclick={addManual} disabled={!manual.trim() || busy}>{t('Подключить')}</button>
				</div>
			{/if}
			{#if remote.computers.length}
				<button class="link" onclick={() => (current = remote.computers[0])}>{t('Назад к пульту')}</button>
			{/if}
		</div>
	{/if}
</div>

<style>
	.card {
		display: flex;
		flex-direction: column;
		gap: 12px;
		max-width: 520px;
		padding: 20px;
		border-radius: var(--radius);
		background: var(--surface);
	}

	.strong {
		font-weight: 650;
		font-size: 16px;
	}

	.hint {
		font-size: 13px;
		color: var(--muted);
	}

	.row {
		display: flex;
		gap: 8px;
	}

	.row .field {
		flex: 1;
	}

	.code {
		font-size: 34px;
		letter-spacing: 0.4em;
		text-align: center;
		height: 64px;
	}

	.found {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 12px 14px;
		border-radius: 12px;
		background: var(--surface-strong);
		text-align: left;
	}

	.found .grow {
		display: flex;
		flex-direction: column;
		flex: 1;
		font-size: 14px;
	}

	.found .go {
		color: var(--accent);
		font-weight: 600;
		font-size: 13px;
	}

	.tabs {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		margin-bottom: 16px;
	}

	.player {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 14px;
		max-width: 440px;
		margin: 0 auto;
		transition: opacity 0.3s;
	}

	.player.dim {
		opacity: 0.55;
	}

	.art {
		display: grid;
		place-items: center;
		width: min(78vw, 340px);
		aspect-ratio: 1;
		border-radius: 20px;
		overflow: hidden;
		background: var(--surface);
		color: var(--faint);
		box-shadow: 0 24px 60px rgb(0 0 0 / 0.5);
	}

	.art img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.meta {
		width: 100%;
		text-align: center;
	}

	.meta h2 {
		font-size: 22px;
	}

	.seek,
	.volume input {
		width: 100%;
	}

	.times {
		display: flex;
		justify-content: space-between;
		width: 100%;
		margin-top: -8px;
		font-size: 12px;
		color: var(--muted);
	}

	.controls {
		display: flex;
		align-items: center;
		gap: 22px;
	}

	.icon-btn.big {
		width: 56px;
		height: 56px;
	}

	.play {
		display: grid;
		place-items: center;
		width: 76px;
		height: 76px;
		border-radius: 50%;
		background: #fff;
		color: #000;
	}

	.volume {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		color: var(--muted);
	}

	.link {
		color: var(--muted);
		font-size: 13px;
	}

	.spinner.tiny {
		width: 14px;
		height: 14px;
		border-width: 2px;
	}
</style>
