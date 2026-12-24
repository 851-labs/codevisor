use crate::TranscriptPane;
use desktop_media::preview::{Kind, Viewer};
use desktop_ui::{column, muted};
use gpui::{Anchor, AnyElement, Context, Entity, prelude::*, px};
use gpui_component::{
    button::{Button, ButtonVariants},
    popover::Popover,
};

pub(super) fn picker(
    button: Button,
    media: &Entity<Viewer>,
    cx: &Context<TranscriptPane>,
) -> AnyElement {
    let id = media.entity_id();
    let view = media.downgrade();
    let source = view.clone();
    let owner = cx.weak_entity();
    Popover::new(("markup-pages", id))
        .anchor(Anchor::TopRight)
        .trigger(button)
        .on_open_change(cx.listener(move |pane, open: &bool, window, cx| {
            if *open
                && let Some(media) = view.upgrade()
                && let [page] = media.read(cx).visible_pdf_pages().as_slice()
            {
                pane.start_markup(id, Kind::Pdf, Some(*page), window, cx);
            }
        }))
        .content(move |_, _, cx| {
            let pages = source
                .upgrade()
                .map(|media| media.read(cx).visible_pdf_pages())
                .unwrap_or_default();
            column()
                .id("visible-pdf-pages")
                .max_h(px(280.))
                .min_w(px(112.))
                .overflow_y_scroll()
                .when(pages.is_empty(), |picker| {
                    picker.child(muted("No visible page", cx))
                })
                .children(pages.into_iter().map(|page| {
                    let owner = owner.clone();
                    Button::new(("markup-page", page as usize))
                        .ghost()
                        .flex_none()
                        .label(format!("Page {}", page + 1))
                        .on_click(move |_, window, cx| {
                            let _ = owner.update(cx, |pane, cx| {
                                pane.start_markup(id, Kind::Pdf, Some(page), window, cx);
                            });
                        })
                }))
        })
        .into_any_element()
}
