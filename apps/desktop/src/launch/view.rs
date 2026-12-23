use super::{LaunchEvent, Launcher, Menu};
use crate::{
    controls::{pill, tool},
    overlay::Overlay,
};
use desktop_ui::{column, icon, muted, row};
use gpui::{
    Context, Div, ExternalPaths, FontWeight, Render, Role, Window, div, prelude::*, px, relative,
};
use gpui_component::{
    ActiveTheme, FocusTrapElement, Sizable,
    input::{IndentInline, OutdentInline, Textarea},
    spinner::Spinner,
};
use gpui_kit_assets::IconName;

impl Render for Launcher {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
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
                    .font_weight(FontWeight::BOLD)
                    .mb(px(14.))
                    .child("What should we build?"),
            )
            .when_some(self.error.clone(), |d, error| {
                d.child(self.notice(error, cx))
            })
            .child(self.composer(cx))
            .when(self.draft.target.pane().is_none(), |d| {
                d.child(self.project_bar(cx))
            });
        column()
            .id("new-chat")
            .track_focus(&self.focus)
            .relative()
            .size_full()
            .items_center()
            .on_drop(cx.listener(|this, files: &ExternalPaths, _, cx| {
                this.add_files(files.paths().to_vec(), cx)
            }))
            .drag_over::<ExternalPaths>(|d, _, _, cx| d.border_2().border_color(cx.theme().primary))
            .child(
                column()
                    .w_full()
                    .h_full()
                    .p(px(16.))
                    .items_center()
                    .overflow_hidden()
                    .child(div().flex_grow(2.))
                    .child(form)
                    .child(div().flex_grow(3.)),
            )
            .map(|d| match &self.menu {
                Some(Menu::Modal(modal)) => {
                    d.child(modal.render(cx, cx.listener(|this, _, w, cx| this.dismiss(w, cx))))
                }
                Some(Menu::Add(focus, picker)) => {
                    let modal = Overlay::new(picker.clone(), 480., 450.);
                    d.child(
                        div()
                            .absolute()
                            .inset_0()
                            .focus_trap("add-project", focus)
                            .role(Role::Dialog)
                            .aria_label("Add Project")
                            .child(modal.render(cx, |_, window, cx| {
                                window.prevent_default();
                                cx.stop_propagation();
                            })),
                    )
                }
                _ => d,
            })
    }
}

impl Launcher {
    fn notice(&self, error: String, cx: &mut Context<Self>) -> Div {
        let retry = if self.draft.target.pending() {
            "Retry loading project"
        } else {
            "Refresh models"
        };
        row()
            .gap_2()
            .px_2()
            .text_color(cx.theme().danger)
            .child(div().flex_1().min_w_0().child(error))
            .child(
                tool("retry", retry, IconName::RefreshCw, cx)
                    .on_click(cx.listener(|this, _, _, cx| this.reload(cx))),
            )
            .child(
                tool("dismiss", "Dismiss", IconName::X, cx).on_click(cx.listener(
                    |this, _, _, cx| {
                        this.error = None;
                        cx.notify();
                    },
                )),
            )
    }

    fn composer(&self, cx: &mut Context<Self>) -> Div {
        let field = Textarea::new(&self.editor)
            .xsmall()
            .appearance(false)
            .text_size(px(13.))
            .line_height(px(17.))
            .aria_label("Message")
            .readonly(self.sending.is_some());
        column()
            .w_full()
            .min_w_0()
            .rounded(px(25.))
            .border_1()
            .border_color(cx.theme().foreground.opacity(0.14))
            .bg(cx.theme().background)
            .shadow_sm()
            .p(px(11.))
            .gap(px(10.))
            .when(!self.draft.files.is_empty(), |d| {
                d.child(self.attachments(cx))
            })
            .child(
                div()
                    .mx(px(-4.))
                    .py(px(6.))
                    .max_h(px(240.))
                    .capture_action(cx.listener(|this, _: &IndentInline, window, cx| {
                        if !this.editor.read(cx).is_composing() {
                            window.focus_next(cx);
                            cx.stop_propagation();
                        }
                    }))
                    .capture_action(cx.listener(|this, _: &OutdentInline, window, cx| {
                        if !this.editor.read(cx).is_composing() {
                            window.focus_prev(cx);
                            cx.stop_propagation();
                        }
                    }))
                    .child(field),
            )
            .child(self.toolbar(cx))
    }

