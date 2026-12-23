use desktop_ui::{column, icon, row};
use gpui::{Context, Div, ExternalPaths, Render, Window, div, prelude::*, px, relative};
use gpui_component::{ActiveTheme, Sizable, input::Textarea};
use gpui_kit_assets::IconName;

use crate::{
    ChatPane,
    action::Action,
    controls::{self, spacer, tool},
    menu::Kind,
    submission::Busy,
};

impl Render for ChatPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let approval = self.question.as_ref().is_some_and(|q| !q.request.in_turn());
        let dock = column()
            .w_full()
            .max_w(px(880.))
            .px(px(24.))
            .pt(px(24.))
            .pb(px(16.))
            .gap(px(8.))
            .children(self.panels(cx))
            .when(approval, |dock| dock.child(self.question_card(window, cx)))
            .when(!approval, |dock| dock.child(self.composer(cx)));
        column()
            .id("chat-pane")
            .relative()
            .size_full()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .items_center()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .child(
                div()
                    .w_full()
                    .flex_1()
                    .min_h_0()
                    .overflow_hidden()
                    .child(self.transcript.clone()),
            )
            .child(dock)
            .children(self.attachment_preview(cx))
            .children(self.setup_sheet(cx))
            .children(self.plugin.clone())
            .capture_key_down(cx.listener(|this, event: &gpui::KeyDownEvent, window, cx| {
                if this.preview.is_some() {
                    if event.keystroke.key == "escape" {
                        this.preview = None;
                        cx.notify();
                    }
                    cx.stop_propagation();
                    window.prevent_default();
                }
            }))
            .drag_over::<ExternalPaths>(|style, _, _, cx| {
                style.border_2().border_color(cx.theme().primary)
            })
            .on_drop(cx.listener(|this, paths: &ExternalPaths, window, cx| {
                this.dropped(paths.paths(), window, cx)
            }))
    }
}

impl ChatPane {
    fn composer(&self, cx: &mut Context<Self>) -> Div {
        let weak = cx.weak_entity();
        let field = Textarea::new(&self.editor)
            .token(|ctx, _, _| {
                gpui_component::input::InputToken::new(ctx)
                    .icon(icon(IconName::Quote, 11.))
                    .text_size(px(12.))
                    .max_w(ctx.available_width().min(px(178.)))
            })
            .xsmall()
            .appearance(false)
            .text_size(px(13.))
            .line_height(px(17.))
            .aria_label("Message")
            .readonly(self.saving() || self.busy == Some(Busy::Answer))
            .on_paste(move |item, window, cx| {
                weak.update(cx, |this, cx| this.paste(item, window, cx))
                    .unwrap_or(false)
            });
        let input = column()
            .gap(px(4.))
            .when(self.draft.revising(), |s| {
                s.child(
                    row()
                        .gap(px(4.))
                        .text_size(px(11.))
                        .text_color(cx.theme().muted_foreground)
                        .child(icon(IconName::Target, 12.))
                        .child("Edit goal"),
                )
            })
            .when(!self.files.is_empty(), |s| s.child(self.thumbnails(cx)))
            .child(div().mx(px(-4.)).py(px(6.)).max_h(px(240.)).child(field));
        let card = controls::surface(cx)
            .relative()
            .p(px(11.))
            .gap(px(10.))
            .flex_none()
            .child(input)
            .child(self.toolbar(cx))
            .when(self.menu.visible() || self.loading_commands(), |s| {
                s.child(self.popup(cx))
            });
        self.bindings(card, cx)
    }

    fn toolbar(&self, cx: &mut Context<Self>) -> Div {
        let mut bar = row()
            .w_full()
            .min_w_0()
            .h(px(26.))
            .gap(px(10.))
            .text_size(px(12.));
        if self.draft.revising() {
            bar = bar.child(
                div()
                    .text_color(cx.theme().muted_foreground)
                    .text_size(px(10.))
                    .child("esc to cancel"),
            );
        } else {
            bar = bar.child(
                tool("attach", IconName::Plus, "Attach", cx)
                    .on_click(cx.listener(|this, _, w, cx| this.open(Kind::Attach, w, cx))),
            );
            if self.draft.queue_id().is_none() {
                bar = bar.children(self.settings(cx));
            }
        }
        bar.child(spacer()).child(self.actions(cx))
    }

