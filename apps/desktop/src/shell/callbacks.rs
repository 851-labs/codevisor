use super::{Shell, tray};
use desktop_callbacks::{Kind, classify};
use gpui::{Context, Window};

#[derive(Debug, PartialEq, Eq)]
enum Destination {
    Settings,
    Refresh,
    Account,
}

fn destination(url: &str, scheme: Option<&str>) -> Option<Destination> {
    if url.starts_with("https://") || url.starts_with("http://") {
        return Some(Destination::Account);
    }
    Some(match classify(url, scheme?)? {
        Kind::PluginOAuth => Destination::Settings,
        Kind::SignedIn => Destination::Refresh,
        Kind::CloudAuth => Destination::Account,
    })
}

impl Shell {
    pub(super) fn receive_callback(
        &mut self,
        url: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.resetting {
            return;
        }
        let scheme = desktop_ui::browser_sign_in::scheme(cx);
        match destination(url, scheme.as_deref()) {
            Some(Destination::Settings) => {
                if let Some(scene) = self.settings()
                    && !scene.read(cx).closing()
                    && let Some(view) = scene.read(cx).view().cloned()
                    && view.update(cx, |pane, cx| pane.handle_plugin_callback(url, cx))
                {
                    scene.update(cx, |scene, cx| scene.activate(cx));
                }
            }
            Some(Destination::Refresh) => {
                if let Some(index) = self.current {
                    self.desks[index].desk.read(cx).refresh();
                    tray::show(window, cx);
                }
            }
            Some(Destination::Account) => {
                if let Some(view) = &self.account
                    && view.update(cx, |pane, cx| pane.handle_url(url, cx))
                {
                    self.show_account(window, cx);
                    tray::show(window, cx);
                }
            }
            None => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Destination, destination};

    const SCHEME: &str = "codevisor-dev-aabbccdd77";

    fn route(url: &str) -> Option<Destination> {
        destination(url, Some(SCHEME))
    }

    #[test]
    fn both_plugin_outcomes_return_only_to_settings() {
        for response in ["code=authorized", "error=access_denied"] {
            let callback = format!(
                "{SCHEME}://plugin-oauth?state=flow012345678901.{SCHEME}.nonce123&{response}"
            );
            assert_eq!(route(&callback), Some(Destination::Settings));
            assert_eq!(
                destination(&callback, Some("codevisor-dev-0000000001")),
                None
            );
            assert_eq!(destination(&callback, None), None);
        }
    }

    #[test]
    fn stale_or_unrecognized_returns_have_no_window() {
        for host in [
            "plugin-oauth",
            "plugin-oauth-extra?code=ignored",
            "plugin-oauth?state=bad&error=access_denied",
            "signed-in?extra",
            "signed-in#fragment",
            "cloud-auth?error=unknown",
        ] {
            assert_eq!(route(&format!("{SCHEME}://{host}")), None);
        }
        assert_eq!(route("file:///tmp/notes"), None);
    }

    #[test]
    fn main_window_keeps_its_refresh_and_account_routes() {
        for tail in ["signed-in", "signed-in/"] {
            assert_eq!(
                route(&format!("{SCHEME}://{tail}")),
                Some(Destination::Refresh)
            );
        }
        for tail in ["cloud-auth?ott=example", "cloud-auth/?error=link_failed"] {
            assert_eq!(
                route(&format!("{SCHEME}://{tail}")),
                Some(Destination::Account)
            );
        }
        for origin in ["https://example.org", "http://127.0.0.1:12345"] {
            let device = format!("{origin}/device?user_code=123456");
            assert_eq!(destination(&device, None), Some(Destination::Account));
        }
    }
}
