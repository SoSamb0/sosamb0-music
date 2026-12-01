// New versions from the project's GitHub releases. On Windows the app downloads the installer,
// checks it and reinstalls itself (src-tauri/src/updater.rs); on Android it opens the APK link,
// and the phone installs it over the old version.

import pkg from '../../package.json';
import { app } from './app.svelte';
import { isMobile } from './platform';
import { settings } from './settings.svelte';
import { inTauri, invoke, listen } from './tauri';

const LATEST = 'https://api.github.com/repos/SoSamb0/sosamb0-music/releases/latest';
const STATE_KEY = 'lumen.updates.v1';
/** Automatic checks at most this often. */
const EVERY = 12 * 60 * 60 * 1000;

interface Asset {
	url: string;
	/** Hex SHA-256 published by GitHub. */
	sha256: string;
	size: number;
}

export interface Release {
	version: string;
	notes: string;
	page: string;
	setup?: Asset;
	apk?: Asset;
}

/** -1, 0 or 1 for plain "x.y.z" versions. */
export function compareVersions(a: string, b: string): number {
	const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
	const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
	for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0) ? 1 : -1;
	return 0;
}

function saved(): { at: number; skipped: string } {
	try {
		const v = JSON.parse(localStorage.getItem(STATE_KEY) ?? 'null');
		return { at: Number(v?.at) || 0, skipped: String(v?.skipped ?? '') };
	} catch {
		return { at: 0, skipped: '' };
	}
}

function store(patch: Partial<{ at: number; skipped: string }>) {
	try {
		localStorage.setItem(STATE_KEY, JSON.stringify({ ...saved(), ...patch }));
	} catch {
		// Not remembered: the next start checks again.
	}
}

class Updates {
	readonly current: string = pkg.version;
	available = $state<Release | null>(null);
	checking = $state(false);
	/** The update window is open. */
	open = $state(false);
	/** Download progress 0..1 while installing, null otherwise. */
	progress = $state<number | null>(null);

	/** Ask GitHub for the latest release. `manual` reports "up to date" and ignores skipped versions. */
	async check(manual = false) {
		if (this.checking) return;
		this.checking = true;
		try {
			const r = await fetch(LATEST, { headers: { Accept: 'application/vnd.github+json' } });
			if (!r.ok) throw new Error(String(r.status));
			const data = await r.json();
			store({ at: Date.now() });
			const version = String(data.tag_name ?? '').replace(/^v/, '');
			if (!/^\d+\.\d+\.\d+$/.test(version) || compareVersions(version, this.current) <= 0) {
				this.available = null;
				if (manual) app.toast(`Установлена последняя версия — ${this.current}`);
				return;
			}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const asset = (suffix: string): Asset | undefined => {
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				const a = (data.assets ?? []).find((x: any) => String(x.name).endsWith(suffix));
				const sha = String(a?.digest ?? '').replace(/^sha256:/, '');
				return a ? { url: a.browser_download_url, sha256: sha, size: a.size ?? 0 } : undefined;
			};
			this.available = { version, notes: String(data.body ?? ''), page: data.html_url, setup: asset('-setup.exe'), apk: asset('-arm64.apk') };
			if (manual || saved().skipped !== version) this.open = true;
		} catch {
			if (manual) app.toast('Не удалось проверить обновления. Проверьте интернет.', 'error');
		} finally {
			this.checking = false;
		}
	}

	/** Check at start, unless turned off or checked recently. */
	auto() {
		if (!settings.data.autoUpdate || !inTauri) return;
		if (Date.now() - saved().at < EVERY) return;
		this.check();
	}

	skip() {
		if (this.available) store({ skipped: this.available.version });
		this.open = false;
	}

	async install() {
		const r = this.available;
		if (!r) return;
		if (isMobile) {
			if (!r.apk) return app.toast('В этом релизе нет APK', 'error');
			const { openUrl } = await import('@tauri-apps/plugin-opener');
			await openUrl(r.apk.url).catch(() => app.toast('Не удалось открыть браузер', 'error'));
			return;
		}
		if (!inTauri) return window.open(r.page, '_blank');
		if (!r.setup?.sha256) return app.toast('У установщика нет контрольной суммы — скачайте его со страницы релиза', 'error');
		this.progress = 0;
		const off = await listen<{ done: number; total: number }>('update-progress', (p) => {
			this.progress = p.total ? p.done / p.total : null;
		});
		try {
			// On success the app quits and the installer takes over.
			await invoke('update_install', { version: r.version, sha256: r.setup.sha256 });
		} catch (e) {
			app.toast(`Обновление не установлено: ${e}`, 'error');
		} finally {
			off();
			this.progress = null;
		}
	}
}

export const updates = new Updates();
