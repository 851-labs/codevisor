use super::DropTarget;
use desktop_core::WorkspaceFile;
use gpui::{App, Task};
use gtk::{
    Invisible,
    gdk::{self, Atom, DragAction, DragContext, DragProtocol},
    prelude::*,
};
use std::{cell::Cell, rc::Rc};

pub(super) struct Offer {
    source: Source,
    pointer: gdk::Device,
    context: DragContext,
    target: DropTarget<gdk::Window>,
    current: Rc<Cell<bool>>,
    released: bool,
    received: Rc<Cell<bool>>,
    _pump: Rc<Task<()>>,
}

struct Source(Invisible);

impl Drop for Source {
    fn drop(&mut self) {
        gtk::selection_remove_all(&self.0);
        unsafe { self.0.destroy() }
    }
}

impl Offer {
    pub(super) fn begin(cx: &mut App) -> Option<Self> {
        let pump = desktop_ui::x11::pump(cx).ok()?;
        let display = gdk::Display::default()?;
        if !display.type_().name().contains("X11") {
            return None;
        }
        let pointer = display.default_seat()?.pointer()?;
        let source = Source(Invisible::new());
        source.0.show();
        let format = Atom::intern("text/uri-list");
        let context = DragContext::drag_begin_for_device(&source.0.window()?, &pointer, &[format])?;
        let selection = Atom::intern("XdndSelection");
        let current = Rc::new(Cell::new(true));
        source.0.connect_selection_clear_event({
            let current = current.clone();
            move |_, _| {
                current.set(false);
                gtk::glib::Propagation::Proceed
            }
        });
        gtk::selection_add_target(&source.0, &selection, &format, 0);
        if !gtk::selection_owner_set(Some(&source.0), &selection, 0) {
            return None;
        }
        Some(Self {
            source,
            pointer,
            context,
            current,
            target: Default::default(),
            released: false,
            received: Rc::default(),
            _pump: pump,
        })
    }

    fn destination(&self) -> Option<(gdk::Window, i32, i32)> {
        let (screen, x, y) = self.pointer.position();
        let (dest, protocol) =
            self.context
                .drag_find_window_for_screen(&self.source.0.window()?, &screen, x, y);
        if protocol != DragProtocol::Xdnd {
            return None;
        }
        Some((dest?, x, y))
    }

    pub(super) fn motion(&mut self) -> bool {
        let Some((window, x, y)) = self.destination() else {
            if self.target.0.take().is_some() {
                self.context.drag_abort(0);
            }
            return false;
        };
        self.context.drag_motion(
            &window,
            DragProtocol::Xdnd,
            x,
            y,
            DragAction::COPY,
            DragAction::COPY,
            0,
        );
        self.target.motion(window);
        self.accepted()
    }

    pub(super) fn accepted(&self) -> bool {
        self.current.get() && self.context.selected_action() == DragAction::COPY
    }

    pub(super) fn current(&self) -> bool {
        self.current.get()
    }

    pub(super) fn take_destination(&mut self) -> bool {
        self.target
            .take_matching(self.destination().map(|(window, _, _)| window))
    }

    pub(super) fn release(&mut self, uri: String, file: WorkspaceFile) {
        let format = Atom::intern("text/uri-list");
        let received = self.received.clone();
        let current = self.current.clone();
        self.source.0.connect_selection_get(move |_, data, _, _| {
            if current.get() && data.target() == format && file.available() {
                data.set(&format, 8, uri.as_bytes());
                received.set(true);
            }
        });
        self.released = true;
        self.context.drop(0);
    }

    pub(super) fn delivered(&self) -> bool {
        self.received.get()
    }
}

impl Drop for Offer {
    fn drop(&mut self) {
        self.current.set(false);
        if !self.released {
            self.context.drag_abort(0);
        }
    }
}
