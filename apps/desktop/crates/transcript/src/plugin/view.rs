use super::{PluginApp, PluginAppRequest, PluginPlacement, PluginTab};
use crate::{DismissLivePreview, TranscriptPane};
use desktop_browser::{BrowserPane, PluginDisplayMode};
use desktop_ui::{column, icon, row};
use gpui::{AnyElement, Context, Div, Entity, MouseButton, Window, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
};
use gpui_kit_assets::IconName;

use PluginDisplayMode::{Fullscreen, Inline, Pip};

impl TranscriptPane {
    pub(super) fn bot_conversation(&self) -> bool {
        self.conversation.is_some()
    }

    pub fn plugin_obscured(&self) -> bool {
        self.has_open_bot_thread()
            || self.media.viewer.is_some()
            || self.media.menu_open()
            || self.search.open
    }

    pub(super) fn inline_suspended(&self) -> bool {
        self.plugins.live_preview || self.plugin_pip_visible()
    }

    pub(crate) fn plugin_overlay(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Entity<BrowserPane>> {
        if self.client.is_worktree_preview() || self.plugins.covered || self.plugin_obscured() {
            return None;
        }
        let app = self.plugins.registry.pip()?.app.clone();
        let Some(client) = self.plugins.client(&app, &self.client, cx) else {
            self.plugins.suspend(&app);
            self.plugins.registry.show(&app, Inline);
            self.remeasure_apps(cx);
            return None;
        };
        let page = self.mount_plugin(&app, client, Pip, window, cx);
        page.browser
            .update(cx, |browser, cx| browser.use_inline_toolbar(false, cx));
        Some(page.browser.clone())
    }

    pub(crate) fn plugin_card(
        &mut self,
        index: usize,
        app: &PluginApp,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let card = column()
            .id("plugin-app")
            .w_full()
            .min_w_0()
            .aria_label(app.server_name.clone())
            .when(self.bot_conversation(), |card| {
                card.max_w(px(600.)).pr(px(40.))
            })
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());
        if self.client.is_worktree_preview() {
            return card.child(preview_label(app, cx)).into_any_element();
        }
        let Some(entry) = self.plugins.registry.card(app, index).cloned() else {
            return card.child(app_label(app, cx)).into_any_element();
        };
        let content = match entry.mode {
            Inline if self.inline_suspended() => app_label(&entry.app, cx).child(
                action("Show Here").on_click(cx.listener(|pane, _, window, cx| {
                    if pane.plugins.live_preview {
                        cx.emit(DismissLivePreview);
                    } else {
                        pane.dismiss_plugin_pip(window, cx);
                    }
                })),
            ),
            Inline => self.inline_app(&entry.app, window, cx),
            Pip => self.pip_placeholder(entry.app, cx),
            Fullscreen => self.tab_placeholder(entry.tab, cx),
        };
        card.child(content).into_any_element()
    }

    fn inline_app(&mut self, app: &PluginApp, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let Some(client) = self.plugins.client(app, &self.client, cx) else {
            self.plugins.suspend(app);
            return placeholder(IconName::Puzzle, "This app’s machine is unavailable.", cx);
        };
        let covered = self.plugins.covered || self.plugin_obscured();
        let page = self.mount_plugin(app, client, Inline, window, cx);
        page.browser
            .update(cx, |browser, cx| browser.use_inline_toolbar(covered, cx));
        let visible = page.visible.clone();
        column()
            .w_full()
            .min_w_0()
            .child(page.browser.clone())
            .on_children_prepainted(move |bounds, window, _| {
                visible.set(
                    bounds
                        .first()
                        .is_some_and(|b| !b.intersect(&window.content_mask().bounds).is_empty()),
                );
            })
    }

    fn pip_placeholder(&self, app: PluginApp, cx: &Context<Self>) -> Div {
        placeholder(
            IconName::PictureInPicture2,
            "Showing in picture in picture.",
            cx,
        )
        .child(
            action("Show Here").on_click(cx.listener(move |pane, _, window, cx| {
                if pane
                    .plugins
                    .registry
                    .get(&app)
                    .is_some_and(|entry| entry.mode == Pip)
                {
                    pane.dismiss_plugin_pip(window, cx);
                }
            })),
        )
    }

    fn tab_placeholder(&self, tab: Option<PluginTab>, cx: &Context<Self>) -> Div {
        let Some(tab) = tab else {
            return placeholder(IconName::Maximize2, "Opening app…", cx);
        };
        let (icon, label, reveal) = match tab.placement {
            PluginPlacement::Tab => (IconName::Maximize2, "Open in its own tab.", "Show Tab"),
            PluginPlacement::Split => (IconName::PanelRight, "Open beside the chat.", "Show"),
            PluginPlacement::Floating => (
                IconName::PictureInPicture2,
                "Open in a floating pane.",
                "Show",
            ),
        };
        let host = cx.weak_entity();
        placeholder(icon, label, cx).child(action(reveal).on_click(move |_, window, cx| {
            let Some(pane) = host.upgrade() else { return };
            let pane = pane.read(cx);
            if !pane.plugin_obscured()
                && !pane.plugins.covered
                && pane.bound_plugin_tab(&tab)
                && let Some(handler) = pane.plugins.host.clone()
            {
                (handler.open)(PluginAppRequest::Reveal(tab.clone()), window, cx);
            }
        }))
    }
}

fn preview_label(app: &PluginApp, cx: &gpui::App) -> Div {
    let label = if app.tool_name.is_empty() {
        "Interactive plugin".to_owned()
    } else {
        format!("Interactive plugin · {}", app.tool_name)
    };
    column()
        .w_full()
        .h(px(80.))
        .px(px(11.))
        .pt(px(12.))
        .line_height(px(16.))
        .gap(px(4.))
        .rounded(px(8.))
        .bg(crate::render::inset_surface(cx))
        .border_1()
        .border_color(desktop_ui::material::label(cx).opacity(0.1))
        .text_color(desktop_ui::material::label(cx))
        .child(
            div()
                .truncate()
                .text_size(px(14.))
                .font_weight(gpui::FontWeight::BOLD)
                .child(app.server_name.clone()),
        )
        .child(
            div()
                .truncate()
                .text_size(px(12.))
                .text_color(desktop_ui::material::label(cx).opacity(0.7))
                .child(label),
        )
}

fn app_label(app: &PluginApp, cx: &gpui::App) -> Div {
    let label = if app.tool_name.is_empty() {
        app.server_name.clone()
    } else {
        format!("{} · {}", app.server_name, app.tool_name)
    };
    placeholder(IconName::Puzzle, label, cx)
}

fn action(title: &'static str) -> Button {
    Button::new("plugin-action").label(title).small().ghost()
}

fn placeholder(glyph: IconName, label: impl Into<gpui::SharedString>, cx: &gpui::App) -> Div {
    row()
        .w_full()
        .min_w_0()
        .gap(px(8.))
        .px(px(12.))
        .py(px(10.))
        .bg(cx.theme().muted)
        .rounded(px(8.))
        .border_1()
        .border_color(cx.theme().border)
        .text_size(px(12.))
        .text_color(cx.theme().muted_foreground)
        .child(icon(glyph, 14.))
        .child(div().min_w_0().flex_1().child(label.into()))
}
