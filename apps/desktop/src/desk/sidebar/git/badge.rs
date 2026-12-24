use desktop_core::navigation::{
    PullRequest, PullRequestChecks as Checks, PullRequestState as State,
};
use desktop_ui::row;
use gpui::{App, Div, Role, Stateful, prelude::*, px, rgb, svg};
use gpui_component::{ActiveTheme, tooltip::Tooltip};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Status {
    Open,
    Passing,
    Failing,
    Pending,
    Draft,
    Merged,
    Closed,
}

pub(in crate::desk::sidebar) fn badge(id: &str, pr: &PullRequest, cx: &App) -> Stateful<Div> {
    let status = Status::of(pr);
    let summary = status.summary(pr.checks);
    let title = pr.title.trim();
    let help = if title.is_empty() {
        format!("#{} ({summary})", pr.number)
    } else {
        format!("#{} · {title} ({summary})", pr.number)
    };
    row()
        .id(format!("pr-{id}"))
        .role(Role::Label)
        .aria_label(format!("Pull request {}, {summary}", pr.number))
        .tooltip(move |window, cx| Tooltip::new(help.clone()).build(window, cx))
        .flex_none()
        .size(px(16.))
        .justify_center()
        .child(
            svg()
                .data(status.symbol())
                .text_color(rgb(status.color(cx.theme().is_dark())))
                .size(px(12.)),
        )
}

impl Status {
    fn of(pr: &PullRequest) -> Self {
        match pr.state {
            State::Merged => Self::Merged,
            State::Closed => Self::Closed,
            State::Open if pr.is_draft => Self::Draft,
            State::Open => match pr.checks {
                Checks::Passing => Self::Passing,
                Checks::Failing => Self::Failing,
                Checks::Pending => Self::Pending,
                Checks::None => Self::Open,
            },
        }
    }

    fn summary(self, checks: Checks) -> String {
        let state = match self {
            Self::Merged => "Merged",
            Self::Closed => "Closed",
            Self::Draft => "Draft",
            _ => "Open",
        };
        match checks {
            Checks::Passing => format!("{state}, checks passing"),
            Checks::Failing => format!("{state}, checks failing"),
            Checks::Pending => format!("{state}, checks running"),
            Checks::None => state.into(),
        }
    }

    fn color(self, dark: bool) -> u32 {
        let (light, night) = match self {
            Self::Open | Self::Passing => (0x1a7f37, 0x3fb950),
            Self::Pending => (0x9a6700, 0xd29922),
            Self::Failing | Self::Closed => (0xcf222e, 0xf85149),
            Self::Merged => (0x8250df, 0xa371f7),
            Self::Draft => (0x59636e, 0x8b949e),
        };
        if dark { night } else { light }
    }

    fn symbol(self) -> &'static [u8] {
        macro_rules! symbol {
            ($name:literal) => {
                include_bytes!(concat!(
                    "../../../../../../packages/swift/CodevisorUI/Symbols/",
                    $name,
                    ".svg"
                ))
            };
        }
        match self {
            Self::Open => symbol!("git-pull-request"),
            Self::Passing => symbol!("git-branch-check"),
            Self::Failing => symbol!("git-branch-x"),
            Self::Pending => symbol!("git-branch-dot"),
            Self::Draft => symbol!("git-pull-request-draft"),
            Self::Merged => symbol!("git-merge"),
            Self::Closed => symbol!("git-pull-request-closed"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn final_and_draft_states_choose_the_symbol_while_checks_stay_in_the_summary() {
        for (state, draft, checks, expected, summary) in [
            ("open", false, "none", Status::Open, "Open"),
            (
                "open",
                false,
                "passing",
                Status::Passing,
                "Open, checks passing",
            ),
            (
                "open",
                false,
                "failing",
                Status::Failing,
                "Open, checks failing",
            ),
            (
                "open",
                false,
                "pending",
                Status::Pending,
                "Open, checks running",
            ),
            (
                "open",
                true,
                "failing",
                Status::Draft,
                "Draft, checks failing",
            ),
            (
                "merged",
                true,
                "passing",
                Status::Merged,
                "Merged, checks passing",
            ),
            (
                "closed",
                true,
                "pending",
                Status::Closed,
                "Closed, checks running",
            ),
        ] {
            let pr = serde_json::from_value(json!({
                "number":23, "state":state, "isDraft":draft, "checks":checks
            }))
            .unwrap();
            let status = Status::of(&pr);
            assert_eq!(status, expected);
            assert_eq!(status.summary(pr.checks), summary);
        }
    }
}
