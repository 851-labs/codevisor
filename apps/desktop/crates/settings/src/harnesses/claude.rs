use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FirstRun {
    claude_code_login: Option<Question>,
}

#[derive(Deserialize)]
pub(super) struct Question {
    email: Option<String>,
}

enum Choice {
    NotNow,
    SignIn,
    Transfer,
}

impl Choice {
    fn answer(self) -> Call {
        let choice = match self {
            Self::NotNow => "notNow",
            Self::SignIn => "signIn",
            Self::Transfer => "transfer",
        };
        Call::Post(
            "/v1/first-run/claude-code-login".into(),
            json!({"choice":choice}),
        )
    }
}

pub(super) async fn question(client: &Client, id: Option<&str>) -> Option<Question> {
    if client.is_remote() || id.is_some_and(|value| value != "claude-code") {
        return None;
    }
    client
        .get::<FirstRun>("/v1/first-run")
        .await
        .ok()?
        .claude_code_login
}

impl Question {
    fn explanation(&self) -> String {
        let who = self
            .email
            .as_deref()
            .filter(|email| !email.trim().is_empty())
            .unwrap_or("your sign-in");
        format!("Transferring {who} to Codevisor signs you out of Claude Code on this machine.")
    }

    fn sign_in(host: &Host) -> Action {
        let page = AccountPage::new(host.clone(), "claude-code");
        host.then(Choice::SignIn.answer(), move |pane, _: FirstRun, cx| {
            pane.changed(cx);
            page.clone().sign_in().invoke(pane, cx);
        })
    }

    pub fn section(&self, ui: &Ui) -> Option<Div> {
        if ui.pane.client()?.is_remote() {
            return None;
        }
        let host = ui.pane.current_host()?;
        let transfer = host.save(Choice::Transfer.answer()).confirm(
            "Transfer your Claude Code sign-in?",
            self.explanation(),
            "Transfer",
        );
        let buttons = ui
            .actions()
            .child(ui.button(
                "claude-later",
                "Not Now",
                host.save(Choice::NotNow.answer()),
            ))
            .child(ui.button("claude-sign-in", "Sign In…", Self::sign_in(&host)))
            .child(
                ui.button("claude-transfer", "Transfer…", transfer)
                    .primary(),
            );
        Some(ui.section(
            "Use Your Claude Code Sign-In?",
            vec![
                column()
                    .gap(px(12.))
                    .child(ui.note(self.explanation()))
                    .child(buttons),
            ],
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optional_transfer_question_warns_about_sign_out_with_or_without_an_email() {
        let status: FirstRun = serde_json::from_value(json!({"state":"done"})).unwrap();
        assert!(status.claude_code_login.is_none());
        for (offer, who) in [
            (json!({}), "your sign-in"),
            (
                json!({"email":"person@example.test"}),
                "person@example.test",
            ),
        ] {
            let status: FirstRun =
                serde_json::from_value(json!({"state":"done","claudeCodeLogin":offer})).unwrap();
            let warning = status.claude_code_login.unwrap().explanation();
            assert!(warning.contains(who) && warning.contains("signs you out of Claude Code"));
        }
    }

    #[test]
    fn answers_never_include_the_offered_identity_or_imply_a_transfer() {
        for (action, expected) in [
            (Choice::NotNow, "notNow"),
            (Choice::SignIn, "signIn"),
            (Choice::Transfer, "transfer"),
        ] {
            let Call::Post(path, body) = action.answer() else {
                panic!()
            };
            assert_eq!(path, "/v1/first-run/claude-code-login");
            assert_eq!(body, json!({"choice":expected}));
        }
    }
}
