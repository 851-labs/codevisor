use crate::{ActionButton, Toggle};
use gpui::{AnyElement, Context, IntoElement};
use gpui_component::Disableable;

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct LocalNetwork {
    pub choice: Option<bool>,
    pub relay: bool,
}

impl LocalNetwork {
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
