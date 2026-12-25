use super::{Kind, Viewer};
#[path = "player.rs"]
mod player;
pub(super) use super::local::File;
use crate::widgets::button;
use anyhow::Result;
use desktop_ui::column;
use gpui::{AnyElement, App, Context, Window, prelude::*};
pub use player::Capture;
pub(super) use player::Staged;
use std::rc::Rc;

#[cfg(any(target_os = "windows", target_os = "linux"))]
mod embedded {
    #[cfg(target_os = "linux")]
    pub(super) use super::linux::Child;
    #[cfg(target_os = "windows")]
    pub(super) use super::windows::Child;
    use super::*;
    use gpui::canvas;
    use std::rc::Weak;

    pub(in crate::preview) struct Surface(pub(super) Rc<Child>);

    struct Visible(Weak<Child>);
    impl Drop for Visible {
        fn drop(&mut self) {
            if let Some(view) = self.0.upgrade() {
                view.hide();
            }
        }
    }

    impl Surface {
        pub fn new(file: &File, window: &mut Window, cx: &mut App) -> Option<Self> {
            Child::new(file, window, cx)
                .ok()
                .map(|child| Self(Rc::new(child)))
        }

        pub fn element(&self) -> AnyElement {
            let child = Rc::downgrade(&self.0);
            canvas(
                |_, _, _| (),
                move |bounds, _, window, cx| {
                    let bounds = bounds.intersect(&window.content_mask().bounds);
                    let Some(view) = child.upgrade() else { return };
                    if bounds.is_empty() {
                        view.hide();
                        return;
                    }
                    window.use_keyed_state(
                        ("inspector-preview", Rc::as_ptr(&view) as usize),
                        cx,
                        |_, _| Visible(child.clone()),
                    );
                    view.place(bounds, window.scale_factor());
                },
            )
            .size_full()
            .into_any_element()
        }
    }
}

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod linux;
#[cfg(target_os = "windows")]
#[path = "windows.rs"]
mod windows;
#[cfg(target_os = "windows")]
pub(super) use embedded::Surface as PdfSurface;

#[cfg(any(target_os = "windows", target_os = "linux"))]
const PAUSE: &str = "document.querySelector('video,audio')?.pause()";

pub(super) struct View {
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    player: Option<player::Player>,
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    surface: Option<embedded::Surface>,
    file: Rc<File>,
    kind: Kind,
}

impl View {
    pub fn new(
        file: File,
        kind: Kind,
        window: &mut Window,
        cx: &mut Context<Viewer>,
    ) -> Result<Self> {
        #[cfg(any(target_os = "windows", target_os = "linux"))]
        let surface = (kind != Kind::QuickLook)
            .then(|| embedded::Surface::new(&file, window, cx))
            .flatten();
        Ok(Self {
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            player: surface
                .as_ref()
                .filter(|_| kind == Kind::Video)
                .map(|s| player::Player::new(Rc::downgrade(&s.0), cx)),
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            surface,
            file: Rc::new(file),
            kind,
        })
    }

    pub fn can_capture(&self) -> bool {
        #[cfg(any(target_os = "windows", target_os = "linux"))]
        return self.player.as_ref().is_some_and(player::Player::ready);
        #[cfg(not(any(target_os = "windows", target_os = "linux")))]
        false
    }

    pub fn element(&self, cx: &App) -> AnyElement {
        let file = self.file.clone();
        let label = match self.kind {
            Kind::Audio | Kind::Video => "Play in System Player",
            _ => "Open in System Viewer",
        };
        let body = column().size_full().items_center().justify_center();
        #[cfg(any(target_os = "windows", target_os = "linux"))]
        let body = body.when_some(self.surface.as_ref(), |body, surface| {
            body.child(
                gpui::div()
                    .w_full()
                    .flex_1()
                    .min_h_0()
                    .child(surface.element()),
            )
        });
        let body = body.child(
            gpui::div().flex_shrink_0().py(gpui::px(5.)).child(
                button("open", label, true, cx)
                    .on_click(move |_, _, cx| cx.open_with_system(&file.path)),
            ),
        );
        body.into_any_element()
    }
}
