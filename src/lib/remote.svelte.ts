// Remote control between devices on the same network (src-tauri/src/remote.rs).
// The computer serves; the phone (or another computer) finds it, pairs with the code shown on the
// computer's screen and then sends commands.

import { app } from './app.svelte';
import { isMobile } from './platform';
import { player } from './player.svelte';
import { settings } from './settings.svelte';
import { inTauri, invoke, listen } from './tauri';
import { t } from './i18n.svelte';

const KEY = 'lumen.remote.v1';

export interface Computer {
	host: string;
	port: number;
	name: string;
	token: string;
}

export interface RemoteState {
	title?: string;
	artist?: string;
	album?: string;
	coverArt?: string;
	/** Which server the computer plays from (Subsonic id); the phone shows covers only from the same one. */
	server?: string;
	duration?: number;
	position?: number;
	playing?: boolean;
	volume?: number;
	/** When `position` was taken (ms since epoch, computer clock). */
	at?: number;
}

type ServerEvent =
	| { type: 'pair'; code: string; device: string }
	| { type: 'paired'; device: string; token: string }
	| { type: 'command'; action: string };

function base(c: { host: string; port: number }) {
	return `http://${c.host.includes(':') ? `[${c.host}]` : c.host}:${c.port}`;
}

class Remote {
	// ------------------------------------------------------------ this computer as the server

	/** A phone is pairing: the code to show. */
	pairing = $state<{ code: string; device: string } | null>(null);
	serverError = $state('');
	private started = false;
	private pushTimer: ReturnType<typeof setTimeout> | undefined;

	/** Apply the setting (at start and when toggled). */
	async configure() {
		if (!inTauri || isMobile) return;
		if (!this.started) {
			this.started = true;
			listen<ServerEvent>('remote', (e) => this.onServerEvent(e));
		}
		const r = settings.data.remote;
		try {
			await invoke('remote_configure', { enabled: r.enabled, tokens: r.devices.map((d) => d.token) });
			this.serverError = '';
			if (r.enabled) this.push();
		} catch (e) {
			this.serverError = String(e);
		}
	}

	private onServerEvent(e: ServerEvent) {
		if (e.type === 'pair') this.pairing = { code: e.code, device: e.device };
		else if (e.type === 'paired') {
			this.pairing = null;
			if (e.token) {
				settings.data.remote.devices = [...settings.data.remote.devices, { name: e.device, token: e.token, at: Date.now() }];
				settings.save();
				app.toast(t('«{device}» теперь управляет плеером', { device: e.device }));
			}
		} else this.run(e.action);
	}

	/** A command from a paired device, handled like a media key. */
	private run(action: string) {
		const [cmd, arg] = action.split(':');
		const n = Number(arg);
		if (cmd === 'toggle') player.toggle();
		else if (cmd === 'play') player.state === 'playing' || player.toggle();
		else if (cmd === 'pause') player.pause();
		else if (cmd === 'next') player.next();
		else if (cmd === 'previous') player.previous();
		else if (cmd === 'seek' && Number.isFinite(n)) player.seek(n);
		else if (cmd === 'volume' && Number.isFinite(n)) player.setVolume(Math.max(0, Math.min(1, n)));
		this.push();
	}

	/** Send the current state to the server part (debounced). Called on any playback change. */
	push() {
		if (!settings.data.remote.enabled || !inTauri || isMobile) return;
		clearTimeout(this.pushTimer);
		this.pushTimer = setTimeout(() => {
			const s = player.current;
			const state: RemoteState = {
				title: s?.title,
				artist: s?.artist,
				album: s?.album,
				coverArt: s?.coverArt,
				server: app.api?.id,
				duration: player.duration,
				position: player.livePosition(),
				playing: player.state === 'playing' || player.state === 'loading' || player.state === 'buffering',
				volume: settings.data.volume,
				at: Date.now()
			};
			invoke('remote_state', { stateJson: state }).catch(() => {});
		}, 150);
	}

	forget(token: string) {
		settings.data.remote.devices = settings.data.remote.devices.filter((d) => d.token !== token);
		settings.save();
		this.configure();
	}

	// ------------------------------------------------------------ this device as the remote

	computers = $state<Computer[]>(load());
	found = $state<{ host: string; port: number; name: string }[]>([]);
	searching = $state(false);

	async discover() {
		this.searching = true;
		try {
			this.found = inTauri ? ((await invoke<{ host: string; port: number; name: string }[]>('remote_discover')) ?? []) : [];
		} finally {
			this.searching = false;
		}
	}

	/** Ask the computer for a pairing code (it appears on its screen). */
	async startPairing(c: { host: string; port: number }) {
		const r = await fetch(`${base(c)}/pair/start`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ device: isMobile ? t('Телефон') : t('Компьютер') })
		});
		if (!r.ok) throw new Error(t('Компьютер не ответил'));
	}

	async finishPairing(c: { host: string; port: number; name: string }, code: string) {
		const r = await fetch(`${base(c)}/pair/finish`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ code })
		});
		const body = await r.json().catch(() => ({}));
		if (!r.ok || !body.token) throw new Error(body.error ?? t('Не удалось подключиться'));
		const computer: Computer = { host: c.host, port: c.port, name: body.name ?? c.name, token: body.token };
		this.computers = [computer, ...this.computers.filter((x) => x.host !== c.host)];
		save(this.computers);
		return computer;
	}

	remove(c: Computer) {
		this.computers = this.computers.filter((x) => x !== c && x.host !== c.host);
		save(this.computers);
	}

	async state(c: Computer): Promise<RemoteState> {
		const r = await fetch(`${base(c)}/state`, { headers: { Authorization: `Bearer ${c.token}` }, signal: AbortSignal.timeout(3000) });
		if (r.status === 401) throw new Error('unpaired');
		if (!r.ok) throw new Error(String(r.status));
		return r.json();
	}

	async send(c: Computer, action: string) {
		await fetch(`${base(c)}/cmd`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ action }),
			signal: AbortSignal.timeout(3000)
		});
	}
}

function load(): Computer[] {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? '[]');
	} catch {
		return [];
	}
}

function save(list: Computer[]) {
	try {
		localStorage.setItem(KEY, JSON.stringify(list));
	} catch {
		// Not remembered: pair again next time.
	}
}

export const remote = new Remote();
