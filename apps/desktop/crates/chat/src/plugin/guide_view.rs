use super::guide::{Guide, Step};
use super::{Connect, ConnectEvent::Dismiss, Form};
use crate::{controls, sheet};
use desktop_ui::{column, icon, muted, row};
use gpui::{App, Context, Div, FontWeight, Role, Stateful, div, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

impl Connect {
    pub(super) fn guide_sheet(
        &self,
        form: &Form,
        guide: &Guide,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        let mut steps = column()
            .rounded(px(10.))
            .border_1()
            .border_color(cx.theme().border.opacity(0.6))
            .bg(cx.theme().foreground.opacity(0.035));
        for (index, step) in guide.steps.iter().enumerate() {
            if index > 0 {
                steps = steps.child(div().ml(px(46.)).h(px(1.)).bg(cx.theme().border));
            }
            steps = steps.child(self.step_row(form, guide, index, step, cx));
        }
        let mut body = column().gap(px(10.));
        if !guide.steps.is_empty() {
            body = body.child(steps);
        }
        if guide.current().is_none()
            && let Some(error) = &self.error
        {
            body = body.child(error_label(error, cx));
        }
        let sheet = column()
            .id("guide-content")
            .relative()
            .max_w(px(460.))
            .w_full()
            .max_h_full()
            .min_h_0()
            .overflow_y_scroll()
            .rounded(px(16.))
            .bg(cx.theme().background)
            .shadow_lg()
            .px(px(28.))
            .pt(px(32.))
            .pb(px(24.))
            .gap(px(18.))
            .child(header(&form.page.title, cx))
            .child(body.flex_none())
            .child(self.guide_primary(form, guide, cx))
            .child(self.corner_buttons(guide, cx));
        column()
            .id("chat-sheet")
            .aria_label(form.page.title.clone())
            .absolute()
            .inset_0()
            .occlude()
            .items_center()
            .justify_center()
            .p(px(16.))
            .text_size(px(13.))
            .bg(gpui::black().opacity(0.25))
            .track_focus(&self.focus)
            .child(sheet)
    }

    fn step_row(
        &self,
        form: &Form,
        guide: &Guide,
        index: usize,
        step: &Step,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        let active = guide.current() == Some(index);
        let done = guide.finished(index);
        let mut label = format!(
            "Step {} of {}, {}",
            index + 1,
            guide.steps.len(),
            step.title
        );
        if done {
            label.push_str(", done");
        }
        let title = row()
            .id("guide-step-title")
            .min_h(px(22.))
            .aria_label(label.clone())
            .when(active, |s| s.font_weight(FontWeight::SEMIBOLD))
            .when(!active && !done, |s| {
                s.text_color(cx.theme().muted_foreground)
            })
            .child(step.title.clone());
        let content = column()
            .flex_1()
            .min_w_0()
            .gap(px(10.))
            .child(title)
            .when(active, |s| {
                s.child(self.current_step(form, guide, step, cx))
            });
        row()
            .id(("guide-step", index))
            .items_start()
            .gap(px(12.))
            .px(px(12.))
            .py(px(9.))
            .rounded(px(9.))
            .child(marker(index, active, done, cx))
            .child(content)
            .when(self.task.is_none() && guide.can_revisit(index), |s| {
                let hover = cx.theme().foreground.opacity(0.05);
                s.role(Role::Button)
                    .aria_label(label)
                    .cursor_pointer()
                    .hover(move |s| s.bg(hover))
                    .on_click(
                        cx.listener(move |view, _, window, cx| view.revisit(index, window, cx)),
                    )
            })
    }

    fn current_step(&self, form: &Form, guide: &Guide, step: &Step, cx: &Context<Self>) -> Div {
        let loading = self.task.is_some();
        let mut body = column()
            .gap(px(10.))
            .child(muted(step.detail.clone(), cx).text_size(px(12.)));
        let fields = &form.page.fields;
        for i in step.indices(fields) {
            if fields[i].visible(fields, |i| form.value(i, cx)) {
                body = body.child(form.field(i, &fields[i], loading, cx));
            }
        }
        if guide.can_save()
            && let Some(link) = &step.link
        {
            body = body.child(
                sheet::button("final-guide-link", link.title.clone(), false, !loading, cx)
                    .self_start()
                    .gap(px(6.))
                    .child(icon(IconName::ExternalLink, 12.))
                    .when(!loading, |s| {
                        s.on_click(cx.listener(|view, _, _, cx| {
                            let Some(form) = &view.form else { return };
                            let Some(guide) = form.guide() else { return };
                            match guide.link(&form.page.fields, |i| form.value(i, cx)) {
                                Ok(url) => cx.open_url(&url),
                                Err(error) => view.error = Some(error.to_string()),
                            }
                            cx.notify();
                        }))
                    }),
            );
        }
        if let Some(error) = &self.error {
            body = body.child(error_label(error, cx));
        }
        body
    }

    fn guide_primary(&self, form: &Form, guide: &Guide, cx: &Context<Self>) -> Stateful<Div> {
        if self.task.is_some() {
            return row()
                .id("guide-loading")
                .aria_label("Working")
                .flex_none()
                .h(px(34.))
                .justify_center()
                .rounded(px(7.))
                .bg(cx.theme().primary.opacity(0.5))
                .child(controls::spinner());
        }
        let enabled = form.ready(guide, cx);
        let opens_link = !guide.can_save()
            && guide
                .current()
                .is_some_and(|i| guide.steps[i].link.is_some());
        sheet::button("confirm", form.primary(), true, enabled, cx)
            .flex_none()
            .min_h(px(34.))
            .gap(px(6.))
            .when(opens_link, |s| s.child(icon(IconName::ExternalLink, 14.)))
            .when(enabled, |s| {
                s.on_click(cx.listener(|view, _, window, cx| view.submit(window, cx)))
            })
    }

    fn corner_buttons(&self, guide: &Guide, cx: &Context<Self>) -> Div {
        let loading = self.task.is_some();
        let fill = cx.theme().foreground.opacity(0.07);
        row()
            .absolute()
            .top(px(12.))
            .left(px(12.))
            .right(px(12.))
            .when_some(guide.back(), |s, index| {
                s.child(
                    controls::tool("guide-back", IconName::ChevronLeft, "Back", cx)
                        .bg(fill)
                        .when(loading, |s| s.opacity(0.5))
                        .when(!loading, |s| {
                            s.on_click(cx.listener(move |view, _, window, cx| {
                                view.revisit(index, window, cx)
                            }))
                        }),
                )
            })
            .child(controls::spacer())
            .child(
                controls::tool("guide-close", IconName::X, "Close", cx)
                    .bg(fill)
                    .on_click(cx.listener(|_, _, _, cx| cx.emit(Dismiss))),
            )
    }
}

fn header(title: &str, cx: &App) -> Div {
    column()
        .flex_none()
        .items_center()
        .gap(px(12.))
        .child(
            row()
                .size(px(60.))
                .justify_center()
                .rounded(px(14.))
                .bg(cx.theme().muted)
                .text_color(cx.theme().muted_foreground)
                .child(icon(IconName::Puzzle, 34.)),
        )
        .child(
            div()
                .text_size(px(20.))
                .font_weight(FontWeight::SEMIBOLD)
                .child(title.to_owned()),
        )
}

fn marker(index: usize, active: bool, done: bool, cx: &App) -> Div {
    let theme = cx.theme();
    let circle = row()
        .flex_none()
        .size(px(22.))
        .justify_center()
        .rounded_full()
        .text_size(px(12.))
        .font_weight(FontWeight::SEMIBOLD);
    if done {
        return circle
            .bg(theme.success)
            .text_color(gpui::white())
            .child(icon(IconName::Check, 14.));
    }
    circle
        .when(active, |s| {
            s.bg(theme.primary).text_color(theme.primary_foreground)
        })
        .when(!active, |s| {
            s.border_1()
                .border_color(theme.border)
                .text_color(theme.muted_foreground)
        })
        .child((index + 1).to_string())
}

fn error_label(message: &str, cx: &App) -> Stateful<Div> {
    div()
        .id("guide-error")
        .text_size(px(12.))
        .text_color(cx.theme().danger)
        .aria_label(format!("Error: {message}"))
        .child(message.to_owned())
}
