// Which kind of device the interface runs on. The app says so itself before any of its code loads
// (an init script from Rust, see lib.rs); the browser preview with a phone user agent gets the
// touch layout too.

declare global {
	interface Window {
		__LUMEN_MOBILE__?: boolean;
		__LUMEN_PLATFORM__?: { os: Os; update: UpdateKind };
	}
}

export type Os = 'windows' | 'linux' | 'android';
/** How a new version gets installed: the Windows installer, the APK, the AppImage replacing
 * itself, or by hand from the release page (the .deb, an AppImage in a read-only folder). */
export type UpdateKind = 'installer' | 'apk' | 'appimage' | 'manual';

const platform = typeof window !== 'undefined' ? window.__LUMEN_PLATFORM__ : undefined;

export const isMobile =
	typeof window !== 'undefined' && (window.__LUMEN_MOBILE__ === true || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));

export const os: Os = platform?.os ?? (isMobile ? 'android' : 'windows');
export const updateKind: UpdateKind = platform?.update ?? (isMobile ? 'apk' : 'installer');

// Styles that are too heavy for the Linux web view (WebKitGTK) have a lighter variant under
// `html.linux`.
if (typeof document !== 'undefined' && os === 'linux') document.documentElement.classList.add('linux');
