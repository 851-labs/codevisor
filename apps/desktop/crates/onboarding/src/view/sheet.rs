use super::*;
use gpui::Stateful;

pub(super) fn layout() -> Div {
    column()
        .w_full()
        .max_w(px(460.))
        .items_center()
        .gap(px(14.))
}

impl View<'_, '_> {
    pub(super) fn sheet(
        &self,
        id: &'static str,
        icon: Icon,
        title: impl Into<SharedString>,
        detail: impl Into<SharedString>,
    ) -> Stateful<Div> {
        let title = title.into();
        let detail = detail.into();
        let header = column()
            .gap(px(10.))
            .items_center()
            .w_full()
            .child(icon.text_color(self.cx.theme().muted_foreground))
            .child(
                column()
                    .items_center()
                    .gap(px(4.))
                    .w_full()
                    .child(title_text(title.clone(), 16., 21.))
                    .child(
                        muted(detail.clone(), self.cx)
                            .max_w_full()
                            .text_size(px(12.))
                            .line_height(px(17.))
                            .text_center(),
                    ),
            );
        self.card()
            .p(px(24.))
            .items_center()
            .gap(px(20.))
            .shadow_md()
            .id(id)
            .role(Role::Dialog)
            .aria_label(title)
            .aria_description(detail)
            .child(header)
    }

    pub(super) fn waiting(&self, message: &'static str) -> Stateful<Div> {
        row()
            .gap(px(8.))
            .text_size(px(12.))
            .id("waiting")
            .role(Role::Status)
            .aria_label(message)
            .when(!self.cx.reduce_motion(), |d| {
                d.child(Spinner::new().small())
            })
            .child(muted(message, self.cx))
    }
}
