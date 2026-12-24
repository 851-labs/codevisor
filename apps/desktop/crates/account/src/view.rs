use super::*;
use desktop_ui::{column, icon, muted, row};
use gpui::{Anchor, Div, FontWeight, Render, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    input::{Input, InputContentType},
    menu::{DropdownMenu, PopupMenuItem},
    spinner::Spinner,
};
use gpui_kit_assets::IconName as I;

impl Render for AccountPane {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let v = View { p: self, cx };
        let title = match self.page {
            Page::Accounts(_) => "Connected Accounts",
            Page::Agents(_) | Page::Disconnect(_) => "Connected Agents",
            _ => "Account",
        };
        let mut content = column().w_full().max_w(px(680.)).flex_none().gap(px(16.));
        if let Some(code) = self.browser.as_ref().and_then(Browser::sign_in_code) {
            content = content.child(v.sign_in_prompt(code));
        } else {
            if matches!(self.page, Page::Home | Page::Accounts(_) | Page::Agents(_))
                && self.approval.is_none()
            {
                content = content.children(v.error());
            }
            if self.browser.is_some() {
                content = content.child(
                    row()
                        .gap(px(8.))
                        .child(Spinner::new().small())
                        .child(
                            v.note("Finish connecting your account in your browser.")
                                .flex_1(),
                        )
                        .child(v.cancel()),
                );
            }
            content = content.child(v.page());
        }
        column()
            .id("account-pane")
            .size_full()
            .overflow_hidden()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|p, event: &gpui::KeyDownEvent, _, cx| {
                if event.keystroke.key == "escape" {
                    p.back(cx);
                    cx.stop_propagation()
                }
            }))
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .text_size(px(13.))
            .line_height(px(18.))
            .child(
                row()
                    .flex_none()
                    .h(px(48.))
                    .px(px(14.))
                    .gap(px(5.))
                    .child(
                        Button::new("account-back")
                            .small()
                            .accessibility_label("Back")
                            .tooltip("Back")
                            .on_click(cx.listener(|p, _, _, c| p.back(c)))
                            .ghost()
                            .icon(I::ChevronLeft)
                            .disabled(self.committing),
                    )
                    .child(
                        div()
                            .flex_1()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_size(px(15.))
                            .child(title),
                    )
                    .when(
                        matches!(self.page, Page::Home)
                            && self.approval.is_none()
                            && self.cloud.is_some(),
                        |bar| {
                            bar.child(
                                Button::new("machine-code")
                                    .small()
                                    .ghost()
                                    .icon(I::LaptopMinimalCheck)
                                    .tooltip("Authorize a Machine…")
                                    .accessibility_label("Authorize a Machine")
                                    .disabled(self.busy())
                                    .on_click(cx.listener(|p, _, w, c| p.enter_code(w, c))),
                            )
                        },
                    ),
            )
            .child(
                column()
                    .id("account-body")
                    .min_h_0()
                    .flex_1()
                    .overflow_y_scroll()
                    .items_center()
                    .px(px(20.))
                    .pb(px(20.))
                    .pt(px(6.))
                    .child(content),
            )
    }
}

struct View<'a, 'b> {
    p: &'a AccountPane,
    cx: &'a Context<'b, AccountPane>,
}
impl View<'_, '_> {
    fn page(&self) -> Div {
        match &self.p.page {
            Page::Home => match &self.p.approval {
                Some(approval) => self.approval(approval),
                None => self.account(),
            },
            Page::Email(form) => self.email(form),
            Page::EnterCode(form) => self.enter_code(form),
            Page::Accounts(list) => self.accounts(list.as_deref()),
            Page::Agents(list) => self.agents(list.as_ref()),
            #[cfg(feature = "relay")]
            Page::Trust(review) => self.trust_key(review),
            Page::Delete => self.confirm(
                "Delete Cloud Account?".into(),
                "This permanently deletes your Cloud account and disconnects all your machines. This cannot be undone.",
                "Delete Cloud Account",
            ),
            Page::Disconnect(agent) => self.confirm(
                format!("Disconnect {}?", agent.name),
                "It stops working right away. To use it again, add Codevisor to it and allow it again.",
                "Disconnect",
            ),
        }
    }

    fn sign_in_prompt(&self, code: &str) -> Div {
        let instruction = "If this code matches the one in your browser, choose “Connect machine” there, then return to Codevisor.";
        self.sheet(
            "Sign in to Codevisor",
            self.code_card(code.to_owned(), instruction),
            self.footer().child(
                self.button("Open Browser", |p, _, cx| p.open_sign_in(cx))
                    .disabled(false)
                    .primary(),
            ),
        )
    }

