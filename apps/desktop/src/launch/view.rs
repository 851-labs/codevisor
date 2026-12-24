use super::{LaunchEvent, Launcher, Promotion};
use crate::controls::{pill, tool};
use desktop_chat::{
    composer,
    model_picker::{PickerChip, parameter_summary},
};
use desktop_ui::{column, row};
use gpui::{
    Context, Div, ExternalPaths, FontWeight, KeyDownEvent, Render, Window, div, prelude::*, px,
};
use gpui_component::{ActiveTheme, Sizable, spinner::Spinner};
use gpui_kit_assets::IconName;

#[derive(Clone, Copy)]
enum Notice {
    Info,
    Sandbox,
    Promotion,
    Attachment,
    Send,
    Setup,
}

impl Render for Launcher {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.load_pending_machines(cx);
        let launcher = cx.weak_entity();
        let current_height = self.popup_height;
        let form = column()
            .w_full()
            .min_w_0()
            .max_w(px(720.))
            .gap(px(8.))
            .child(
                div()
                    .text_center()
                    .text_size(px(26.))
                    .line_height(px(30.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .mb(px(14.))
                    .child("What should we build?"),
            )
            .when_some(self.notice(cx), |d, notice| d.child(notice))
            .child(self.composer(cx))
            .when(self.draft.target.pane().is_none(), |d| {
                d.child(self.project_bar(cx))
            });
        column()
            .id("new-chat")
            .track_focus(&self.focus)
            .when(self.show_commands(), |d| {
                d.on_mouse_down_out(cx.listener(|this, _, _, cx| this.dismiss_commands(cx)))
            })
            .relative()
            .size_full()
            .items_center()
            .on_drop(cx.listener(|this, files: &ExternalPaths, window, cx| {
                this.add_files(files.paths().to_vec(), window, cx)
            }))
            .drag_over::<ExternalPaths>(|d, _, _, cx| d.border_2().border_color(cx.theme().primary))
            .child(
                column()
                    .w_full()
                    .h_full()
                    .p(px(16.))
                    .items_center()
                    .overflow_hidden()
                    .on_children_prepainted(move |bounds, window, _| {
                        let Some(spacer) = bounds.first() else { return };
                        let available = f32::from(spacer.size.height) + 30.;
                        let next = available.clamp(30., 208.);
                        if (current_height - next).abs() > 0.5 {
                            let launcher = launcher.clone();
                            window.on_next_frame(move |_, cx| {
                                let _ = launcher.update(cx, |this, cx| {
                                    this.popup_height = next;
                                    cx.notify();
                                });
                            });
                        }
                    })
                    .child(div().flex_grow(2.))
                    .child(form)
                    .child(div().flex_grow(3.)),
            )
            .children(self.preview(cx))
            .capture_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| {
                if this.attachments.preview.is_some() {
                    if event.keystroke.key == "escape" {
                        this.close_preview(window, cx);
                    }
                    window.prevent_default();
                    cx.stop_propagation();
                }
            }))
    }
}

impl Launcher {
    fn notice(&self, cx: &Context<Self>) -> Option<Div> {
        let (error, kind) = match &self.promotion {
            Promotion::Failed(message) => (message.as_str(), Notice::Promotion),
            Promotion::Locked => ("This pane has changed. Your draft was kept.", Notice::Info),
            _ if self.attachments.error.is_some() => {
                (self.attachments.error.as_deref()?, Notice::Attachment)
            }
            _ if self.fleet.notice.is_some() => (self.fleet.notice.as_deref()?, Notice::Info),
            _ if self.sandbox.message.is_some() => {
                (self.sandbox.message.as_deref()?, Notice::Sandbox)
            }
            _ if self.sandbox_unavailable().is_some() => {
                (self.sandbox_unavailable()?, Notice::Info)
            }
            _ if self.unsupported_goal() => (
                "Choose a model that supports goals or turn off Goal.",
                Notice::Info,
            ),
            _ if self.send_error.is_some() => (self.send_error.as_deref()?, Notice::Send),
            _ if self.error.is_some() => (self.error.as_deref()?, Notice::Setup),
            _ if self
                .draft
                .target
                .missing()
                .is_some_and(|m| m.repo_key.is_empty()) =>
            {
                (
                    "This folder is only available on its original machine. Choose a project or No Project.",
                    Notice::Info,
                )
            }
            _ if self.draft.target.missing().is_some() => (
                "You’ll be asked to set up this project before the first message is sent.",
                Notice::Info,
            ),
            _ => return None,
        };
        let retry = match kind {
            Notice::Promotion => Some("Retry preparing chat"),
            Notice::Send if self.can_submit(cx) => Some("Retry send"),
            Notice::Setup if self.draft.target.pending() => Some("Retry loading project"),
            Notice::Setup => Some("Refresh models"),
            _ => None,
        };
        Some(
            row()
                .gap_2()
                .px_2()
                .text_color(if matches!(kind, Notice::Info | Notice::Sandbox) {
                    cx.theme().muted_foreground
                } else {
                    cx.theme().danger
                })
                .child(div().flex_1().min_w_0().child(error.to_owned()))
                .when(matches!(kind, Notice::Sandbox), |d| {
                    d.child(
                        tool(
                            "cancel-sandbox",
                            "Stop waiting for sandbox",
                            IconName::X,
                            cx,
                        )
                        .on_click(cx.listener(|this, _, _, cx| this.stop_sandbox_wait(cx))),
                    )
                })
                .when_some(retry, |d, label| {
                    d.child(
                        tool("retry", label, IconName::RefreshCw, cx).on_click(cx.listener(
                            move |this, _, window, cx| match kind {
                                Notice::Promotion => this.retry_promotion(cx),
                                Notice::Send => this.submit(window, cx),
                                Notice::Setup => this.reload(cx),
                                _ => {}
                            },
                        )),
                    )
                })
                .when(
                    matches!(kind, Notice::Attachment | Notice::Send | Notice::Setup),
                    |d| {
                        d.child(
                            tool("dismiss", "Dismiss", IconName::X, cx).on_click(cx.listener(
                                move |this, _, _, cx| {
                                    match kind {
                                        Notice::Attachment => this.attachments.error = None,
                                        Notice::Send => this.send_error = None,
                                        Notice::Setup => this.error = None,
                                        _ => {}
                                    }
                                    cx.notify();
                                },
                            )),
                        )
                    },
                ),
        )
    }

