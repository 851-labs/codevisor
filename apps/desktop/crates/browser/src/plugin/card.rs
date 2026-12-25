use super::{PluginDisplay, PluginDisplayMode};
use crate::pip::{Content, Floating, HEADER, Placement, control};
use crate::{BrowserPane, Phase};
use desktop_ui::{Activate, row};
use gpui::{Context, Div, div, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

impl Floating for BrowserPane {
    fn placement(&self) -> &Placement {
        &self.placement
    }

    fn placement_mut(&mut self) -> &mut Placement {
        &mut self.placement
    }

    fn content_size(&self) -> Content {
        Content::Plugin(self.plugin_display().map_or(240, |display| display.height))
    }
}

impl BrowserPane {
    pub(crate) fn plugin_card(&self, root: Div, stage: Div, cx: &Context<Self>) -> Div {
        use PluginDisplayMode::*;
        let Some(display) = self.plugin_display() else {
            return root.child(stage);
        };
        if matches!(self.phase, Phase::Closed) {
            return match display.mode {
                Inline => root.flex_none().h(px(80.)).child(stage),
                Pip => div(),
                Fullscreen => root.child(stage),
            };
        }
        if display.mode == Pip {
            let card = root
                .rounded(px(12.))
                .shadow_lg()
                .border_1()
                .border_color(cx.theme().border)
                .child(self.pip_header(self.display_controls(display, cx), cx))
                .child(self.pip_body(stage.h_full(), cx));
            return self.pip_overlay(card, cx);
        }
        let interactive = self.handler.is_some();
        root.when(interactive, |d| d.child(self.display_controls(display, cx)))
            .when(display.mode == Inline, |d| {
                let header = if interactive { HEADER } else { 0. };
                d.flex_none()
                    .h(px(f32::from(display.height) + header))
                    .rounded(px(8.))
                    .when(display.prefers_border != Some(false), |d| {
                        d.border_1().border_color(cx.theme().border)
                    })
            })
            .child(stage)
    }

    fn display_controls(&self, display: &PluginDisplay, cx: &Context<Self>) -> Div {
        use PluginDisplayMode::*;
        let mode = display.mode;
        let ready =
            self.handler.is_some() && matches!(self.phase, Phase::Showing) && !self.page.loading;
        let button = |label, glyph, destination| {
            control(label, glyph, cx).on_activate(cx.listener(move |pane, _, window, cx| {
                pane.request_plugin_display(destination, window, cx);
            }))
        };
        let controls = row()
            .w_full()
            .h(px(HEADER))
            .flex_none()
            .text_color(cx.theme().muted_foreground);
        let controls = if mode == Pip {
            let close = if self.handler.is_some() {
                button("Show in Chat", IconName::X, Inline)
            } else {
                control("Close", IconName::X, cx).on_activate(cx.listener(|pane, _, window, cx| {
                    pane.close_plugin(window, cx);
                    cx.notify();
                }))
            };
            let grip = div()
                .w(px(36.))
                .h(px(5.))
                .rounded_full()
                .bg(cx.theme().muted_foreground.opacity(0.65));
            controls
                .child(close)
                .child(self.pip_grip(grip, cx))
                .child(self.pip_reset(cx))
        } else {
            controls
                .px(px(4.))
                .when(mode == Fullscreen, |d| {
                    d.child(button("Show in Chat", IconName::MessageSquare, Inline))
                })
                .child(div().flex_1())
        };
        controls
            .children(self.plugin_settings_button(cx))
            .child(control("Refresh", IconName::RotateCw, cx).on_activate(
                cx.listener(|pane, _, window, cx| pane.start(crate::Start::Load, window, cx)),
            ))
            .when(ready && mode != Pip && display.supports(Pip), |d| {
                d.child(button(
                    "Picture in Picture",
                    IconName::PictureInPicture2,
                    Pip,
                ))
            })
            .when(
                ready && mode != Fullscreen && display.supports(Fullscreen),
                |d| d.child(button("Expand App", IconName::Maximize2, Fullscreen)),
            )
    }
}
