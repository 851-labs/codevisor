use super::{LaunchEvent, Launcher, ModelSelection, Promotion};
use crate::controls::{pill, tool};
use desktop_chat::{
    composer,
    model_picker::{PickerChip, PickerEvent, parameter_summary},
};
use desktop_ui::{column, row};
use gpui::{
    Context, Div, ExternalPaths, FontWeight, KeyDownEvent, Render, Role, Window, div, prelude::*,
    px,
};
use gpui_component::{ActiveTheme, Sizable, spinner::Spinner};
use gpui_kit_assets::IconName;
use std::collections::BTreeMap;

#[derive(Clone, Copy)]
enum Notice {
    Info,
    Sandbox,
    Promotion,
    Attachment,
    Send,
    Resume,
    Setup,
}

struct ModelControls<'a> {
    selected: Option<(&'a str, &'a str)>,
    parameters: Option<String>,
    mode: Option<&'a str>,
    exit_plan: Option<PickerEvent>,
}

impl ModelSelection {
    fn staged_controls<'a>(&'a self, saved: &'a BTreeMap<String, String>) -> ModelControls<'a> {
        let value = saved.get("model").map(String::as_str).unwrap_or_default();
        let model = self
            .model()
            .filter(|m| m.harness == "codex" && m.value == value);
        let name = model.map_or(value, |m| m.name.as_str());
        let parameters = ["effort", "speed"]
            .into_iter()
            .filter_map(|id| {
                let value = saved.get(id)?;
                if id == "speed" && value == "standard" {
                    return None;
                }
                let choice = model
                    .and_then(|_| self.options().iter().find(|setting| setting.id == id))
                    .and_then(|setting| {
                        setting.options.iter().find(|choice| choice.value == *value)
                    });
                Some(choice.map_or(value.as_str(), |choice| choice.name.as_str()))
            })
            .collect::<Vec<_>>()
            .join(" · ");
        ModelControls {
            selected: Some(("codex", if name.is_empty() { "Codex" } else { name })),
            parameters: (!parameters.is_empty()).then_some(parameters),
            mode: None,
            exit_plan: None,
        }
    }

