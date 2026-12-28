use super::{CloneSheet, Phase};
use crate::widgets::{capsule, caption, heading, neutral};
use desktop_ui::{column, material, row};
use gpui::{Context, Div, Entity, FontWeight, auto, div, prelude::*, px, rgb};
use gpui_component::{
    ActiveTheme as _, Sizable as _,
    button::ButtonVariants as _,
    input::{Input, InputState},
};

impl CloneSheet {
    pub(crate) const PICKER_WIDTH: f32 = 460.;

    pub(super) fn clone_form(&self, cx: &Context<Self>) -> Div {
        let fields = self.clone_fields(cx);
        self.clone_sheet(cx)
            .child(self.form_status(fields, cx))
            .child(self.clone_footer(cx))
    }

    pub(super) fn clone_sheet(&self, cx: &Context<Self>) -> Div {
        let header = column()
            .w_full()
            .pl(px(2.))
            .gap(px(4.))
            .items_center()
            .text_center()
            .child(
                heading("Clone Repository")
                    .text_size(px(15.))
                    .line_height(px(19.)),
            )
            .child(
                caption(format!("On {}", self.machine), cx)
                    .max_w_full()
                    .line_height(px(15.))
                    .text_color(material::secondary(cx)),
            );
        column()
            .w_full()
            .rounded(px(18.))
            .p(px(24.))
            .gap(px(20.))
            .text_size(px(13.))
            .bg(rgb(if cx.theme().is_dark() {
                0x1e1e1e
            } else {
                0xffffff
            }))
            .child(header)
    }

    pub(super) fn clone_fields(&self, cx: &Context<Self>) -> Div {
        let ink = material::label(cx);
        let card = column()
            .w_full()
            .flex_none()
            .px(px(10.))
            .rounded(px(12.))
            .bg(ink.opacity(0.031))
            .child(self.clone_row("Repository URL", &self.url))
            .child(div().w_full().h(px(1.)).flex_none().bg(ink.opacity(0.05)))
            .child(self.clone_row("Project Name", &self.name));
        column()
            .w_full()
            .flex_none()
            .gap(px(12.))
            .child(card)
            .when(self.has_url(cx), |view| self.with_destination(view, cx))
    }

    fn clone_row(&self, label: &'static str, state: &Entity<InputState>) -> Div {
        let input = Input::new(state)
            .aria_label(label)
            .large()
            .appearance(false)
            .bordered(false)
            .focus_bordered(false)
            .p_0()
            .h(px(30.))
            .text_size(px(13.))
            .text_right()
            .readonly(self.presentation.read_only())
            .disabled(matches!(self.phase, Phase::Running(_)));
        row()
            .w_full()
            .h(px(36.))
            .flex_none()
            .gap(px(10.))
            .font_weight(FontWeight::NORMAL)
            .child(div().flex_none().child(label))
            .child(input.min_w_0().flex_1())
    }

    pub(super) fn clone_footer(&self, cx: &Context<Self>) -> Div {
        let running = matches!(self.phase, Phase::Running(_));
        let cancelling = matches!(&self.phase, Phase::Running(job) if job.cancel.is_none());
        let cancel = neutral(capsule("clone-cancel", "Cancel", 70.), cancelling, cx)
            .on_click(cx.listener(|this, _, window, cx| this.cancel(window, cx)));
        let has_url = !self.presentation.read_only() && self.has_url(cx);
        let clone = capsule("clone", "Clone", 63.).loading(running);
        let clone = if has_url && self.can_start(cx) {
            clone
                .primary()
                .on_click(cx.listener(|this, _, window, cx| this.start_clone(Some(window), cx)))
        } else {
            neutral(clone, true, cx)
        };

        row()
            .w_full()
            .flex_none()
            .gap(px(8.))
            .flex_wrap()
            .child(cancel)
            .child(
                row()
                    .ml(auto())
                    .max_w_full()
                    .flex_none()
                    .gap(px(8.))
                    .flex_wrap()
                    .when(has_url && !running, |view| {
                        let check = neutral(
                            capsule("check-access", "Check Git Access", 144.),
                            !self.can_check(cx),
                            cx,
                        )
                        .loading(matches!(self.phase, Phase::Checking { .. }))
                        .on_click(cx.listener(|this, _, _, cx| this.check(cx)));
                        view.child(check)
                    })
                    .child(clone),
            )
    }
}

#[cfg(all(test, feature = "ui-frames"))]
mod tests;
