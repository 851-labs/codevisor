use super::{Glyph, Palette, RefreshWorkspaces};
use desktop_bots::{BotIdentity, BotSidebar};
use gpui::{App, Context, Div, Entity, WeakEntity, Window, canvas, prelude::*};
use std::{cell::Cell, rc::Rc};

pub(super) struct Portraits {
    sidebar: WeakEntity<BotSidebar>,
    pending: Rc<Cell<bool>>,
}

impl Palette {
    fn destinations_changed(&self, sidebar: &BotSidebar) -> bool {
        let mut destinations = sidebar.destinations();
        self.sections.iter().flat_map(|s| &s.choices).any(|choice| {
            let Glyph::Bot(key) = &choice.glyph else {
                return false;
            };
            destinations.next().is_none_or(|bot| {
                bot.identity() != *key
                    || choice.title != bot.name
                    || (!choice.subtitle.is_empty() && choice.subtitle != bot.machine_name)
            })
        }) || destinations.next().is_some()
    }

    pub(crate) fn observe_bots(&mut self, sidebar: &Entity<BotSidebar>, cx: &mut Context<Self>) {
        self.portraits = Some(Portraits {
            sidebar: sidebar.downgrade(),
            pending: Rc::default(),
        });
        cx.observe(sidebar, |this, sidebar, cx| {
            if this.committed() {
                return;
            }
            if this.destinations_changed(sidebar.read(cx)) {
                cx.emit(RefreshWorkspaces);
            } else if this
                .results
                .items
                .iter()
                .any(|item| matches!(item.choice(&this.sections).glyph, Glyph::Bot(_)))
            {
                cx.notify();
            }
        })
        .detach();
    }

    #[cfg(all(
        debug_assertions,
        feature = "ui-frames",
        any(target_os = "macos", target_os = "linux")
    ))]
    pub(crate) fn portraits_ready(&self) -> bool {
        self.portraits.as_ref().is_none_or(|art| !art.pending.get())
    }
}

impl Portraits {
    pub(super) fn begin(&self) {
        self.pending.set(false);
    }

    pub(super) fn avatar(&self, key: &BotIdentity, slot: Div, cx: &App) -> Div {
        let Some(sidebar) = self.sidebar.upgrade() else {
            return slot;
        };
        let avatar = sidebar.read(cx).destination_avatar(key, 18., cx);
        let key = key.clone();
        let pending = self.pending.clone();
        slot.relative()
            .child(avatar)
            .child(visible_request(move |cx| {
                if !sidebar.update(cx, |s, cx| s.load_destination_avatar(&key, cx)) {
                    pending.set(true);
                }
            }))
    }
}

fn visible_request(load: impl FnOnce(&mut App) + 'static) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, _, window: &mut Window, cx| {
            let shown = window
                .content_mask()
                .bounds
                .intersect(&window.visual_viewport_bounds());
            if shown.intersects(&bounds) {
                load(cx);
            }
        },
    )
    .absolute()
    .inset_0()
    .size_full()
}

#[cfg(test)]
mod tests {
    use super::visible_request;
    use gpui::{Context, IntoElement, Render, TestAppContext, Window, div, prelude::*, px};
    use std::{cell::Cell, rc::Rc};

    struct Clip {
        requests: Rc<Cell<u8>>,
        offset: f32,
    }

    impl Render for Clip {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div()
                .relative()
                .overflow_hidden()
                .w(px(80.))
                .h(px(32.))
                .children((0..5).map(|index| {
                    let requests = self.requests.clone();
                    div()
                        .absolute()
                        .left(px(5.))
                        .top(px(index as f32 * 24. + 3. - self.offset))
                        .size(px(18.))
                        .child(visible_request(move |_| {
                            requests.set(requests.get() | (1 << index));
                        }))
                }))
        }
    }

    #[test]
    fn only_visible_portraits_load_including_partial_rows_after_scrolling() {
        let mut app = TestAppContext::single();
        let requests = Rc::new(Cell::new(0));
        let (view, cx) = app.add_window_view(|_, _| Clip {
            requests: requests.clone(),
            offset: 0.,
        });
        cx.update(|window, cx| window.draw(cx).clear(cx));
        assert_eq!(requests.replace(0), 0b00011);
        cx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.offset = 72.;
                cx.notify();
            });
            window.draw(cx).clear(cx);
        });
        assert_eq!(requests.get(), 0b11000);
    }
}