    fn controls(&self, runner: bool) -> ModelControls<'_> {
        let modes = self.config().filter(|_| !runner);
        ModelControls {
            selected: self
                .model()
                .map(|model| (model.harness.as_str(), model.name.as_str())),
            parameters: if runner && self.model().is_some_and(|model| model.harness != "codex") {
                None
            } else {
                parameter_summary(self.options())
            },
            mode: modes.and_then(|config| config.mode_title()),
            exit_plan: modes
                .and_then(|config| config.plan())
                .and_then(|(on, exit)| on.then_some(exit)),
        }
    }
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
            .when_some(self.runner_help(cx), |d, help| d.child(help))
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
            .when(!self.runner_destination(), |d| {
                d.on_drop(cx.listener(|this, files: &ExternalPaths, window, cx| {
                    this.add_files(files.paths().to_vec(), window, cx)
                }))
                .drag_over::<ExternalPaths>(|d, _, _, cx| {
                    d.border_2().border_color(cx.theme().primary)
                })
            })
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
    fn runner_help(&self, cx: &Context<Self>) -> Option<Div> {
        let restart = self.can_restart_runner();
        let message = match self.runner_blocker() {
            Some(reason) if !self.draft.identity.runner_staged() => {
                format!("{reason} You can also choose another machine.")
            }
            Some(reason) => reason.to_owned(),
            None if restart => {
                "Retry with the original Codex settings or start over with this text.".into()
            }
            None => return None,
        };
        let mode = self.draft.mode.as_ref().filter(|_| !self.readonly());
        Some(
            row()
                .min_w_0()
                .gap_2()
                .px_2()
                .child(
                    div()
                        .id("runner-blocker")
                        .role(Role::Status)
                        .aria_label(message.clone())
                        .flex_1()
                        .min_w_0()
                        .text_color(cx.theme().muted_foreground)
                        .child(message),
                )
                .when_some(mode, |help, mode| {
                    help.child(
                        pill("clear-mode", "Clear mode", cx)
                            .aria_description(mode.clone())
                            .child("Clear mode")
                            .on_click(cx.listener(|this, _, window, cx| {
                                if this.runner_destination() && !this.readonly() {
                                    this.draft.mode = None;
                                    this.save_draft(cx);
                                    this.focus(window, cx);
                                    cx.notify();
                                }
                            })),
                    )
                })
                .when(restart, |help| {
                    help.child(
                        pill("restart-runner", "Start over", cx)
                            .child("Start over")
                            .on_click(
                                cx.listener(|this, _, window, cx| this.restart_runner(window, cx)),
                            ),
                    )
                }),
        )
    }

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
            _ if !self.runner_destination() && self.unsupported_goal() => (
                "Choose a model that supports goals or turn off Goal.",
                Notice::Info,
            ),
            _ if self.send_error.is_some() && self.runner_blocker().is_none() => {
                (self.send_error.as_deref()?, Notice::Send)
            }
            _ if self.draft.identity.runner_staged()
                && self.runner_ready()
                && !self.draft.target.pending() =>
            {
                return None;
            }
            _ if self.error.is_some() => (self.error.as_deref()?, Notice::Setup),
            _ if self.runner_destination() => return None,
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
            _ if self.draft.slot.is_some()
                && self.draft.identity.created()
                && self.sending.is_none()
                && !self.sandbox.busy()
                && !self.draft.goal =>
            {
                (
                    "Delivery wasn’t confirmed. Retry checks the chat before sending.",
                    Notice::Resume,
                )
            }
            _ => return None,
        };
        let retry = match kind {
            Notice::Promotion => Some("Retry preparing chat"),
            Notice::Send | Notice::Resume if self.can_submit(cx) => Some("Retry send"),
            Notice::Setup if self.draft.target.pending() || !self.runner_ready() => {
                Some("Retry loading project")
            }
            Notice::Setup => Some("Refresh models"),
            _ => None,
        };
        Some(
            row()
                .gap_2()
                .px_2()
                .text_color(
                    if matches!(kind, Notice::Info | Notice::Sandbox | Notice::Resume) {
                        cx.theme().muted_foreground
                    } else {
                        cx.theme().danger
                    },
                )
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
                                Notice::Send | Notice::Resume => this.submit(window, cx),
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
        let runner = self.runner_destination();
        let interactive = self.can_submit(cx);
        let controls = match self.draft.identity.runner_config() {
            Some(saved) => self.selection.staged_controls(saved),
            None => self.selection.controls(runner),
        };
        let initial =
            !self.models_ready() && self.model_picker().is_none() && controls.selected.is_none();
        row()
            .h(px(26.))
            .text_size(px(12.))
            .min_w_0()
            .gap(px(10.))
            .when(!runner, |d| d.child(self.attach_button(cx)))
            .when(!initial, |d| {
                d.child(self.model_chip(PickerChip::Model(controls.selected), cx))
            })
            .when_some(controls.parameters, |d, summary| {
                d.child(self.model_chip(PickerChip::Parameters(&summary), cx))
            })
            .when_some(controls.mode, |d, setting| {
                d.child(self.model_chip(PickerChip::Mode(setting), cx))
            })
            .when(
                (!self.draft.identity.runner_staged()
                    && (self.loading.is_some() || self.selection.pending()))
                    || (runner || self.draft.target.pending()) && self.resolving.is_some(),
                |d| d.child(Spinner::new().xsmall()),
            )
            .when_some(controls.exit_plan, |d, exit| {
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
                    composer::mode("Goal", IconName::Target, cx)
                        .when(runner, |chip| {
                            chip.role(Role::Button).aria_label("Turn off Goal")
                        })
                        .on_click(cx.listener(|this, _, w, cx| {
                            this.toggle_goal(cx);
                            this.focus(w, cx);
                        })),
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
            !self.runner_destination() && self.models_ready() && !self.catalog.has_models(),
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

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_chat::model_picker::Catalog;
    use serde_json::json;

    #[test]
    fn runner_keeps_model_and_parameters_even_when_codex_advertises_plan_mode() {
        let catalog: Catalog = serde_json::from_value(json!({"harnesses":[{
            "harness":{"id":"codex","readiness":{"state":"ready"}},
            "configOptions":[
                {"id":"model","name":"Model","currentValue":"m",
                 "options":[{"value":"m","name":"Model M"}]},
                {"id":"effort","category":"thought_level","name":"Reasoning","currentValue":"high",
                 "options":[{"value":"high","name":"High"},{"value":"low","name":"Low"}]}
            ],
            "modes":{"currentModeId":"plan","availableModes":[
                {"id":"plan","name":"Plan","canonicalId":"plan"},
                {"id":"agent-full-access","name":"Agent","canonicalId":"fullAccess"}
            ]}
        }]}))
        .unwrap();
        let model = catalog.find(&("codex".into(), "m".into())).unwrap();
        let config =
            composer::ComposerConfig::resolve(&catalog, &model, &mut Default::default()).unwrap();
        let selection = ModelSelection::Ready {
            model,
            config,
            scoped: None,
        };
        let runner = selection.controls(true);
        assert_eq!(runner.selected, Some(("codex", "Model M")));
        assert_eq!(runner.parameters.as_deref(), Some("High"));
        assert!(runner.mode.is_none());
        assert!(runner.exit_plan.is_none());

        let saved = BTreeMap::from([
            ("model".into(), "m".into()),
            ("effort".into(), "low".into()),
            ("speed".into(), "standard".into()),
        ]);
        let staged = selection.staged_controls(&saved);
        assert_eq!(staged.selected, Some(("codex", "Model M")));
        assert_eq!(staged.parameters.as_deref(), Some("Low"));
        assert!(staged.mode.is_none() && staged.exit_plan.is_none());

        let server = selection.controls(false);
        assert_eq!(server.mode, Some("Plan"));
        assert_eq!(
            server.exit_plan,
            Some(PickerEvent::Mode("agent-full-access".into()))
        );
    }

    #[test]
    fn a_restored_runner_shows_its_locked_settings_before_the_catalog_loads() {
        let saved = BTreeMap::from([
            ("model".into(), "chosen".into()),
            ("effort".into(), "low".into()),
            ("speed".into(), "fast".into()),
        ]);
        let selection = ModelSelection::Empty;
        let controls = selection.staged_controls(&saved);
        assert_eq!(controls.selected, Some(("codex", "chosen")));
        assert_eq!(controls.parameters.as_deref(), Some("low · fast"));
        assert!(controls.mode.is_none() && controls.exit_plan.is_none());
    }
}
