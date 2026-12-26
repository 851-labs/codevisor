use super::super::{
    Desk, Row,
    keyboard::{Controls, SidebarButton},
    rows::{TRAILING, Trailing},
};
use desktop_browser::BrowserLink;
use desktop_core::navigation::{
    PullRequest, PullRequestChecks as Checks, PullRequestState as State,
};
use gpui::{App, Context, MouseButton, Role, prelude::*, px, rgb, svg};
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

#[derive(PartialEq)]
struct RequestLink {
    number: u64,
    url: BrowserLink,
}

impl RequestLink {
    fn new(pr: &PullRequest) -> Option<Self> {
        Some(Self {
            number: pr.number,
            url: BrowserLink::parse(&pr.url)?,
        })
    }

    fn address(&self, current: &PullRequest) -> Option<String> {
        let link = Self::new(current)?;
        (link == *self).then(|| link.url.into_address())
    }

    fn resolve(&self, target: &Row, desk: &Desk, cx: &App) -> Option<String> {
        let owner = target.owner(desk, cx)?;
        let ws = owner.nav.workspace(&target.at.workspace)?;
        let mut rows = desk.git_rows(&desk.sidebar_host(cx).state);
        self.address(rows.get(owner, ws).pull_request?)
    }
}

pub(in crate::desk::sidebar) fn badge(
    target: &Row,
    pr: &PullRequest,
    trailing: &mut Trailing,
    keys: &mut Controls,
    cx: &Context<Desk>,
) {
    let status = Status::of(pr);
    let summary = status.summary(pr.checks);
    let title = pr.title.trim();
    let help = if title.is_empty() {
        format!("#{} ({summary})", pr.number)
    } else {
        format!("#{} · {title} ({summary})", pr.number)
    };
    let glyph = svg()
        .data(status.symbol())
        .text_color(rgb(status.color(cx.theme().is_dark())))
        .size(px(TRAILING.glyph.into()));
    let status_icon = TRAILING
        .frame(glyph, cx)
        .id(format!(
            "pr-{:?}-{}",
            target.at.connection, target.at.workspace
        ))
        .aria_label(format!("Pull request {}, {summary}", pr.number))
        .tooltip(move |window, cx| Tooltip::new(help.clone()).build(window, cx));
    let Some(link) = RequestLink::new(pr) else {
        trailing.property(status_icon.role(Role::Label));
        return;
    };
    let target = target.clone();
    let hover = cx.theme().foreground.opacity(0.1);
    let button = keys
        .action(status_icon, cx)
        .role(Role::Button)
        .rounded(px(4.))
        .cursor_pointer()
        .hover(move |style| style.bg(hover))
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_sidebar_action(cx, move |desk, _, _, cx| {
            cx.stop_propagation();
            if let Some(address) = link.resolve(&target, desk, cx) {
                cx.open_url(&address);
            }
        });
    trailing.link(button);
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

    fn request(number: u64, url: &str) -> PullRequest {
        serde_json::from_value(json!({"number": number, "state":"open", "url":url})).unwrap()
    }

    #[test]
    fn only_the_displayed_request_can_open_its_web_page() {
        let url = "https://git.example.com/team/project/pull/23?tab=checks#result";
        let mut pr = request(23, url);
        let link = RequestLink::new(&pr).unwrap();
        pr.checks = Checks::Passing;
        assert_eq!(link.address(&pr).as_deref(), Some(url));
        assert_eq!(link.address(&request(24, url)), None);
        assert_eq!(
            link.address(&request(23, "https://other.example.com/pull/23")),
            None
        );
        assert_eq!(link.address(&request(23, "file:///docs")), None);
    }

    #[test]
    fn missing_or_unsafe_urls_leave_a_status_only_badge() {
        for url in [
            "",
            "github.com/team/project/pull/22",
            "file:///tmp/file",
            "javascript:void(0)",
            "https://user:pass@host/pull/22",
            "https://git.example.com/\npull/22",
            "codevisor://action",
        ] {
            assert!(RequestLink::new(&request(22, url)).is_none());
        }
    }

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
