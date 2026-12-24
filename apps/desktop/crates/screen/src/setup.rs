use crate::{
    ScreenEvent, ScreenPane,
    api::{Info, Reply},
    session::{Phase, Snapshot, Updates},
};
use desktop_core::{Client, ServerError};
use desktop_ui::{icon, muted, row};
use gpui::{Context, Div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    spinner::Spinner,
};
use gpui_kit_assets::IconName;
use serde::Deserialize;
use std::time::Duration;
use tokio::time;

const CHECK_INTERVAL: Duration = Duration::from_secs(2);
const CHECK_TIMEOUT: Duration = Duration::from_secs(12);
const SHARE_INTERVAL: Duration = Duration::from_secs(3);
const SHARE_CHECKS: usize = 10;
const DEFAULT_COMMAND: &str = "codevisor desktop setup";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Status {
    Checking,
    Installing,
    Starting,
    Missing,
    Outdated,
    Stopped,
    Administrator(String),
    ManagedElsewhere,
    NotShared,
    CheckFailed,
    UpdateNeeded,
}

pub(crate) fn supported(info: &Info, remote: bool) -> bool {
    remote && info.platform == "linux"
}

pub(crate) fn advertises_sharing(info: &Info) -> bool {
    info.features
        .iter()
        .any(|feature| feature == "screen-sharing-v1")
}

pub(crate) fn missing_route(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<ServerError>()
        .is_some_and(|server| matches!(server.status.as_u16(), 404 | 501))
}

pub(crate) fn unavailable(reply: &Reply) -> bool {
    if reply.status == "busy" {
        return false;
    }
    match reply.reason.as_deref() {
        Some("no-display") => true,
        Some(_) => false,
        None => reply.provider.as_deref() == Some("vnc") && reply.displays.is_empty(),
    }
}

pub(crate) async fn check(client: &Client, updates: &Updates, await_share: bool) -> bool {
    let name = updates.borrow().name.clone();
    updates.send_replace(Snapshot {
        name,
        phase: Phase::Setup(Status::Checking),
        ..Snapshot::default()
    });
    loop {
        let read = client.get::<Desktop>("/v1/desktop");
        let status = match time::timeout(CHECK_TIMEOUT, read).await {
            Ok(Ok(desktop)) => desktop.status(),
            Ok(Err(error)) => Status::failed(&error),
            Err(_) => Status::CheckFailed,
        };
        match status {
            Status::Installing => {
                updates.send_modify(|view| view.phase = Phase::Setup(Status::Installing));
                time::sleep(CHECK_INTERVAL).await;
            }
            Status::Starting => {
                if await_share {
                    updates.send_modify(|view| view.phase = Phase::Setup(Status::Starting));
                    if wait_for_share(client).await {
                        return true;
                    }
                }
                updates.send_modify(|view| view.phase = Phase::Setup(Status::NotShared));
                return false;
            }
            status => {
                updates.send_modify(|view| view.phase = Phase::Setup(status));
                return false;
            }
        }
    }
}

