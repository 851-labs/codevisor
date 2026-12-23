use super::*;
use gpui_component::input::InputState;

impl View<'_, '_> {
    pub(super) fn email(&self, f: &Form) -> Div {
        use InputContentType as Type;
        use Step::*;
        let step = f.step;
        let fields = f.fields(self.cx);
        let subtitle = match step {
            Verify { .. } => Some(format!("Enter the code sent to {}.", fields.email)),
            Forgot => Some("We'll email you a code to reset your password.".into()),
            Reset => Some(format!(
                "If an account exists for {}, we've sent a code.",
                fields.email
            )),
            _ => None,
        };
        let mut body = column()
            .gap(px(16.))
            .when_some(subtitle, |b, s| b.child(self.note(s).text_center()));
        let field = |label: &'static str, input: &gpui::Entity<InputState>, kind| {
            row().gap(px(10.)).child(div().child(label)).child(
                div().flex_1().min_w_0().child(
                    Input::new(input)
                        .aria_label(label)
                        .content_type(kind)
                        .appearance(false)
                        .small()
                        .text_right()
                        .disabled(self.p.busy()),
                ),
            )
        };
        if step == Updated {
            body = body.child(
                row()
                    .justify_center()
                    .gap(px(6.))
                    .child(icon(I::CircleCheck, 16.))
                    .child("Sign in with your new password."),
            )
        } else {
            let mut card = self.card();
            card = if step.code() {
                card.child(field("Verification code", &f.code, Type::OneTimeCode))
            } else {
                card.child(field("Email", &f.email, Type::EmailAddress))
            };
            if step.password() {
                card = card
                    .child(div().h(px(1.)).bg(self.cx.theme().border))
                    .child(field(
                        if step == Reset {
                            "New password"
                        } else {
                            "Password"
                        },
                        &f.password,
                        if step == SignIn {
                            Type::Password
                        } else {
                            Type::NewPassword
                        },
                    ));
            }
            body = body.child(card);
        }
        if f.resent {
            body = body.child(self.note("A new code is on its way."))
        }
        match step {
            SignIn => {
                body = body.child(
                    row()
                        .justify_between()
                        .child(
                            self.button("Forgot password?", |p, w, c| p.navigate(Forgot, w, c))
                                .link(),
                        )
                        .child(
                            self.button("Create an account", |p, w, c| p.navigate(SignUp, w, c))
                                .link(),
                        ),
                )
            }
            SignUp => {
                body = body.child(
                    row()
                        .flex_wrap()
                        .text_size(px(11.))
                        .text_color(self.cx.theme().muted_foreground)
                        .child("By creating an account, you agree to our ")
                        .child(
                            self.button("Terms of Service", |_, _, c| {
                                c.open_url("https://www.codevisor.dev/terms")
                            })
                            .link()
                            .xsmall(),
                        )
                        .child(" and acknowledge our ")
                        .child(
                            self.button("Privacy Policy", |_, _, c| {
                                c.open_url("https://www.codevisor.dev/privacy")
                            })
                            .link()
                            .xsmall(),
                        )
                        .child("."),
                )
            }
            Verify { .. } | Reset => {
                body = body.child(
                    row().justify_center().child(
                        self.button("Resend code", |p, w, c| p.submit(true, w, c))
                            .link(),
                    ),
                )
            }
            _ => {}
        }
        let footer = self
            .footer()
            .when_some(step.back(), |r, prev| {
                r.child(
                    self.button("Back", move |p, w, c| p.navigate(prev, w, c))
                        .disabled(false),
                )
            })
            .child(
                self.button(step.action(), |p, w, c| p.submit(false, w, c))
                    .primary()
                    .loading(self.p.busy())
                    .disabled(self.p.busy() || !fields.valid(step))
                    .accessibility_id("emailAuth.submit"),
            );
        self.sheet(step.title(), body, footer)
    }

    pub(super) fn approval(&self, approval: &Approval) -> Div {
        let done = |title, description, symbol, button| {
            self.sheet(
                title,
                column()
                    .gap(px(12.))
                    .items_center()
                    .child(icon(symbol, 48.))
                    .child(self.note(description).text_center()),
                row()
                    .justify_end()
                    .child(self.button(button, |p, _, c| p.back(c)).primary()),
            )
        };
        let link = match approval {
            Approval::Mismatch => {
                return done(
                    "Can't authorize this machine",
                    "This machine is connecting to a different Codevisor Cloud. Approve it from a browser signed in to that server.",
                    I::TriangleAlert,
                    "Close",
                );
            }
            Approval::Finished(Decision::Approve) => {
                return done(
                    "Machine connected",
                    "It will appear in your machines list in a moment.",
                    I::CircleCheck,
                    "Done",
                );
            }
            Approval::Finished(Decision::Deny) => {
                return done(
                    "Request denied",
                    "The machine won't be added to your account.",
                    I::CircleX,
                    "Done",
                );
            }
            Approval::Review(l) | Approval::Failed(l, _, _) => l,
        };
        let mut body = column()
            .gap(px(16.))
            .child(
                self.note(if self.p.session.is_some() {
                    "A machine is asking to sign in to your Codevisor account."
                } else {
                    "Sign in to the Codevisor account this machine should join, then approve it."
                })
                .text_center(),
            )
            .child(
                self.card()
                    .child(
                        div()
                            .text_center()
                            .text_size(px(24.))
                            .line_height(px(32.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(link.code.to_ascii_uppercase()),
                    )
                    .child(
                        self.note("Check that this matches the code on the machine.")
                            .text_center(),
                    ),
            );
        let mut actions = self.footer();
        if let Some(session) = &self.p.session {
            let email = session
                .user
                .email
                .clone()
                .unwrap_or_else(|| "Your Codevisor account".into());
            let details = self
                .card()
                .child(row().justify_between().child("Account").child(email))
                .child(
                    row()
                        .justify_between()
                        .child("Server")
                        .child(link.origin.host().to_owned()),
                );
            let warning = "Only approve codes you requested yourself. An approved machine joins your account and can run agents for you.";
            body = body.child(details).child(
                row()
                    .gap(px(8.))
                    .child(icon(I::ShieldAlert, 18.))
                    .child(self.note(warning).flex_1()),
            );
            if let Approval::Failed(_, decision, error) = approval {
                body = body.child(
                    self.note(error.to_string())
                        .text_color(self.cx.theme().danger),
                );
                let d = *decision;
                actions = if error.retryable() {
                    actions.child(
                        self.button(
                            if d == Decision::Approve {
                                "Try Again"
                            } else {
                                "Try Denying Again"
                            },
                            move |p, _, c| p.decide(d, c),
                        )
                        .primary(),
                    )
                } else {
                    row()
                        .justify_end()
                        .child(self.button("Close", |p, _, c| p.back(c)))
                };
            } else {
                actions = actions
                    .child(
                        self.button("Deny", |p, _, c| p.decide(Decision::Deny, c))
                            .text_color(self.cx.theme().danger),
                    )
                    .child(
                        self.button("Approve", |p, _, c| p.decide(Decision::Approve, c))
                            .primary(),
                    );
            }
        } else {
            actions = actions.child(self.login())
        }
        self.sheet("Authorize this machine?", body, actions)
    }

    pub(super) fn accounts(&self, list: Option<&[Provider]>) -> Div {
        let Some(list) = list else {
            return self.loading(|p, _, c| p.accounts(c));
        };
        let mut body = column().gap(px(12.));
        if !list.is_empty() {
            body = body
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child("Connected Accounts"),
                )
                .child(self.card().children(list.iter().map(|p| {
                    let title = match p {
                        Provider::GitHub => "GitHub",
                        Provider::Apple => "Apple",
                        _ => "Email and Password",
                    };
                    row()
                        .min_h(px(28.))
                        .gap(px(12.))
                        .child(icon(p.icon(), 20.))
                        .child(div().flex_1().child(title))
                        .child(icon(I::Check, 14.))
                        .child(self.note("Connected"))
                })));
        }
        let mut buttons = vec![];
        if let Some(cloud) = &self.p.cloud {
            for &provider in &cloud.providers {
                if matches!(provider, Provider::Apple | Provider::GitHub)
                    && !list.contains(&provider)
                {
                    buttons.push(
                        self.button(provider.title(), move |p, w, c| p.sign_in(provider, w, c))
                            .icon(provider.icon())
                            .primary()
                            .w_full()
                            .h(px(44.))
                            .rounded(px(8.))
                            .text_size(px(16.)),
                    );
                }
            }
        }
        if !buttons.is_empty() {
            body = body
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child("Connect Accounts"),
                )
                .child(self.card().children(buttons))
                .child(
                    self.note("Use a connected account to sign in to this same Codevisor account."),
                )
        } else if list.is_empty() {
            body = body.child(self.note("No connected accounts."))
        }
        body
    }
    fn loading(&self, retry: fn(&mut AccountPane, &mut Window, &mut Context<AccountPane>)) -> Div {
        if self.p.busy() {
            self.card().child(Spinner::new().small())
        } else {
            self.card().child(self.button("Try Again", retry))
        }
    }
    pub(super) fn agents(&self, list: Option<&Agents>) -> Div {
        let Some(list) = list else {
            return self.loading(|p, _, c| p.agents(c));
        };
        let mut body = column().gap(px(12.));
        if let Some(url) = list.mcp_url.clone()
            && let Ok(parsed) = Url::parse(&url)
            && parsed.query().is_none()
            && parsed.fragment().is_none()
            && parsed.password().is_none()
            && parsed.username().is_empty()
            && matches!(parsed.scheme(), "http" | "https")
        {
            body = body
                .child(
                    self.card().child(
                        row()
                            .gap(px(8.))
                            .child("MCP URL")
                            .child(self.note(url.clone()).flex_1().truncate())
                            .child(self.button("Copy", move |_, _, cx| {
                                cx.write_to_clipboard(gpui::ClipboardItem::new_string(url.clone()))
                            })),
                    ),
                )
                .child(self.note("Add it to Claude, ChatGPT, or any MCP client."));
        }
        let mut card = self.card();
        if list.apps.is_empty() {
            card = card.child(self.note("No agents are connected."))
        }
        for (idx, agent) in list.apps.iter().cloned().enumerate() {
            let date = agent
                .connected_at
                .as_deref()
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok());
            card =
                card.child(
                    row()
                        .child(column().flex_1().child(agent.name.clone()).when_some(
                            date,
                            |col, d| {
                                col.child(self.note(format!("Connected {}", d.format("%b %e, %Y"))))
                            },
                        ))
                        .child(
                            Button::new(("disconnect", idx))
                                .small()
                                .label("Disconnect…")
                                .on_click(self.cx.listener(move |p, _, _, cx| {
                                    p.page = Page::Disconnect(agent.clone());
                                    cx.notify()
                                })),
                        ),
                );
        }
        body.child(card).child(self.note("Agents you allowed to use your Codevisor account, like Claude. They can use your machines until you disconnect them."))
    }
}
