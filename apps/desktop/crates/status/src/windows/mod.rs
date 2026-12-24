mod popup;

use crate::{
    MenuBarAction, icon,
    menu::Actions,
    taskbar::{self, Event},
};
use anyhow::{Result, bail, ensure};
use gpui::{AsyncApp, Window};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    cell::{Cell, RefCell},
    panic::catch_unwind,
    ptr::{null, null_mut},
    rc::{Rc, Weak},
};
use windows_sys::{
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::{Shell::*, WindowsAndMessaging::*},
    },
    core::{PCWSTR, w},
};

const CLASS: PCWSTR = w!("CodevisorDesktopStatusWindow");

thread_local! {
    static ACTIVE: RefCell<Weak<Registration>> = const { RefCell::new(Weak::new()) };
}

pub(super) struct Tray {
    _registration: Rc<Registration>,
}

impl Tray {
    pub(super) async fn install(_cx: &AsyncApp, actions: Actions) -> Result<Self> {
        let registration = Rc::new(Registration::new(actions)?);
        ACTIVE.set(Rc::downgrade(&registration));
        ensure!(
            registration.add(),
            "Windows could not add the Codevisor tray icon"
        );
        Ok(Self {
            _registration: registration,
        })
    }

    pub(super) fn hide(&self, window: &Window) -> Result<()> {
        let hwnd = native_window(window)?;
        ensure!(
            unsafe { ShowWindowAsync(hwnd, SW_HIDE) } != 0,
            "Windows could not hide the Codevisor window"
        );
        Ok(())
    }

    pub(super) fn show(&self, window: &Window) -> Result<()> {
        let hwnd = native_window(window)?;
        let command = if unsafe { IsIconic(hwnd) } != 0 {
            SW_RESTORE
        } else {
            SW_SHOW
        };
        ensure!(
            unsafe { ShowWindowAsync(hwnd, command) } != 0,
            "Windows could not show the Codevisor window"
        );
        window.activate_window();
        Ok(())
    }
}

fn native_window(window: &Window) -> Result<HWND> {
    let RawWindowHandle::Win32(raw) = HasWindowHandle::window_handle(window)?.as_raw() else {
        bail!("Expected a Win32 window");
    };
    Ok(raw.hwnd.get() as HWND)
}

struct Registration {
    window: Cell<HWND>,
    instance: HINSTANCE,
    icon: Icon,
    taskbar_created: u32,
    actions: Actions,
}

impl Registration {
    fn new(actions: Actions) -> Result<Self> {
        let icon = Icon::new()?;
        let taskbar_created = unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) };
        ensure!(
            taskbar_created != 0,
            "Windows could not register taskbar notifications"
        );
        let instance = unsafe { GetModuleHandleW(null()) };
        ensure!(!instance.is_null(), "Missing application module");
        let class = WNDCLASSW {
            hInstance: instance,
            lpfnWndProc: Some(window_proc),
            lpszClassName: CLASS,
            ..Default::default()
        };
        ensure!(
            unsafe { RegisterClassW(&class) } != 0,
            "Windows could not register the tray window class"
        );
        let window = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW,
                CLASS,
                null(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                null_mut(),
                null_mut(),
                instance,
                null(),
            )
        };
        if window.is_null() {
            unsafe { UnregisterClassW(CLASS, instance) };
            bail!("Windows could not create the tray window");
        }
        Ok(Self {
            window: Cell::new(window),
            instance,
            icon,
            taskbar_created,
            actions,
        })
    }

    fn data(&self) -> NOTIFYICONDATAW {
        taskbar::data(self.window.get(), self.icon.0)
    }

    fn add(&self) -> bool {
        let data = self.data();
        unsafe {
            (Shell_NotifyIconW(NIM_ADD, &data) != 0 || Shell_NotifyIconW(NIM_MODIFY, &data) != 0)
                && Shell_NotifyIconW(NIM_SETVERSION, &data) != 0
        }
    }

    fn handle(&self, message: u32, wparam: WPARAM, lparam: LPARAM) -> Option<LRESULT> {
        if message == self.taskbar_created {
            if !self.add() {
                self.actions.close();
            }
            return Some(0);
        }
        match message {
            WM_DESTROY => {
                self.window.set(null_mut());
                self.actions.close();
                None
            }
            WM_CLOSE => Some(0),
            _ => {
                match taskbar::decode(message, wparam, lparam)? {
                    Event::Open => self.actions.send(MenuBarAction::Open),
                    Event::Menu { x, y } => {
                        let id = popup::show(self.window.get(), POINT { x, y });
                        unsafe { Shell_NotifyIconW(NIM_SETFOCUS, &self.data()) };
                        self.actions.select(id);
                    }
                }
                Some(0)
            }
        }
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        unsafe {
            if !self.window.get().is_null() {
                Shell_NotifyIconW(NIM_DELETE, &self.data());
                DestroyWindow(self.window.get());
            }
            UnregisterClassW(CLASS, self.instance);
        }
    }
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let handled = catch_unwind(|| {
        let registration = ACTIVE.try_with(|active| active.borrow().upgrade()).ok()??;
        if registration.window.get() != hwnd {
            return None;
        }
        registration.handle(message, wparam, lparam)
    });
    handled
        .ok()
        .flatten()
        .unwrap_or_else(|| unsafe { DefWindowProcW(hwnd, message, wparam, lparam) })
}

struct Icon(HICON);

impl Icon {
    fn new() -> Result<Self> {
        let size = unsafe { GetSystemMetrics(SM_CXSMICON) };
        let png = icon::Mark::load()?.tile(size.try_into()?)?.encode_png()?;
        let icon = unsafe {
            CreateIconFromResourceEx(
                png.as_ptr(),
                png.len().try_into()?,
                1,
                0x0003_0000,
                size,
                size,
                LR_DEFAULTCOLOR,
            )
        };
        ensure!(!icon.is_null(), "Windows could not load the Codevisor mark");
        Ok(Self(icon))
    }
}

impl Drop for Icon {
    fn drop(&mut self) {
        unsafe { DestroyIcon(self.0) };
    }
}
