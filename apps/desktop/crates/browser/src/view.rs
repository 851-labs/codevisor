use crate::{BrowserPane, Phase, commands::Command};
use desktop_ui::{column, icon, row};
use gpui::{Context, IntoElement, Render, Window, div, prelude::*, px};
use gpui_component::{ActiveTheme, Sizable, button::Button, spinner::Spinner};
use gpui_kit_assets::IconName;
use std::{cell::Cell, rc::Rc, time::Instant};

struct Presence(Rc<Cell<Option<Instant>>>);

impl Drop for Presence {
    fn drop(&mut self) {
        self.0.set(Some(Instant::now()));
    }
}

impl Render for BrowserPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        window.use_keyed_state(("browser-presence", cx.entity_id()), cx, |_, _| {
            Presence(self.hidden.clone())
        });
        if let Some(hidden) = self.hidden.take() {
            self.activate(hidden.elapsed(), cx);
        }

        let mut root = column()
            .size_full()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .track_focus(&self.focus)
            .text_size(px(13.))
            .text_color(cx.theme().foreground)
            .bg(cx.theme().background);
        if let Some(c) = &self.controls {
            root = root
                .key_context("BrowserPane")
                .capture_key_down(cx.listener(Self::key_down))
                .on_action(cx.listener(|this, command: &Command, window, cx| {
                    this.command(*command, window, cx);
                    cx.stop_propagation();
                }))
                .child(self.toolbar(c, cx));
        }
        let mut stage = column()
            .relative()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .w_full()
            .overflow_hidden();
        let overlays = self.overlays(cx).into_any_element();
        // WebView2 is an HWND above the GPUI surface. Reserve room for
        // controls on Windows so it cannot intercept their clicks.
        if !cfg!(target_os = "macos") {
            stage = stage.child(overlays);
            stage = stage.child(self.content(cx));
        } else {
            stage = stage.child(self.content(cx)).child(overlays);
        }
        root.child(stage)
    }
}

impl BrowserPane {
    fn content(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let container = column()
            .relative()
            .flex_1()
            .size_full()
            .min_h_0()
            .min_w_0()
            .overflow_hidden()
            .items_center()
            .justify_center();
        match &self.phase {
            Phase::Opening | Phase::Showing => {
                let spinner = matches!(self.phase, Phase::Opening)
                    || self.plugin.is_some() && self.page.loading;
                container
                    .when_some(self.session.as_ref(), |d, session| {
                        d.child(session.view.element(cx))
                    })
                    .when(spinner, |d| {
                        d.child(
                            row()
                                .absolute()
                                .inset_0()
                                .bg(cx.theme().background)
                                .justify_center()
                                .occlude()
                                .child(Spinner::new().small()),
                        )
                    })
            }
            Phase::Stopped => {
                container.child(
                    Button::new("browser-reload")
                        .label("Reload")
                        .small()
                        .on_click(cx.listener(|pane, _, window, cx| {
                            pane.command(Command::Reload, window, cx)
                        })),
                )
            }
            Phase::Closed => container.child(
                div()
                    .text_color(cx.theme().muted_foreground)
                    .child("App closed"),
            ),
            Phase::Failed(error) => {
                let plugin = self.plugin.is_some();
                let glyph = if plugin {
                    IconName::Puzzle
                } else {
                    IconName::Globe
                };
                let label = if plugin { "Retry" } else { "Try Again" };
                container
                    .p(px(24.))
                    .gap(px(12.))
                    .text_center()
                    .child(
                        div()
                            .text_color(cx.theme().muted_foreground)
                            .child(icon(glyph, 26.)),
                    )
                    .child(
                        div()
                            .font_weight(gpui::FontWeight::MEDIUM)
                            .child(error.title),
                    )
                    .child(
                        div()
                            .max_w(px(420.))
                            .text_size(px(12.))
                            .text_color(cx.theme().muted_foreground)
                            .child(error.detail.clone()),
                    )
                    .child(
                        row()
                            .gap(px(8.))
                            .when(!plugin && self.page.back, |d| {
                                d.child(
                                    Button::new("browser-back")
                                        .label("Go Back")
                                        .small()
                                        .on_click(cx.listener(|pane, _, window, cx| {
                                            pane.command(Command::Back, window, cx)
                                        })),
                                )
                            })
                            .child(Button::new("browser-retry").label(label).small().on_click(
                                cx.listener(|pane, _, window, cx| {
                                    pane.start(false, false, window, cx)
                                }),
                            )),
                    )
            }
        }
    }

    fn overlays(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let layer = column()
            .w_full()
            .flex_none()
            .items_end()
            .gap(px(6.))
            .when(cfg!(target_os = "macos"), |d| d.absolute().top_0().left_0());
        let Some(c) = &self.controls else {
            return layer;
        };
        if c.editing && !c.suggestions.items.is_empty() {
            return layer.child(
                row()
                    .w_full()
                    .justify_center()
                    .pl(px(86.))
                    .pr(px(51.))
                    .pt(px(3.))
                    .child(self.completions(c, cx)),
            );
        }
        layer
            .when(c.find.visible || c.zoom_popover.is_some(), |d| {
                d.pt(px(12.))
                    .px(px(16.))
                    .when(!cfg!(target_os = "macos"), |d| d.pb(px(8.)))
            })
            .when(c.find.visible, |d| d.child(self.find_bar(c, cx)))
            .when(c.zoom_popover.is_some(), |d| d.child(self.zoom_bar(cx)))
    }
}
