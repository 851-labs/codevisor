use super::{
    Connect,
    ConnectEvent::Dismiss,
    Form,
    api::{Operation, SignIn},
    fields::{Field, web_url},
};
use crate::{controls, sheet};
use desktop_ui::{column, muted, row};
use gpui::{Context, Div, KeyDownEvent, Render, Stateful, Window, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{Escape, Input},
};
use gpui_kit_assets::IconName;

impl Render for Connect {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let sheet = if let Some(form) = &self.form
            && let Some(guide) = form.guide()
        {
            self.guide_sheet(form, guide, cx)
        } else {
            self.standard_sheet(cx)
        };
        sheet
            .capture_action(cx.listener(|_, _: &Escape, _, cx| {
                cx.emit(Dismiss);
                cx.stop_propagation();
            }))
            .on_key_down(cx.listener(|view, event: &KeyDownEvent, w, cx| {
                let key = &event.keystroke;
                if key.key == "escape" {
                    cx.emit(Dismiss);
                } else if key.key == "enter"
                    && key.modifiers == gpui::Modifiers::default()
                    && view.focus.is_focused(w)
                    && view.form.as_ref().and_then(Form::guide).is_some()
                {
                    view.submit(w, cx);
                } else {
                    return;
                }
                w.prevent_default();
                cx.stop_propagation();
            }))
    }
}

impl Connect {
    fn standard_sheet(&self, cx: &Context<Self>) -> Stateful<Div> {
        let loading = self.task.is_some();
        let mut title = format!("Connect {}", self.request.name);
        let mut body = column().gap(px(12.));
        let mut label = "Retry";
        let mut cancel = true;
        if let Some(form) = &self.form {
            title = form.page.title.clone();
            label = form.primary();
            body = body.child(form.render(loading, cx));
            cancel = !matches!(form.page.operation, Operation::Close);
        } else if loading {
            body = body.child(row().justify_center().child(controls::spinner()));
        }
        if let Some(error) = &self.error {
            body = body.child(div().text_color(cx.theme().danger).child(error.clone()));
        }
        let actions = row()
            .gap(px(8.))
            .when(cancel, |s| {
                s.child(
                    sheet::button("cancel", "Not Now", false, true, cx)
                        .on_click(cx.listener(|_, _, _, cx| cx.emit(Dismiss))),
                )
            })
            .child(controls::spacer())
            .when(loading && self.form.is_some(), |s| {
                s.child(controls::spinner())
            })
            .when(!loading || self.form.is_some(), |s| {
                s.child(
                    sheet::button("confirm", label, true, !loading, cx).when(!loading, |s| {
                        s.on_click(cx.listener(|view, _, w, cx| view.submit(w, cx)))
                    }),
                )
            });
        sheet::overlay(&self.focus, IconName::Puzzle, title, body, actions, cx)
    }
}

impl Form {
    fn render(&self, loading: bool, cx: &Context<Connect>) -> Div {
        let mut body = column().gap(px(10.));
        if !self.page.message.is_empty() {
            body = body.child(self.page.message.clone());
        }
        for (i, link) in self.page.links.iter().enumerate() {
            if web_url(&link.url) {
                let url = link.url.clone();
                body = body.child(
                    sheet::button(("plugin-link", i), link.title.clone(), false, true, cx)
                        .self_start()
                        .on_click(move |_, _, cx| cx.open_url(&url)),
                );
            }
        }
        if let Some(label) = &self.label {
            body = body.child(
                column().gap(px(4.)).child("Name").child(
                    Input::new(label)
                        .small()
                        .aria_label("Name")
                        .readonly(loading),
                ),
            );
        }
        for (i, field) in self.page.fields.iter().enumerate() {
            if field.visible(&self.page.fields, |index| self.value(index, cx)) {
                body = body.child(self.field(i, field, loading, cx));
            }
        }
        if matches!(
            self.page.operation,
            Operation::Install {
                mode: SignIn::Optional,
                ..
            }
        ) {
            body = body.child(
                sheet::button("oauth", "Use OAuth", self.use_oauth, !loading, cx)
                    .aria_selected(self.use_oauth)
                    .when(!loading, |s| {
                        s.on_click(cx.listener(|view, _, _, cx| {
                            if let Some(form) = &mut view.form {
                                form.use_oauth = !form.use_oauth;
                                cx.notify();
                            }
                        }))
                    }),
            );
        }
        body
    }

    pub(super) fn field(
        &self,
        index: usize,
        field: &Field,
        loading: bool,
        cx: &Context<Connect>,
    ) -> impl IntoElement {
        let editor = &self.editors[index];
        let choices = match field.kind.as_str() {
            "boolean" => vec![("true", "Yes"), ("false", "No")],
            "choice" => field
                .choices
                .iter()
                .map(|c| (c.value.as_str(), c.label.as_str()))
                .collect(),
            _ => Vec::new(),
        };
        let control = if choices.is_empty() {
            Input::new(editor)
                .small()
                .aria_label(field.label.clone())
                .readonly(loading)
                .into_any_element()
        } else {
            let current = editor.read(cx).value();
            row()
                .gap(px(6.))
                .flex_wrap()
                .children(choices.into_iter().enumerate().map(|(i, (value, label))| {
                    let handle = editor.clone();
                    let chosen = current.as_ref() == value;
                    let value = value.to_owned();
                    sheet::button(("choice", i), label, chosen, !loading, cx)
                        .aria_selected(chosen)
                        .when(!loading, |s| {
                            s.on_click(cx.listener(move |_, _, w, cx| {
                                handle
                                    .update(cx, |input, cx| input.set_value(value.clone(), w, cx));
                                cx.notify();
                            }))
                        })
                }))
                .into_any_element()
        };
        column()
            .id(("plugin-field", index))
            .gap(px(4.))
            .when(self.guide().is_none() || !field.text_input(), |s| {
                s.child(field.label.clone())
            })
            .child(control)
            .when_some(field.help.clone(), |s, text| {
                s.child(muted(text, cx).text_size(px(12.)))
            })
    }
}
