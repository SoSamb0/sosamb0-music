<script lang="ts">
	import { i18n, LANGS, t, type Lang } from '$lib/i18n.svelte';
	import { remote } from '$lib/remote.svelte';
	let address = $state('');
	// Linux: a firewall that is on drops the phone's packets without a word.
	let firewall = $state<{ kind: string; blocked: boolean | null } | null>(null);
	let firewallBusy = $state(false);
	let firewallMsg = $state('');
	$effect(() => {
		if (data.remote.enabled && inTauri) invoke<string | null>('remote_address').then((a) => (address = a ?? ''));
		if (data.remote.enabled && inTauri && os === 'linux') checkFirewall();
	});
	async function checkFirewall() {
		firewall = await invoke<{ kind: string; blocked: boolean | null }>('remote_firewall').catch(() => null);
	}
	async function openFirewall() {
		firewallBusy = true;
		firewallMsg = '';
		try {
			await invoke('remote_open_firewall');
			firewallMsg = t('Порты открыты.');
			await checkFirewall();
		} catch (e) {
			firewallMsg = String(e);
		} finally {
			firewallBusy = false;
		}
	}
	import { LANGUAGES } from '$lib/translate';
	import { updates } from '$lib/updates.svelte';
	import { app } from '$lib/app.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { applyHotkeys } from '$lib/native';
	import { player } from '$lib/player.svelte';
	import { ACCENTS, DEFAULT_DISCORD_APP_ID, settings, type Look } from '$lib/settings.svelte';
	import { isMobile, os } from '$lib/platform';
	import { inTauri, invoke } from '$lib/tauri';
	import { audiomuse, TOKEN_SECRET } from '$lib/audiomuse.svelte';
	import { untrack } from 'svelte';

	// AudioMuse-AI: what reaches it through Navidrome, and the direct connection.
	let amUrl = $state(settings.data.audiomuse.url);
	let amToken = $state('');
	let amTokenSaved = $state(false);
	$effect(() => {
		untrack(() => audiomuse.detect());
		if (inTauri) invoke<string | null>('secret_get', { name: TOKEN_SECRET }).then((v) => (amTokenSaved = !!v));
	});
	async function amConnect() {
		settings.data.audiomuse.url = amUrl.trim().replace(/\/+$/, '');
		settings.save();
		if (amToken.trim()) {
			const value = amToken.trim();
			const ok = await app.attempt(async () => (await invoke('secret_set', { name: TOKEN_SECRET, value }), true), t('Не удалось сохранить токен'));
			if (!ok) return;
			amToken = '';
			amTokenSaved = true;
		}
		await audiomuse.check();
	}
	function amDisconnect() {
		settings.data.audiomuse.url = '';
		settings.save();
		amUrl = '';
		amTokenSaved = false;
		invoke('secret_delete', { name: TOKEN_SECRET }).catch(() => {});
		audiomuse.check();
	}

	const data = $derived(settings.data);
	const look = $derived(settings.data.look);
	let cache = $state<{ bytes: number; files: number } | null>(null);
	const queueCached = $derived(player.queue.filter((q) => player.cached.has(player.cacheKey(q.song))).length);

	async function refreshCache() {
		cache = (await invoke<{ bytes: number; files: number }>('cache_info')) ?? null;
	}
	refreshCache();
	// Keep the numbers live while the queue downloads.
	$effect(() => {
		const id = setInterval(refreshCache, 3000);
		return () => clearInterval(id);
	});

	async function clearCache() {
		await invoke('cache_clear');
		await refreshCache();
		await player.syncPrefetch();
		app.toast(t('Кэш очищен'));
	}

	function setDiscord<K extends keyof typeof settings.data.discord>(key: K, value: (typeof settings.data.discord)[K]) {
		settings.data.discord[key] = value;
		settings.pushDiscord();
		player.notifyDiscord();
	}

	async function openPortal() {
		const url = 'https://discord.com/developers/applications';
		if (inTauri) {
			const { openUrl } = await import('@tauri-apps/plugin-opener');
			await openUrl(url).catch(() => app.toast(t('Не удалось открыть браузер'), 'error'));
		} else {
			window.open(url, '_blank');
		}
	}

	function setLook<K extends keyof Look>(key: K, value: Look[K]) {
		settings.data.look[key] = value;
		settings.save();
	}

	function setCache<K extends keyof typeof settings.data.cache>(key: K, value: (typeof settings.data.cache)[K]) {
		settings.data.cache[key] = value;
		settings.save();
		player.syncPrefetch();
	}

	function size(bytes: number): string {
		if (bytes >= 1024 ** 3) return t('{n} ГБ', { n: (bytes / 1024 ** 3).toFixed(2) });
		return t('{n} МБ', { n: Math.round(bytes / 1024 ** 2) });
	}

	function toggle(key: 'lrclib' | 'scrobble' | 'closeToTray' | 'syncQueue' | 'lyricsWords' | 'endless') {
		data[key] = !data[key];
		settings.save();
	}

	async function toggleHotkeys() {
		data.hotkeys = !data.hotkeys;
		settings.save();
		const ok = await applyHotkeys();
		if (!ok) app.toast(t('Часть сочетаний занята другой программой и не будет работать'), 'error');
	}

	function logout() {
		player.reset();
		app.logout();
	}

	const QUALITIES: [number, string][] = [
		[0, t('Оригинал')],
		[320, 'MP3 320'],
		[256, 'MP3 256'],
		[192, 'MP3 192'],
		[128, 'MP3 128'],
		[96, 'MP3 96']
	];
	const STREAM_ROWS: ['wifi' | 'mobile' | 'downloads', string, string][] = [
		['wifi', isMobile ? t('Качество по Wi-Fi') : t('Качество'), t('Оригинал — без потерь, как в файле.')],
		...(isMobile ? [['mobile', t('Качество по мобильной сети'), t('Ниже — меньше трафика.')] as ['mobile', string, string]] : []),
		['downloads', t('Качество скачанного'), t('Для альбомов и плейлистов без интернета.')]
	];

	// Table of contents and a filter, built from the page's own sections.
	let body = $state<HTMLElement>();
	let toc = $state<{ id: string; title: string }[]>([]);
	let active = $state('');
	let filter = $state('');
	let nothing = $state(false);

	$effect(() => {
		if (!body) return;
		const sections = [...body.querySelectorAll<HTMLElement>(':scope > section')];
		toc = sections.map((s, i) => {
			s.id = `settings-${i}`;
			return { id: s.id, title: s.querySelector('h2')?.textContent?.trim() ?? '' };
		});
		const seen = new Map<string, boolean>();
		const io = new IntersectionObserver(
			(entries) => {
				for (const e of entries) seen.set(e.target.id, e.isIntersecting);
				active = toc.find((t) => seen.get(t.id))?.id ?? active;
			},
			{ rootMargin: '-10% 0px -60% 0px' }
		);
		sections.forEach((s) => io.observe(s));
		return () => io.disconnect();
	});

	$effect(() => {
		const q = filter.trim().toLowerCase();
		if (!body) return;
		let shown = 0;
		for (const s of body.querySelectorAll<HTMLElement>(':scope > section')) {
			const hit = !q || (s.textContent ?? '').toLowerCase().includes(q);
			s.hidden = !hit;
			if (hit) shown++;
		}
		nothing = shown === 0;
		// Bring the first matching setting into view and mark it for a moment.
		if (!q) return;
		const timer = setTimeout(() => {
			const row = [...body!.querySelectorAll<HTMLElement>('section:not([hidden]) .row')].find((r) => (r.textContent ?? '').toLowerCase().includes(q));
			if (!row) return;
			// Found among the finer settings: unfold them.
			row.closest('details')?.setAttribute('open', '');
			row.scrollIntoView({ behavior: 'smooth', block: 'center' });
			row.classList.remove('found');
			void row.offsetWidth;
			row.classList.add('found');
		}, 350);
		return () => clearTimeout(timer);
	});

	function jump(id: string) {
		filter = '';
		document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	const SHORTCUTS = [
		[t('Пробел'), t('Играть / пауза')],
		['Ctrl + → / ←', t('Следующий / предыдущий трек')],
		['→ / ←', t('Перемотка на 5 секунд')],
		['↑ / ↓', t('Громкость')],
		['M', t('Выключить звук')],
		['Ctrl + K', t('Поиск')],
		['L', t('Текст песни')],
		['Q', t('Очередь')],
		['E', t('Звук и эквалайзер')],
		['F', t('Развернуть плеер')],
		['F11', t('Во весь экран, Esc — выйти')],
		['Alt + ← / →', t('Назад / вперёд')]
	];
</script>

<div class="page settings">
	<h1 class="title">{t('Настройки')}</h1>
	<nav class="toc" aria-label={t('Разделы настроек')}>
		<label class="find">
			<Icon name="search" size={14} />
			<input bind:value={filter} placeholder={t('Найти настройку')} spellcheck="false" aria-label={t('Найти настройку')} />
		</label>
		{#each toc as t (t.id)}
			<button class="toc-link" class:on={active === t.id && !filter} onclick={() => jump(t.id)}>{t.title}</button>
		{/each}
	</nav>
	<div class="narrow" bind:this={body}>
	{#if nothing}<p class="hint">{t('Ничего не нашлось по «{filter}».', { filter })}</p>{/if}

	<section>
		<h2>{t('Язык')}</h2>
		<div class="card row">
			<div class="grow"><div class="strong">{t('Язык интерфейса')}</div></div>
			<select class="field limit" value={i18n.lang} aria-label="Language" onchange={(e) => i18n.set(e.currentTarget.value as Lang)}>
				{#each LANGS as [code, name] (code)}<option value={code}>{name}</option>{/each}
			</select>
		</div>
	</section>

	<section>
		<h2>{t('Сервер')}</h2>
		<div class="card row">
			<div class="grow">
				{#if data.demo}
					<div class="strong">{t('Демо-библиотека')}</div>
					<div class="hint">{t('Без звука — только чтобы посмотреть интерфейс.')}</div>
				{:else if data.server}
					<div class="strong ellipsis">{data.server.url}</div>
					<div class="hint">{t('Пользователь: {username}', { username: data.server.username })}</div>
				{/if}
			</div>
			<button class="btn" onclick={logout}><Icon name="logout" size={16} />{data.demo ? t('Выйти из демо') : t('Сменить сервер')}</button>
		</div>
	</section>

	<section>
		<h2>{t('Звук')}</h2>
		<div class="card row">
			<div class="grow">
				<div class="strong">{t('Эквалайзер и звук')}</div>
				<div class="hint">{isMobile ? t('Эффекты, кроссфейд, USB-ЦАП.') : t('Эффекты, кроссфейд, устройство вывода.')}</div>
			</div>
			<button class="btn" onclick={() => (app.soundOpen = true)}><Icon name="sliders" size={16} />{t('Открыть')}</button>
		</div>
	</section>

	<section>
		<h2>{t('Воспроизведение')}</h2>
		<div class="card">
			<div class="row">
				<div class="grow">
					<div class="strong">{t('Бесконечное воспроизведение')}</div>
					<div class="hint">{t('Когда очередь кончится, дальше пойдут похожие треки.')}</div>
				</div>
				<button class="switch" role="switch" aria-checked={data.endless} aria-label={t('Бесконечное воспроизведение')} onclick={() => toggle('endless')}></button>
			</div>
			<div class="row">
				<div class="grow">
					<div class="strong">{t('Продолжать на другом устройстве')}</div>
					<div class="hint">{t('Начали на компьютере — продолжите на телефоне с того же места, и наоборот.')}</div>
				</div>
				<button class="switch" role="switch" aria-checked={data.syncQueue} aria-label={t('Продолжать на другом устройстве')} onclick={() => toggle('syncQueue')}></button>
			</div>
			<div class="row">
				<div class="grow">
					<div class="strong">{t('Учитывать прослушивания')}</div>
					<div class="hint">{t('Для статистики, итогов года и Last.fm, если он подключён в Navidrome.')}</div>
				</div>
				<button class="switch" role="switch" aria-checked={data.scrobble} aria-label={t('Учитывать прослушивания')} onclick={() => toggle('scrobble')}></button>
			</div>
			{#each STREAM_ROWS as [key, title, hint] (key)}
				<div class="row">
					<div class="grow">
						<div class="strong">{title}</div>
						<div class="hint">{hint}</div>
					</div>
					<select class="field limit" value={String(data.stream[key])} aria-label={title}
						onchange={(e) => { data.stream[key] = Number(e.currentTarget.value); settings.save(); player.syncPrefetch(); }}>
						{#each QUALITIES as [v, label] (v)}<option value={String(v)}>{label}</option>{/each}
					</select>
				</div>
			{/each}
		</div>
	</section>

	<section>
		<h2>AudioMuse-AI</h2>
		<div class="card">
			<div class="row">
				<div class="grow">
					<div class="strong am-state">
						<span class="dot" class:am-on={audiomuse.navidrome === 'on'}></span>
						{audiomuse.navidrome === 'on' ? t('Через Navidrome: работает') : audiomuse.navidrome === 'off' ? t('Через Navidrome: не найден') : t('Через Navidrome: проверка…')}
					</div>
					<div class="hint">{t('Похоже по звучанию, радио по треку и бесконечное воспроизведение. Нужен плагин AudioMuse в Navidrome.')}</div>
				</div>
			</div>
			<div class="row">
				<div class="grow">
					<div class="strong am-state">
						<span class="dot" class:am-on={audiomuse.direct === 'on'}></span>
						{#if audiomuse.direct === 'on'}{t('Прямое подключение: работает')}{:else if audiomuse.direct === 'checking'}{t('Прямое подключение: проверка…')}{:else if audiomuse.direct === 'error'}{t('Прямое подключение: {error}', { error: audiomuse.directError })}{:else}{t('Прямое подключение: не настроено')}{/if}
					</div>
					<div class="hint">{t('Поиск по описанию, «Для вас» и настроения. Адрес AudioMuse и его API-токен (тот же, что у плагина в Navidrome); токен хранит система.')}</div>
				</div>
			</div>
			{#if data.demo}
				<div class="row sub"><div class="hint">{t('В демо-библиотеке AudioMuse показан на примерах.')}</div></div>
			{:else}
				<div class="row am-form">
					<input class="field" bind:value={amUrl} placeholder="http://192.168.1.10:8000" spellcheck="false" onkeydown={(e) => e.stopPropagation()} aria-label={t('Адрес AudioMuse')} />
					<input
						class="field"
						type="password"
						bind:value={amToken}
						placeholder={amTokenSaved ? t('Токен сохранён') : t('API-токен')}
						autocomplete="off"
						onkeydown={(e) => e.stopPropagation()}
						aria-label={t('API-токен AudioMuse')}
					/>
					<button class="btn" onclick={amConnect} disabled={!amUrl.trim() || audiomuse.direct === 'checking'}>{t('Проверить')}</button>
					{#if data.audiomuse.url}<button class="btn" onclick={amDisconnect}>{t('Отключить')}</button>{/if}
				</div>
			{/if}
		</div>
	</section>

	<section>
		<h2>{t('Тексты песен')}</h2>
		<div class="card">
			<div class="row">
				<div class="grow"><div class="strong">{t('Размер текста')}</div></div>
				<div class="seg">
					{#each [['s', t('Мелкий')], ['m', t('Средний')], ['l', t('Крупный')]] as [value, label] (value)}
						<button class="chip" class:on={look.lyricsSize === value} onclick={() => setLook('lyricsSize', value as Look['lyricsSize'])}>{label}</button>
					{/each}
				</div>
			</div>
			<div class="row">
				<div class="grow">
					<div class="strong">{t('Перевод')}</div>
					<div class="hint">{t('Через Google Переводчик.')}</div>
				</div>
				<select class="field limit" value={look.lyricsTranslate} aria-label={t('Язык перевода')}
					onchange={(e) => { const v = e.currentTarget.value; setLook('lyricsTranslate', v); if (v) setLook('lyricsTranslateTo', v); }}>
					<option value="">{t('Выключен')}</option>
					{#each LANGUAGES as [code, name] (code)}<option value={code}>{name}</option>{/each}
				</select>
			</div>
			<details class="more">
				<summary>{t('Тонкая настройка')}</summary>
				<div class="row">
					<div class="grow"><div class="strong">{t('Текст слово в слово')}</div></div>
					<button class="switch" role="switch" aria-checked={data.lyricsWords} aria-label={t('Текст слово в слово')} onclick={() => toggle('lyricsWords')}></button>
				</div>
				<div class="row">
					<div class="grow">
						<div class="strong">{t('Искать тексты на LRCLIB')}</div>
						<div class="hint">{t('Если на сервере текста нет.')}</div>
					</div>
					<button class="switch" role="switch" aria-checked={data.lrclib} aria-label={t('Искать тексты на LRCLIB')} onclick={() => toggle('lrclib')}></button>
				</div>
				<div class="row">
					<div class="grow"><div class="strong">{t('Выравнивание')}</div></div>
					<div class="seg">
						<button class="chip" class:on={look.lyricsAlign === 'left'} onclick={() => setLook('lyricsAlign', 'left')}>{t('По левому краю')}</button>
						<button class="chip" class:on={look.lyricsAlign === 'center'} onclick={() => setLook('lyricsAlign', 'center')}>{t('По центру')}</button>
					</div>
				</div>
				<div class="row">
					<div class="grow"><div class="strong">{t('Караоке')}</div></div>
					<button class="switch" role="switch" aria-checked={look.lyricsKaraoke} aria-label={t('Караоке')} onclick={() => setLook('lyricsKaraoke', !look.lyricsKaraoke)}></button>
				</div>
				<div class="row">
					<div class="grow"><div class="strong">{t('Свечение поющегося слова')}</div></div>
					<button class="switch" role="switch" aria-checked={look.lyricsGlow} aria-label={t('Свечение')} onclick={() => setLook('lyricsGlow', !look.lyricsGlow)}></button>
				</div>
				<div class="row">
					<div class="grow"><div class="strong">{t('Размытие дальних строк')}</div></div>
					<button class="switch" role="switch" aria-checked={look.lyricsBlur} aria-label={t('Размытие дальних строк')} onclick={() => setLook('lyricsBlur', !look.lyricsBlur)}></button>
				</div>
				<div class="row">
					<div class="grow">
						<div class="strong">{t('Латиница для японского, китайского и корейского')}</div>
						<div class="hint">{t('忘れといてよ → wasure toite yo. Через Google Переводчик.')}</div>
					</div>
					<button class="switch" role="switch" aria-checked={look.lyricsRomaji} aria-label={t('Латиница')} onclick={() => setLook('lyricsRomaji', !look.lyricsRomaji)}></button>
				</div>
				<!-- On a phone the lyrics have their own button in the player. -->
				{#if !isMobile}
				<div class="row">
					<div class="grow"><div class="strong">{t('Текст в полноэкранном плеере')}</div></div>
					<button class="switch" role="switch" aria-checked={look.npLyrics} aria-label={t('Текст в полноэкранном плеере')} onclick={() => setLook('npLyrics', !look.npLyrics)}></button>
				</div>
				{/if}
			</details>
		</div>
	</section>

	<section>
		<h2>{t('Внешний вид')}</h2>
		<div class="card">
			<div class="row">
				<div class="grow"><div class="strong">{t('Обложка')}</div></div>
				<div class="seg">
					{#each [['square', t('Квадрат')], ['round', t('Круг')], ['vinyl', t('Винил')]] as [value, label] (value)}
						<button class="chip" class:on={look.coverShape === value} onclick={() => setLook('coverShape', value as Look['coverShape'])}>{label}</button>
					{/each}
				</div>
			</div>
			{#if look.coverShape !== 'square'}
				{@const key = look.coverShape === 'vinyl' ? 'vinylSpin' : 'roundSpin'}
				<div class="row sub">
					<div class="grow"><div class="strong">{t('Вращать, пока играет музыка')}</div></div>
					<button class="switch" role="switch" aria-checked={look[key]} aria-label={t('Вращать обложку')} onclick={() => setLook(key, !look[key])}></button>
				</div>
				{#if look[key]}
					<div class="row sub">
						<div class="grow"><div class="strong">{t('Скорость вращения')}</div></div>
						<div class="seg">
							{#each [[30, t('Медленно')], [12, t('Обычно')], [1.8, t('Как пластинка')]] as [value, label] (value)}
								<button class="chip" class:on={look.vinylSeconds === value} onclick={() => setLook('vinylSeconds', value as number)}>{label}</button>
							{/each}
						</div>
					</div>
				{/if}
			{/if}

			<div class="row">
				<div class="grow">
					<div class="strong">{t('Цвет')}</div>
					<div class="hint">{t('«Из обложки» подстраивает цвет под каждый альбом.')}</div>
				</div>
				<div class="swatches">
					<button class="swatch auto" class:on={look.accent === 'cover'} onclick={() => setLook('accent', 'cover')} title={t('Из обложки')} aria-label={t('Цвет из обложки')}></button>
					{#each ACCENTS as color (color)}
						<button class="swatch" class:on={look.accent === color} style:background={color} onclick={() => setLook('accent', color)} aria-label={t('Цвет {color}', { color })}></button>
					{/each}
				</div>
			</div>

			<div class="row">
				<div class="grow"><div class="strong">{t('Фон полноэкранного плеера')}</div></div>
			</div>
			<div class="row options">
				{#each [['blur', t('Размытая обложка')], ['motion', t('Живой фон')], ['dim', t('Затемнение')], ['solid', t('Тёмный')]] as [value, label] (value)}
					<button class="chip" class:on={look.npBackground === value} onclick={() => setLook('npBackground', value as Look['npBackground'])}>{label}</button>
				{/each}
			</div>

			<!-- The phone's player has no visualizer. -->
			{#if !isMobile}
			<div class="row">
				<div class="grow"><div class="strong">{t('Визуализатор')}</div></div>
			</div>
			<div class="row options">
				{#each [['off', t('Выключен')], ['bars', t('Полосы')], ['wave', t('Волна')], ['ring', t('Кольцо')], ['vu', t('Стрелки')], ['glow', t('Свечение')]] as [value, label] (value)}
					<button class="chip" class:on={look.vizStyle === value} onclick={() => setLook('vizStyle', value as Look['vizStyle'])}>{label}</button>
				{/each}
			</div>
			{/if}

			{#if !isMobile}
			<div class="row">
				<div class="grow"><div class="strong">{t('Масштаб интерфейса')}</div></div>
				<div class="seg">
					{#each [0.9, 1, 1.1, 1.25] as value (value)}
						<button class="chip" class:on={look.scale === value} onclick={() => setLook('scale', value)}>{Math.round(value * 100)}%</button>
					{/each}
				</div>
			</div>
			{/if}

			<details class="more">
				<summary>{t('Тонкая настройка')}</summary>
				{#if look.npBackground !== 'solid'}
					<label class="row slider">
						<span class="strong">{t('Яркость фона плеера')}</span>
						<input
							type="range"
							min="0.2"
							max="1"
							step="0.02"
							value={look.npStrength}
							style:--fill="{((look.npStrength - 0.2) / 0.8) * 100}%"
							oninput={(e) => setLook('npStrength', +e.currentTarget.value)}
						/>
						<span class="tnum muted">{Math.round(look.npStrength * 100)}%</span>
					</label>
					{#if look.npBackground !== 'dim'}
						<label class="row slider">
							<span class="strong">{t('Размытие фона')}</span>
							<input
								type="range"
								min="0"
								max="80"
								step="2"
								value={look.npBlur}
								style:--fill="{(look.npBlur / 80) * 100}%"
								oninput={(e) => setLook('npBlur', +e.currentTarget.value)}
							/>
							<span class="tnum muted">{look.npBlur === 0 ? t('Нет') : `${Math.round((look.npBlur / 80) * 100)}%`}</span>
						</label>
					{/if}
				{/if}
				{#if (look.coverShape === 'vinyl' && look.vinylSpin) || (look.coverShape === 'round' && look.roundSpin)}
					<div class="row">
						<div class="grow"><div class="strong">{t('Крутить и маленькую обложку')}</div></div>
						<button class="switch" role="switch" aria-checked={look.vinylEverywhere} aria-label={t('Крутить маленькую обложку')} onclick={() => setLook('vinylEverywhere', !look.vinylEverywhere)}></button>
					</div>
				{/if}
				<div class="row">
					<div class="grow"><div class="strong">{t('Обложка на фоне всего приложения')}</div></div>
					<button class="switch" role="switch" aria-checked={look.appBackdrop} aria-label={t('Обложка на фоне')} onclick={() => setLook('appBackdrop', !look.appBackdrop)}></button>
				</div>
				{#if look.appBackdrop}
					<label class="row sub slider">
						<span class="strong">{t('Яркость')}</span>
						<input
							type="range"
							min="0.1"
							max="0.8"
							step="0.02"
							value={look.backdropStrength}
							style:--fill="{((look.backdropStrength - 0.1) / 0.7) * 100}%"
							oninput={(e) => setLook('backdropStrength', +e.currentTarget.value)}
						/>
						<span class="tnum muted">{Math.round(look.backdropStrength * 100)}%</span>
					</label>
				{/if}
				{#if !isMobile && look.vizStyle !== 'off'}
					<div class="row">
						<div class="grow"><div class="strong">{t('Где показывать визуализатор')}</div></div>
						<div class="seg">
							{#each [['below', t('Под текстом')], ['replace', t('Вместо текста')], ['background', t('На фоне')]] as [value, label] (value)}
								<button class="chip" class:on={look.vizPlace === value} onclick={() => setLook('vizPlace', value as Look['vizPlace'])}>{label}</button>
							{/each}
						</div>
					</div>
				{/if}
				<div class="row">
					<div class="grow">
						<div class="strong">{t('Фото исполнителей из интернета')}</div>
						<div class="hint">{t('Если на сервере фото нет.')}</div>
					</div>
					<button class="switch" role="switch" aria-checked={look.artistPhotos} aria-label={t('Фото исполнителей из интернета')} onclick={() => setLook('artistPhotos', !look.artistPhotos)}></button>
				</div>
				<div class="row">
					<div class="grow">
						<div class="strong">{t('Анимации')}</div>
						<div class="hint">{t('Выключите, если {n} медленный.', { n: isMobile ? t('телефон') : t('компьютер') })}</div>
					</div>
					<button class="switch" role="switch" aria-checked={look.animations} aria-label={t('Анимации')} onclick={() => setLook('animations', !look.animations)}></button>
				</div>
			</details>
		</div>
	</section>

	<section>
		<h2>{t('Память')}</h2>
		<div class="card">
			<div class="row usage">
				<div class="grow">
					<div class="strong">{t('Кэш музыки')}</div>
					<div class="hint">
						{cache ? t('{n} из {n2}', { n: size(cache.bytes), n2: size(data.options.cacheLimitMb * 1024 * 1024) }) : t('Подсчёт…')}
					</div>
					{#if cache}
						<div class="meter"><div style:width="{Math.min(100, (cache.bytes / (data.options.cacheLimitMb * 1024 * 1024)) * 100)}%"></div></div>
					{/if}
				</div>
				{#if !isMobile}<button class="btn" onclick={() => invoke('cache_open_dir')} disabled={!inTauri}><Icon name="folder" size={16} />{t('Открыть папку')}</button>{/if}
				<button class="btn" onclick={clearCache}><Icon name="trash" size={16} />{t('Очистить')}</button>
			</div>
			<div class="row">
				<div class="grow">
					<div class="strong">{t('Предел')}</div>
					<div class="hint">{t('Когда место кончится, удалятся давно не игравшие треки.')}</div>
				</div>
				<select
					class="field limit"
					value={String(data.options.cacheLimitMb)}
					onchange={(e) => {
						data.options.cacheLimitMb = Number(e.currentTarget.value);
						settings.pushOptions();
						player.syncPrefetch();
					}}
					aria-label={t('Предел размера кэша')}
				>
					{#each [[1024, t('1 ГБ')], [2048, t('2 ГБ')], [4096, t('4 ГБ')], [8192, t('8 ГБ')], [16384, t('16 ГБ')], [32768, t('32 ГБ')], [65536, t('64 ГБ')], [262144, t('256 ГБ')]] as [value, label] (value)}
						<option value={String(value)}>{label}</option>
					{/each}
				</select>
			</div>
			<details class="more">
				<summary>{t('Тонкая настройка')}</summary>
				<div class="row">
					<div class="grow">
						<div class="strong">{t('Скачивать очередь заранее')}</div>
						<div class="hint">{t('Треки переключаются мгновенно и играют без сети.')}</div>
					</div>
					<button class="switch" role="switch" aria-checked={data.cache.prefetch} aria-label={t('Скачивать очередь заранее')} onclick={() => setCache('prefetch', !data.cache.prefetch)}></button>
				</div>
				{#if data.cache.prefetch}
					<div class="row sub">
						<div class="grow"><div class="strong">{t('Сколько треков наперёд')}</div></div>
						<div class="seg">
							{#each [[3, '3'], [10, '10'], [25, '25'], [0, t('Вся очередь')]] as [value, label] (value)}
								<button class="chip" class:on={data.cache.ahead === value} onclick={() => setCache('ahead', value as number)}>{label}</button>
							{/each}
						</div>
					</div>
					{#if player.queue.length}
						<div class="row sub">
							<div class="grow hint">
								{t('Из очереди уже скачано {queueCached} из {n}{n2}.', { queueCached, n: player.queue.length, n2: player.downloading.size ? t(', качается…') : '' })}
								{#if player.cacheLimited}{t('Очередь больше предела — часть не скачается.')}{/if}
							</div>
						</div>
					{/if}
				{/if}
			</details>
		</div>
	</section>

	<!-- Set once and rarely touched again: kept together so the list above stays short. -->
	<section>
		<h2>{t('Дополнительно')}</h2>
		<div class="sub">
			<h3>{t('Обновления')}</h3>
			<div class="card">
				<div class="row">
					<div class="grow">
						<div class="strong">SoSamb0 Music {updates.current}</div>
						{#if updates.available}<div class="hint">{t('Доступна версия {version}.', { version: updates.available.version })}</div>{/if}
					</div>
					{#if updates.available}
						<button class="btn primary" onclick={() => (updates.open = true)}><Icon name="download" size={16} />{t('Обновить')}</button>
					{:else}
						<button class="btn" onclick={() => updates.check(true)} disabled={updates.checking}>
							{#if updates.checking}<span class="spinner tiny"></span>{:else}<Icon name="refresh" size={16} />{/if}{t('Проверить')}
						</button>
					{/if}
				</div>
				<div class="row">
					<div class="grow"><div class="strong">{t('Проверять обновления при запуске')}</div></div>
					<button class="switch" role="switch" aria-checked={data.autoUpdate} aria-label={t('Проверять обновления при запуске')}
						onclick={() => { data.autoUpdate = !data.autoUpdate; settings.save(); }}></button>
				</div>
			</div>
		</div>

		{#if !isMobile}
		<div class="sub">
			<h3>Discord</h3>
			<div class="card">
				<div class="row">
					<div class="grow">
						<div class="strong">{t('Показывать в Discord, что играет')}</div>
						<div class="hint">{t('Нужен запущенный Discord на этом компьютере.')}</div>
					</div>
					<button class="switch" role="switch" aria-checked={data.discord.enabled} aria-label={t('Статус в Discord')} onclick={() => setDiscord('enabled', !data.discord.enabled)} disabled={data.demo}></button>
				</div>
				{#if data.discord.enabled}
					<div class="row sub">
						<div class="grow discord-state">
							{#if settings.discordStatus?.connected}
								<span class="dot on"></span><span>{t('Подключено к Discord')}</span>
								{#if settings.discordStatus.cover}<img src={settings.discordStatus.cover} alt="" class="thumb" />{/if}
								{#if settings.discordStatus.message}<span class="muted"> · {settings.discordStatus.message}</span>{/if}
							{:else}
								<span class="dot"></span><span class="muted">{t('{n} · повтор каждые 15 секунд', { n: settings.discordStatus?.message ?? t('Подключение…') })}</span>
							{/if}
						</div>
					</div>
					<div class="row sub">
						<div class="grow"><div class="strong">{t('Скрывать на паузе')}</div></div>
						<button class="switch" role="switch" aria-checked={data.discord.hidePaused} aria-label={t('Скрывать на паузе')} onclick={() => setDiscord('hidePaused', !data.discord.hidePaused)}></button>
					</div>
					<details class="more" open={!!data.discord.appId && data.discord.appId !== DEFAULT_DISCORD_APP_ID}>
						<summary>{t('Тонкая настройка')}</summary>
						<div class="row">
							<div class="grow"><div class="strong">{t('Обложка в статусе')}</div></div>
							<button class="switch" role="switch" aria-checked={data.discord.covers} aria-label={t('Искать обложку')} onclick={() => setDiscord('covers', !data.discord.covers)}></button>
						</div>
						<div class="row adv">
							<div class="grow">
								<div class="strong">{t('Своё приложение Discord')}</div>
								<div class="hint">
									{t('Чтобы в статусе было другое имя: Application ID с')}
									<button class="link" onclick={openPortal}>{t('портала разработчиков Discord')}</button>.
								</div>
							</div>
							<input
								class="field appid"
								value={data.discord.appId === DEFAULT_DISCORD_APP_ID ? '' : data.discord.appId}
								placeholder={t('По умолчанию')}
								inputmode="numeric"
								spellcheck="false"
								onkeydown={(e) => e.stopPropagation()}
								onchange={(e) => setDiscord('appId', e.currentTarget.value.replace(/\D/g, ''))}
								aria-label={t('Свой ID приложения Discord')}
							/>
						</div>
					</details>
				{/if}
			</div>
		</div>

		<div class="sub">
			<h3>{t('Пульт с телефона')}</h3>
			<div class="card">
				<div class="row">
					<div class="grow">
						<div class="strong">{t('Управлять этим компьютером с телефона')}</div>
						<div class="hint">
							{t('В той же Wi-Fi сети. На телефоне: Библиотека → «Пульт для компьютера».')}
							{#if data.remote.enabled && address}{t('Адрес:')} <b>{address}</b>.{/if}
						</div>
						{#if remote.serverError}<div class="hint warn">{remote.serverError}</div>{/if}
						{#if data.remote.enabled && firewall && firewall.kind !== 'none' && firewall.blocked !== false}
							<div class="hint warn">
								{firewall.blocked
									? t('Брандмауэр ({fw}) не пускает телефон к этому компьютеру.', { fw: firewall.kind })
									: t('Если телефон не находит компьютер, брандмауэр ({fw}) может не пускать его.', { fw: firewall.kind })}
								<button class="link" onclick={openFirewall} disabled={firewallBusy}>{t('Разрешить')}</button>
							</div>
						{/if}
						{#if firewallMsg}<div class="hint">{firewallMsg}</div>{/if}
					</div>
					<button class="switch" role="switch" aria-checked={data.remote.enabled} aria-label={t('Пульт с телефона')}
						onclick={() => { data.remote.enabled = !data.remote.enabled; settings.save(); remote.configure(); }}></button>
				</div>
				{#each data.remote.devices as d (d.token)}
					<div class="row sub">
						<div class="grow"><div class="strong">{d.name}</div><div class="hint">{t('Подключён {n}', { n: new Date(d.at).toLocaleDateString(i18n.locale) })}</div></div>
						<button class="btn" onclick={() => remote.forget(d.token)}>{t('Отключить')}</button>
					</div>
				{/each}
			</div>
		</div>

		<div class="sub">
			<h3>{t('Система')}</h3>
			<div class="card">
				<div class="row">
					<div class="grow">
						<div class="strong">{t('Сворачивать в трей при закрытии')}</div>
						<div class="hint">{t('Музыка продолжит играть.')}</div>
					</div>
					<button class="switch" role="switch" aria-checked={data.closeToTray} aria-label={t('Сворачивать в трей')} onclick={() => toggle('closeToTray')}></button>
				</div>
				<div class="row">
					<div class="grow">
						<div class="strong">{t('Горячие клавиши во всей системе')}</div>
						<div class="hint">{t('Ctrl+Alt+Пробел — пауза, Ctrl+Alt+стрелки — треки и громкость, даже когда окно свёрнуто.')}</div>
					</div>
					<button class="switch" role="switch" aria-checked={data.hotkeys} aria-label={t('Глобальные горячие клавиши')} onclick={toggleHotkeys}></button>
				</div>
			</div>
		</div>

		<div class="sub">
			<h3>{t('Клавиши')}</h3>
			<div class="card keys">
				{#each SHORTCUTS as [keys, what] (keys)}
					<div class="key"><kbd>{keys}</kbd><span class="muted">{what}</span></div>
				{/each}
			</div>
		</div>
		{/if}
	</section>
	</div>
</div>

<style>
	.settings {
		display: grid;
		grid-template-columns: 200px minmax(0, 820px);
		justify-content: center;
		gap: 0 36px;
		align-items: start;
	}

	/* The title over the settings column; the contents list beside them. */
	.title {
		grid-column: 2;
	}

	.toc,
	.narrow {
		grid-row: 2;
	}

	.toc {
		position: sticky;
		top: 20px;
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding-top: 6px;
	}

	.find {
		display: flex;
		align-items: center;
		gap: 8px;
		height: 34px;
		margin-bottom: 10px;
		padding: 0 10px;
		border-radius: 10px;
		background: var(--surface);
		color: var(--muted);
	}

	.find input {
		flex: 1;
		min-width: 0;
		background: none;
		border: 0;
		outline: 0;
		font-size: 13px;
		user-select: text;
	}

	.narrow :global(.row.found) {
		animation: found 1.6s var(--ease);
	}

	@keyframes found {
		0%,
		40% {
			background: rgb(var(--accent-rgb) / 0.18);
		}
	}

	.toc-link {
		padding: 7px 10px;
		border-radius: 8px;
		text-align: left;
		font-size: 13px;
		color: var(--muted);
	}

	.toc-link:hover {
		background: var(--surface);
		color: var(--text);
	}

	.toc-link.on {
		background: var(--surface);
		color: var(--text);
		font-weight: 600;
	}

	/* Narrow window or phone: the filter on top, the sections as a row of chips. */
	@container main (max-width: 900px) {
		.settings {
			grid-template-columns: minmax(0, 1fr);
			gap: 0;
		}

		.title,
		.toc,
		.narrow {
			grid-column: 1;
			grid-row: auto;
		}

		.toc {
			position: static;
			flex-direction: row;
			flex-wrap: nowrap;
			overflow-x: auto;
			gap: 6px;
			padding-bottom: 6px;
			scrollbar-width: none;
		}

		.toc::-webkit-scrollbar {
			display: none;
		}

		.find {
			flex: none;
			width: 180px;
			margin: 0;
		}

		.toc-link {
			flex: none;
			white-space: nowrap;
			background: var(--surface);
		}
	}

	.spinner.tiny {
		width: 14px;
		height: 14px;
		border-width: 2px;
	}

	.narrow {
		max-width: 820px;
	}

	section {
		margin-top: 28px;
	}

	.sub + .sub {
		margin-top: 18px;
	}

	.sub h3 {
		margin: 0 0 8px 2px;
		font-size: 13.5px;
		font-weight: 600;
		color: var(--muted);
	}

	section h2 {
		margin-bottom: 10px;
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--faint);
	}

	.card {
		display: flex;
		flex-direction: column;
		border-radius: var(--radius);
		background: var(--card);
		border: 1px solid var(--line);
	}

	.row {
		display: flex;
		align-items: center;
		gap: 18px;
		padding: 16px 18px;
	}

	/* A card that is a single row: text on the left, its button on the right. */
	.card.row {
		flex-direction: row;
		flex-wrap: wrap;
	}

	.card.row > .grow {
		min-width: min(200px, 100%);
	}

	.card > .row + .row {
		border-top: 1px solid var(--line);
	}

	.grow {
		flex: 1;
		min-width: 0;
	}

	.strong {
		font-weight: 600;
	}

	.hint {
		margin-top: 2px;
		font-size: 12.5px;
		color: var(--muted);
		line-height: 1.45;
	}

	.limit {
		width: 140px;
	}

	.row.sub {
		padding-top: 4px;
		padding-left: 34px;
	}

	.card > .row.sub {
		border-top: 0;
	}

	.row.options {
		flex-wrap: wrap;
		gap: 6px;
		padding-top: 0;
		border-top: 0 !important;
	}

	.seg {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 6px;
	}

	.slider {
		display: grid;
		grid-template-columns: 1fr 200px 44px;
	}

	.swatches {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 7px;
		max-width: 330px;
	}

	.swatch {
		width: 26px;
		height: 26px;
		border-radius: 50%;
		box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.18);
		transition: transform 0.15s var(--ease);
	}

	.swatch:hover {
		transform: scale(1.12);
	}

	.swatch.on {
		box-shadow:
			0 0 0 2px var(--bg),
			0 0 0 4px #fff;
	}

	.swatch.auto {
		background: conic-gradient(#fb7185, #fbbf24, #4ade80, #2dd4bf, #5aa9ff, #8b7cf6, #e879f9, #fb7185);
	}

	/* Settings most people never need, folded away under "Тонкая настройка". */
	.more {
		border-top: 1px solid var(--line);
	}

	.more > summary {
		padding: 14px 18px;
		cursor: pointer;
		color: var(--muted);
		font-size: 13.5px;
	}

	.more > summary:hover {
		color: var(--text);
	}

	.more > .row {
		border-top: 1px solid var(--line);
	}

	.more > .row.sub {
		border-top: 0;
	}

	.adv {
		flex-wrap: wrap;
	}

	.appid {
		flex: none;
		width: 210px;
		font-variant-numeric: tabular-nums;
	}

	.link {
		color: var(--accent);
		text-decoration: underline;
	}

	.discord-state {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 13px;
	}

	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--faint);
		flex: none;
	}

	.dot.on {
		background: #5865f2;
		box-shadow: 0 0 8px #5865f2;
	}

	.dot.am-on {
		background: var(--accent);
	}

	.am-state {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.am-form {
		flex-wrap: wrap;
		gap: 10px;
		padding-top: 4px;
		border-top: 0 !important;
	}

	.am-form .field {
		flex: 1 1 200px;
		min-width: 0;
	}

	.thumb {
		width: 28px;
		height: 28px;
		border-radius: 5px;
		object-fit: cover;
	}

	.meter {
		height: 4px;
		margin-top: 8px;
		border-radius: 999px;
		background: var(--surface-strong);
		overflow: hidden;
	}

	.meter div {
		height: 100%;
		background: var(--accent);
		border-radius: inherit;
	}

	.keys {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
		gap: 10px 24px;
		padding: 16px 18px;
	}

	.key {
		display: flex;
		align-items: center;
		gap: 12px;
		font-size: 13px;
	}

	kbd {
		min-width: 96px;
		padding: 4px 8px;
		border-radius: 6px;
		background: var(--surface-hover);
		font: 600 12px/1.3 inherit;
		text-align: center;
		white-space: nowrap;
	}

	/* Narrow screens (phones): choices go under their label instead of squeezing it. */
	@container main (max-width: 560px) {
		.row {
			padding: 14px 16px;
		}

		.row.usage {
			flex-wrap: wrap;
			gap: 12px;
		}

		.row.usage > .grow {
			flex-basis: 100%;
		}

		.row:has(> .seg),
		.row:has(> .swatches) {
			flex-direction: column;
			align-items: stretch;
			gap: 10px;
		}

		.seg,
		.swatches {
			justify-content: flex-start;
			max-width: none;
		}

		.row.sub {
			padding-left: 30px;
		}

		.slider {
			grid-template-columns: 1fr 44px;
			row-gap: 8px;
		}

		.slider > .strong {
			grid-column: 1 / -1;
		}
	}
</style>
