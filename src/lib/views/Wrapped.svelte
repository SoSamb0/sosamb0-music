<script lang="ts">
	import { i18n, num, t } from '$lib/i18n.svelte';
	import { untrack } from 'svelte';
	import { app, plural } from '$lib/app.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { isMobile, os } from '$lib/platform';
	import { player } from '$lib/player.svelte';
	import { serverHistory } from '$lib/serverHistory.svelte';
	import { settings } from '$lib/settings.svelte';
	import { inTauri, invoke } from '$lib/tauri';
	import { historyYears, yearStats, type Ranked } from '$lib/wrapped';

	let { year }: { year?: number } = $props();

	const local = player.history();
	// This device's plays, plus the ones the server knows from other devices (when connected).
	const all = $derived.by(() => (serverHistory.version, serverHistory.merged(local)));
	const years = $derived(historyYears(all));
	// svelte-ignore state_referenced_locally
	let chosen = $state(year ?? historyYears(local)[0] ?? new Date().getFullYear());
	const s = $derived(yearStats(all, chosen));

	// ------------------------------------------------------- every device's plays

	const offerSync = $derived(serverHistory.available(app.api) && !settings.data.demo);
	let asking = $state(false);
	let password = $state('');
	let connecting = $state(false);
	let failure = $state('');

	$effect(() => {
		const api = app.api;
		if (offerSync) untrack(() => serverHistory.refresh(api, local));
	});

	async function connect(e: SubmitEvent) {
		e.preventDefault();
		connecting = true;
		failure = (await serverHistory.connect(app.api, password, local)) ?? '';
		connecting = false;
		if (!failure) {
			asking = false;
			password = '';
		}
	}

	/** Month names in the chosen language: short for the chart, full for the text. */
	const month = (i: number, form: 'short' | 'long') => new Date(2000, i, 1).toLocaleDateString(i18n.locale, { month: form }).replace('.', '');
	const MONTHS = Array.from({ length: 12 }, (_, i) => month(i, 'short'));
	const day = (d: Date) => d.toLocaleDateString(i18n.locale, { day: 'numeric', month: 'long' });

	type Slide = 'intro' | 'minutes' | 'artists' | 'tracks' | 'albums' | 'time' | 'summary';
	const slides = $derived<Slide[]>(
		[
			'intro',
			'minutes',
			'artists',
			'tracks',
			s.topAlbums.length ? 'albums' : null,
			'time',
			'summary'
		].filter(Boolean) as Slide[]
	);
	let at = $state(0);
	const slide = $derived(slides[Math.min(at, slides.length - 1)]);

	const go = (d: number) => (at = Math.max(0, Math.min(slides.length - 1, at + d)));
	const min = (m: number) => num(Math.round(m));
	const cover = (r: Ranked | undefined, size = 300) => (r?.coverArt ? (app.api?.coverUrl(r.coverArt, size) ?? '') : '');
	const peakMonth = $derived(s.byMonth.indexOf(Math.max(...s.byMonth)));
	const peakHour = $derived(s.byHour.indexOf(Math.max(...s.byHour)));

	// Swipe or tap the card, as in stories: a tap on its left third goes back, elsewhere forward.
	let down: { x: number; y: number } | null = null;
	let swiped = false;
	function onDown(e: PointerEvent) {
		down = { x: e.clientX, y: e.clientY };
		swiped = false;
	}
	function onUp(e: PointerEvent) {
		if (!down) return;
		const dx = e.clientX - down.x;
		const dy = e.clientY - down.y;
		down = null;
		if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) {
			swiped = true;
			go(dx < 0 ? 1 : -1);
		}
	}
	function onCardClick(e: MouseEvent) {
		if (swiped || (e.target as HTMLElement).closest('button, a, input')) return;
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		go(e.clientX - r.left < r.width * 0.3 ? -1 : 1);
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'ArrowRight') (go(1), e.stopPropagation(), e.preventDefault());
		else if (e.key === 'ArrowLeft') (go(-1), e.stopPropagation(), e.preventDefault());
	}

	// ------------------------------------------------------------- shareable picture

	let saving = $state(false);

	function loadImage(url: string): Promise<HTMLImageElement | null> {
		if (!url) return Promise.resolve(null);
		return new Promise((resolve) => {
			const img = new Image();
			img.crossOrigin = 'anonymous';
			img.onload = () => resolve(img);
			img.onerror = () => resolve(null);
			img.src = url;
		});
	}

	/** Draw the summary as a 1080×1350 picture. */
	async function picture(): Promise<Blob | null> {
		const W = 1080;
		const H = 1350;
		const c = document.createElement('canvas');
		c.width = W;
		c.height = H;
		const ctx = c.getContext('2d')!;
		const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || '90 169 255';
		const bg = ctx.createLinearGradient(0, 0, W, H);
		bg.addColorStop(0, `rgb(${accent} / 0.9)`);
		bg.addColorStop(0.55, '#101018');
		bg.addColorStop(1, '#08080c');
		ctx.fillStyle = bg;
		ctx.fillRect(0, 0, W, H);

		const font = (w: number, px: number) => `${w} ${px}px "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif`;
		ctx.fillStyle = '#fff';
		ctx.font = font(600, 38);
		ctx.fillText('SoSamb0 Music', 80, 110);
		ctx.font = font(800, 120);
		ctx.fillText(t('Итоги {year}', { year: s.year }), 80, 250);

		const art = await loadImage(cover(s.topArtists[0]) || cover(s.topAlbums[0]));
		if (art) {
			ctx.save();
			ctx.beginPath();
			ctx.roundRect(80, 310, 300, 300, 28);
			ctx.clip();
			ctx.drawImage(art, 80, 310, 300, 300);
			ctx.restore();
		}
		const x0 = art ? 430 : 80;
		ctx.font = font(600, 32);
		ctx.fillStyle = 'rgba(255,255,255,.7)';
		ctx.fillText(t('Минут музыки'), x0, 380);
		ctx.font = font(800, 110);
		ctx.fillStyle = '#fff';
		ctx.fillText(min(s.minutes), x0, 490);
		ctx.font = font(600, 32);
		ctx.fillStyle = 'rgba(255,255,255,.7)';
		ctx.fillText(s.persona.title, x0, 570);

		const column = (title: string, rows: Ranked[], x: number) => {
			ctx.font = font(700, 30);
			ctx.fillStyle = 'rgba(255,255,255,.6)';
			ctx.fillText(title, x, 720);
			rows.slice(0, 5).forEach((r, i) => {
				ctx.font = font(700, 38);
				ctx.fillStyle = '#fff';
				const text = `${i + 1}. ${r.name}`;
				let t = text;
				while (ctx.measureText(t).width > 420 && t.length > 4) t = t.slice(0, -2);
				ctx.fillText(t === text ? t : `${t.trimEnd()}…`, x, 790 + i * 70);
			});
		};
		column(t('Исполнители'), s.topArtists, 80);
		column(t('Треки'), s.topTracks, 560);

		ctx.font = font(600, 30);
		ctx.fillStyle = 'rgba(255,255,255,.55)';
		ctx.fillText(`${plural(s.plays, 'прослушивание', 'прослушивания', 'прослушиваний')} · ${plural(s.artists, 'исполнитель', 'исполнителя', 'исполнителей')}`, 80, 1260);
		return new Promise((resolve) => c.toBlob((b) => resolve(b), 'image/png'));
	}

	async function save() {
		saving = true;
		try {
			const blob = await picture();
			if (!blob) throw new Error('canvas');
			const name = t('SoSamb0-итоги-{year}.png', { year: s.year });
			if (inTauri) {
				const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
				const path = await invoke<string>('save_picture', { name, bytes });
				app.toast(t('Сохранено: {path}', { path }));
			} else {
				const a = document.createElement('a');
				a.href = URL.createObjectURL(blob);
				a.download = name;
				a.click();
				setTimeout(() => URL.revokeObjectURL(a.href), 5000);
			}
		} catch (e) {
			app.toast(t('Не удалось сохранить картинку{n}', { n: e instanceof Error && e.message !== 'canvas' ? `: ${e.message}` : '' }), 'error');
		} finally {
			saving = false;
		}
	}
