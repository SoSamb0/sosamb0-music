// Choosing where music plays: this device or a network speaker / TV (UPnP / DLNA).

import { app } from './app.svelte';
import { menu, type MenuItem } from './menu.svelte';
import { isMobile } from './platform';
import { player } from './player.svelte';
import { inTauri, invoke } from './tauri';
import { t } from './i18n.svelte';

let searching = false;

/** Look for devices, then show the choice as a menu at the button that was pressed. */
export async function castMenu(e: MouseEvent) {
	if (!inTauri) return app.toast(t('Вывод на устройства работает в приложении'), 'error');
	if (searching) return;
	searching = true;
	app.toast(t('Ищу колонки и телевизоры в сети…'));
	const found = await invoke<{ id: string; name: string }[]>('cast_discover').catch(() => [] as { id: string; name: string }[]);
	searching = false;
	const here = isMobile ? t('Этот телефон') : t('Этот компьютер');
	const current = player.castTarget;
	const items: MenuItem[] = [
		{ label: here, icon: current ? undefined : 'check', action: () => current && player.castTo(null) },
		...(found ?? []).map((d) => ({
			label: d.name,
			icon: current?.id === d.id ? 'check' : 'cast',
			action: () => current?.id !== d.id && player.castTo(d)
		}))
	];
	items.push({ label: '', separator: true });
	if (!found?.length) items.push({ label: t('Колонок и телевизоров с DLNA в сети не видно') });
	items.push({ label: t('Искать снова'), icon: 'refresh', action: () => castMenu(e) });
	menu.open(e, items, { title: t('Где играть') });
}
