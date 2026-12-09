<script lang="ts">
	import { t } from '$lib/i18n.svelte';
	import { app, plural } from '$lib/app.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { library } from '$lib/library.svelte';
	import { player } from '$lib/player.svelte';
	import { defaultRule, describe, fields, LIMITS, listening, pick, sorts, templates, type Field, type SmartRules } from '$lib/smart';
	import { smartPlaylists } from '$lib/smartPlaylists.svelte';

	let { id }: { id?: string } = $props();

	// The page is rebuilt for another playlist (keyed route), so reading `id` once is right.
	// svelte-ignore state_referenced_locally
	const existing = id ? app.playlists.find((p) => p.id === id) : undefined;
	let name = $state(existing?.name ?? '');
	let rules = $state<SmartRules>(
		structuredClone(smartPlaylists.rules(existing) ?? { v: 1, match: 'all', rules: [defaultRule('genre')], sort: 'random', limit: 100 })
	);
	let saving = $state(false);
	const FIELDS = $derived(fields());
	const SORTS = $derived(sorts());
	const TEMPLATES = $derived(templates());

	library.load();
	const history = player.history();
	const songs = $derived(library.songs);
	const found = $derived(songs ? pick($state.snapshot(rules) as SmartRules, songs, listening(songs, history)) : null);

	/** Suggestions for the text fields, from the library itself. */
	const genres = $derived(distinct(songs, (s) => s.genre?.split(/\s*[;,/]\s*/)));
	const artists = $derived(distinct(songs, (s) => [s.artist]));

	function distinct(list: typeof songs, get: (s: NonNullable<typeof songs>[number]) => (string | undefined)[] | undefined): string[] {
		const seen = new Set<string>();
		for (const s of list ?? []) for (const v of get(s) ?? []) if (v?.trim()) seen.add(v.trim());
		return [...seen].sort((a, b) => a.localeCompare(b));
	}

	function setField(i: number, field: Field) {
		rules.rules[i] = defaultRule(field);
	}

	function useTemplate(tpl: (typeof TEMPLATES)[number]) {
		rules = structuredClone(tpl.rules);
		if (!name.trim() || TEMPLATES.some((x) => x.title === name)) name = tpl.title;
	}

	async function save() {
		const title = name.trim();
		if (!title) return app.toast(t('Дайте плейлисту название'), 'error');
		saving = true;
		const saved = await smartPlaylists.save(id ?? null, title, $state.snapshot(rules) as SmartRules);
		saving = false;
		if (!saved) return;
		app.toast(id ? t('Правила сохранены, треки обновлены') : t('Умный плейлист «{title}» создан', { title }));
		if (id) app.back();
		else app.go({ name: 'playlist', id: saved });
	}
</script>