</script>

<svelte:window onkeydown={onKey} />

<div class="page wrapped">
	<div class="top">
		{#if !isMobile}<button class="icon-btn" onclick={() => app.back()} aria-label={t('Назад')}><Icon name="left" /></button>{/if}
		<h1>{t('Итоги года')}</h1>
		{#if years.length > 1 || (years.length === 1 && years[0] !== chosen)}
			<div class="years">
				{#each years as y (y)}
					<button class="chip" class:on={y === chosen} onclick={() => ((chosen = y), (at = 0))}>{y}</button>
				{/each}
			</div>
		{/if}
	</div>

	{#if offerSync}
		<div class="sync">
			{#if serverHistory.status === 'syncing'}
				<span class="spinner tiny"></span><span class="muted">{serverHistory.message}</span>
			{:else if serverHistory.status === 'ready' || serverHistory.status === 'error'}
				<Icon name={serverHistory.status === 'ready' ? 'check' : 'refresh'} size={16} />
				<span class="muted grow">{serverHistory.status === 'ready' ? t('Учтены прослушивания со всех устройств и плееров этого аккаунта.') : serverHistory.message}</span>
				<button class="btn small" onclick={() => serverHistory.disconnect()}>{t('Отключить')}</button>
			{:else if serverHistory.status === 'old'}
				<span class="muted">{t('{message} Пока итоги — только с этого устройства.', { message: serverHistory.message })}</span>
			{:else if asking || serverHistory.status === 'password'}
				<form class="ask" onsubmit={connect}>
					<p class="muted">
						{t('{n} Его сохранит {n2} в защищённом хранилище, больше спрашивать не придётся.', { n: serverHistory.status === 'password' ? serverHistory.message : t('Введите пароль от сервера — тот же, что при входе.'), n2: isMobile ? 'Android' : os === 'linux' ? t('система') : 'Windows' })}
					</p>
					<div class="line">
						<!-- svelte-ignore a11y_autofocus -->
						<input class="field" type="password" bind:value={password} placeholder={t('Пароль')} autocomplete="current-password" autofocus />
						<button class="btn primary" disabled={!password || connecting}>
							{#if connecting}<span class="spinner tiny"></span>{/if}{t('Подключить')}
						</button>
						{#if serverHistory.status !== 'password'}<button type="button" class="btn" onclick={() => ((asking = false), (failure = ''))}>{t('Отмена')}</button>{/if}
					</div>
					{#if failure}<p class="error">{failure}</p>{/if}
				</form>
			{:else}
				<span class="muted grow">{t('Сейчас итоги собраны только с этого устройства.')}</span>
				<button class="btn small" onclick={() => (asking = true)}>{t('Учитывать все устройства')}</button>
			{/if}
		</div>
	{/if}

	{#if s.plays < 10}
		<div class="empty">
			<Icon name="stats" size={30} />
			<p>
				{t('За {chosen} год {n} пока мало прослушиваний. Итоги собираются из истории прослушиваний — слушайте, и они появятся.', { chosen, n: serverHistory.status === 'ready' ? t('на этом аккаунте') : t('на этом устройстве') })}
			</p>
		</div>
	{:else}
		<div class="stage">
			<div class="dots">
				{#each slides as _, i (i)}<button class="dot" class:on={i <= at} onclick={() => (at = i)} aria-label={t('Слайд {n}', { n: i + 1 })}></button>{/each}
			</div>

			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (arrow keys and the buttons do the same) -->
			<div class="card slide-{slide}" onpointerdown={onDown} onpointerup={onUp} onpointercancel={() => (down = null)} onclick={onCardClick}>
				{#key slide + chosen}
					<div class="content">
						{#if slide === 'intro'}
							<p class="kicker">SoSamb0 Music</p>
							<h2 class="huge">{t('Твой {year}', { year: s.year })}<br />{t('в музыке')}</h2>
							<p class="lead">{t('Что ты слушал, когда и сколько. Листай&nbsp;→')}</p>
						{:else if slide === 'minutes'}
							<p class="kicker">{t('Ты слушал музыку')}</p>
							<h2 class="huge tnum">{min(s.minutes)}</h2>
							<p class="lead">{t('минут — это {n} без перерыва', { n: s.minutes >= 1440 ? plural(Math.round(s.minutes / 1440), 'сутки', 'суток', 'суток') : plural(Math.round(s.minutes / 60), 'час', 'часа', 'часов') })}</p>
							<div class="facts">
								<div><b class="tnum">{num(s.plays)}</b><span>{t('прослушиваний')}</span></div>
								<div><b class="tnum">{num(s.tracks)}</b><span>{t('разных треков')}</span></div>
								{#if s.streak > 1}<div><b class="tnum">{s.streak}</b><span>{t('{n} подряд', { n: plural(s.streak, 'день', 'дня', 'дней').replace(/^\d+ /, '') })}</span></div>{/if}
							</div>
						{:else if slide === 'artists'}
							<p class="kicker">{t('Исполнитель года')}</p>
							<div class="hero">
								{#if cover(s.topArtists[0], 500)}<img src={cover(s.topArtists[0], 500)} alt="" />{/if}
								<div>
									<h2 class="big">{s.topArtists[0]?.name}</h2>
									<p class="lead">{t('{n} · {n2} мин', { n: plural(s.topArtists[0]?.plays ?? 0, 'прослушивание', 'прослушивания', 'прослушиваний'), n2: min(s.topArtists[0]?.minutes ?? 0) })}</p>
								</div>
							</div>
							<ol class="list">
								{#each s.topArtists.slice(1) as r, i (r.name)}<li><span class="n">{i + 2}</span><span class="ellipsis">{r.name}</span><span class="muted tnum">{r.plays}</span></li>{/each}
							</ol>
							<p class="note">{t('Всего {n}{n2}', { n: plural(s.artists, 'исполнитель', 'исполнителя', 'исполнителей'), n2: s.newArtists ? t(', из них {newArtists} — новые для тебя', { newArtists: s.newArtists }) : '' })}</p>
						{:else if slide === 'tracks'}
							<p class="kicker">{t('Песни года')}</p>
							<ol class="list tracks">
								{#each s.topTracks as r, i (r.name + r.sub)}
									<li>
										<span class="n">{i + 1}</span>
										{#if cover(r, 120)}<img src={cover(r, 120)} alt="" />{/if}
										<span class="t"><b class="ellipsis">{r.name}</b><span class="muted ellipsis">{r.sub}</span></span>
										<span class="muted tnum">{r.plays}</span>
									</li>
								{/each}
							</ol>
						{:else if slide === 'albums'}
							<p class="kicker">{t('Альбом года')}</p>
							<div class="hero">
								{#if cover(s.topAlbums[0], 500)}<img src={cover(s.topAlbums[0], 500)} alt="" />{/if}
								<div>
									<h2 class="big">{s.topAlbums[0]?.name}</h2>
									<p class="lead">{s.topAlbums[0]?.sub} · {plural(s.topAlbums[0]?.plays ?? 0, 'прослушивание', 'прослушивания', 'прослушиваний')}</p>
								</div>
							</div>
							{#if s.topGenres.length}
								<p class="note">{t('Любимый жанр —')} <b>{s.topGenres[0].name}</b>{s.topGenres[1] ? t(', потом {n}', { n: s.topGenres[1].name }) : ''}</p>
							{/if}
						{:else if slide === 'time'}
							<p class="kicker">{t('Когда ты слушаешь')}</p>
							<h2 class="big">{s.persona.title}</h2>
							<p class="lead">{s.persona.text}</p>
							<div class="hours" aria-label={t('Минуты по часам дня')}>
								{#each s.byHour as m, h (h)}<div class="col" class:peak={h === peakHour} style:height="{(m / Math.max(1, ...s.byHour)) * 100}%" title={t('{h}:00 — {n} мин', { h, n: min(m) })}></div>{/each}
							</div>
							<div class="axis"><span>0:00</span><span>6:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div>
							<p class="note">
								{t('Самый музыкальный месяц — {month}.', { month: month(peakMonth, 'long') })}
								{#if s.busiestDay}{t('Рекорд — {day}: {minutes} мин музыки.', { day: day(s.busiestDay.date), minutes: min(s.busiestDay.minutes) })}{/if}
							</p>
						{:else}
							<p class="kicker">{t('Итоги {year}', { year: s.year })}</p>
							<div class="summary">
								<div class="stat"><b class="tnum">{min(s.minutes)}</b><span>{t('минут')}</span></div>
								<div class="stat"><b>{s.persona.title}</b><span>{t('твой ритм')}</span></div>
								<div class="col2">
									<h3>{t('Исполнители')}</h3>
									<ol>{#each s.topArtists as r (r.name)}<li class="ellipsis">{r.name}</li>{/each}</ol>
								</div>
								<div class="col2">
									<h3>{t('Треки')}</h3>
									<ol>{#each s.topTracks as r (r.name + r.sub)}<li class="ellipsis">{r.name}</li>{/each}</ol>
								</div>
							</div>
							<div class="months">
								{#each s.byMonth as m, i (i)}
									<div class="mcol"><div class="mbar" style:height="{(m / Math.max(1, ...s.byMonth)) * 100}%"></div><span>{MONTHS[i]}</span></div>
								{/each}
							</div>
							{#if !isMobile}
								<button class="btn primary" onclick={save} disabled={saving}>
									{#if saving}<span class="spinner tiny"></span>{:else}<Icon name="download" size={16} />{/if}{t('Сохранить картинкой')}
								</button>
							{/if}
						{/if}
					</div>
				{/key}
				<button class="nav prev" onclick={() => go(-1)} disabled={at === 0} aria-label={t('Назад')}><Icon name="left" size={22} /></button>
				<button class="nav next" onclick={() => go(1)} disabled={at >= slides.length - 1} aria-label={t('Дальше')}><Icon name="right" size={22} /></button>
			</div>
			<p class="foot faint">
				{serverHistory.status === 'ready' || serverHistory.status === 'error' ? t('По истории прослушиваний всех устройств этого аккаунта.') : t('По истории прослушиваний на этом устройстве.')}
			</p>
		</div>
	{/if}
</div>

<style>
	.top {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
		margin-bottom: 18px;
	}

	.years {
		display: flex;
		gap: 6px;
		margin-left: auto;
	}

	.sync {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 10px;
		max-width: 760px;
		margin: -6px 0 18px;
		padding: 10px 14px;
		border-radius: var(--radius-sm);
		background: var(--surface);
		font-size: 13px;
	}

	.sync .grow {
		flex: 1;
		min-width: 180px;
	}

	.ask {
		display: flex;
		flex-direction: column;
		gap: 10px;
		width: 100%;
	}

	.ask .line {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}

	.ask .field {
		flex: 1;
		min-width: 160px;
		width: auto;
	}

	.ask .error {
		color: var(--danger, #ff6b6b);
	}

	.stage {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 12px;
	}

	.dots {
		display: flex;
		gap: 6px;
		width: min(560px, 100%);
	}

	.dot {
		flex: 1;
		height: 4px;
		border-radius: 2px;
		background: rgb(255 255 255 / 0.18);
	}

	.dot.on {
		background: var(--accent);
	}

	.card {
		position: relative;
		width: min(560px, 100%);
		min-height: min(640px, 72vh);
		padding: 40px 36px 72px;
		border-radius: 26px;
		overflow: hidden;
		background:
			radial-gradient(120% 80% at 10% 0%, rgb(var(--accent-rgb) / 0.65), transparent 60%),
			radial-gradient(90% 70% at 100% 100%, rgb(var(--accent-rgb) / 0.25), transparent 70%),
			#0f0f15;
		box-shadow: 0 30px 80px rgb(0 0 0 / 0.5);
		touch-action: pan-y;
		cursor: pointer;
		user-select: none;
	}

	.content {
		display: flex;
		flex-direction: column;
		gap: 14px;
		animation: in 0.45s var(--ease);
	}

	@keyframes in {
		from {
			opacity: 0;
			transform: translateY(18px);
		}
	}

	.kicker {
		font-size: 13px;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: rgb(255 255 255 / 0.7);
	}

	.huge {
		font-size: clamp(48px, 11vw, 92px);
		line-height: 0.98;
		letter-spacing: -0.03em;
	}

	.big {
		font-size: clamp(30px, 6vw, 44px);
		line-height: 1.05;
		letter-spacing: -0.02em;
	}

	.lead {
		font-size: 17px;
		color: rgb(255 255 255 / 0.8);
	}

	.note {
		font-size: 14px;
		color: rgb(255 255 255 / 0.7);
	}

	.facts {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
		gap: 10px;
		margin-top: 18px;
	}

	.facts div,
	.stat {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 14px;
		border-radius: 14px;
		background: rgb(255 255 255 / 0.08);
	}

	.facts b,
	.stat b {
		font-size: 26px;
	}

	.facts span,
	.stat span {
		font-size: 12.5px;
		color: rgb(255 255 255 / 0.65);
	}

	.hero {
		display: flex;
		align-items: center;
		gap: 18px;
	}

	.hero img {
		width: 150px;
		height: 150px;
		flex: none;
		border-radius: 18px;
		object-fit: cover;
		box-shadow: 0 16px 40px rgb(0 0 0 / 0.5);
	}

	.list {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin: 8px 0 0;
		padding: 0;
		list-style: none;
	}

	.list li {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 40px;
		font-size: 16px;
	}

	.list .n {
		width: 22px;
		font-weight: 800;
		color: var(--accent);
	}

	.list .ellipsis {
		flex: 1;
	}

	.tracks img {
		width: 46px;
		height: 46px;
		border-radius: 8px;
		object-fit: cover;
	}

	.tracks .t {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
	}

	.tracks .t span {
		font-size: 13px;
	}

	.hours {
		display: flex;
		align-items: flex-end;
		gap: 3px;
		height: 130px;
		margin-top: 12px;
	}

	.hours .col {
		flex: 1;
		min-height: 2px;
		border-radius: 3px 3px 0 0;
		background: rgb(255 255 255 / 0.28);
	}

	.hours .col.peak {
		background: var(--accent);
	}

	.axis {
		display: flex;
		justify-content: space-between;
		font-size: 11px;
		color: rgb(255 255 255 / 0.5);
	}

	.summary {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 10px;
	}

	.col2 h3 {
		margin: 6px 0;
		font-size: 12px;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: rgb(255 255 255 / 0.6);
	}

	.col2 ol {
		margin: 0;
		padding-left: 18px;
		font-size: 14.5px;
		line-height: 1.6;
	}

	.months {
		display: flex;
		align-items: flex-end;
		gap: 4px;
		height: 90px;
		margin: 6px 0 4px;
	}

	.mcol {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: flex-end;
		flex: 1;
		height: 100%;
		gap: 4px;
		font-size: 10px;
		color: rgb(255 255 255 / 0.5);
	}

	.mbar {
		width: 100%;
		min-height: 2px;
		border-radius: 3px;
		background: rgb(var(--accent-rgb) / 0.8);
	}

	.btn {
		align-self: flex-start;
	}

	.spinner.tiny {
		width: 14px;
		height: 14px;
		border-width: 2px;
	}

	.nav {
		position: absolute;
		bottom: 14px;
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		border-radius: 50%;
		background: rgb(0 0 0 / 0.35);
		opacity: 0.8;
	}

	.nav:disabled {
		opacity: 0;
		pointer-events: none;
	}

	.prev {
		left: 8px;
	}

	.next {
		right: 8px;
	}

	.foot {
		font-size: 12px;
	}

	@container main (max-width: 560px) {
		.card {
			/* Fits above the mini player and the tab bar, so the arrows stay reachable. */
			min-height: min(560px, 54vh);
			padding: 30px 22px 68px;
			border-radius: 20px;
		}

		.hero img {
			width: 110px;
			height: 110px;
		}
	}
</style>
