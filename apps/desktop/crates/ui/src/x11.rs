use anyhow::{Context, Result, ensure};
use gpui::{AnyWindowHandle, App, Global, Task, Window};
use gtk::{
    gdk,
    glib::{
        self,
        translate::{ToGlibPtr, from_glib_full},
    },
    prelude::*,
};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
    time::Duration,
};

#[link(name = "gdk-3")]
unsafe extern "C" {
    fn gdk_x11_window_foreign_new_for_display(
        display: *mut gdk::ffi::GdkDisplay,
        xid: std::ffi::c_ulong,
    ) -> *mut gdk::ffi::GdkWindow;
}

pub fn windowing() -> gpui::WindowingRequest {
    let mut environment = gpui::GraphicalEnvironment::detect();
    if prefer_x11(
        environment.x11_display.as_deref(),
        std::env::var("GDK_BACKEND").ok().as_deref(),
    ) {
        environment.wayland_display = None;
        unsafe {
            gdk::ffi::gdk_set_allowed_backends(c"x11".as_ptr());
        }
    }
    gpui::WindowingRequest::Windowed(environment)
}

fn prefer_x11(display: Option<&std::ffi::OsStr>, override_backend: Option<&str>) -> bool {
    display.is_some_and(|value| !value.is_empty())
        && matches!(
            override_backend
                .and_then(|s| s.split(',').next())
                .map(str::trim),
            None | Some("" | "*" | "x11")
        )
}

#[derive(Default)]
struct Registry {
    pump: Weak<Task<()>>,
    children: Vec<Weak<Child>>,
}

impl Global for Registry {}

pub fn pump(cx: &mut App) -> Result<Rc<Task<()>>> {
    if let Some(task) = cx.default_global::<Registry>().pump.upgrade() {
        return Ok(task);
    }
    gtk::init()?;
    let task = Rc::new(cx.spawn(async move |cx| {
        loop {
            let main = glib::MainContext::default();
            for _ in 0..16 {
                if !main.iteration(false) {
                    break;
                }
            }
            cx.background_executor()
                .timer(Duration::from_millis(10))
                .await;
        }
    }));
    cx.global_mut::<Registry>().pump = Rc::downgrade(&task);
    Ok(task)
}

pub(crate) fn window_id(window: &Window) -> Result<std::ffi::c_ulong> {
    let handle = HasWindowHandle::window_handle(window)
        .map_err(|_| anyhow::anyhow!("Missing window handle"))?;
    Ok(match handle.as_raw() {
        RawWindowHandle::Xcb(h) => h.window.get().into(),
        RawWindowHandle::Xlib(h) => h.window,
        _ => anyhow::bail!("An X11 window is required"),
    })
}

pub(crate) fn parent_window(xid: std::ffi::c_ulong, display: &gdk::Display) -> Result<gdk::Window> {
    ensure!(
        display.type_().name().contains("X11"),
        "Missing X11 display"
    );
    let parent: Option<gdk::Window> = unsafe {
        from_glib_full(gdk_x11_window_foreign_new_for_display(
            display.to_glib_none().0,
            xid,
        ))
    };
    parent.context("Missing X11 parent")
}

pub struct Child {
    pub host: Rc<gtk::Window>,
    parent: RefCell<Option<(AnyWindowHandle, gdk::Window)>>,
    _pump: Rc<Task<()>>,
}

impl Child {
    pub fn new(widget: &impl IsA<gtk::Widget>, window: &Window, cx: &mut App) -> Result<Rc<Self>> {
        let host = Rc::new(gtk::Window::new(gtk::WindowType::Popup));
        host.set_decorated(false);
        host.set_focus_on_map(false);
        host.add(widget);
        host.realize();
        let child = Rc::new(Self {
            host,
            parent: RefCell::default(),
            _pump: pump(cx)?,
        });
        child.attach(window)?;
        let registry = cx.default_global::<Registry>();
        registry.children.retain(|item| item.strong_count() > 0);
        registry.children.push(Rc::downgrade(&child));
        Ok(child)
    }

    pub fn attach(&self, window: &Window) -> Result<()> {
        let display = self.host.display();
        let parent = parent_window(window_id(window)?, &display)?;
        let child = self.host.window().context("Missing X11 child")?;
        self.host.hide();
        child.reparent(&parent, 0, 0);
        display.sync();
        self.parent
            .replace(Some((Window::window_handle(window), parent)));
        Ok(())
    }

    pub fn focus_parent(&self) {
        if let Some((_, parent)) = self.parent.borrow().as_ref() {
            parent.focus(0);
        }
    }

    fn detach(&self) {
        if self.parent.take().is_some() {
            self.host.hide();
            self.host.unrealize();
            self.host.display().sync();
        }
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        self.detach();
        self.host.close();
    }
}

pub(super) fn release(window: &Window, cx: &App) {
    let Some(registry) = cx.try_global::<Registry>() else {
        return;
    };
    let host = Window::window_handle(window);
    for child in registry.children.iter().filter_map(Weak::upgrade) {
        if child
            .parent
            .borrow()
            .as_ref()
            .is_some_and(|(handle, _)| *handle == host)
        {
            child.detach();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::prefer_x11;
    use std::ffi::OsStr;

    #[test]
    fn use_the_same_x11_display_for_embedded_web_views_on_wayland_desktops() {
        let display = Some(OsStr::new(":0"));
        assert!(prefer_x11(display, None));
        assert!(prefer_x11(display, Some("x11,wayland")));
        assert!(prefer_x11(display, Some("*")));
        assert!(!prefer_x11(display, Some("wayland,x11")));
        assert!(!prefer_x11(None, None));
        assert!(!prefer_x11(Some(OsStr::new("")), Some("x11")));
    }
}
