mod commands;
mod drop_target;
#[cfg(target_os = "linux")]
mod file_paste;
mod focus;
pub use crate::quotes::{QuoteLinks, clipboard as quote_clipboard, paste as paste_quote};
pub use crate::upload::MAX_FILES;
pub use commands::{ComposerConfig, ComposerSkills, Selection, Suggestions};
pub use drop_target::{drop_overlay, dropped_paths};
#[cfg(target_os = "linux")]
pub use file_paste::file_paste;

use desktop_transcript::TranscriptPane;
use desktop_ui::{column, icon, row};
use gpui::{App, Context, Div, Entity, ExternalPaths, Render, Window, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{InputContent, InputToken, Textarea, TextareaState},
};
use gpui_kit_assets::IconName;

use crate::{
    ChatPane,
    action::Action,
    controls::{self, spacer, tool},
    menu::Kind,
    model_picker::PickerChip,
    quotes,
    submission::Busy,
};

pub fn editor(editor: &Entity<TextareaState>, cx: &App) -> Textarea {
    message_field(editor, None, cx)
}

fn message_field(
    editor: &Entity<TextareaState>,
    transcript: Option<Entity<TranscriptPane>>,
    cx: &App,
) -> Textarea {
    let clickable = transcript.is_some();
    Textarea::new(editor)
        .token(move |ctx, _, _| {
            InputToken::new(ctx)
                .icon(icon(IconName::Quote, 11.))
                .text_size(px(12.))
                .max_w(ctx.available_width().min(px(178.)))
                .when(clickable, |token| token.cursor_pointer())
        })
        .when_some(transcript, |field, transcript| {
            field.on_token_click(move |event, _, cx| {
                transcript.update(cx, |pane, cx| pane.reveal_quote(event.token().id(), cx));
            })
        })
        .xsmall()
        .appearance(false)
        .when(editor.read(cx).value().is_empty(), |field| {
            field.opacity(0.56)
        })
        .text_size(px(13.))
        .line_height(px(17.))
        .aria_label("Message")
}

pub fn prompt(editor: &TextareaState) -> String {
    quotes::prompt(editor)
}

pub fn restore(text: String) -> InputContent {
    quotes::restore(text)
}

pub fn insert(
    editor: &mut TextareaState,
    text: String,
    window: &mut Window,
    cx: &mut Context<TextareaState>,
) {
    quotes::insert(editor, text, window, cx)
}

pub fn send_button(enabled: bool, cx: &App) -> gpui::Stateful<Div> {
    controls::submit("send", IconName::ArrowUp, "Send (↩)", enabled, cx)
}

impl Render for ChatPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.can_compose(cx) {
            let loading = self.bot == crate::BotState::Loading
                && !self.has_open_bot_thread(cx)
                && self.transcript.read(cx).latest_bot_sequence().is_none();
            let error = loading.then(|| self.load_error.clone()).flatten();
            return column()
                .id("chat-pane")
                .track_focus(&self.pane_focus)
                .size_full()
                .overflow_hidden()
                .bg(cx.theme().background)
                .text_color(cx.theme().foreground)
                .when(loading, |pane| {
                    pane.items_center()
                        .justify_center()
                        .when(error.is_none(), |pane| pane.child(controls::spinner()))
                })
                .when(!loading, |pane| {
                    pane.child(
                        div()
                            .flex_1()
                            .min_h_0()
                            .w_full()
                            .child(self.transcript.clone()),
                    )
                })
                .when_some(error, |pane, error| {
                    pane.child(
                        row()
                            .justify_center()
                            .gap(px(6.))
                            .py(px(12.))
                            .text_size(px(12.))
                            .text_color(cx.theme().muted_foreground)
                            .child(error)
                            .child(
                                tool("retry-access", IconName::RefreshCw, "Retry", cx).on_click(
                                    cx.listener(|this, _, window, cx| this.refresh(window, cx)),
                                ),
                            ),
                    )
                });
        }
        let approval = self.question.as_ref().is_some_and(|q| !q.request.in_turn());
        let dock = column()
            .w_full()
            .max_w(px(880.))
            .px(px(24.))
            .pt(px(24.))
            .pb(px(16.))
            .gap(px(8.))
            .children(self.panels(cx))
            .children(self.child_agents.clone())
            .when(approval, |dock| dock.child(self.question_card(window, cx)))
            .when(!approval, |dock| dock.child(self.composer(cx)));
        column()
            .id("chat-pane")
            .track_focus(&self.pane_focus)
            .relative()
            .size_full()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .items_center()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .child(
                focus::transcript_surface(cx)
                    .relative()
                    .w_full()
                    .flex_1()
                    .min_h_0()
                    .overflow_hidden()
                    .child(self.transcript.clone())
                    .children(self.live_preview(cx)),
            )
            .child(dock)
            .children(self.setup_sheet(cx))
            .children(self.plugin.clone())
            .when(self.can_drop_attachments(cx), |pane| {
                pane.when(
                    cx.has_active_drag() && self.attachment_available(cx).is_ok(),
                    |pane| pane.child(drop_overlay(MAX_FILES.saturating_sub(self.files.len()), cx)),
                )
                .on_drag_move::<ExternalPaths>(cx.listener(Self::drag_over_chat))
                .on_drag_move::<desktop_core::WorkspaceFile>(cx.listener(Self::drag_over_chat))
                .on_drop(cx.listener(Self::drop_workspace_file))
                .on_drop(cx.listener(|this, paths: &ExternalPaths, window, cx| {
                    this.dropped(paths.paths(), window, cx)
                }))
            })
    }
}