    fn attachments(&self, cx: &Context<Self>) -> Div {
        row()
            .gap_1()
            .flex_wrap()
            .children(
                self.draft
                    .files
                    .iter()
                    .enumerate()
                    .map(|(index, attachment)| {
                        let file = attachment.name.clone();
                        row()
                            .rounded_lg()
                            .px_2()
                            .gap_1()
                            .bg(cx.theme().muted)
                            .child(icon(IconName::File, 14.))
                            .child(div().max_w(px(156.)).truncate().child(file))
                            .child(
                                tool(("remove", index), "Remove attachment", IconName::X, cx)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        if this.sending.is_none() && index < this.draft.files.len()
                                        {
                                            this.draft
                                                .files
                                                .remove(index)
                                                .discard(&this.draft.store.attachments);
                                            this.save_draft(cx);
                                            cx.notify();
                                        }
                                    })),
                            )
                    }),
            )
    }

    fn toolbar(&self, cx: &Context<Self>) -> Div {
        let has_content =
            !self.editor.read(cx).value().trim().is_empty() || !self.draft.files.is_empty();
        let interactive = has_content && self.can_submit();
        let primary = cx.theme().primary;
        let label = self
            .model
            .as_ref()
            .map_or("Select a model", |m| m.name.as_str())
            .to_owned();
        let parameters = self.summary();
        row()
            .h(px(26.))
            .text_size(px(12.))
            .min_w_0()
            .gap(px(10.))
            .child(
                tool("attach", "Attach", IconName::Plus, cx)
                    .on_click(cx.listener(|this, _, _, cx| this.attach(cx))),
            )
            .child(
                row()
                    .id("model")
                    .role(Role::Button)
                    .aria_label("Model")
                    .min_w_0()
                    .max_w(relative(0.58))
                    .cursor_pointer()
                    .when(self.model.is_none(), |d| {
                        d.text_color(cx.theme().muted_foreground)
                    })
                    .on_click(cx.listener(|this, _, window, cx| this.models(window, cx)))
                    .child(div().truncate().child(label)),
            )
            .when(!parameters.is_empty(), |d| {
                d.child(
                    muted(parameters, cx)
                        .id("model-params")
                        .role(Role::Button)
                        .aria_label("Model parameters")
                        .min_w_0()
                        .truncate()
                        .cursor_pointer()
                        .on_click(
                            cx.listener(|this, _, window, cx| this.parameters_menu(window, cx)),
                        ),
                )
            })
            .when(
                self.loading.is_some() || self.draft.target.pending() && self.resolving.is_some(),
                |d| d.child(Spinner::new().xsmall()),
            )
            .child(div().flex_1())
            .when(self.sending.is_some() || self.staging.is_some(), |d| {
                d.child(Spinner::new().small())
            })
            .child(
                row()
                    .id("send")
                    .role(Role::Button)
                    .aria_label("Send")
                    .justify_center()
                    .size(px(26.))
                    .flex_none()
                    .rounded_full()
                    .bg(cx.theme().muted)
                    .text_color(cx.theme().foreground.opacity(0.22))
                    .when(interactive, |d| {
                        d.cursor_pointer()
                            .bg(primary)
                            .text_color(cx.theme().primary_foreground)
                            .on_click(cx.listener(|this, _, window, cx| this.submit(window, cx)))
                    })
                    .child(icon(IconName::ArrowUp, 15.)),
            )
    }

    fn summary(&self) -> String {
        let Some(model) = &self.model else {
            return String::new();
        };
        self.catalog
            .options(&model.harness)
            .take(2)
            .map(|setting| {
                self.draft
                    .parameters
                    .get(&setting.id)
                    .and_then(|value| setting.options.iter().find(|choice| &choice.value == value))
                    .map_or_else(|| setting.title().to_owned(), |choice| choice.name.clone())
            })
            .collect::<Vec<_>>()
            .join(" · ")
    }

    fn project_bar(&self, cx: &Context<Self>) -> Div {
        row().min_w_0().gap_2().child(self.run_controls(cx)).when(
            self.models_ready() && self.catalog.harnesses.iter().all(|h| !h.harness.enabled),
            |d| {
                d.child(
                    pill("manage", "Manage harnesses", cx)
                        .child("Manage Harnesses…")
                        .on_click(cx.listener(|_, _, _, cx| cx.emit(LaunchEvent::Settings))),
                )
            },
        )
    }
}
