use super::*;
use crate::{
    Access, Choice, LoginChoice,
    api::{Folder, Login, readable},
    progress::Phase,
    setup::{Question, Submission},
};

const CLAUDE: &str =
    include_str!("../../../../../../packages/swift/CodevisorUI/Symbols/harness-claude-code.svg");

struct Sheet {
    icon: Icon,
    title: String,
    detail: String,
    waiting: &'static str,
    buttons: Div,
}

impl View<'_, '_> {
    pub(super) fn question(&self, setup: &Setup, question: Question<'_>) -> Div {
        let later = self.answer("later", "Not Now", question.decline(), setup);
        let sheet = match question {
            Question::Folder(folder) => self.folder(setup, folder, later),
            Question::ClaudeCode(login) => self.login(setup, login, later),
        };
        let card = self
            .sheet("question", sheet.icon, sheet.title, sheet.detail)
            .when(setup.busy(), |d| d.child(self.waiting(sheet.waiting)))
            .map(|d| match &setup.submission {
                Submission::Error { message, choice } => {
                    d.child(self.answer_error(message, choice))
                }
                _ => d,
            })
            .child(sheet.buttons)
            .when(setup.phase() == Phase::FolderDelayed, |d| {
                d.child(self.delayed_folder(setup))
            });
        sheet::layout().child(card).when(
            !matches!(setup.submission, Submission::Sending { .. }),
            |d| d.child(self.button("hide", "Hide Setup", Event::Dismiss).ghost()),
        )
    }

    fn answer_error(&self, message: &str, choice: &Choice) -> Div {
        let revision = self.pane.revision;
        let message = if message.trim().is_empty() {
            "Couldn’t save your choice. Try again."
        } else {
            message.trim()
        };
        let alert = row()
            .max_w_full()
            .gap(px(6.))
            .text_size(px(12.))
            .text_color(self.cx.theme().danger)
            .id("answer-error")
            .role(Role::Alert)
            .aria_label(message.to_owned())
            .child(icon(IconName::TriangleAlert, 14.))
            .child(div().min_w_0().text_center().child(message.to_owned()));
        column()
            .items_center()
            .gap(px(6.))
            .child(alert)
            .when(matches!(choice, Choice::Folder { .. }), |d| {
                d.child(
                    Button::new("skip-folder")
                        .label("Skip This Folder")
                        .link()
                        .tooltip("Move on without sending another answer for this folder.")
                        .on_click(self.cx.listener(move |pane, _, _, cx| {
                            if revision == pane.revision {
                                pane.skip_failed_folder(cx);
                            }
                        })),
                )
            })
            .when(*choice == Choice::ClaudeCode(LoginChoice::Transfer), |d| {
                d.child(
                    muted("You can also sign in to Claude separately.", self.cx)
                        .text_size(px(12.))
                        .text_center(),
                )
            })
    }

    fn delayed_folder(&self, setup: &Setup) -> Div {
        let note = "The server is still processing your choice. You can check again or hide setup.";
        let check = Event::RefreshSetup(setup.connection);
        column()
            .items_center()
            .gap(px(6.))
            .child(muted(note, self.cx).text_size(px(12.)).text_center())
            .child(self.button("check-folder", "Check Again", check).link())
    }

    fn folder(&self, setup: &Setup, folder: &Folder, later: Button) -> Sheet {
        let can_allow = folder.can_allow();
        let symbol = if !can_allow {
            IconName::ShieldAlert
        } else if folder.is_volume() {
            IconName::HardDrive
        } else {
            IconName::Folder
        };
        let allow = Choice::Folder {
            id: folder.id.clone(),
            access: Access::Allow,
        };
        let (title, detail) = if can_allow {
            (
                format!("Add Projects from {}?", folder.name),
                folder_detail(folder),
            )
        } else {
            let detail = "The folder details are incomplete or conflicting. Choose Not Now to continue without granting access.";
            ("Can’t Verify This Folder".into(), detail.into())
        };
        Sheet {
            icon: icon(symbol, 30.),
            title,
            detail,
            waiting: folder_wait(&setup.submission),
            buttons: actions()
                .justify_between()
                .child(later)
                .child(self.dots(setup))
                .child(
                    self.answer("allow", "Allow", allow, setup)
                        .primary()
                        .disabled(!can_allow || setup.busy()),
                ),
        }
    }

