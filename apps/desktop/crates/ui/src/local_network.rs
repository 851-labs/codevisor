use crate::{ActionButton, Toggle, column, muted, permissions, row};
use gpui::{AnyElement, App, Context, Div, IntoElement, RenderOnce, Window, div, prelude::*, px};
use gpui_component::{ActiveTheme, Disableable};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(any(target_os = "macos", test))]
mod permission;

#[derive(Default, Debug, PartialEq, Eq, Clone, Copy)]
pub enum ServerStatus {
    #[default]
    Normal,
    Denied,
    Unconfirmed,
}

impl ServerStatus {
    pub fn permission(denied: bool) -> Self {
        if denied { Self::Denied } else { Self::Normal }
    }
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct LocalNetwork {
    pub choice: Option<bool>,
    pub relay: bool,
}

impl LocalNetwork {
    fn check_app(self) -> bool {
        self.relay && self.choice == Some(true)
    }

    fn blocked(self, local: bool, status: ServerStatus, app: Option<&str>) -> Option<String> {
        if self.choice != Some(true) {
            return None;
        }
        let denied = local && status == ServerStatus::Denied;
        match (app.filter(|_| self.check_app()), denied) {
            (Some(name), true) => Some(format!("{name} and node")),
            (Some(name), false) => Some(name.to_owned()),
            (None, true) => Some("node".into()),
            (None, false) => None,
        }
    }

    pub fn row(
        self,
        local: bool,
        status: ServerStatus,
        control: AnyElement,
        retry: Option<ActionButton>,
    ) -> Div {
        div().w_full().child(NetworkRow {
            network: self,
            local,
            status,
            control,
            retry,
        })
    }

    pub fn available(self, local_server: bool) -> bool {
        self.relay || local_server
    }

    pub fn description(self, local_server: bool) -> &'static str {
        match (self.relay, local_server) {
            (true, true) => {
                "Allow this app and the local server to connect directly to nearby machines."
            }
            (true, false) => "Allow this app to connect directly to nearby machines.",
            (false, true) => {
                "Allow direct connections from the local server and from this profile in Cloud-enabled builds."
            }
            (false, false) => "Connect to your local Codevisor server to change this setting.",
        }
    }

    pub fn control<V: 'static>(
        self,
        busy: bool,
        cx: &Context<V>,
        change: impl Fn(&mut V, bool, &mut Context<V>) + 'static,
    ) -> AnyElement {
        if let Some(enabled) = self.choice {
            Toggle::new(
                "lan",
                "Connect over LAN",
                enabled,
                cx.listener(move |pane, enabled, _, cx| change(pane, *enabled, cx)),
            )
            .disabled(busy)
            .into_any_element()
        } else {
            ActionButton::new(
                "lan-setup",
                cx.listener(move |pane, _, _, cx| change(pane, true, cx)),
            )
            .compact()
            .label("Set Up…")
            .accessibility_label("Set up Connect over LAN")
            .disabled(busy)
            .into_any_element()
        }
    }
}

#[derive(IntoElement)]
struct NetworkRow {
    network: LocalNetwork,
    local: bool,
    status: ServerStatus,
    control: AnyElement,
    retry: Option<ActionButton>,
}

impl RenderOnce for NetworkRow {
    fn render(self, _window: &mut Window, cx: &mut App) -> impl IntoElement {
        #[cfg(target_os = "macos")]
        let app = self
            .network
            .check_app()
            .then(|| macos::blocked_app(_window, cx))
            .flatten();
        #[cfg(not(target_os = "macos"))]
        let app: Option<String> = None;
        let blocked = self
            .network
            .blocked(self.local, self.status, app.as_deref());
        let unconfirmed = self.status == ServerStatus::Unconfirmed;
        let alert = blocked.is_some() || unconfirmed;
        let mut details = Vec::new();
        if let Some(names) = &blocked {
            if cfg!(target_os = "macos") {
                details.push(format!(
                    "Turn on {names} in System Settings › Privacy & Security › Local Network."
                ));
            } else {
                details.push("Allow the local Codevisor server to access your network.".into());
            }
        }
        if unconfirmed {
            details.push("App preference changed. Local server update unconfirmed.".into());
        }
        if details.is_empty() {
            details.push(self.network.description(self.local).into());
        }
        let description = muted(details.join(" "), cx)
            .id("lan-description")
            .text_size(px(12.))
            .line_height(px(16.))
            .when(alert, |note| {
                note.text_color(cx.theme().warning).role(gpui::Role::Alert)
            });
        row()
            .gap(px(10.))
            .child(
                column()
                    .min_w_0()
                    .flex_1()
                    .gap(px(2.))
                    .child("Connect over LAN")
                    .child(description),
            )
            .when(cfg!(target_os = "macos") && blocked.is_some(), |line| {
                line.child(
                    ActionButton::new("network-settings", |_, _, cx| {
                        permissions::LOCAL_NETWORK.open(cx)
                    })
                    .compact()
                    .label("Open System Settings"),
                )
            })
            .children(self.retry)
            .when(self.network.available(self.local), |line| {
                line.child(self.control)
            })
    }
}

#[cfg(test)]
mod tests {
    use super::LocalNetwork;

    #[test]
    fn availability_depends_on_the_build_and_local_server_not_sign_in() {
        let mut network = LocalNetwork::default();
        assert!(!network.available(false));
        assert!(network.available(true));
        network.relay = true;
        for choice in [None, Some(true), Some(false)] {
            network.choice = choice;
            assert!(network.available(false));
            assert!(network.available(true));
            assert!(!network.description(false).contains("server"));
            assert!(network.description(true).contains("local server"));
        }
    }
}

#[cfg(test)]
mod permission_tests;
