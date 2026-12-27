mod notice;
use super::{LaunchEvent, Launcher, ModelSelection, Promotion};
use crate::controls::pill;
use desktop_chat::{
    composer,
    model_picker::{ChipLayout, PickerChip, PickerEvent, parameter_summary, picker_strip},
};
use desktop_ui::{Spinner, column, row};
use gpui::{Context, Div, FontWeight, Render, Role, Window, div, prelude::*, px};
use gpui_component::{ActiveTheme, Sizable};
use gpui_kit_assets::IconName;
use std::collections::BTreeMap;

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
        self.observe_updates(cx);
        self.load_pending_machines(cx);
        if let Some(view) = self.git_prompt() {
            return column()
                .id("sandbox-git-sign-in")
                .track_focus(&self.focus)
                .size_full()
                .items_center()
                .overflow_y_scroll()
                .p(px(16.))
                .child(div().flex_grow(2.))
                .child(
                    column()
                        .w_full()
                        .max_w(px(460.))
                        .flex_none()
                        .rounded(px(16.))
                        .border_1()
                        .border_color(cx.theme().border)
                        .bg(cx.theme().background)
                        .child(view.clone()),
                )
                .child(div().flex_grow(3.));
        }
        let launcher = cx.weak_entity();
        let current_height = self.popup_height;
        let writing = self.following_active();
        let following = self.following_view(cx);
        let scroll = following.is_some() || self.worktree.is_some() || self.checkout.is_some();
        let form = if writing {
            composer::message_column()
                .pt(px(28.))
                .pb(px(24.))
                .child(self.opening(cx))
        } else {
            column()
                .w_full()
                .max_w(px(desktop_ui::dimensions(cx).launch_width))
        };
        let form = form
            .min_w_0()
            .gap(px(8.))
            .when(!writing, |form| {
                form.child(
                    div()
                        .text_center()
                        .text_size(px(desktop_ui::dimensions(cx).launch_heading))
                        .line_height(px(30.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .mb(px(desktop_ui::dimensions(cx).launch_heading_gap))
                        .child("What should we build?"),
                )
            })
            .when(scroll, |form| form.flex_none())
            .when_some(self.checkout.as_ref(), |form, checkout| {
                form.child(
                    column()
                        .w_full()
                        .flex_none()
                        .rounded(px(14.))
                        .border_1()
                        .border_color(cx.theme().border)
                        .bg(cx.theme().background)
                        .child(checkout.picker.clone()),
                )
            })
            .when_some(self.worktree.clone(), |d, view| d.flex_none().child(view))
            .when_some(self.notice(cx), |d, notice| d.child(notice))
            .when_some(self.runner_help(cx), |d, help| d.child(help))
            .when(self.can_recover(cx), |form| {
                form.child(
                    row().justify_center().child(
                        pill("recover-draft", "Recover Previous Draft…", cx)
                            .child("Recover Previous Draft…")
                            .on_click(
                                cx.listener(|_, _, _, cx| cx.emit(LaunchEvent::RecoverDraft)),
                            ),
                    ),
                )
            })
            .when(!writing, |d| d.child(self.composer(cx)))
            .when(!writing && self.draft.target.pane().is_none(), |d| {
                d.child(self.project_bar(cx))
            });
        let (form, dock) = if writing {
            let history = column()
                .id("opening-transcript")
                .when_some(self.following.as_ref(), |history, next| {
                    history.track_scroll(&next.transcript_scroll)
                })
                .w_full()
                .flex_1()
                .min_h_0()
                .items_center()
                .overflow_y_scroll()
                .child(form);
            (
                history.into_any_element(),
                following.map(|next| composer::dock().flex_none().child(next)),
            )
        } else {
            (form.children(following).into_any_element(), None)
        };
        column()
            .id("new-chat")
            .track_focus(&self.focus)
            .when(self.show_commands(), |d| {
                d.on_mouse_down_out(cx.listener(|this, _, _, cx| this.dismiss_commands(cx)))
            })
            .relative()
            .size_full()
            .items_center()
            .child(
                column()
                    .w_full()
                    .h_full()
                    .when(!writing, |d| d.p(px(16.)))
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
                    .id("launch-form")
                    .when(scroll, |d| d.overflow_y_scroll())
                    .when(!writing, |d| d.child(div().flex_grow(2.)))
                    .child(form)
                    .children(dock)
                    .when(!writing, |d| d.child(div().flex_grow(3.))),
            )
            .children(self.attachments.preview.clone())
            .when(self.accepts_files(), |pane| {
                pane.when(cx.has_active_drag(), |pane| {
                    pane.child(composer::drop_overlay(self.drop_slots(), cx))
                })
                .on_drop(cx.listener(Self::drop_files))
                .on_drop(cx.listener(Self::drop_workspace_file))
            })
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

    fn composer(&self, cx: &mut Context<Self>) -> Div {
        let weak = cx.weak_entity();
        let field = composer::editor(&self.editor, cx)
            .readonly(self.readonly())
            .on_paste(move |item, window, cx| {
                weak.update(cx, |this, cx| {
                    this.readonly()
                        || this.paste(item, cx)
                        || composer::paste_quote(&this.editor, item, window, cx)
                })
                .unwrap_or(false)
            });
        #[cfg(target_os = "linux")]
        let clipboard = self.clipboard(cx);
        #[cfg(not(target_os = "linux"))]
        let clipboard = composer::quote_clipboard(&self.editor);
        let input = column()
            .gap(px(4.))
            .when(self.has_thumbnails(), |d| d.child(self.thumbnails(cx)))
            .child(composer::editor_box(clipboard, &self.editor, field, false));
        let card = composer::card(input, self.toolbar(cx), cx)
            .when(self.show_commands(), |card| card.child(self.popup(cx)));
        self.bindings(card, cx)
    }

    pub(super) fn model_bar(&self, row: Div, cx: &Context<Self>) -> Div {
        row.child(picker_strip(cx, |this, row, room, window, cx| {
            this.model_controls(row, room, window, cx)
        }))
    }

    fn model_controls(
        &self,
        row: Div,
        room: gpui::Pixels,
        window: &Window,
        cx: &Context<Self>,
    ) -> Div {
        let following = self.following_active();
        let runner = self.runner_destination();
        let (controls, loading, goal) = if following {
            let Some(selection) = self.next_selection() else {
                return row;
            };
            if selection.model().is_none() {
                return row;
            }
            (
                selection.controls(false),
                selection.pending(),
                self.draft.next.goal,
            )
        } else {
            let controls = match self.draft.identity.runner_config() {
                Some(saved) => self.selection.staged_controls(saved),
                None => self.selection.controls(runner),
            };
            let loading = (!self.draft.identity.runner_staged()
                && (self.loading.is_some() || self.selection.pending()))
                || (runner || self.draft.target.pending()) && self.resolving.is_some();
            (controls, loading, self.draft.goal)
        };
        let initial =
            !self.models_ready() && self.model_picker().is_none() && controls.selected.is_none();
        let layout = ChipLayout::new(
            room,
            controls.selected.is_some(),
            controls.parameters.as_deref(),
            controls.mode.is_some(),
            window,
        );
        row.when(!initial, |d| {
            d.child(self.model_chip(PickerChip::Model(controls.selected), layout, cx))
        })
        .when_some(controls.parameters, |d, summary| {
            d.child(self.model_chip(PickerChip::Parameters(&summary), layout, cx))
        })
        .when_some(controls.mode, |d, setting| {
            d.child(self.model_chip(PickerChip::Mode(setting), layout, cx))
        })
        .when(loading, |d| d.child(Spinner::new().xsmall()))
        .when_some(controls.exit_plan, |d, exit| {
            d.child(
                composer::mode("Plan", IconName::Map, cx).on_click(cx.listener(
                    move |this, _, w, cx| {
                        if following {
                            this.configure_next(&exit, cx);
                        } else {
                            this.configure(&exit, cx);
                        }
                        this.focus(w, cx);
                    },
                )),
            )
        })
        .when(goal, |d| {
            d.child(
                composer::mode("Goal", IconName::Target, cx).on_click(cx.listener(
                    move |this, _, w, cx| {
                        if following {
                            this.toggle_next_goal(cx);
                        } else {
                            this.toggle_goal(cx);
                        }
                        this.focus(w, cx);
                    },
                )),
            )
        })
    }

    fn toolbar(&self, cx: &Context<Self>) -> Div {
        let interactive = self.can_submit(cx);
        let bar = row()
            .h(px(26.))
            .text_size(px(12.))
            .min_w_0()
            .gap(px(10.))
            .when(!self.runner_destination(), |d| {
                d.child(self.attach_button(cx))
            });
        self.model_bar(bar, cx)
            .when(
                self.sending() || matches!(self.promotion, Promotion::Running { .. }),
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
