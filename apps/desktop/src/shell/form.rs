use super::*;

impl Shell {
    fn local_button(&self, cx: &Context<Self>) -> Option<impl IntoElement> {
        let worktree = self
            .worktree
            .as_ref()
            .filter(|tree| self.show_local_button(tree, cx))?
            .clone();
        Some(
            row()
                .gap_2()
                .child(
                    Button::new("worktree-server")
                        .flex_1()
                        .label(worktree.label())
                        .when(worktree.is_packaged(), |button| {
                            button.tooltip(
                                "Run the bundled server and open it automatically next time",
                            )
                        })
                        .disabled(self.connecting.is_some())
                        .on_click(cx.listener(move |this, _, w, cx| {
                            if this.connecting.is_none() && this.show_local_button(&worktree, cx) {
                                this.connect_worktree(worktree.clone(), w, cx);
                            }
                        })),
                )
                .children(self.packaged_choice(None, cx)),
        )
    }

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
                    .map(desktop_ui::titlebar),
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
                    .children(self.local_button(cx))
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