<div class="page editor">
	<h1>{id ? t('Правила плейлиста') : t('Новый умный плейлист')}</h1>
	<p class="muted lead">
		{t('Плейлист сам набирает треки из всей библиотеки по правилам и обновляется, когда библиотека или ваши прослушивания меняются. Он хранится на сервере, поэтому виден на всех устройствах, в Android Auto и в других плеерах.')}
	</p>

	{#if !id}
		<div class="templates" role="group" aria-label={t('Шаблоны')}>
			{#each TEMPLATES as tpl (tpl.title)}
				<button class="chip" onclick={() => useTemplate(tpl)}>{tpl.title}</button>
			{/each}
		</div>
	{/if}

	<label class="block">
		<span class="label">{t('Название')}</span>
		<input class="field" bind:value={name} placeholder={t('Например, Рок 90-х')} maxlength="100" />
	</label>

	<div class="block">
		<div class="match">
			<span class="label">{t('Подходят треки, где выполнены')}</span>
			<div class="seg">
				<button class="chip" class:on={rules.match === 'all'} onclick={() => (rules.match = 'all')}>{t('все условия')}</button>
				<button class="chip" class:on={rules.match === 'any'} onclick={() => (rules.match = 'any')}>{t('любое')}</button>
			</div>
		</div>

		{#each rules.rules as rule, i (i)}
			{@const f = FIELDS[rule.field]}
			<div class="rule">
				<select class="field" value={rule.field} onchange={(e) => setField(i, e.currentTarget.value as Field)} aria-label={t('Что')}>
					{#each Object.entries(FIELDS) as [key, def] (key)}<option value={key}>{def.label}</option>{/each}
				</select>
				{#if f.ops.length > 1}
					<select class="field" bind:value={rule.op} aria-label={t('Условие')}>
						{#each f.ops as [op, label] (op)}<option value={op}>{label}</option>{/each}
					</select>
				{/if}
				{#if !(rule.field === 'played' && rule.op === 'never')}
					{#if f.input === 'choice'}
						<select class="field" bind:value={rule.value} aria-label={t('Значение')}>
							{#each f.choices ?? [] as [value, label] (value)}<option {value}>{label}</option>{/each}
						</select>
					{:else if f.input === 'stars'}
						<select class="field" bind:value={rule.value} aria-label={t('Звёзд')}>
							{#each [1, 2, 3, 4, 5] as n (n)}<option value={n}>{'★'.repeat(n)}</option>{/each}
						</select>
					{:else if f.input === 'text'}
						<input class="field" bind:value={rule.value} list={rule.field === 'genre' ? 'smart-genres' : rule.field === 'artist' ? 'smart-artists' : undefined} aria-label={t('Значение')} />
					{:else}
						<span class="num">
							<input class="field" type="number" min="0" bind:value={rule.value} aria-label={t('Число')} />
							{#if f.input === 'days'}<span class="unit">{t('дн.')}</span>{:else if f.input === 'minutes'}<span class="unit">{t('мин')}</span>{/if}
						</span>
					{/if}
				{/if}
				<button class="icon-btn" onclick={() => rules.rules.splice(i, 1)} aria-label={t('Убрать условие')}><Icon name="x" size={16} /></button>
			</div>
		{/each}
		<button class="btn add" onclick={() => rules.rules.push(defaultRule('genre'))}><Icon name="plus" size={16} />{t('Условие')}</button>
	</div>

	<div class="block two">
		<label>
			<span class="label">{t('Порядок')}</span>
			<select class="field" bind:value={rules.sort}>
				{#each SORTS as [value, label] (value)}<option {value}>{label}</option>{/each}
			</select>
		</label>
		<label>
			<span class="label">{t('Сколько треков')}</span>
			<select class="field" bind:value={rules.limit}>
				{#each LIMITS as n (n)}<option value={n}>{n ? t('до {n}', { n }) : t('все подходящие')}</option>{/each}
			</select>
		</label>
	</div>

	<div class="preview" aria-live="polite">
		{#if found}
			<div class="strong">{found.length ? t('Подходит {n}', { n: plural(found.length, 'трек', 'трека', 'треков') }) : t('Пока не подходит ни один трек')}</div>
			<div class="hint">{describe($state.snapshot(rules) as SmartRules)}</div>
			{#if found.length}
				<ol>
					{#each found.slice(0, 5) as s (s.id)}<li class="ellipsis">{s.title} <span class="faint">— {s.artist}</span></li>{/each}
				</ol>
			{/if}
		{:else if library.loading}
			<div class="hint"><span class="spinner tiny"></span> {t('Загружаем библиотеку… {n}', { n: library.count || '' })}</div>
		{:else}
			<div class="hint">{t('Библиотека не загрузилась — проверьте подключение к серверу.')}</div>
		{/if}
	</div>

	<div class="actions">
		<button class="btn" onclick={() => app.back()} disabled={saving}>{t('Отмена')}</button>
		<button class="btn primary" onclick={save} disabled={saving || !found}>
			{#if saving}<span class="spinner tiny"></span>{/if}{id ? t('Сохранить') : t('Создать')}
		</button>
	</div>

	<datalist id="smart-genres">{#each genres as g (g)}<option value={g}></option>{/each}</datalist>
	<datalist id="smart-artists">{#each artists.slice(0, 2000) as a (a)}<option value={a}></option>{/each}</datalist>
</div>

<style>
	.editor {
		max-width: 760px;
	}

	.lead {
		margin: -4px 0 16px;
		font-size: 14px;
	}

	.templates {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-bottom: 18px;
	}

	.block {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin-bottom: 18px;
	}

	.two {
		flex-direction: row;
		flex-wrap: wrap;
		gap: 12px;
	}

	.two label {
		display: flex;
		flex-direction: column;
		gap: 6px;
		flex: 1;
		min-width: 220px;
	}

	.label {
		font-size: 13px;
		color: var(--muted);
	}

	label.block .label {
		margin-bottom: -4px;
	}

	.match {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.seg {
		display: flex;
		gap: 6px;
	}

	.rule {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 10px;
		border-radius: var(--radius);
		background: var(--card);
	}

	.rule > .field,
	.rule > .num {
		flex: 1 1 150px;
		min-width: 0;
	}

	.num {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.num .field {
		width: 100%;
	}

	.unit {
		font-size: 13px;
		color: var(--muted);
	}

	.add {
		align-self: flex-start;
	}

	.preview {
		margin-bottom: 18px;
		padding: 14px;
		border-radius: var(--radius);
		background: var(--accent-soft);
	}

	.preview .hint {
		margin-top: 2px;
		font-size: 13px;
		color: var(--muted);
	}

	.preview ol {
		margin: 10px 0 0;
		padding-left: 20px;
		font-size: 13.5px;
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 10px;
		padding-bottom: 24px;
	}
</style>
