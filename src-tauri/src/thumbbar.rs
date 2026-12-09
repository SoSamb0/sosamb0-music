//! Windows taskbar thumbnail buttons: previous / play-pause / next under the window's preview when
//! the mouse is over the taskbar icon. Clicks go to the interface like media keys ("media-key").

// The whole module is Win32 calls; the unsafe functions are thin wrappers around them.
#![allow(unsafe_op_in_unsafe_fn)]

use std::cell::RefCell;
use std::sync::OnceLock;

use tauri::{AppHandle, Emitter, Manager};
use windows::core::{w, Interface};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{CreateBitmap, CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Shell::{DefSubclassProc, ITaskbarList3, SetWindowSubclass, TaskbarList, THBF_ENABLED, THBN_CLICKED, THB_FLAGS, THB_ICON, THB_TOOLTIP, THUMBBUTTON};
use windows::Win32::UI::WindowsAndMessaging::{CreateIconIndirect, GetSystemMetrics, RegisterWindowMessageW, HICON, ICONINFO, SM_CXSMICON, WM_COMMAND};

const PREV: u32 = 1;
const PLAY: u32 = 2;
const NEXT: u32 = 3;

static APP: OnceLock<AppHandle> = OnceLock::new();
static CREATED_MSG: OnceLock<u32> = OnceLock::new();

thread_local! {
    // Lives on the window's (main) thread, like the window itself.
    static BAR: RefCell<Option<Bar>> = const { RefCell::new(None) };
}

struct Bar {
    list: ITaskbarList3,
    hwnd: HWND,
    icons: [HICON; 4], // prev, play, pause, next
    playing: bool,
    added: bool,
}

#[derive(Clone, Copy)]
enum Glyph {
    Prev,
    Play,
    Pause,
    Next,
}

/// Is (x, y) — in a 0..1 square — inside the glyph?
fn inside(g: Glyph, x: f32, y: f32) -> bool {
    let tri = |x0: f32, x1: f32, x: f32, y: f32, right: bool| {
        // Isoceles triangle spanning x0..x1, vertical 0.2..0.8, pointing right (or left).
        if !(x0..=x1).contains(&x) {
            return false;
        }
        let t = if right { (x - x0) / (x1 - x0) } else { (x1 - x) / (x1 - x0) };
        (y - 0.5).abs() <= 0.3 * (1.0 - t)
    };
    match g {
        Glyph::Play => tri(0.3, 0.8, x, y, true),
        Glyph::Pause => (0.2..=0.8).contains(&y) && ((0.28..=0.43).contains(&x) || (0.57..=0.72).contains(&x)),
        Glyph::Next => tri(0.22, 0.66, x, y, true) || ((0.68..=0.8).contains(&x) && (0.2..=0.8).contains(&y)),
        Glyph::Prev => tri(0.34, 0.78, x, y, false) || ((0.2..=0.32).contains(&x) && (0.2..=0.8).contains(&y)),
    }
}

/// A white glyph with smooth edges, as an icon of the small-icon size.
unsafe fn make_icon(g: Glyph) -> Option<HICON> {
    let size = GetSystemMetrics(SM_CXSMICON).max(16);
    let mut info = BITMAPINFO::default();
    info.bmiHeader = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: size,
        biHeight: -size, // top-down
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        ..Default::default()
    };
    let mut bits: *mut std::ffi::c_void = std::ptr::null_mut();
    let color = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0).ok()?;
    let pixels = std::slice::from_raw_parts_mut(bits as *mut u32, (size * size) as usize);
    const SS: i32 = 4; // 4x4 samples per pixel for anti-aliasing
    for py in 0..size {
        for px in 0..size {
            let mut hits = 0;
            for sy in 0..SS {
                for sx in 0..SS {
                    let x = (px as f32 + (sx as f32 + 0.5) / SS as f32) / size as f32;
                    let y = (py as f32 + (sy as f32 + 0.5) / SS as f32) / size as f32;
                    hits += inside(g, x, y) as u32;
                }
            }
            let a = hits * 255 / (SS * SS) as u32;
            // Premultiplied BGRA white.
            pixels[(py * size + px) as usize] = (a << 24) | (a << 16) | (a << 8) | a;
        }
    }
    let mask = CreateBitmap(size, size, 1, 1, None);
    let icon = CreateIconIndirect(&ICONINFO { fIcon: true.into(), xHotspot: 0, yHotspot: 0, hbmMask: mask, hbmColor: color }).ok();
    let _ = DeleteObject(HGDIOBJ(color.0));
    let _ = DeleteObject(HGDIOBJ(mask.0));
    icon
}

