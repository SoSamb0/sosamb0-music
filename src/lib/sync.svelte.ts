// "Continue on another device": the play queue and position are kept on the server (Subsonic
// savePlayQueue / getPlayQueue), so the phone can pick up where the computer stopped and back.

import { app } from './app.svelte';
import { player } from './player.svelte';
import { settings } from './settings.svelte';
import type { SavedQueue } from './types';
import { t } from './i18n.svelte';

const KNOWN_KEY = 'lumen.queueSync.v1';
/** What this device itself sent last (a few saves), to recognise its own queue on the server. */
const SENT_KEY = 'lumen.queueSync.sent.v1';

interface Sent {
	server: string;
	current: string;
	position: number;
	count: number;
}
/** At most this many tracks around the current one are sent. */
const MAX_TRACKS = 500;

export interface ResumeOffer {
	queue: SavedQueue;
	index: number;
	/** "с телефона", "с компьютера" or "с другого устройства". */
	from: string;
}

function fromWhere(client: string): string {
	if (/android/i.test(client)) return t('с телефона');
	if (/windows|linux/i.test(client)) return t('с компьютера');
	return t('с другого устройства');
}

class QueueSync {
	/** A newer queue from another device, waiting for the user to take it. */
	offer = $state<ResumeOffer | null>(null);

	private timer: ReturnType<typeof setTimeout> | undefined;
	private saving = false;
	private started = false;

	private get enabled(): boolean {
		return settings.data.syncQueue && !!app.api && !settings.data.demo;
	}

	/** `changed` of the server queue that this device has already seen (its own save, or one it took or declined). */
	private known(): number {
		try {
			const v = JSON.parse(localStorage.getItem(KNOWN_KEY) ?? 'null');
			return v && v.server === app.api?.id ? Number(v.changed) || 0 : 0;
		} catch {
			return 0;
		}
	}

	private remember(changed: number) {
		try {
			localStorage.setItem(KNOWN_KEY, JSON.stringify({ server: app.api?.id, changed }));
		} catch {
			// Not remembered: the same queue may be offered once more.
		}
	}

	private sent(): Sent[] {
		try {
			const v = JSON.parse(localStorage.getItem(SENT_KEY) ?? '[]');
			return Array.isArray(v) ? v : [];
		} catch {
			return [];
		}
	}

	/**
	 * Noted before the request goes out: when the app is closed, the save may still reach the server
	 * while there is no time left to read back its timestamp.
	 */
	private noteSent(s: Sent) {
		try {
			localStorage.setItem(SENT_KEY, JSON.stringify([s, ...this.sent()].slice(0, 6)));
		} catch {
			// Not noted: at worst this device's own queue is offered once.
		}
	}

	/** The server's queue is one this device saved itself. */
	private isOwn(q: SavedQueue): boolean {
		const server = app.api?.id;
		return this.sent().some((s) => s.server === server && s.current === q.current && s.count === q.songs.length && Math.abs(s.position - q.position) < 3);
	}

	/** Start watching (once per app run). Called when a server connection opens. */
	start() {
		if (!this.started) {
			this.started = true;
			player.onChange = (soon) => this.changed(soon ? 800 : 4000);
			document.addEventListener('visibilitychange', () => {
				if (document.visibilityState === 'hidden') this.saveNow();
				else this.check();
			});
			window.addEventListener('focus', () => this.check());
			window.addEventListener('pagehide', () => this.saveNow());
			// While playing, keep the position on the server reasonably fresh.
			setInterval(() => {
				if (player.state === 'playing') this.saveNow();
			}, 30_000);
		}
		this.check();
	}

	/** The queue or position changed: save soon. */
	changed(delay = 4000) {
		if (!this.enabled) return;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.saveNow(), delay);
	}

	async saveNow() {
		clearTimeout(this.timer);
		const api = app.api;
		if (!this.enabled || !api || this.saving) return;
		const items = player.queue;
		const current = player.current;
		// Radio stations are not server tracks: nothing to continue elsewhere.
		if (!items.length || !current || current.radioUrl) return;
		this.saving = true;
		try {
			const at = Math.max(0, player.index);
			const start = Math.max(0, Math.min(at - 100, items.length - MAX_TRACKS));
			const ids = items.slice(start, start + MAX_TRACKS).map((q) => q.song.id);
			const position = player.livePosition();
			this.noteSent({ server: api.id, current: current.id, position, count: ids.length });
			await api.savePlayQueue(ids, current.id, position * 1000);
			// Our own save must not come back as an offer: note the server's timestamp for it.
			const saved = await api.playQueue();
			if (saved) this.remember(saved.changed);
			if (this.offer) this.offer = null;
		} catch {
			// Offline or an old server: the queue just is not shared this time.
		} finally {
			this.saving = false;
		}
	}

	/** Look for a queue saved on another device since this one last looked. */
	async check() {
		const api = app.api;
		if (!this.enabled || !api || player.playing) return;
		let saved: SavedQueue | null;
		try {
			saved = await api.playQueue();
		} catch {
			return;
		}
		if (!saved || app.api !== api || player.playing) return;
		// Saved by this very device (say, just before it was closed): nothing to offer. Only pick up
		// the place in the track, so play continues where it stopped.
		if (this.isOwn(saved)) {
			this.remember(saved.changed);
			if (player.current?.id === saved.current) player.resumeFrom(saved.position);
			return;
		}
		if (saved.changed <= this.known()) return;

		const index = Math.max(0, saved.songs.findIndex((s) => s.id === saved.current));
		const song = saved.songs[index];
		const here = player.current;
		// Same track at about the same moment: nothing to continue.
		if (here && here.id === song.id && Math.abs(player.livePosition() - saved.position) < 15) {
			this.remember(saved.changed);
			return;
		}
		// Nothing queued here yet: just take it, ready to play.
		if (!here) {
			this.remember(saved.changed);
			player.load(saved.songs, index, saved.position);
			return;
		}
		this.offer = { queue: saved, index, from: fromWhere(saved.changedBy) };
	}

	/** Take the offered queue and play from the saved moment. */
	accept() {
		const offer = this.offer;
		if (!offer) return;
		this.offer = null;
		this.remember(offer.queue.changed);
		player.load(offer.queue.songs, offer.index, offer.queue.position, true);
	}

	dismiss() {
		if (this.offer) this.remember(this.offer.queue.changed);
		this.offer = null;
	}
}

export const queueSync = new QueueSync();