    fn composer(&self, cx: &mut Context<Self>) -> Div {
        let weak = cx.weak_entity();
        let field = composer::editor(&self.editor, cx)
            .readonly(self.readonly())
            .on_paste(move |item, _, cx| {
                weak.update(cx, |this, cx| this.paste(item, cx))
                    .unwrap_or(false)
            });
        let input = column()
            .gap(px(4.))
            .when(!self.draft.files.is_empty(), |d| {
                d.child(self.thumbnails(cx))
            })
            .child(div().mx(px(-4.)).py(px(6.)).max_h(px(240.)).child(field));
        let card = desktop_chat::composer_surface(cx)
            .relative()
            .p(px(11.))
            .gap(px(10.))
            .flex_none()
            .child(input)
            .child(self.toolbar(cx))
            .when(self.show_commands(), |card| card.child(self.popup(cx)));
        self.bindings(card, cx)
    }

    fn toolbar(&self, cx: &Context<Self>) -> Div {
        let interactive = self.can_submit(cx);
        let selected = self
            .selection
            .model()
            .map(|model| (model.harness.as_str(), model.name.as_str()));
        let options = self.selection.options();
        let parameters = parameter_summary(options);
        let mode = self
            .selection
            .config()
            .and_then(|config| config.mode_title());
        let initial = !self.models_ready() && self.model_picker().is_none() && selected.is_none();
        row()
            .h(px(26.))
            .text_size(px(12.))
            .min_w_0()
            .gap(px(10.))
            .child(self.attach_button(cx))
            .when(!initial, |d| {
                d.child(self.model_chip(PickerChip::Model(selected), cx))
            })
            .when_some(parameters, |d, summary| {
                d.child(self.model_chip(PickerChip::Parameters(&summary), cx))
            })
            .when_some(mode, |d, setting| {
                d.child(self.model_chip(PickerChip::Mode(setting), cx))
            })
            .when(
                self.loading.is_some()
                    || self.selection.pending()
                    || self.draft.target.pending() && self.resolving.is_some(),
                |d| d.child(Spinner::new().xsmall()),
            )
            .when_some(self.plan().filter(|(on, _)| *on), |d, (_, exit)| {
                d.child(
                    composer::mode("Plan", IconName::Map, cx).on_click(cx.listener(
                        move |this, _, w, cx| {
                            this.configure(&exit, cx);
                            this.focus(w, cx);
                        },
                    )),
                )
            })
            .when(self.draft.goal, |d| {
                d.child(
                    composer::mode("Goal", IconName::Target, cx).on_click(cx.listener(
                        |this, _, w, cx| {
                            this.toggle_goal(cx);
                            this.focus(w, cx);
                        },
                    )),
                )
            })
            .child(div().flex_1())
            .when(
                self.sending.is_some()
                    || self.attachments.staging()
                    || matches!(self.promotion, Promotion::Running { .. }),
                |d| d.child(Spinner::new().small()),
            )
            .child(
                composer::send_button(interactive, cx).when(interactive, |d| {
                    d.on_click(cx.listener(|this, _, window, cx| this.submit(window, cx)))
                }),
            )
    }

    fn project_bar(&self, cx: &Context<Self>) -> Div {
        row().min_w_0().gap_2().child(self.run_controls(cx)).when(
            self.models_ready() && !self.catalog.has_models(),
            |d| {
                d.child(
                    pill("manage", "Manage harnesses", cx)
                        .child("Manage Harnesses…")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.catalog.invalidate();
                            cx.emit(LaunchEvent::Settings);
                        })),
                )
            },
        )
    }
}
