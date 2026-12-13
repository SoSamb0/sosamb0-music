<script lang="ts">
	import { untrack } from 'svelte';
	import { t } from '$lib/i18n.svelte';
	import { isMobile, os } from '$lib/platform';
	import { app } from '$lib/app.svelte';
	import { logFreqs, response } from '$lib/eqmath';
	import { player } from '$lib/player.svelte';
	import { EQ_PRESETS, GRAPHIC_FREQS, presetLabel, settings, toApo, type BandKind } from '$lib/settings.svelte';
	import { invoke } from '$lib/tauri';
	import { fetchProfile, FORMS, loadIndex, searchIndex, type AutoEqEntry } from '$lib/autoeq';
	import { menu, type MenuItem } from '$lib/menu.svelte';
	import EqSpectrum from './EqSpectrum.svelte';
	import Icon from './Icon.svelte';

	type Tab = 'eq' | 'fx' | 'out';
	let tab = $state<Tab>('eq');
	let devices = $state<{ id: string; name: string; isDefault: boolean }[]>([]);
	let fileInput = $state<HTMLInputElement>();

	const dsp = $derived(settings.data.dsp);
	const options = $derived(settings.data.options);

	// «Для опытных» starts open when something in it is already changed; after that it stays as the
	// user leaves it, so it doesn't fold while a slider is dragged back to its default.
	const eqAdvanced = untrack(() => settings.data.dsp.preampDb !== 0 || !settings.data.eqAutoPreamp);
	const fxAdvanced = untrack(() => {
		const d = settings.data.dsp;
		return d.crossfeed > 0 || d.width !== 1 || !d.limiter || settings.data.options.replayGain !== 'off';
	});
	const output = $derived(settings.data.output);
	const signal = $derived(player.signal);

	// The ten fixed bands get sliders; an imported parametric profile gets a table.
	const graphic = $derived(dsp.bands.length === GRAPHIC_FREQS.length && dsp.bands.every((b, i) => b.kind === 'peak' && b.freq === GRAPHIC_FREQS[i]));

	const FREQS = logFreqs(140);
	const W = 480;
	const H = 150;
	const RANGE = 15;
	const curve = $derived.by(() => {
		const db = response(dsp, FREQS);
		const y = (v: number) => H / 2 - (Math.max(-RANGE, Math.min(RANGE, v)) / RANGE) * (H / 2 - 6);
		const points = db.map((v, i) => `${((i / (FREQS.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`);
		return { line: `M${points.join('L')}`, area: `M0,${H / 2}L${points.join('L')}L${W},${H / 2}Z`, peak: Math.max(...db) };
	});
	const gridX = [50, 100, 200, 500, 1000, 2000, 5000, 10000].map((f) => ({ f, x: (Math.log10(f / 20) / 3) * W }));

	$effect(() => {
		if (tab === 'out') invoke<typeof devices>('list_output_devices').then((list) => (devices = list ?? []));
	});

	function label(freq: number) {
		return freq >= 1000 ? `${+(freq / 1000).toFixed(1)}k` : String(freq);
	}

	function setBand(i: number, gain: number) {
		dsp.bands[i].gainDb = gain;
		settings.data.eqPreset = 'Свой';
		if (!dsp.enabled) dsp.enabled = true;
		settings.pushDsp();
	}

	function resetGraphic() {
		settings.applyPreset('Ровно');
	}

	async function importProfile(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		const name = file.name.replace(/\s*ParametricEQ\.txt$/i, '').replace(/\.txt$/i, '').trim();
		const count = settings.importAutoEq(await file.text(), name || undefined);
		app.toast(count ? t('Профиль загружен: фильтров — {count}', { count }) : t('В файле не найдено фильтров'), count ? 'info' : 'error');
		input.value = '';
		if (count) finder = false;
	}

	// ------------------------------------------------------------- AutoEQ search
	let finder = $state(false);
	let query = $state('');
	let entries = $state.raw<AutoEqEntry[] | null>(null);
	let indexError = $state('');
	let fetching = $state<string | null>(null);
	const found = $derived(entries ? searchIndex(entries, query) : []);

	function openFinder() {
		finder = !finder;
		if (finder && !entries) {
			indexError = '';
			loadIndex()
				.then((list) => (entries = list))
				.catch(() => (indexError = t('Не удалось загрузить базу AutoEQ. Проверьте интернет.')));
		}
	}

	async function pick(entry: AutoEqEntry) {
		fetching = entry.path;
		try {
			const count = settings.importAutoEq(await fetchProfile(entry), entry.name);
			if (count) {
				app.toast(t('{name}: коррекция включена', { name: entry.name }));
				finder = false;
				query = '';
			} else app.toast(t('В профиле не найдено фильтров'), 'error');
		} catch (e) {
			app.toast(e instanceof Error ? e.message : t('Не удалось загрузить профиль'), 'error');
		} finally {
			fetching = null;
		}
	}

	// ------------------------------------------------------------- own presets
	async function savePreset() {
		const current = settings.data.eqPreset;
		// Suggest the current name unless it is a built-in one (those cannot be overwritten).
		const suggestion = current in EQ_PRESETS || current === 'Свой' ? '' : current;
		const name = (await app.ask(t('Название пресета'), suggestion))?.trim();
		if (name === undefined) return;
		if (settings.isUserPreset(name)) {
			if (name !== current && !(await app.confirm(t('Заменить пресет «{name}»?', { name }), t('Заменить')))) return;
		} else {
			const problem = settings.presetNameProblem(name);
			if (problem) return app.toast(problem, 'error');
		}
		settings.saveUserPreset(name);
		app.toast(t('Пресет «{name}» сохранён', { name }));
	}

	async function renamePreset(from: string) {
		const name = (await app.ask(t('Новое название'), from))?.trim();
		if (name === undefined || name === from) return;
		const problem = settings.presetNameProblem(name, from);
		if (problem) return app.toast(problem, 'error');
		settings.renameUserPreset(from, name);
	}

	async function deletePreset(name: string) {
		if (await app.confirm(t('Удалить пресет «{name}»?', { name }))) settings.deleteUserPreset(name);
	}

	async function copyApo() {
		try {
			await navigator.clipboard.writeText(toApo($state.snapshot(dsp)));
			app.toast(t('Скопировано — вставьте в config.txt Equalizer APO'));
		} catch {
			app.toast(t('Не удалось скопировать'), 'error');
		}
	}

	function presetMenu(e: MouseEvent) {
		const current = settings.data.eqPreset;
		const items: MenuItem[] = [{ label: t('Сохранить как свой пресет…'), icon: 'plus', action: savePreset }];
		if (settings.isUserPreset(current)) {
			items.push(
				{ label: t('Переименовать «{current}»…', { current }), icon: 'sliders', action: () => renamePreset(current) },
				{ label: t('Удалить «{current}»', { current }), icon: 'trash', danger: true, action: () => deletePreset(current) }
			);
		}
		items.push(
			{ label: '', separator: true },
			{ label: t('Загрузить файл профиля…'), icon: 'folder', action: () => fileInput?.click() },
			{ label: t('Скопировать для Equalizer APO'), icon: 'copy', action: copyApo }
		);
		menu.open(e, items, { title: t('Пресеты') });
	}

	const remembered = $derived(Object.keys(settings.data.deviceProfiles));

	const rate = (hz: number) => t('{n} кГц', { n: +(hz / 1000).toFixed(1) });
	const KINDS: Record<BandKind, string> = { peak: t('Пик'), lowshelf: t('НЧ-полка'), highshelf: t('ВЧ-полка'), lowpass: t('ФНЧ'), highpass: t('ФВЧ'), notch: t('Режектор') };
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && (app.soundOpen = false)} />

