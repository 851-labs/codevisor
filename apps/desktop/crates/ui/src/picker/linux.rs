use super::Selection;
use crate::x11;
use anyhow::{Context, Result};
use gpui::{AnyWindowHandle, App, AsyncApp, PathPromptOptions, Subscription, Task, Window};
use gtk::{
    FileChooserAction, FileChooserDialog, ResponseType, gdk,
    glib::{
        self,
        translate::{ToGlibPtr, from_glib_full},
    },
    prelude::*,
};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    path::{Path, PathBuf},
    rc::Rc,
};

pub(super) async fn choose(
    cx: &mut AsyncApp,
    owner: Option<AnyWindowHandle>,
    options: PathPromptOptions,
) -> Selection {
    let (title, action) = match (options.files, options.directories) {
        (true, true) => ("Open Files or Folders", FileChooserAction::Open),
        (false, true) => ("Open Folder", FileChooserAction::SelectFolder),
        _ => ("Open File", FileChooserAction::Open),
    };
    let accept = options.prompt.as_deref().unwrap_or("Open");
    let mut dialog = Dialog::new(cx, title, action, accept)?;
    dialog.chooser.set_select_multiple(options.multiple);
    if options.files && options.directories {
        add_mode_switch(&dialog.chooser, options.multiple);
    }
    Ok(dialog
        .accepted(cx, owner)
        .await
        .then(|| dialog.chooser.filenames()))
}

pub(super) async fn save(
    cx: &mut AsyncApp,
    owner: Option<AnyWindowHandle>,
    directory: &Path,
    name: &str,
) -> Selection<PathBuf> {
    let mut dialog = Dialog::new(cx, "Save File", FileChooserAction::Save, "Save")?;
    dialog.chooser.set_do_overwrite_confirmation(true);
    if directory.is_absolute() {
        dialog.chooser.set_current_folder(directory);
    }
    dialog.chooser.set_current_name(name);
    if !dialog.accepted(cx, owner).await {
        return Ok(None);
    }
    let file = dialog
        .chooser
        .filename()
        .context("Choose a local destination")?;
    Ok(Some(file))
}

struct Dialog {
    chooser: FileChooserDialog,
    parent: Option<gdk::Window>,
    pump: Rc<Task<()>>,
}

impl Dialog {
    fn new(
        cx: &mut AsyncApp,
        title: &str,
        action: FileChooserAction,
        accept: &str,
    ) -> Result<Self> {
        let pump = cx
            .update(x11::pump)
            .context("Could not start the GTK file picker")?;
        let dialog = FileChooserDialog::with_buttons(
            Some(title),
            None::<&gtk::Window>,
            action,
            &[
                ("Cancel", ResponseType::Cancel),
                (accept, ResponseType::Accept),
            ],
        );
        dialog.set_modal(true);
        dialog.set_local_only(true);
        dialog.set_default_response(ResponseType::Accept);
        dialog.connect_delete_event(|dialog, _| {
            dialog.response(ResponseType::Cancel);
            glib::Propagation::Stop
        });
        Ok(Self {
            chooser: dialog,
            parent: None,
            pump,
        })
    }

    async fn accepted(&mut self, cx: &mut AsyncApp, owner: Option<AnyWindowHandle>) -> bool {
        let _closed = if let Some(owner) = owner {
            let Ok(subscription) = owner.update(cx, |_, window, cx| self.attach(window, cx)) else {
                return false;
            };
            Some(subscription)
        } else {
            None
        };
        self.chooser.run_future().await == ResponseType::Accept
    }

    fn attach(&mut self, window: &Window, cx: &App) -> Subscription {
        self.parent = x11_parent(window, &self.chooser.display());
        if let Some(parent) = &self.parent {
            self.chooser.realize();
            if let Some(child) = self.chooser.window() {
                child.set_transient_for(parent);
            }
        }
        let id = Window::window_handle(window).window_id();
        let dialog = self.chooser.downgrade();
        cx.on_window_closed(move |_, closed| {
            if closed == id
                && let Some(dialog) = dialog.upgrade()
            {
                dialog.response(ResponseType::Cancel);
            }
        })
    }
}

fn add_mode_switch(dialog: &FileChooserDialog, multiple: bool) {
    let modes = gtk::Box::new(gtk::Orientation::Horizontal, 12);
    let files = gtk::RadioButton::with_label("Files");
    let folders = gtk::RadioButton::with_label_from_widget(&files, "Folders");
    modes.pack_start(&files, false, false, 0);
    modes.pack_start(&folders, false, false, 0);
    dialog.set_extra_widget(&modes);
    modes.show_all();

    let dialog = dialog.downgrade();
    folders.connect_toggled(move |folders| {
        let Some(dialog) = dialog.upgrade() else {
            return;
        };
        dialog.unselect_all();
        dialog.set_action(if folders.is_active() {
            FileChooserAction::SelectFolder
        } else {
            FileChooserAction::Open
        });
        dialog.set_select_multiple(multiple);
    });
}

impl Drop for Dialog {
    fn drop(&mut self) {
        let chooser = self.chooser.clone();
        let display = chooser.display();
        let parent = self.parent.take();
        let pump = self.pump.clone();
        if chooser.is_mapped() {
            chooser.set_modal(false);
            chooser.set_focus(None::<&gtk::Widget>);
            chooser.hide();
        }
        if display.type_().name().contains("X11") {
            display.sync();
        } else {
            display.flush();
        }
        glib::idle_add_local_once(move || {
            unsafe { chooser.destroy() }
            display.flush();
            drop(parent);
            drop(pump);
        });
    }
}

#[link(name = "gdk-3")]
unsafe extern "C" {
    fn gdk_x11_window_foreign_new_for_display(
        display: *mut gdk::ffi::GdkDisplay,
        xid: std::ffi::c_ulong,
    ) -> *mut gdk::ffi::GdkWindow;
}

fn x11_parent(window: &Window, display: &gdk::Display) -> Option<gdk::Window> {
    if !display.type_().name().contains("X11") {
        return None;
    }
    let xid = match HasWindowHandle::window_handle(window).ok()?.as_raw() {
        RawWindowHandle::Xcb(handle) => handle.window.get().into(),
        RawWindowHandle::Xlib(handle) => handle.window,
        _ => return None,
    };
    unsafe {
        from_glib_full(gdk_x11_window_foreign_new_for_display(
            display.to_glib_none().0,
            xid,
        ))
    }
}
