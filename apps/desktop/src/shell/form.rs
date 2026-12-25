use super::*;

impl Shell {
    pub(super) fn form(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let busy = self.connecting.is_some();
        column()
            .size_full()
            .items_center()
            .justify_center()
            .bg(cx.theme().background)
            .child(
                div()
                    .absolute()
                    .top_0()
                    .w_full()
                    .h(px(52.))
                    .window_control_area(WindowControlArea::Drag),
            )
            .child(
                column()
                    .gap(px(12.))
                    .w(px(390.))
                    .child(
                        column()
                            .items_center()
                            .gap(px(12.))
                            .mb_3()
                            .child(
                                icon(IconName::PanelsTopLeft, 42.).text_color(cx.theme().primary),
                            )
                            .child(
                                div()
                                    .font_weight(FontWeight::BOLD)
                                    .text_size(px(23.))
                                    .child("Connect to Codevisor"),
                            )
                            .child(muted("Choose the server where your agents run.", cx)),
                    )
                    .child(
                        Input::new(&self.address)
                            .aria_label("Server address")
                            .disabled(busy),
                    )
                    .child(
                        Input::new(&self.token)
                            .aria_label("Connection token")
                            .disabled(busy),
                    )
                    .child(
                        Checkbox::new("save-server")
                            .label("Remember this connection on this device")
                            .checked(self.remember)
                            .disabled(busy)
                            .on_change(cx.listener(|this, remember, _, cx| {
                                this.remember = *remember;
                                cx.notify();
                            })),
                    )
                    .when_some(self.error.clone(), |d, error| {
                        d.child(div().text_color(cx.theme().danger).child(error))
                    })
                    .child(
                        Button::new("connect")
                            .primary()
                            .label(if busy { "Connecting…" } else { "Connect" })
                            .loading(busy)
                            .on_click(cx.listener(|this, _, window, cx| this.submit(window, cx))),
                    )
                    .when_some(connections::Worktree::current(), |form, worktree| {
                        form.child(
                            Button::new("worktree-server")
                                .label("Connect to Worktree Server")
                                .disabled(busy)
                                .on_click(cx.listener(move |this, _, w, cx| {
                                    this.connect_worktree(worktree.clone(), w, cx)
                                })),
                        )
                    })
                    .when(Self::cloud_origin().is_some(), |d| {
                        d.child(
                            Button::new("connect-cloud")
                                .label(if self.cloud.is_some() {
                                    "Codevisor Account…"
                                } else if self.restoring_cloud.is_some()
                                    || self
                                        .account
                                        .as_ref()
                                        .is_some_and(|account| account.read(cx).restoring_session())
                                {
                                    "Restoring Codevisor Account…"
                                } else {
                                    "Sign in to Codevisor Cloud…"
                                })
                                .disabled(busy)
                                .on_click(cx.listener(|this, _, w, cx| this.show_account(w, cx))),
                        )
                    })
                    .children(self.remembered_rows(cx))
                    .children(self.connected_rows(cx)),
            )
    }
}
