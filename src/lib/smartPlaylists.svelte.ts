// Keeping the user's smart playlists (see smart.ts) up to date on the server: when the app
// starts (at most every few hours), when one is opened, and right after its rules change.

import { app } from './app.svelte';
import { library } from './library.svelte';
import { player } from './player.svelte';
import { listening, pick, readRules, writeComment, type SmartRules } from './smart';
import type { Playlist, Song } from './types';
import { t } from './i18n.svelte';

const KEY = 'lumen.smartRefreshed';
/** Refresh at start when older than this. */
const STALE_MS = 6 * 3_600_000;
/** Opening one refreshes it when older than this. */
const ON_OPEN_MS = 30 * 60_000;

function refreshedAt(): Record<string, number> {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {};
	} catch {
		return {};
	}
}

function markRefreshed(id: string) {
	try {
		localStorage.setItem(KEY, JSON.stringify({ ...refreshedAt(), [id]: Date.now() }));
	} catch {
		// Not remembered: refreshed again next time.
	}
}

class SmartPlaylists {
	/** Ids being rewritten right now. */
	busy = $state<string[]>([]);

	rules(p: Pick<Playlist, 'comment'> | null | undefined): SmartRules | null {
		return readRules(p?.comment);
	}

	isSmart(p: Pick<Playlist, 'comment'> | null | undefined): boolean {
		return !!this.rules(p);
	}

	/** The tracks the rules pick from the whole library right now. */
	async preview(rules: SmartRules): Promise<Song[] | null> {
		const songs = await library.load();
		return songs ? pick(rules, songs, listening(songs, player.history())) : null;
	}

	/** Create (`id` null) or change a smart playlist. Returns its id, or null on failure. */
	async save(id: string | null, name: string, rules: SmartRules): Promise<string | null> {
		const songs = await this.preview(rules);
		if (!songs) return null;
		const saved = await app.attempt(() => app.api!.writePlaylist(id, name, writeComment(rules), songs.map((s) => s.id)));
		if (!saved) return null;
		markRefreshed(saved);
		app.refreshPlaylists();
		return saved;
	}

	/** Rewrite one playlist's tracks if the rules now pick different ones. */
	async refresh(p: Playlist, quiet = true): Promise<void> {
		const rules = this.rules(p);
		if (!rules || this.busy.includes(p.id) || !app.api) return;
		this.busy = [...this.busy, p.id];
		try {
			const songs = await this.preview(rules);
			if (!songs) return;
			const now = (await app.api.playlist(p.id)).entry?.map((s) => s.id) ?? [];
			const next = songs.map((s) => s.id);
			if (now.length !== next.length || now.some((id, i) => id !== next[i])) {
				await app.api.writePlaylist(p.id, p.name, p.comment ?? writeComment(rules), next);
				app.refreshPlaylists();
			}
			markRefreshed(p.id);
		} catch (e) {
			if (!quiet) app.toast(t('Умный плейлист не обновлён: {n}', { n: e instanceof Error ? e.message : e }), 'error');
		} finally {
			this.busy = this.busy.filter((x) => x !== p.id);
		}
	}

	/** Refresh it when opened, unless that was done a moment ago. */
	opened(p: Playlist) {
		if (Date.now() - (refreshedAt()[p.id] ?? 0) > ON_OPEN_MS) this.refresh(p);
	}

	/** At start: refresh the ones not refreshed for a while. Other people's playlists are left alone. */
	async refreshStale(playlists: Playlist[]) {
		const at = refreshedAt();
		const user = app.api && 'server' in app.api ? (app.api as { server: { username: string } }).server.username : null;
		const stale = playlists.filter(
			(p) => this.isSmart(p) && (!user || !p.owner || p.owner === user) && Date.now() - (at[p.id] ?? 0) > STALE_MS
		);
		for (const p of stale) await this.refresh(p);
	}
}

export const smartPlaylists = new SmartPlaylists();
