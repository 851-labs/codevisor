use crate::{BrowserPane, Phase, ToolbarHost, commands::Command};
use desktop_ui::{Spinner, column, icon, row};
use gpui::{Context, IntoElement, Render, Window, div, prelude::*, px};
use gpui_component::{ActiveTheme, Disableable, Sizable, button::Button};
use gpui_kit_assets::IconName;

impl BrowserPane {
    pub(super) fn commands(element: gpui::Div, cx: &Context<Self>) -> gpui::Div {
        element
            .key_context("BrowserPane")
            .capture_key_down(cx.listener(Self::key_down))
            .on_action(cx.listener(|this, command: &Command, window, cx| {
                this.command(*command, window, cx);
                cx.stop_propagation();
            }))
    }

    fn set_presentation(&mut self, host: ToolbarHost, covered: bool, cx: &mut Context<Self>) {
        if self.toolbar_host != host || self.covered != covered {
            self.toolbar_host = host;
            self.covered = covered;
            cx.notify();
        }
    }

    pub fn use_inline_toolbar(&mut self, covered: bool, cx: &mut Context<Self>) {
        self.set_presentation(ToolbarHost::Inline, covered, cx);
    }

    pub fn use_floating_toolbar(&mut self, covered: bool, cx: &mut Context<Self>) {
        self.set_presentation(ToolbarHost::Floating, covered, cx);
    }

    pub fn present(
        &mut self,
        titlebar: Option<crate::Titlebar>,
        covered: bool,
        cx: &mut Context<Self>,
    ) -> Option<gpui::AnyElement> {
        self.set_presentation(ToolbarHost::Titlebar, covered, cx);
        let toolbar = self
            .toolbar(self.controls.as_ref()?, Some(titlebar?), cx)
            .into_any_element();
        Some(
            Self::commands(div().w_full().flex_none(), cx)
                .child(toolbar)
                .into_any_element(),
        )
    }
}

impl Render for BrowserPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.move_to_window(window, cx);
        window.use_keyed_state(("browser-presence", cx.entity_id()), cx, |_, _| {
            self.visibility.mount()
        });
        let hidden = self.visibility.reveal();
        if matches!(self.phase, Phase::Dormant) {
            self.start(crate::Start::Load, window, cx);
        } else if let Some(hidden) = hidden {
            self.retention.invalidate();
            if let Some(c) = &mut self.controls {
                c.zoom_popover = None;
            }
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
        if let Some(c) = &mut self.controls {
            let downloads = c.downloads.read(cx);
            if downloads.is_empty() {
                c.show_downloads = false;
            } else if downloads.take_presentation() {
                c.zoom_popover = None;
                c.show_downloads = true;
            }
        }
        if let Some(c) = &self.controls {
            root = Self::commands(root, cx)
                .when(self.toolbar_host == ToolbarHost::Inline, |root| {
                    root.child(self.toolbar(c, None, cx))
                });
            if let Some(viewport) = &c.viewport {
                root = root.child(viewport.controls(cx));
            }
        }
        let mut stage = column()
            .relative()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .w_full()
            .overflow_hidden();
        let overlays = self.overlays(cx);
        if cfg!(target_os = "macos") && !self.controls.as_ref().is_some_and(|c| c.find.visible) {
            stage = stage
                .child(self.content(cx))
                .child(overlays.absolute().top_0().left_0());
        } else {
            stage = stage.child(overlays).child(self.content(cx));
        }
        self.plugin_card(root, stage, cx)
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
            Phase::Opening | Phase::Showing | Phase::Dormant => {
                let spinner = matches!(self.phase, Phase::Opening)
                    || self.plugin.is_some() && self.page.loading;
                container
                    .when_some(
                        self.session.as_ref().filter(|_| !self.covered),
                        |d, session| {
                            let native = session
                                .view
                                .element(cx, std::rc::Rc::downgrade(&session.host));
                            if let Some(viewport) = self.viewport() {
                                d.bg(cx.theme().muted)
                                    .child(viewport.frame(native, session, cx))
                            } else {
                                d.child(native)
                            }
                        },
                    )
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
                        .disabled(!self.can_execute(Command::Reload))
                        .small()
                        .on_click(cx.listener(|pane, _, window, cx| {
                            pane.command(Command::Reload, window, cx)
                        })),
                )
            }
            Phase::Closed => container
                .gap(px(8.))
                .child(
                    div()
                        .text_color(cx.theme().muted_foreground)
                        .child("App closed"),
                )
                .when(
                    self.plugin_display()
                        .is_some_and(|app| app.mode == crate::PluginDisplayMode::Inline),
                    |d| {
                        d.child(
                            Button::new("plugin-reopen")
                                .label("Reopen")
                                .small()
                                .on_click(cx.listener(|pane, _, window, cx| {
                                    pane.start(crate::Start::Load, window, cx)
                                })),
                        )
                    },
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
                            .when(self.can_execute(Command::Back), |d| {
                                d.child(
                                    Button::new("browser-back")
                                        .label("Go Back")
                                        .small()
                                        .on_click(cx.listener(|pane, _, window, cx| {
                                            pane.command(Command::Back, window, cx)
                                        })),
                                )
                            })
                            .child(
                                Button::new("browser-retry")
                                    .label(label)
                                    .small()
                                    .disabled(!plugin && !self.can_execute(Command::Reload))
                                    .on_click(cx.listener(|pane, _, window, cx| {
                                        if pane.plugin.is_some() {
                                            pane.start(crate::Start::Load, window, cx)
                                        } else {
                                            pane.command(Command::Reload, window, cx)
                                        }
                                    })),
                            ),
                    )
            }
        }
    }

    fn overlays(&self, cx: &mut Context<Self>) -> gpui::Div {
        let layer = column().w_full().flex_none().items_end().gap(px(6.));
        let Some(c) = &self.controls else {
            return layer;
        };
        let floating = self.toolbar_host == ToolbarHost::Floating;
        if c.show_downloads && !c.downloads.read(cx).is_empty() {
            return layer.child(
                row()
                    .w_full()
                    .when(floating, |d| d.px(px(6.)))
                    .when(!floating, |d| d.pl(px(86.)).pr(px(51.)))
                    .pt(px(4.))
                    .justify_center()
                    .child(
                        row()
                            .w_full()
                            .max_w(px(762.))
                            .justify_end()
                            .child(self.downloads_list(c, cx)),
                    ),
            );
        }
        if c.editing && !c.suggestions.items.is_empty() {
            return layer.child(
                row()
                    .w_full()
                    .justify_center()
                    .when(floating, |d| d.px(px(6.)))
                    .when(!floating, |d| {
                        let right = if c.downloads.read(cx).is_empty() {
                            51.
                        } else {
                            93.
                        };
                        d.pl(px(86.)).pr(px(right))
                    })
                    .pt(px(3.))
                    .child(self.completions(c, cx)),
            );
        }
        layer
            .when(c.find.visible || c.zoom_popover.is_some(), |d| {
                d.pt(px(12.))
                    .px(px(16.))
                    .when(c.find.visible || !cfg!(target_os = "macos"), |d| {
                        d.pb(px(8.))
                    })
            })
            .when(c.find.visible, |d| d.child(self.find_bar(c, cx)))
            .when(c.zoom_popover.is_some(), |d| d.child(self.zoom_bar(cx)))
    }
}