    fn settings(&self, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        let mut items = Vec::new();
        let config = &self.configuration;
        let muted = cx.theme().muted_foreground;
        let hover = cx.theme().foreground.opacity(0.06);
        if let Some(model) = config.model() {
            let chosen = !model.current_value.is_empty();
            let name = if chosen {
                model.title()
            } else {
                "Select a model"
            };
            items.push(
                row()
                    .id("choose-model")
                    .gap(px(5.))
                    .min_w_0()
                    .h(px(26.))
                    .cursor_pointer()
                    .rounded(px(7.))
                    .hover(move |s| s.bg(hover))
                    .role(gpui::Role::Button)
                    .aria_label("Choose model")
                    .when(chosen, |s| {
                        s.child(
                            row()
                                .flex_none()
                                .justify_center()
                                .size(px(16.))
                                .text_color(muted)
                                .child(controls::harness(self.harness())),
                        )
                    })
                    .when(!chosen, |s| s.text_color(muted))
                    .child(div().truncate().min_w_0().child(name.to_string()))
                    .on_click(cx.listener(|this, _, w, cx| this.open(Kind::Models, w, cx)))
                    .into_any_element(),
            );
        } else if self.capabilities.is_some() || self.detail.is_none() {
            items.push(controls::spinner().into_any_element());
        } else if self
            .catalog
            .harnesses
            .iter()
            .any(|c| c.config_options.iter().any(|s| s.model()))
        {
            items.push(
                row()
                    .id("choose-model")
                    .text_color(muted)
                    .cursor_pointer()
                    .child("Select a model")
                    .on_click(cx.listener(|this, _, w, cx| this.open(Kind::Models, w, cx)))
                    .into_any_element(),
            );
        }
        let parameters = config.parameters().next().is_some();
        let modes = config
            .modes
            .as_ref()
            .is_some_and(|m| !m.available_modes.is_empty())
            || config.options.iter().any(|s| s.mode());
        if parameters || (modes && !self.is_bot) {
            items.push(
                row()
                    .id("parameters")
                    .h(px(26.))
                    .min_w_0()
                    .max_w(relative(0.38))
                    .rounded(px(6.))
                    .text_color(muted)
                    .hover(move |s| s.bg(hover))
                    .role(gpui::Role::Button)
                    .aria_label("Model parameters")
                    .cursor_pointer()
                    .child(div().truncate().child(config.summary()))
                    .on_click(cx.listener(|this, _, w, cx| this.open(Kind::Parameters, w, cx)))
                    .into_any_element(),
            );
        }
        if self.busy == Some(Busy::Configure) {
            items.push(controls::spinner().into_any_element());
        }
        if !self.is_bot
            && let Some((true, pick)) = config.plan()
        {
            items.push(
                mode("Plan", IconName::Map, cx)
                    .on_click(cx.listener(move |this, _, w, cx| this.pick(pick.clone(), w, cx)))
                    .into_any_element(),
            );
        }
        if self.draft.goal() {
            items.push(
                mode("Goal", IconName::Target, cx)
                    .on_click(cx.listener(|this, _, w, cx| this.cancel_edit(w, cx)))
                    .into_any_element(),
            );
        }
        items
    }

    fn actions(&self, cx: &mut Context<Self>) -> Div {
        let mut controls = row().gap(px(4.)).flex_none();
        let queue = self.draft.queue_id().is_some();
        let goal = self.draft.revising();
        if queue || goal {
            let (symbol, help) = if queue {
                (IconName::X, "Cancel editing (esc)")
            } else {
                (IconName::ArrowLeft, "Back — keep the current goal (esc)")
            };
            controls = controls.child(
                tool("cancel-edit", symbol, help, cx)
                    .on_click(cx.listener(|this, _, w, cx| this.cancel_edit(w, cx))),
            );
        } else if self.running() {
            if self.busy == Some(Busy::Stop) {
                controls = controls.child(controls::spinner());
            } else {
                let muted = cx.theme().muted_foreground;
                controls = controls.child(
                    row()
                        .id("stop")
                        .size(px(26.))
                        .justify_center()
                        .cursor_pointer()
                        .role(gpui::Role::Button)
                        .aria_label("Stop")
                        .border_1()
                        .rounded_full()
                        .border_color(muted.opacity(0.35))
                        .hover(move |s| s.bg(muted.opacity(0.08)))
                        .child(div().size(px(10.)).rounded(px(2.)).bg(muted))
                        .on_click(cx.listener(|this, _, w, cx| this.execute(Action::Stop, w, cx))),
                );
            }
            if !self.has_draft(cx) {
                return controls;
            }
        }
        if self.saving() {
            return controls.child(controls::spinner());
        }
        let (symbol, help) = if queue {
            (IconName::Check, "Save queued message (↩)")
        } else {
            (IconName::ArrowUp, "Send (↩)")
        };
        let enabled = self.enabled(cx)
            || (self.busy.is_none()
                && !self.loading_commands()
                && !self.menu.rows.is_empty()
                && self.menu.kind == Some(Kind::Slash));
        controls.child(
            controls::submit("submit", symbol, help, enabled, cx).when(enabled, |s| {
                s.on_click(cx.listener(move |this, _, w, cx| {
                    if queue {
                        this.save_queue_edit(w, cx);
                    } else {
                        this.submit(false, w, cx);
                    }
                }))
            }),
        )
    }
}

fn mode(name: &'static str, symbol: IconName, cx: &gpui::App) -> gpui::Stateful<Div> {
    row()
        .id(name)
        .flex_none()
        .text_color(cx.theme().primary)
        .bg(cx.theme().primary.opacity(0.1))
        .rounded_full()
        .h(px(23.))
        .px(px(6.))
        .gap(px(4.))
        .cursor_pointer()
        .child(icon(symbol, 12.))
        .child(name)
        .child(icon(IconName::X, 11.))
}
