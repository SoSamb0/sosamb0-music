import { DemoApi } from './demo';
import { serverHistory } from './serverHistory.svelte';
import { settings } from './settings.svelte';
import { makeServerConfig, Subsonic } from './subsonic';
import { isAudioMusePlaylist } from './audiomuse/pick';
import { invoke, useSimulatedEngine } from './tauri';
import { isMobile } from './platform';
import { setFullscreen } from './window';
import type { MusicApi, Playlist, Song } from './types';
import { t } from './i18n.svelte';

export type Route =
	| { name: 'home' }
	| { name: 'albums' }
	| { name: 'songs' }
	| { name: 'smart'; id: 'top' | 'forgotten' | 'new' | 'rated' }
	| { name: 'album'; id: string }
	| { name: 'artists' }
	| { name: 'artist'; id: string }
	| { name: 'library' }
	| { name: 'playlists' }
	| { name: 'playlist'; id: string }
	| { name: 'smartEdit'; id?: string }
	| { name: 'favorites' }
	| { name: 'genres' }
	| { name: 'genre'; id: string }
	| { name: 'search'; q: string }
	| { name: 'stats' }
	| { name: 'settings' }
	| { name: 'downloads' }
	| { name: 'wrapped'; year?: number }
	| { name: 'remote' }
	| { name: 'radio' };

export interface Toast {
	id: number;
	text: string;
	kind: 'info' | 'error';
}

export type Panel = 'queue' | 'lyrics' | 'similar' | null;

class App {
	api = $state<MusicApi | null>(null);
	connecting = $state(false);

	history = $state<Route[]>([{ name: 'home' }]);
	cursor = $state(0);
	route = $derived(this.history[this.cursor]);

	panel = $state<Panel>(null);
	/** The track "Similar by sound" was opened on from a menu; null follows the playing track. */
	similarSeed = $state<Song | null>(null);
	nowPlaying = $state(false);
	soundOpen = $state(false);
	mini = $state(false);
	/** The full-screen player covers the whole screen (no sidebar, title bar or taskbar). */
	fullscreen = $state(false);
	toasts = $state<Toast[]>([]);
	playlists = $state<Playlist[]>([]);
	/** Bumped whenever playlist contents may have changed, so open playlist views reload. */
	playlistRevision = $state(0);
	/** A pending text question shown as a dialog (window.prompt is unreliable in webviews). */
	question = $state<{ title: string; value: string; confirm?: string; resolve: (answer: string | null) => void } | null>(null);
	private toastId = 0;

	ask(title: string, value = ''): Promise<string | null> {
		this.question?.resolve(null);
		return new Promise((resolve) => (this.question = { title, value, resolve }));
	}

	/** Ask for confirmation. Resolves true when the user agrees. */
	confirm(title: string, confirm = t('Удалить')): Promise<boolean> {
		this.question?.resolve(null);
		return new Promise((resolve) => (this.question = { title, value: '', confirm, resolve: (a) => resolve(a !== null) }));
	}

	answer(value: string | null) {
		this.question?.resolve(value);
		this.question = null;
	}

	go(route: Route) {
		const current = this.history[this.cursor];
		if (JSON.stringify(current) === JSON.stringify(route)) return;
		// A search refines in place instead of filling the history with keystrokes.
		// The smart playlist editor gives way to the playlist it made.
		const replace = (current.name === 'search' && route.name === 'search') || current.name === 'smartEdit';
		this.history = [...this.history.slice(0, this.cursor + (replace ? 0 : 1)), route];
		this.cursor = this.history.length - 1;
		this.nowPlaying = false;
	}

	/** Enter or leave true full screen. Entering opens the full-screen player. */
	async setFullscreen(on: boolean) {
		if (on === this.fullscreen) return;
		if (on) this.nowPlaying = true;
		this.fullscreen = on;
		const actual = await setFullscreen(on).catch(() => false);
		if (on && !actual) this.fullscreen = false;
	}

	back() {
		if (this.nowPlaying) this.nowPlaying = false;
		else if (this.cursor > 0) this.cursor--;
	}