    fn login(&self, setup: &Setup, login: &Login, later: Button) -> Sheet {
        let sign_in = Choice::ClaudeCode(LoginChoice::SignIn);
        let transfer = Choice::ClaudeCode(LoginChoice::Transfer);
        Sheet {
            icon: Icon::default().data(CLAUDE.as_bytes()).size(px(30.)),
            title: "Use Your Claude Code Sign-In?".into(),
            detail: login_detail(login),
            waiting: "Working…",
            buttons: actions()
                .child(later)
                .child(div().flex_1())
                .child(self.answer("sign-in", "Sign In…", sign_in, setup))
                .child(
                    self.answer("transfer", "Transfer", transfer, setup)
                        .primary(),
                ),
        }
    }

    fn dots(&self, setup: &Setup) -> Div {
        let (current, total) = setup.position();
        if total < 2 {
            return div();
        }
        let label = format!("Step {current} of {total}");
        let color = self.cx.theme().foreground;
        let position = row()
            .gap(px(6.))
            .id("folder-position")
            .role(Role::Status)
            .aria_label(label.clone());
        if total > 8 {
            return div().child(position.child(muted(label, self.cx).text_size(px(12.))));
        }
        div().child(position.children((1..=total).map(|index| {
            let alpha = if index == current { 0.6 } else { 0.18 };
            div().size(px(6.)).rounded_full().bg(color.opacity(alpha))
        })))
    }

    fn answer(
        &self,
        id: &'static str,
        label: &'static str,
        choice: Choice,
        setup: &Setup,
    ) -> Button {
        let revision = self.pane.revision;
        let retry = matches!(&setup.submission, Submission::Error { choice: failed, .. } if failed == &choice);
        Button::new(id)
            .label(label)
            .when(retry, |button| {
                button
                    .icon(IconName::RefreshCw)
                    .accessibility_label(format!("Retry {label}"))
                    .tooltip("Try sending this choice again.")
            })
            .large()
            .disabled(setup.busy())
            .on_click(self.cx.listener(move |pane, _, _, cx| {
                if revision == pane.revision {
                    pane.answer(choice.clone(), cx);
                }
            }))
    }
}

fn folder_wait(submission: &Submission) -> &'static str {
    match submission {
        Submission::WaitingForFolder(Access::Decline) => "Skipping this folder…",
        Submission::WaitingForFolder(Access::Allow) => "Waiting for access…",
        _ => "Saving your choice…",
    }
}

fn folder_detail(folder: &Folder) -> String {
    let place = if folder.is_volume() {
        "drive"
    } else {
        "folder"
    };
    let subject = match folder.projects.as_slice() {
        [] => {
            return format!(
                "Allow Codevisor to look for projects in this {place} at {}?",
                folder.path
            );
        }
        [one] => format!("“{one}” is"),
        [one, two] => format!("“{one}” and “{two}” are"),
        [one, two, rest @ ..] => {
            let noun = if rest.len() == 1 {
                "project"
            } else {
                "projects"
            };
            format!("“{one}”, “{two}”, and {} more {noun} are", rest.len())
        }
    };
    let target = if folder.projects.len() <= 1 {
        "this project"
    } else {
        "these projects"
    };
    format!(
        "{subject} located in {}. Allow Codevisor to access this {place} to add {target}?",
        folder.path
    )
}

fn login_detail(login: &Login) -> String {
    let who = login
        .email
        .as_deref()
        .filter(|email| readable(email))
        .unwrap_or("your sign-in");
    format!("Transferring {who} to Codevisor signs you out of Claude Code on this machine.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn consent_identifies_the_folder_and_limits_the_project_preview() {
        let mut folder = Folder {
            id: "documents".into(),
            name: "Documents".into(),
            path: "C:\\Documents".into(),
            projects: vec!["First".into()],
            ambiguous: false,
        };
        let detail = folder_detail(&folder);
        assert!(detail.contains("“First” is located in C:\\Documents"));
        assert!(detail.contains("access this folder to add this project"));
        folder.id = "volume:Work".into();
        folder
            .projects
            .extend(["Second".into(), "Third".into(), "Fourth".into()]);
        let detail = folder_detail(&folder);
        assert!(detail.contains("“First”, “Second”, and 2 more projects"));
        assert!(
            !detail.contains("Third") && detail.contains("access this drive to add these projects")
        );
    }

    #[test]
    fn transfer_always_discloses_the_sign_out_consequence() {
        for email in [None, Some("account@example.test".to_owned())] {
            let who = email.as_deref().unwrap_or("your sign-in");
            let detail = login_detail(&Login {
                email: email.clone(),
            });
            assert!(detail.contains(who) && detail.contains("signs you out of Claude Code"));
        }
    }
}
