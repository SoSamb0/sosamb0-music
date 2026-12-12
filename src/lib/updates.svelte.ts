// New versions from the project's GitHub releases. On Windows the app downloads the installer,
// checks it and reinstalls itself (src-tauri/src/updater.rs); the Linux AppImage replaces itself
// the same way; on Android the phone installs the APK over the old version. The .deb (and an
// AppImage in a read-only folder) only gets a link to the release page.

import pkg from '../../package.json';
import { app } from './app.svelte';
import { isMobile, updateKind } from './platform';
import { settings } from './settings.svelte';
import { inTauri, invoke, listen } from './tauri';
import { t } from './i18n.svelte';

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
	appimage?: Asset;
}

/** The file this copy of the app updates from, and its name for messages. */
function installFile(r: Release): { file?: Asset; what: string } {
	if (updateKind === 'apk') return { file: r.apk, what: 'APK' };
	if (updateKind === 'appimage') return { file: r.appimage, what: 'AppImage' };
	return { file: r.setup, what: t('установщика') };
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
				if (manual) app.toast(t('Установлена последняя версия — {current}', { current: this.current }));
				return;
			}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const asset = (suffix: string): Asset | undefined => {
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				const a = (data.assets ?? []).find((x: any) => String(x.name).endsWith(suffix));
				const sha = String(a?.digest ?? '').replace(/^sha256:/, '');
				return a ? { url: a.browser_download_url, sha256: sha, size: a.size ?? 0 } : undefined;
			};
			this.available = { version, notes: String(data.body ?? ''), page: data.html_url, setup: asset('-setup.exe'), apk: asset('-arm64.apk'), appimage: asset('-x86_64.AppImage') };
			if (manual || saved().skipped !== version) this.open = true;
		} catch {
			if (manual) app.toast(t('Не удалось проверить обновления. Проверьте интернет.'), 'error');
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
		if (!inTauri) return window.open(r.page, '_blank');
		if (updateKind === 'manual') {
			const { openUrl } = await import('@tauri-apps/plugin-opener');
			await openUrl(r.page).catch(() => app.toast(t('Не удалось открыть браузер'), 'error'));
			this.open = false;
			return;
		}
		const { file, what } = installFile(r);
		if (!file) return app.toast(t('В этом релизе нет {n}', { n: what }), 'error');
		if (!file.sha256) return app.toast(t('У файла обновления нет контрольной суммы — скачайте его со страницы релиза'), 'error');
		this.progress = 0;
		const off = await listen<{ done: number; total: number }>('update-progress', (p) => {
			this.progress = p.total ? p.done / p.total : null;
		});
		try {
			// Windows: on success the app quits and the installer takes over. Linux: the new
			// AppImage is in place; the app quits and starts it.
			// Android: the system installer opens; it restarts the app once the update is in.
			await invoke('update_install', { version: r.version, sha256: file.sha256 });
			if (isMobile) this.open = false;
		} catch (e) {
			app.toast(t('Обновление не установлено: {e}', { e }), 'error');
		} finally {
			off();
			this.progress = null;
		}
	}
}

export const updates = new Updates();
