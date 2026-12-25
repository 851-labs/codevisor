use crate::{
    git::{
        CloneSheet, Phase,
        publish::{Publish, Review},
    },
    widgets::{button, caption, card, error, heading, sheet, spinner},
};
use desktop_ui::{column, icon, row};
use gpui::{Context, Div, div, prelude::*, px};
use gpui_component::{ActiveTheme, Disableable as _, button::ButtonVariants};
use gpui_kit_assets::IconName;

impl CloneSheet {
    pub(super) fn publish_form(&self, plan: &Publish, cx: &Context<Self>) -> Div {
        let name = &plan.project.name;
        let target = plan
            .destination
            .name
            .as_deref()
            .unwrap_or("the other machine");
        if matches!(self.phase, Phase::Pushing { .. }) {
            return sheet()
                .items_center()
                .justify_center()
                .child(spinner("Pushing to the Git remote…", cx))
                .child(caption("Closing setup won’t undo the push.", cx));
        }
        let checked = match &self.phase {
            Phase::Reviewed(check, _) | Phase::Checked(check) => Some(check),
            _ => None,
        };
        let review = match &self.phase {
            Phase::Reviewed(_, review) => Some(review),
            _ => None,
        };
        let title = if review.is_some() {
            "Review Push"
        } else {
            "Set Up Git Remote"
        };
        let detail = format!("Publish {name} first, then review the clone on {target}.");
        let fields = card(cx)
            .p(px(10.))
            .gap(px(8.))
            .child(value_row("Folder", plan.project.path(), cx))
            .map(|content| match review {
                Some(review) => content.child(value_row("Repository URL", &review.url, cx)),
                None => content.child(self.input("Repository URL", &self.url)),
            });
        let mut options = column()
            .w_full()
            .gap(px(10.))
            .child(caption(detail, cx))
            .child(fields);
        if let Some(review) = review {
            options = options.child(self.push_notice(review, cx));
        } else {
            options = options.child(new_repository(cx));
        }
        if let Some(check) = checked
            && (!check.access.ok || check.status.as_ref().is_some_and(|s| s.supported))
        {
            options = options.child(self.access(check, cx));
        }
        if let Phase::SignedIn(_) = self.phase {
            options = options.child(caption(
                "Signed in. Check Git access again to review the push.",
                cx,
            ));
        }
        if let Some(text) = &self.error {
            options = options.child(error(text, cx));
        }
        let footer = row()
            .gap(px(8.))
            .flex_none()
            .flex_wrap()
            .child(
                button(
                    "publish-back",
                    if review.is_some() || matches!(self.phase, Phase::Checking { .. }) {
                        "Back"
                    } else {
                        "Cancel"
                    },
                )
                .on_click(cx.listener(|this, _, w, cx| this.cancel(w, cx))),
            )
            .child(div().flex_1());
        let footer = if let Some(review) = review {
            let title = if review.initialize {
                "Create Commit and Push"
            } else {
                "Push Branch"
            };
            let shown = review.clone();
            footer.child(
                button("publish-push", title)
                    .primary()
                    .disabled(!self.connected())
                    .on_click(cx.listener(move |this, _, w, cx| this.push(&shown, w, cx))),
            )
        } else if matches!(self.phase, Phase::Checking { .. }) {
            footer.child(spinner("Checking Git access…", cx))
        } else {
            footer.child(
                button("publish-check", "Review Push…")
                    .primary()
                    .disabled(!self.can_check(cx))
                    .on_click(cx.listener(|this, _, w, cx| this.review_push(w, cx))),
            )
        };
        sheet()
            .child(self.title(title, cx).flex_none())
            .child(
                div()
                    .id("publish-options")
                    .min_h_0()
                    .flex_1()
                    .w_full()
                    .overflow_y_scroll()
                    .child(options),
            )
            .child(footer)
    }

    fn push_notice(&self, review: &Review, cx: &Context<Self>) -> Div {
        let text = if review.initialize {
            "Codevisor will initialize Git if needed and commit staged and non-ignored files. Common env files are skipped when adding files. Check for staged secrets and other private files."
        } else {
            "The current branch and its history will be published. Check the history for secrets. Uncommitted changes stay on this machine."
        };
        let plain = review.url.starts_with("git://") || review.url.starts_with("http://");
        let title = if review.initialize {
            "Create an initial commit"
        } else {
            "Push existing commits"
        };
        let notice = "Git will add origin and push the branch. Anyone with repository access can read its contents.";
        column()
            .gap(px(6.))
            .child(
                row()
                    .gap(px(6.))
                    .child(icon(IconName::TriangleAlert, 16.).text_color(cx.theme().warning))
                    .child(heading(title)),
            )
            .child(caption(text, cx))
            .child(caption(notice, cx))
            .when(plain, |content| {
                let note = caption("This Git connection is unencrypted.", cx);
                content.child(note.text_color(cx.theme().warning))
            })
    }
}

fn value_row(label: &'static str, value: &str, cx: &Context<CloneSheet>) -> Div {
    row()
        .items_start()
        .gap(px(6.))
        .child(div().w(px(110.)).flex_none().child(label))
        .child(
            div()
                .min_w_0()
                .flex_1()
                .text_size(px(12.))
                .line_height(px(17.))
                .text_color(cx.theme().foreground)
                .child(value.to_owned()),
        )
}

fn new_repository(cx: &Context<CloneSheet>) -> Div {
    let mut links = row().gap(px(8.)).flex_wrap();
    for (provider, url) in [
        ("GitHub", "https://github.com/new"),
        ("GitLab", "https://gitlab.com/projects/new"),
        ("Bitbucket", "https://bitbucket.org/repo/create"),
    ] {
        links = links.child(
            button(provider, provider)
                .ghost()
                .icon(icon(IconName::ExternalLink, 13.))
                .tooltip(url)
                .on_click(move |_, _, cx| cx.open_url(url)),
        );
    }
    let instructions = "Create an empty repository and paste its HTTPS or SSH URL. Review Push checks Git access on the source machine.";
    column()
        .gap(px(6.))
        .child(caption(instructions, cx))
        .child(links)
}