async fn wait_for_share(client: &Client) -> bool {
    for _ in 0..SHARE_CHECKS {
        time::sleep(SHARE_INTERVAL).await;
        let read = client.get::<Info>("/v1/info");
        if let Ok(Ok(info)) = time::timeout(SHARE_INTERVAL, read).await
            && supported(&info, client.is_remote())
            && advertises_sharing(&info)
        {
            return true;
        }
    }
    false
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Desktop {
    state: State,
    busy: Option<String>,
    missing: Vec<String>,
    package_manager: Option<String>,
    sudo: Option<String>,
    old_desktop: Option<serde::de::IgnoredAny>,
    setup_command: Option<String>,
    #[serde(default)]
    unmanaged: bool,
    #[serde(default)]
    unit_owned_by_another: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    None,
    Outdated,
    Stopped,
    Running,
}

impl Desktop {
    fn status(self) -> Status {
        if self.busy.is_some() {
            return Status::Installing;
        }
        if self.unit_owned_by_another {
            return Status::ManagedElsewhere;
        }
        if !matches!(self.state, State::Running) && self.needs_administrator() {
            return Status::Administrator(terminal_command(self.setup_command));
        }
        match self.state {
            State::None => Status::Missing,
            State::Outdated => Status::Outdated,
            State::Stopped => Status::Stopped,
            State::Running => Status::Starting,
        }
    }

    fn needs_administrator(&self) -> bool {
        !self.unmanaged
            && self.old_desktop.is_none()
            && !self.missing.is_empty()
            && self.package_manager.is_some()
            && self.sudo.as_deref() != Some("passwordless")
    }
}

fn terminal_command(command: Option<String>) -> String {
    command
        .filter(|text| valid_command(text))
        .unwrap_or_else(|| DEFAULT_COMMAND.to_owned())
}

fn valid_command(text: &str) -> bool {
    if text.len() > 4096 {
        return false;
    }
    let runner = if let Some(environment) = text.strip_prefix("env ") {
        let Some((setting, runner)) = word(environment) else {
            return false;
        };
        if !setting
            .strip_prefix("CODEVISOR_DATA_DIR=")
            .is_some_and(path)
        {
            return false;
        }
        runner
    } else {
        text
    };
    let Some((node, rest)) = word(runner) else {
        return false;
    };
    let Some((cli, "desktop setup")) = word(rest) else {
        return false;
    };
    path(node)
        && path(cli)
        && matches!(node.rsplit('/').next(), Some("node" | "nodejs" | "bun"))
        && cli.ends_with("/cli.js")
}

fn word(input: &str) -> Option<(&str, &str)> {
    match input.strip_prefix('\'') {
        Some(quoted) => quoted.split_once("' "),
        None => input.split_once(' '),
    }
}

fn path(word: &str) -> bool {
    word.starts_with('/')
        && word
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_@%+=:,./- ".contains(&b))
        && !word.split('/').any(|part| matches!(part, "." | ".."))
}

impl Status {
    fn failed(error: &anyhow::Error) -> Self {
        if error
            .downcast_ref::<ServerError>()
            .is_some_and(|server| server.status.as_u16() == 404)
        {
            Self::UpdateNeeded
        } else {
            Self::CheckFailed
        }
    }

    fn message(&self, name: &str) -> String {
        match self {
            Self::Checking => format!("Checking {name}…"),
            Self::Installing => "Installing Xfce and TigerVNC…".into(),
            Self::Starting => "Starting the desktop…".into(),
            Self::Missing => "No desktop on this machine yet.".into(),
            Self::Outdated => {
                "This machine's desktop was set up for an older version of Codevisor.".into()
            }
            Self::Stopped => format!("The desktop on {name} isn't running."),
            Self::Administrator(_) => {
                format!("Installing packages needs an administrator on {name}.")
            }
            Self::ManagedElsewhere => {
                "Another Codevisor server manages this desktop. Check its setup there.".into()
            }
            Self::NotShared => {
                format!("The desktop on {name} started, but it isn't shared with Codevisor yet.")
            }
            Self::CheckFailed => format!("Couldn't check the desktop on {name}."),
            Self::UpdateNeeded => format!("Update Codevisor on {name} to set up a desktop."),
        }
    }

    fn offer(&self) -> Option<(&'static str, Option<&str>)> {
        match self {
            Self::Missing => Some(("Set Up a Desktop", None)),
            Self::Outdated => Some(("Set Up Again", None)),
            Self::Stopped => Some(("Try Again", None)),
            Self::Administrator(command) => Some(("Open Terminal", Some(command))),
            _ => None,
        }
    }
}

impl ScreenPane {
    pub(super) fn setup_view(&self, body: Div, status: &Status, cx: &mut Context<Self>) -> Div {
        let message = status.message(&self.view.name);
        if matches!(
            status,
            Status::Checking | Status::Installing | Status::Starting
        ) {
            return body.child(Spinner::new().small()).child(message);
        }
        let symbol = match status {
            Status::Administrator(_) => IconName::KeyRound,
            Status::UpdateNeeded => IconName::CircleArrowDown,
            _ => IconName::Monitor,
        };
        let body = body
            .child(icon(symbol, 34.).text_color(cx.theme().muted_foreground))
            .child(muted(message, cx).max_w(px(380.)));
        if *status == Status::UpdateNeeded {
            return body;
        }
        let mut buttons = row().gap_2().justify_center().flex_wrap();
        let retry = Button::new("check-desktop");
        let retry = if let Some((label, _)) = status.offer() {
            let expected = status.clone();
            buttons = buttons.child(
                Button::new("desktop-setup")
                    .primary()
                    .label(label)
                    .on_click(cx.listener(move |pane, _, _, cx| {
                        if pane.visible
                            && pane.client.is_remote()
                            && !pane.simulator
                            && let Phase::Setup(current) = &pane.view.phase
                            && current == &expected
                            && let Some((_, command)) = current.offer()
                        {
                            cx.emit(ScreenEvent::Setup {
                                command: command.map(str::to_owned),
                            });
                        }
                    })),
            );
            retry.ghost().label("Check Again")
        } else {
            retry.label("Try Again")
        };
        body.child(buttons.child(retry.on_click(cx.listener(|pane, _, _, cx| {
            if matches!(pane.view.phase, Phase::Setup(_)) {
                pane.connect(false, cx);
            }
        }))))
    }
}

#[cfg(test)]
mod tests;