	/** Close the topmost layer or go back one page. False when there is nothing left to close. */
	closeTop(): boolean {
		if (this.question) this.answer(null);
		else if (this.soundOpen) this.soundOpen = false;
		else if (this.panel) this.panel = null;
		else if (this.nowPlaying) this.nowPlaying = false;
		else if (this.cursor > 0) this.cursor--;
		else return false;
		return true;
	}

	forward() {
		if (this.cursor < this.history.length - 1) this.cursor++;
	}

	toast(text: string, kind: Toast['kind'] = 'info') {
		const id = ++this.toastId;
		this.toasts.push({ id, text, kind });
		setTimeout(() => (this.toasts = this.toasts.filter((t) => t.id !== id)), kind === 'error' ? 6000 : 3000);
	}

	/** Run an action and surface its failure as a toast instead of an unhandled rejection. */
	async attempt<T>(action: () => Promise<T>, failure?: string): Promise<T | undefined> {
		try {
			return await action();
		} catch (e) {
			this.toast(failure ?? (e instanceof Error ? e.message : String(e)), 'error');
			return undefined;
		}
	}

	async login(url: string, username: string, password: string) {
		const config = makeServerConfig(url, username, password);
		const api = new Subsonic(config);
		this.connecting = true;
		try {
			await api.ping();
		} finally {
			this.connecting = false;
		}
		settings.data.server = config;
		settings.data.demo = false;
		settings.save();
		this.open(api, false);
	}

	demo() {
		settings.data.demo = true;
		settings.save();
		this.open(new DemoApi(), true);
	}

	/** Reconnect with saved credentials, if any. */
	restore() {
		if (settings.data.demo) this.open(new DemoApi(), true);
		else if (settings.data.server) this.open(new Subsonic(settings.data.server), false);
	}

	private open(api: MusicApi, simulated: boolean) {
		useSimulatedEngine(simulated);
		this.api = api;
		this.rememberForCar();
		this.history = [{ name: 'home' }];
		this.cursor = 0;
		this.refreshPlaylists().then(() => {
			// Smart playlists catch up with new music and plays, but not over mobile data: that
			// means fetching the whole library.
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const net = (navigator as any).connection;
			if (net?.saveData || net?.type === 'cellular') return;
			setTimeout(() => import('./smartPlaylists.svelte').then((m) => m.smartPlaylists.refreshStale(this.playlists)), 8000);
		});
	}

	logout() {
		// The password kept for the server's play history goes with the account.
		if (this.api instanceof Subsonic) serverHistory.disconnect(this.api.id);
		settings.data.server = null;
		settings.data.demo = false;
		settings.save();
		this.api = null;
		this.rememberForCar();
		this.playlists = [];
	}

	/**
	 * Android Auto can start without the interface (after the phone restarts): the phone then
	 * talks to the server itself (CarMode.kt), with this copy of the connection, kept encrypted
	 * in the Keystore like the history password.
	 */
	private rememberForCar() {
		if (!isMobile) return;
		const server = this.api instanceof Subsonic && settings.data.server;
		if (!server) {
			invoke('secret_delete', { name: 'car-server' }).catch(() => {});
			return;
		}
		const { url, username, token, salt } = server;
		const { wifi, mobile } = settings.data.stream;
		const value = JSON.stringify({ id: this.api!.id, url, username, token, salt, wifiKbps: wifi, mobileKbps: mobile });
		invoke('secret_set', { name: 'car-server', value }).catch(() => {});
	}

	async refreshPlaylists() {
		this.playlistRevision++;
		const list = await this.attempt(() => this.api!.playlists());
		// Playlists AudioMuse wrote to the server (clustering, fingerprint) are not the listener's own:
		// kept out of every playlist list so they can't be mistaken for them.
		if (list) this.playlists = list.filter((p) => !isAudioMusePlaylist(p.name));
	}
}

export const app = new App();

export function formatTime(seconds: number | undefined): string {
	if (seconds === undefined || !isFinite(seconds) || seconds < 0) return '0:00';
	const s = Math.floor(seconds);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const rest = String(s % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

export function formatDuration(seconds: number | undefined): string {
	if (!seconds) return '';
	const m = Math.round(seconds / 60);
	return m >= 60 ? t('{n} ч {n2} мин', { n: Math.floor(m / 60), n2: m % 60 }) : t('{m} мин', { m });
}

export { plural } from './i18n.svelte';