    fn code_card(&self, code: String, prompt: &'static str) -> Div {
        self.card()
            .child(
                div()
                    .text_center()
                    .text_size(px(24.))
                    .line_height(px(32.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(code),
            )
            .child(self.note(prompt).text_center())
    }

    fn button(
        &self,
        label: &'static str,
        f: impl Fn(&mut AccountPane, &mut Window, &mut Context<AccountPane>) + 'static,
    ) -> Button {
        Button::new(label)
            .label(label)
            .small()
            .compact()
            .disabled(self.p.busy())
            .on_click(self.cx.listener(move |p, _, w, c| f(p, w, c)))
    }
    fn note(&self, s: impl Into<gpui::SharedString>) -> Div {
        muted(s, self.cx).text_size(px(12.)).line_height(px(16.))
    }
    fn error(&self) -> Option<Div> {
        self.p
            .error
            .map(|e| self.note(e.to_string()).text_color(self.cx.theme().danger))
    }
    fn card(&self) -> Div {
        column()
            .w_full()
            .flex_none()
            .rounded(px(10.))
            .border_1()
            .border_color(self.cx.theme().border)
            .bg(self.cx.theme().colors.list)
            .px(px(12.))
            .py(px(9.))
            .gap(px(10.))
    }
    fn cancel(&self) -> Button {
        self.button("Cancel", |p, _, c| p.back(c))
            .disabled(self.p.committing)
    }
    fn footer(&self) -> Div {
        row().gap(px(8.)).child(self.cancel()).child(div().flex_1())
    }
    fn sheet(&self, title: impl Into<gpui::SharedString>, body: Div, footer: Div) -> Div {
        column().items_center().pt(px(24.)).child(
            column()
                .w_full()
                .max_w(px(460.))
                .p(px(24.))
                .gap(px(20.))
                .rounded(px(14.))
                .shadow_lg()
                .border_1()
                .border_color(self.cx.theme().border)
                .bg(self.cx.theme().background)
                .child(
                    div()
                        .text_center()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_size(px(17.))
                        .line_height(px(22.))
                        .child(title.into()),
                )
                .child(body)
                .children(self.error())
                .child(footer),
        )
    }
    fn confirm(&self, title: String, description: &'static str, accept: &'static str) -> Div {
        self.sheet(
            title,
            column().child(description),
            self.footer().child(
                self.button(accept, |p, _, c| p.confirm(c))
                    .danger()
                    .loading(self.p.committing),
            ),
        )
    }
    fn login(&self) -> gpui::AnyElement {
        let Some(cloud) = &self.p.cloud else {
            return self
                .button("Try Again", |p, _, c| {
                    if p.restore.pending() {
                        p.retry_restore(c);
                    } else {
                        p.discover(c);
                    }
                })
                .into_any_element();
        };
        let providers = cloud.providers.clone();
        let weak = self.cx.weak_entity();
        Button::new("sign-in-menu")
            .small()
            .compact()
            .label("Sign In")
            .disabled(self.p.busy() || providers.is_empty())
            .dropdown_menu_with_anchor(Anchor::TopRight, move |mut menu, _, _| {
                for &provider in &providers {
                    let weak = weak.clone();
                    menu = menu.item(
                        PopupMenuItem::new(provider.title())
                            .icon(provider.icon())
                            .on_click(move |_, w, c| {
                                let _ = weak.update(c, |p, c| {
                                    if p.session.is_none() && matches!(p.page, Page::Home) {
                                        p.sign_in(provider, w, c);
                                    }
                                });
                            }),
                    );
                }
                menu
            })
            .into_any_element()
    }
    fn restoring(&self) -> Div {
        let mut actions = row().flex_wrap().gap(px(8.));
        let mut card = self.card().child("Codevisor Account");
        if let Restore::Waiting { problem, timer, .. } = &self.p.restore {
            let status = if timer.is_some() {
                "Couldn't verify your saved sign-in. Codevisor will retry automatically."
            } else {
                "Couldn't verify your saved sign-in."
            };
            card = card
                .child(self.note(status))
                .child(self.note(problem.to_string()));
            actions = actions.child(self.button("Try Again", |p, _, cx| {
                p.retry_restore(cx);
            }));
        } else {
            card = card.child(
                row()
                    .gap(px(8.))
                    .child(Spinner::new().small())
                    .child(self.note("Checking your saved sign-in…")),
            );
        }
        if self.p.cloud.is_some() {
            actions = actions.child(self.login());
        }
        card.child(
            actions.child(
                self.button("Sign Out", |p, _, cx| {
                    if p.restore.pending() {
                        p.sign_out(true, cx);
                    }
                })
                .disabled(false),
            ),
        )
    }
    fn account(&self) -> Div {
        let p = self.p;
        if p.restore.pending() {
            return self.restoring();
        }
        if p.job.is_some() {
            return self
                .card()
                .child(
                    row()
                        .gap(px(12.))
                        .child(Spinner::new().small())
                        .child(self.note(if p.cloud.is_none() {
                            "Loading…"
                        } else if p.session.is_none() && p.committing && p.identity.is_some() {
                            "Updating account…"
                        } else {
                            "Signing in…"
                        })),
                );
        }
        let subtitle = p
            .session
            .as_ref()
            .map(|s| s.user.email.as_deref().unwrap_or("Signed in"))
            .unwrap_or("Sign in to connect to your machines from anywhere.");
        let mut body = column().gap(px(18.)).child(
            self.card().child(
                row()
                    .gap(px(12.))
                    .py(px(4.))
                    .child(
                        icon(I::CircleUserRound, 40.).text_color(self.cx.theme().muted_foreground),
                    )
                    .child(
                        column()
                            .min_w_0()
                            .flex_1()
                            .gap(px(4.))
                            .child(
                                div()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child("Codevisor Account"),
                            )
                            .child(self.note(subtitle.to_owned())),
                    )
                    .child(if p.session.is_some() {
                        self.button("Sign Out", |p, _, c| p.sign_out(true, c))
                            .into_any_element()
                    } else {
                        self.login()
                    }),
            ),
        );
        #[cfg(any(target_os = "linux", windows))]
        if let Some(registration) = desktop_ui::browser_sign_in::setting(self.cx) {
            body = body.child(self.card().child(registration));
        }
        if let Some(session) = &p.session {
            if let Some(error) = session.hub_error {
                body = body.child(self.note(if error == Problem::Protocol {
                    error.to_string()
                } else {
                    "Reconnecting to Codevisor Cloud…".to_string()
                }))
            }
            let accounts = self
                .button("Connected Accounts", |p, _, c| p.accounts(c))
                .ghost()
                .icon(I::UserRoundCheck)
                .w_full()
                .justify_start();
            let links = self.card().child(accounts).when(p.show_agents, |card| {
                card.child(
                    self.button("Connected Agents", |p, _, c| p.agents(c))
                        .ghost()
                        .icon(I::Plug)
                        .w_full()
                        .justify_start(),
                )
            });
            let description = column()
                .gap(px(3.))
                .flex_1()
                .child("Delete cloud account")
                .child(
                    self.note("Permanently deletes your account and disconnects your machines."),
                );
            let delete = self
                .button("Delete…", |pane, _, cx| {
                    pane.error = None;
                    pane.page = Page::Delete;
                    cx.notify();
                })
                .text_color(self.cx.theme().danger);
            body = body.child(links).child(self.machines(session)).child(
                self.card()
                    .child(row().gap(px(16.)).child(description).child(delete)),
            );
        }
        body
    }

    fn enter_code(&self, form: &Form) -> Div {
        let prompt = "Enter the code or paste the approval link from “codevisor auth login” on your machine.";
        let input = Input::new(&form.email).aria_label("Machine code");
        let next = self
            .button("Continue", |p, w, c| p.submit(false, w, c))
            .primary()
            .disabled(form.email.read(self.cx).value().is_empty());
        self.sheet(
            "Authorize this machine?",
            column().gap(px(12.)).child(self.note(prompt)).child(input),
            self.footer().child(next),
        )
    }
}
impl Provider {
    fn title(self) -> &'static str {
        match self {
            Self::GitHub => "Sign in with GitHub",
            Self::Apple => "Sign in with Apple",
            Self::Email => "Sign in with Email",
            Self::Dev => "Use Development Account",
        }
    }
    fn icon(self) -> I {
        match self {
            Self::GitHub => I::Github,
            Self::Apple => I::Apple,
            Self::Email => I::Mail,
            Self::Dev => I::Hammer,
        }
    }
}
mod machines;
mod pages;