fn tip(text: &str) -> [u16; 260] {
    let mut out = [0u16; 260];
    for (i, c) in text.encode_utf16().take(259).enumerate() {
        out[i] = c;
    }
    out
}

impl Bar {
    fn buttons(&self) -> [THUMBBUTTON; 3] {
        let b = |id: u32, icon: HICON, text: &str| THUMBBUTTON {
            dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
            iId: id,
            iBitmap: 0,
            hIcon: icon,
            szTip: tip(text),
            dwFlags: THBF_ENABLED,
        };
        [
            b(PREV, self.icons[0], crate::i18n::tr("Предыдущий", "Previous")),
            if self.playing { b(PLAY, self.icons[2], crate::i18n::tr("Пауза", "Pause")) } else { b(PLAY, self.icons[1], crate::i18n::tr("Играть", "Play")) },
            b(NEXT, self.icons[3], crate::i18n::tr("Следующий", "Next")),
        ]
    }

    unsafe fn add(&mut self) {
        // Adding twice fails; after Explorer restarts the buttons must be added again.
        self.added = self.list.ThumbBarAddButtons(self.hwnd, &self.buttons()).is_ok() || self.added;
    }

    unsafe fn refresh(&self) {
        if self.added {
            let _ = self.list.ThumbBarUpdateButtons(self.hwnd, &self.buttons());
        }
    }
}

unsafe extern "system" fn subclass(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize) -> LRESULT {
    if msg == WM_COMMAND && ((wparam.0 >> 16) & 0xffff) as u32 == THBN_CLICKED {
        let action = match (wparam.0 & 0xffff) as u32 {
            PREV => "previous",
            PLAY => "toggle",
            NEXT => "next",
            _ => "",
        };
        if let (false, Some(app)) = (action.is_empty(), APP.get()) {
            let _ = app.emit("media-key", action.to_string());
            return LRESULT(0);
        }
    }
    if Some(&msg) == CREATED_MSG.get() {
        BAR.with(|b| {
            if let Some(bar) = b.borrow_mut().as_mut() {
                bar.added = false;
                bar.add();
            }
        });
    }
    DefSubclassProc(hwnd, msg, wparam, lparam)
}

/// Set up the buttons. Call once at start, on the main thread.
pub fn init(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let Ok(hwnd) = window.hwnd() else { return };
    let _ = APP.set(app.clone());
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let _ = CREATED_MSG.set(RegisterWindowMessageW(w!("TaskbarButtonCreated")));
        let Ok(list) = CoCreateInstance::<_, ITaskbarList3>(&TaskbarList, None, CLSCTX_INPROC_SERVER) else { return };
        if list.HrInit().is_err() {
            return;
        }
        let icons = [Glyph::Prev, Glyph::Play, Glyph::Pause, Glyph::Next].map(|g| make_icon(g).unwrap_or_default());
        let hwnd = HWND(hwnd.0);
        let _ = SetWindowSubclass(hwnd, Some(subclass), 0x50_42, 0);
        let mut bar = Bar { list: list.cast().unwrap_or(list), hwnd, icons, playing: false, added: false };
        // The taskbar button usually exists by now; if not, "TaskbarButtonCreated" adds them later.
        bar.add();
        BAR.with(|b| *b.borrow_mut() = Some(bar));
    }
}

/// Show pause or play on the middle button.
pub fn set_playing(app: &AppHandle, playing: bool) {
    let _ = app.run_on_main_thread(move || {
        BAR.with(|b| {
            if let Some(bar) = b.borrow_mut().as_mut() {
                if bar.playing != playing {
                    bar.playing = playing;
                    unsafe { bar.refresh() };
                }
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glyph_shapes() {
        assert!(inside(Glyph::Play, 0.4, 0.5) && !inside(Glyph::Play, 0.9, 0.5));
        assert!(inside(Glyph::Pause, 0.35, 0.5) && !inside(Glyph::Pause, 0.5, 0.5));
        assert!(inside(Glyph::Next, 0.74, 0.3) && inside(Glyph::Prev, 0.25, 0.3));
    }

    #[test]
    fn icons_are_created() {
        for g in [Glyph::Prev, Glyph::Play, Glyph::Pause, Glyph::Next] {
            let icon = unsafe { make_icon(g) }.expect("icon");
            assert!(!icon.is_invalid());
            unsafe {
                let _ = windows::Win32::UI::WindowsAndMessaging::DestroyIcon(icon);
            }
        }
    }
}