impl ChatPane {
    fn composer_readonly(&self, cx: &App) -> bool {
        !self.can_compose(cx) || self.saving() || self.busy == Some(Busy::Answer)
    }

    fn composer(&self, cx: &mut Context<Self>) -> Div {
        let weak = cx.weak_entity();
        let field = message_field(&self.editor, Some(self.transcript.clone()), cx)
            .readonly(self.composer_readonly(cx))
            .on_paste(move |item, window, cx| {
                weak.update(cx, |this, cx| this.paste_item(item, window, cx))
                    .unwrap_or(false)
            });
        let clipboard = quotes::clipboard(&self.editor);
        #[cfg(target_os = "linux")]
        let clipboard = file_paste(clipboard, &self.editor, cx, |this, item, window, cx| {
            this.paste_item(item, window, cx);
        });
        let input = column()
            .gap(px(4.))
            .when_some(self.draft.queue_attribution(), |s, attribution| {
                s.child(
                    div()
                        .truncate()
                        .text_size(px(11.))
                        .text_color(cx.theme().muted_foreground)
                        .child(format!("Editing message via {}", attribution.sender())),
                )
            })
            .when(self.draft.revising(), |s| {
                s.child(
                    row()
                        .gap(px(4.))
                        .text_size(px(11.))
                        .text_color(cx.theme().muted_foreground)
                        .child(icon(IconName::Target, 12.))
                        .child(if self.api.client.is_runner() {
                            "Restored goal edit"
                        } else {
                            "Edit goal"
                        }),
                )
            })
            .when(!self.files.is_empty(), |s| s.child(self.thumbnails(cx)))
            .child(
                clipboard
                    .relative()
                    .mx(px(-4.))
                    .py(px(6.))
                    .max_h(px(240.))
                    .child(field)
                    .child(focus::transcript_input(cx)),
            );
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

    fn paste_item(
        &mut self,
        item: &gpui::ClipboardItem,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        self.composer_readonly(cx)
            || self.paste(item, window, cx)
            || quotes::paste(&self.editor, item, window, cx)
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
        } else if self.api.client.is_runner() {
            if self.draft.goal() {
                bar = bar.child(
                    mode("Exit goal mode", IconName::Target, cx)
                        .on_click(cx.listener(|this, _, w, cx| this.cancel_edit(w, cx))),
                );
            } else if self.draft.queue_id().is_none() {
                bar = bar.children(self.settings(cx));
            }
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
        let selected = self
            .pending_model
            .as_ref()
            .map(|model| (model.harness.as_str(), model.name.as_str()))
            .or_else(|| {
                let name = config.selected_model_name(self.detail.as_ref()?)?;
                Some((self.harness(), name))
            });
        if config.model().is_some()
            || self.pending_model.is_some()
            || (self.can_switch_harness(cx) && self.capabilities.is_none())
        {
            items.push(
                self.model_chip(PickerChip::Model(selected), cx)
                    .into_any_element(),
            );
        } else if self.capabilities.is_some() || self.detail.is_none() {
            items.push(controls::spinner().into_any_element());
        }
        if self.pending_model.is_none() {
            let summary = config.summary();
            if !summary.is_empty() {
                items.push(
                    self.model_chip(PickerChip::Parameters(&summary), cx)
                        .into_any_element(),
                );
            }
            if !self.bot.conversation()
                && let Some(title) = config.mode_title()
            {
                items.push(
                    self.model_chip(PickerChip::Mode(title), cx)
                        .into_any_element(),
                );
            }
        }
        if self.busy == Some(Busy::Configure) {
            items.push(controls::spinner().into_any_element());
        }
        if !self.bot.conversation()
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
        let editing = queue || self.draft.revising();
        let runner = self.api.client.is_runner();
        if editing {
            let (symbol, help) = if queue {
                (IconName::X, "Cancel editing (esc)")
            } else if runner {
                (
                    IconName::ArrowLeft,
                    "Cancel goal edit and restore draft (esc)",
                )
            } else {
                (IconName::ArrowLeft, "Back — keep the current goal (esc)")
            };
            controls = controls.child(
                tool("cancel-edit", symbol, help, cx)
                    .on_click(cx.listener(|this, _, w, cx| this.cancel_edit(w, cx))),
            );
        }
        if self.running() && (!editing || runner) {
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

pub fn mode(name: &'static str, symbol: IconName, cx: &App) -> gpui::Stateful<Div> {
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