<div class="veil" class:below-bar={!isMobile && !app.fullscreen} onclick={() => (app.soundOpen = false)} role="presentation"></div>
<aside class="drawer" class:below-bar={!isMobile && !app.fullscreen} aria-label={t('Звук')}>
	<header>
		<h2>{t('Звук')}</h2>
		<button class="icon-btn" onclick={() => (app.soundOpen = false)} aria-label={t('Закрыть')}><Icon name="x" /></button>
	</header>

	<div class="tabs" role="tablist">
		<button class="chip" class:on={tab === 'eq'} role="tab" aria-selected={tab === 'eq'} onclick={() => (tab = 'eq')}>{t('Эквалайзер')}</button>
		<button class="chip" class:on={tab === 'fx'} role="tab" aria-selected={tab === 'fx'} onclick={() => (tab = 'fx')}>{t('Эффекты')}</button>
		<button class="chip" class:on={tab === 'out'} role="tab" aria-selected={tab === 'out'} onclick={() => (tab = 'out')}>{t('Вывод и тракт')}</button>
	</div>

	<div class="body">
		{#if tab !== 'out'}
			<div class="master">
				<div>
					<div class="strong">{t('Обработка звука')}</div>
					<div class="hint">
						{dsp.enabled ? t('Эквалайзер и эффекты работают.') : t('Звук идёт без изменений.')}
					</div>
				</div>
				<button
					class="switch"
					role="switch"
					aria-checked={dsp.enabled}
					aria-label={t('Обработка звука')}
					onclick={() => {
						dsp.enabled = !dsp.enabled;
						settings.pushDsp();
					}}
				></button>
			</div>
			{#if !dsp.enabled && (dsp.bands.some((b) => b.gainDb !== 0) || dsp.bassDb !== 0 || settings.data.eqPreset !== 'Ровно')}
				<div class="off-note">
					<Icon name="sliders" size={16} />
					<span>{t('Обработка выключена — настройки ниже сохранены, но сейчас не звучат.')}</span>
					<button
						class="btn small primary"
						onclick={() => {
							dsp.enabled = true;
							settings.pushDsp();
						}}>{t('Включить')}</button
					>
				</div>
			{/if}
		{/if}

		{#if tab === 'eq'}
			<div class="block" class:off={!dsp.enabled}>
				<div class="graph">
					<EqSpectrum />
					<svg viewBox="0 0 {W} {H}" class="curve" preserveAspectRatio="none" aria-hidden="true">
						{#each gridX as g (g.f)}<line x1={g.x} x2={g.x} y1="0" y2={H} class="grid" />{/each}
						<line x1="0" x2={W} y1={H / 2} y2={H / 2} class="zero" />
						<path d={curve.area} class="area" />
						<path d={curve.line} class="trace" />
					</svg>
				</div>
				<div class="axis faint"><span>{t('20 Гц')}</span><span>200</span><span>2k</span><span>20k</span></div>

				<div class="row">
					<select
						class="field"
						value={settings.data.eqPreset}
						onchange={(e) => settings.applyPreset(e.currentTarget.value)}
						aria-label={t('Пресет эквалайзера')}
					>
						{#if !(settings.data.eqPreset in EQ_PRESETS) && !settings.isUserPreset(settings.data.eqPreset)}<option value={settings.data.eqPreset}>{presetLabel(settings.data.eqPreset)}</option>{/if}
						<optgroup label={t('Встроенные')}>
							{#each Object.keys(EQ_PRESETS) as name (name)}<option value={name}>{presetLabel(name)}</option>{/each}
						</optgroup>
						{#if settings.data.userPresets.length}
							<optgroup label={t('Мои')}>
								{#each settings.data.userPresets as p (p.name)}<option value={p.name}>{p.name}</option>{/each}
							</optgroup>
						{/if}
					</select>
					<button class="btn small" class:on={finder} onclick={openFinder} title={t('Коррекция под модель наушников из базы AutoEQ')}><Icon name="search" size={15} />{t('Наушники')}</button>
					<button class="icon-btn" onclick={presetMenu} aria-label={t('Пресеты')} title={t('Сохранить, переименовать, экспорт')}><Icon name="more" size={20} /></button>
					<input type="file" accept=".txt,text/plain" bind:this={fileInput} onchange={importProfile} hidden />
				</div>

				{#if finder}
					<div class="finder">
						<!-- svelte-ignore a11y_autofocus -->
						<input class="field" bind:value={query} placeholder={t('Модель наушников, например HD 650')} aria-label={t('Поиск наушников')} autofocus={!isMobile} />
						{#if indexError}
							<p class="hint warn">{indexError}</p>
						{:else if !entries}
							<div class="hint loading"><span class="spinner tiny"></span>{t('Загружаем базу AutoEQ…')}</div>
						{:else if query.trim() && !found.length}
							<p class="hint">{t('Такой модели нет в базе. Можно загрузить свой файл ParametricEQ.txt.')}</p>
						{:else if found.length}
							<div class="results">
								{#each found as e (e.path)}
									<button class="result" onclick={() => pick(e)} disabled={fetching !== null}>
										<span class="ellipsis">{e.name}</span>
										<span class="faint src">{e.source}{FORMS[e.form] ? ` · ${FORMS[e.form]}` : ''}</span>
										{#if fetching === e.path}<span class="spinner tiny"></span>{/if}
									</button>
								{/each}
							</div>
						{:else}
							<p class="hint">{t('Найдите свои наушники — звук выровняется под них. В базе {n} моделей.', { n: entries.length.toLocaleString('ru') })}</p>
						{/if}
						<div class="finder-foot">
							<button class="link" onclick={() => fileInput?.click()}>{t('Загрузить файл ParametricEQ.txt…')}</button>
							<span class="faint">{t('Профили — проект AutoEQ')}</span>
						</div>
					</div>
				{/if}

				{#if graphic}
					<div class="bands">
						{#each dsp.bands as band, i (i)}
							<label class="band">
								<span class="val tnum">{band.gainDb > 0 ? '+' : ''}{band.gainDb.toFixed(1)}</span>
								<input
									type="range"
									class="vertical"
									min="-12"
									max="12"
									step="0.5"
									value={band.gainDb}
									oninput={(e) => setBand(i, +e.currentTarget.value)}
									ondblclick={() => setBand(i, 0)}
									aria-label={t('{n} Гц', { n: label(band.freq) })}
								/>
								<span class="freq faint">{label(band.freq)}</span>
							</label>
						{/each}
					</div>
				{:else}
					<div class="filters">
						<!-- Listed from low to high, whatever order the profile file had. -->
						{#each [...dsp.bands.keys()].sort((a, b) => dsp.bands[a].freq - dsp.bands[b].freq) as i (i)}
							{@const band = dsp.bands[i]}
							<div class="filter" class:disabled={!band.enabled}>
								<button
									class="switch mini"
									role="switch"
									aria-checked={band.enabled}
									aria-label={t('Фильтр {n}', { n: i + 1 })}
									onclick={() => {
										band.enabled = !band.enabled;
										settings.pushDsp();
									}}
								></button>
								<span class="kind">{KINDS[band.kind]}</span>
								<span class="tnum">{t('{n} Гц', { n: Math.round(band.freq) })}</span>
								<span class="tnum">{t('{n}{n2} дБ', { n: band.gainDb > 0 ? '+' : '', n2: band.gainDb.toFixed(1) })}</span>
								<span class="tnum faint">Q {band.q.toFixed(2)}</span>
							</div>
						{/each}
					</div>
					<button class="btn small" onclick={resetGraphic}>{t('Вернуть 10-полосный эквалайзер')}</button>
				{/if}

				{#if dsp.enabled && curve.peak > 0.05 && !settings.data.eqAutoPreamp}
					<p class="hint warn">
						{t('Кривая поднимается выше 0 дБ на {n} дБ. Лимитер не даст звуку исказиться, но чище — снизить предусиление.', { n: curve.peak.toFixed(1) })}
						<button
							class="link"
							onclick={() => {
								settings.data.eqAutoPreamp = true;
								settings.pushDsp();
							}}>{t('Включить автопредусиление')}</button
						>
					</p>
				{/if}

					<div class="toggle">
						<div>
							<div class="strong">{t('Свой звук для каждого устройства')}</div>
							<div class="hint">
								{t('Наушники, колонки и ЦАП помнят свой эквалайзер.')}
								{#if settings.data.eqPerDevice && settings.device}{t('Сейчас: {device}.', { device: settings.device })}{/if}
							</div>
						</div>
						<button class="switch" role="switch" aria-checked={settings.data.eqPerDevice} aria-label={t('Свой звук для каждого устройства')}
							onclick={() => settings.setPerDevice(!settings.data.eqPerDevice)}></button>
					</div>
					{#if settings.data.eqPerDevice && remembered.length}
						<div class="devices">
							{#each remembered as name (name)}
								{@const profile = settings.data.deviceProfiles[name]}
								<div class="device" class:current={name === settings.device}>
									<span class="ellipsis">{name}</span>
									<span class="faint ellipsis">{profile.dsp.enabled ? presetLabel(profile.preset) : t('без обработки')}</span>
									{#if name !== settings.device}
										<button class="icon-btn tiny" onclick={() => settings.forgetDevice(name)} aria-label={t('Забыть {name}', { name })} title={t('Забыть')}><Icon name="x" size={14} /></button>
									{/if}
								</div>
							{/each}
						</div>
					{/if}
				<details class="more" open={eqAdvanced}>
					<summary>{t('Для опытных')}</summary>
					<label class="slider">
						<span>{t('Предусиление')}</span>
						<input
							type="range"
							min="-15"
							max="6"
							step="0.5"
							value={dsp.preampDb}
							disabled={settings.data.eqAutoPreamp}
							style:--fill="{((Math.max(-15, dsp.preampDb) + 15) / 21) * 100}%"
							oninput={(e) => {
								dsp.preampDb = +e.currentTarget.value;
								settings.pushDsp();
							}}
						/>
						<span class="tnum num">{t('{n}{n2} дБ', { n: dsp.preampDb > 0 ? '+' : '', n2: dsp.preampDb.toFixed(1) })}</span>
					</label>
					<div class="toggle">
						<div>
							<div class="strong">{t('Автопредусиление')}</div>
							<div class="hint">{t('Чтобы звук не перегружался, когда эквалайзер его поднимает.')}</div>
						</div>
						<button class="switch" role="switch" aria-checked={settings.data.eqAutoPreamp} aria-label={t('Автопредусиление')}
							onclick={() => { settings.data.eqAutoPreamp = !settings.data.eqAutoPreamp; settings.pushDsp(); }}></button>
					</div>
				</details>
			</div>
		{:else if tab === 'fx'}
			<div class="block" class:off={!dsp.enabled}>
				<label class="slider">
					<span>{t('Бас')}</span>
					<input type="range" min="-6" max="12" step="0.5" value={dsp.bassDb} style:--fill="{((dsp.bassDb + 6) / 18) * 100}%"
						oninput={(e) => { dsp.bassDb = +e.currentTarget.value; settings.pushDsp(); }} />
					<span class="tnum num">{t('{n}{n2} дБ', { n: dsp.bassDb > 0 ? '+' : '', n2: dsp.bassDb.toFixed(1) })}</span>
				</label>
			</div>

			<div class="block">
				<label class="slider">
					<span>{t('Кроссфейд')}</span>
					<input type="range" min="0" max="12" step="1" value={options.crossfadeSecs} style:--fill="{(options.crossfadeSecs / 12) * 100}%"
						oninput={(e) => { options.crossfadeSecs = +e.currentTarget.value; settings.pushOptions(); }} />
					<span class="tnum num">{options.crossfadeSecs ? t('{crossfadeSecs} с', { crossfadeSecs: options.crossfadeSecs }) : t('Выкл.')}</span>
				</label>
				<p class="hint">{t('Внутри альбома треки идут без пауз и кроссфейда.')}</p>
			</div>

			<details class="more" open={fxAdvanced}>
				<summary>{t('Для опытных')}</summary>
				<div class="block" class:off={!dsp.enabled}>
					<label class="slider">
						<span>Crossfeed</span>
						<input type="range" min="0" max="1" step="0.05" value={dsp.crossfeed} style:--fill="{dsp.crossfeed * 100}%"
							oninput={(e) => { dsp.crossfeed = +e.currentTarget.value; settings.pushDsp(); }} />
						<span class="tnum num">{Math.round(dsp.crossfeed * 100)}%</span>
					</label>
					<p class="hint">{t('Crossfeed: в наушниках звук перестаёт «сидеть в голове».')}</p>
					<label class="slider">
						<span>{t('Ширина стерео')}</span>
						<input type="range" min="0" max="2" step="0.05" value={dsp.width} style:--fill="{(dsp.width / 2) * 100}%"
							oninput={(e) => { dsp.width = +e.currentTarget.value; settings.pushDsp(); }} />
						<span class="tnum num">{Math.round(dsp.width * 100)}%</span>
					</label>
					<div class="toggle">
						<div>
							<div class="strong">{t('Лимитер')}</div>
							<div class="hint">{t('Не даёт звуку искажаться при усилении.')}</div>
						</div>
						<button class="switch" role="switch" aria-checked={dsp.limiter} aria-label={t('Лимитер')}
							onclick={() => { dsp.limiter = !dsp.limiter; settings.pushDsp(); }}></button>
					</div>
				</div>
				<div class="block">
					<label class="line">
						<span>ReplayGain</span>
						<select class="field" value={options.replayGain}
							onchange={(e) => { options.replayGain = e.currentTarget.value as typeof options.replayGain; settings.pushOptions(); }}>
							<option value="off">{t('Выключен')}</option>
							<option value="track">{t('По треку')}</option>
							<option value="album">{t('По альбому')}</option>
						</select>
					</label>
					{#if options.replayGain !== 'off'}
						<label class="slider">
							<span>{t('Усиление RG')}</span>
							<input type="range" min="-6" max="6" step="0.5" value={options.replayGainPreampDb} style:--fill="{((options.replayGainPreampDb + 6) / 12) * 100}%"
								oninput={(e) => { options.replayGainPreampDb = +e.currentTarget.value; settings.pushOptions(); }} />
							<span class="tnum num">{t('{n}{n2} дБ', { n: options.replayGainPreampDb > 0 ? '+' : '', n2: options.replayGainPreampDb.toFixed(1) })}</span>
						</label>
						<div class="toggle">
							<div>
								<div class="strong">{t('Измерять громкость сам')}</div>
								<div class="hint">{t('Для треков без ReplayGain.')}</div>
							</div>
							<button class="switch" role="switch" aria-checked={options.autoLoudness} aria-label={t('Измерять громкость сам')}
								onclick={() => { options.autoLoudness = !options.autoLoudness; settings.pushOptions(); }}></button>
						</div>
					{/if}
				</div>
			</details>
		{:else}
			{#if isMobile}
			<div class="block">
				<p class="hint">
					{t('Громкость — кнопками телефона. Ползунок в плеере на 100% звук не меняет.')}
				</p>
				<div class="toggle">
					<div>
						<div class="strong">{t('Bit-perfect через USB-ЦАП')}</div>
						<div class="hint">
							{t('Android 14+: звук идёт в ЦАП без изменений. Другие приложения в это время не звучат.')}
						</div>
					</div>
					<button class="switch" role="switch" aria-checked={output.exclusive} aria-label={t('Bit-perfect через USB-ЦАП')}
						onclick={() => { output.exclusive = !output.exclusive; settings.pushOutput(); }}></button>
				</div>
			</div>
			{:else}
			<div class="block">
				<label class="line">
					<span>{t('Устройство')}</span>
					<select class="field" value={output.deviceId ?? ''}
						onchange={(e) => { output.deviceId = e.currentTarget.value || null; settings.pushOutput(); }}>
						<option value="">{t('Системное по умолчанию')}</option>
						{#each devices as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
					</select>
				</label>
				<div class="toggle">
					<div>
						<div class="strong">{os === 'linux' ? t('Эксклюзивный режим (ALSA)') : t('Эксклюзивный режим (WASAPI)')}</div>
						<div class="hint">{t('Звук идёт в устройство без изменений. Другие программы в это время не звучат.')}</div>
					</div>
					<button class="switch" role="switch" aria-checked={output.exclusive} aria-label={t('Эксклюзивный режим')}
						onclick={() => { output.exclusive = !output.exclusive; settings.pushOutput(); }}></button>
				</div>
			</div>
			{/if}

			<div class="block">
				<h3>{t('Звуковой тракт')}</h3>
				{#if signal}
					<div class="verdict" class:perfect={signal.bitPerfect}>
						<Icon name={signal.bitPerfect ? 'check' : 'wave'} size={18} />
						<div>
							<div class="strong">{signal.bitPerfect ? 'Bit-perfect' : signal.source.lossless ? t('Без потерь, с обработкой') : t('Источник с потерями')}</div>
							<div class="hint">
								{signal.bitPerfect
									? t('ЦАП получает ровно те отсчёты, что записаны в файле.')
									: t('Ниже видно, что именно меняет сигнал на пути к устройству.')}
							</div>
						</div>
					</div>
					<ol class="path">
						<li>
							<span class="step">{t('Файл')}</span>
							<span>{t('{n} · {n2}{n3} · {channels} кан.', { n: signal.source.codec.toUpperCase(), n2: signal.source.bits ? t('{bits} бит · ', { bits: signal.source.bits }) : '', n3: rate(signal.source.rate), channels: signal.source.channels })}</span>
							<span class="state ok">{signal.source.lossless ? t('без потерь') : t('с потерями')}</span>
						</li>
						<li class:changed={signal.replayGainDb !== 0}>
							<span class="step">ReplayGain</span>
							<span>{signal.replayGainDb !== 0 ? t('{n}{n2} дБ', { n: signal.replayGainDb > 0 ? '+' : '', n2: signal.replayGainDb.toFixed(1) }) : t('не применяется')}</span>
						</li>
						<li class:changed={signal.resampled}>
							<span class="step">{t('Частота')}</span>
							<span>{signal.resampled ? `${rate(signal.source.rate)} → ${rate(signal.device.rate)}` : t('родная, без пересчёта')}</span>
						</li>
						<li class:changed={signal.dspActive}>
							<span class="step">{t('Обработка')}</span>
							<span>{signal.dspActive ? t('эквалайзер / эффекты включены') : t('обходится')}</span>
						</li>
						<li class:changed={!signal.volumeUnity}>
							<span class="step">{t('Громкость')}</span>
							<span>{signal.volumeUnity ? t('100% — без изменения') : t('программная регулировка')}</span>
						</li>
						<li class:changed={!signal.device.exclusive}>
							<span class="step">{t('Устройство')}</span>
							<span>
								{signal.device.deviceName} · {signal.device.float ? t('32 бит float') : t('{bits} бит', { bits: signal.device.bits })} · {rate(signal.device.rate)}
								· {signal.device.exclusive ? t('эксклюзивно') : isMobile ? t('через микшер Android') : os === 'linux' ? t('через микшер Linux') : t('через микшер Windows')}{signal.dithered ? t(' · дизеринг') : ''}
							</span>
						</li>
					</ol>
					{#if signal.device.note}<p class="hint warn">{signal.device.note}</p>{/if}
					{#if !signal.bitPerfect && signal.source.lossless}
						{#if isMobile}
							<p class="hint">
								{output.exclusive
									? t('Для bit-perfect: громкость телефона на максимуме, обработка и ReplayGain выключены. Тише — уже с обработкой. Если у ЦАПа нет своей регулировки (как у USB-C наушников), на максимуме будет очень громко.')
									: t('Для bit-perfect подключите USB-ЦАП и включите «Bit-perfect через USB-ЦАП» выше (Android 14+). Без него чище всего — громкость 100%, обработка и ReplayGain выключены.')}
							</p>
						{:else}
							<p class="hint">{t('Для bit-perfect: включите эксклюзивный режим, поставьте громкость на 100% и отключите обработку и ReplayGain.')}</p>
						{/if}
					{/if}
				{:else}
					<p class="hint">{t('Включите трек — здесь появится весь путь сигнала от файла до ЦАП.')}</p>
				{/if}
			</div>
		{/if}
	</div>
</aside>

<style>
	.veil {
		position: fixed;
		inset: 0;
		z-index: 60;
		background: rgb(0 0 0 / 0.45);
		animation: fade 0.2s;
	}

	@keyframes fade {
		from {
			opacity: 0;
		}
	}

	.drawer {
		position: fixed;
		top: 0;
		right: 0;
		bottom: 0;
		z-index: 61;
		display: flex;
		flex-direction: column;
		width: min(540px, 100vw);
		background: rgb(20 20 25 / 0.94);
		backdrop-filter: blur(40px);
		border-left: 1px solid var(--line);
		box-shadow: -20px 0 60px rgb(0 0 0 / 0.5);
		animation: slide 0.28s var(--ease);
	}

	/* Desktop: start under the title bar, so that its window buttons stay usable. */
	.veil.below-bar,
	.drawer.below-bar {
		top: 52px;
	}

	.drawer.below-bar {
		border-top: 1px solid var(--line);
		border-top-left-radius: 16px;
	}

	.off-note {
		display: flex;
		align-items: center;
		gap: 10px;
		margin: 10px 0 4px;
		padding: 10px 12px;
		border-radius: 12px;
		background: rgb(var(--accent-rgb) / 0.12);
		border: 1px solid rgb(var(--accent-rgb) / 0.35);
		font-size: 13px;
		line-height: 1.35;
	}

	.off-note span {
		flex: 1;
	}

	.off-note .btn {
		flex: none;
	}

	@keyframes slide {
		from {
			transform: translateX(40px);
			opacity: 0;
		}
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 18px 16px 6px 24px;
	}

	.tabs {
		display: flex;
		gap: 6px;
		padding: 8px 24px 14px;
	}

	.body {
		flex: 1;
		overflow-y: auto;
		padding: 0 24px 28px;
	}

	.master,
	.toggle {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
	}

	.master {
		padding: 14px 16px;
		margin-bottom: 16px;
		border-radius: var(--radius);
		background: var(--surface);
	}

	.strong {
		font-weight: 600;
	}

	.hint {
		font-size: 12.5px;
		color: var(--muted);
		line-height: 1.4;
	}

	.hint.warn {
		color: #f5c26b;
	}

	.block {
		display: flex;
		flex-direction: column;
		gap: 14px;
		margin-bottom: 26px;
		transition: opacity 0.2s;
	}

	.block.off {
		opacity: 0.45;
	}

	/* Rarely needed settings, folded away so the panel stays simple. */
	.more {
		margin-bottom: 26px;
	}

	.more > summary {
		padding: 6px 0 14px;
		cursor: pointer;
		color: var(--muted);
		font-size: 13.5px;
	}

	.more > summary:hover {
		color: var(--text);
	}

	.more[open] > summary {
		padding-bottom: 18px;
	}

	.block > .more {
		margin-bottom: 0;
	}

	h3 {
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--faint);
	}

	.graph {
		position: relative;
		height: 150px;
		border-radius: var(--radius);
		background: rgb(0 0 0 / 0.28);
		overflow: hidden;
	}

	.curve {
		position: relative;
		display: block;
		width: 100%;
		height: 100%;
	}

	.finder {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px;
		border-radius: var(--radius);
		background: var(--surface);
	}

	.loading {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.spinner.tiny {
		width: 14px;
		height: 14px;
		border-width: 2px;
	}

	.results {
		display: flex;
		flex-direction: column;
		max-height: 260px;
		overflow-y: auto;
	}

	.result {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto;
		align-items: center;
		gap: 10px;
		min-height: 38px;
		padding: 0 10px;
		border-radius: 7px;
		text-align: left;
		font-size: 13.5px;
	}

	.result:hover:not(:disabled) {
		background: var(--surface-strong);
	}

	.result .src {
		font-size: 12px;
	}

	.finder-foot {
		display: flex;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		font-size: 12px;
	}

	.link {
		color: var(--accent);
		font-size: 12.5px;
	}

	.link:hover {
		text-decoration: underline;
	}

	.btn.on {
		background: rgb(var(--accent-rgb) / 0.2);
		color: var(--accent);
	}

	.devices {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin-top: -4px;
	}

	.device {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, auto) 28px;
		align-items: center;
		gap: 10px;
		min-height: 34px;
		padding: 0 4px 0 10px;
		border-radius: 7px;
		font-size: 13px;
		background: var(--surface);
	}

	.device.current {
		box-shadow: inset 2px 0 0 var(--accent);
	}

	.icon-btn.tiny {
		width: 28px;
		height: 28px;
	}

	.grid {
		stroke: rgb(255 255 255 / 0.05);
	}

	.zero {
		stroke: rgb(255 255 255 / 0.16);
		stroke-dasharray: 3 4;
	}

	.area {
		fill: rgb(var(--accent-rgb) / 0.16);
	}

	.trace {
		fill: none;
		stroke: var(--accent);
		stroke-width: 2;
		vector-effect: non-scaling-stroke;
	}

	.axis {
		display: flex;
		justify-content: space-between;
		margin-top: -8px;
		font-size: 11px;
	}

	.row {
		display: flex;
		gap: 8px;
		align-items: center;
	}

	.row .btn {
		height: 40px;
		flex: none;
	}

	.bands {
		display: grid;
		grid-template-columns: repeat(10, 1fr);
		gap: 2px;
		padding: 4px 0;
	}

	.band {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
	}

	.val {
		font-size: 10.5px;
		color: var(--muted);
	}

	.freq {
		font-size: 11px;
	}

	input.vertical {
		writing-mode: vertical-lr;
		direction: rtl;
		width: 18px;
		height: 140px;
	}

	input.vertical::-webkit-slider-runnable-track {
		width: 4px;
		height: auto;
		background: var(--surface-strong);
	}

	input.vertical::-webkit-slider-thumb {
		margin-top: 0;
		margin-left: -4.5px;
		background: var(--accent);
	}

	.slider {
		display: grid;
		grid-template-columns: 124px 1fr 72px;
		align-items: center;
		gap: 12px;
	}

	.num {
		text-align: right;
		color: var(--muted);
		font-size: 13px;
	}

	.line {
		display: grid;
		grid-template-columns: 124px 1fr;
		align-items: center;
		gap: 12px;
	}

	.filters {
		display: flex;
		flex-direction: column;
		gap: 2px;
		max-height: 260px;
		overflow-y: auto;
	}

	.filter {
		display: grid;
		grid-template-columns: 34px 90px 1fr 1fr 70px;
		align-items: center;
		gap: 8px;
		height: 34px;
		padding: 0 8px;
		border-radius: 7px;
		font-size: 13px;
	}

	.filter > span {
		white-space: nowrap;
	}

	@media (max-width: 480px) {
		.filter {
			grid-template-columns: 30px minmax(0, 1fr) auto auto auto;
			gap: 8px;
			font-size: 12px;
		}

		.kind {
			overflow: hidden;
			text-overflow: ellipsis;
		}
	}

	.filter:nth-child(odd) {
		background: var(--surface);
	}

	.filter.disabled {
		opacity: 0.45;
	}

	.switch.mini {
		transform: scale(0.75);
		transform-origin: left center;
	}

	.kind {
		color: var(--muted);
	}

	.verdict {
		display: flex;
		gap: 12px;
		align-items: center;
		padding: 14px 16px;
		border-radius: var(--radius);
		background: var(--surface);
	}

	.verdict.perfect {
		background: rgb(74 222 128 / 0.1);
		color: var(--good);
	}

	.verdict.perfect .hint {
		color: rgb(74 222 128 / 0.8);
	}

	.path {
		list-style: none;
		margin: 0;
		padding: 0;
		border-left: 2px solid var(--line);
	}

	.path li {
		position: relative;
		display: flex;
		flex-wrap: wrap;
		gap: 4px 10px;
		padding: 7px 0 7px 18px;
		font-size: 13px;
	}

	.path li::before {
		content: '';
		position: absolute;
		left: -6px;
		top: 13px;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: #2a2a31;
		border: 2px solid var(--good);
	}

	.path li.changed::before {
		border-color: #f5c26b;
	}

	.step {
		width: 96px;
		color: var(--muted);
	}

	.state {
		color: var(--faint);
	}
</style>
