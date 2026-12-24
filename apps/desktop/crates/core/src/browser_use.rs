use crate::Client;
use anyhow::Result;
use serde::Deserialize;

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Configuration {
    extension_setup_mode: Option<String>,
    #[serde(default)]
    pub unpacked_extension_installed: bool,
    #[serde(default)]
    pub chrome_connected: bool,
    pub chrome_available: Option<bool>,
    pub managed_available: Option<bool>,
    extension_flow_supported: Option<bool>,
    development_extension_path: Option<String>,
}

impl Configuration {
    pub async fn load(client: &Client) -> Result<Self> {
        client.get("/v1/browser-use").await
    }

    pub fn web_store(&self) -> bool {
        self.extension_setup_mode.as_deref() == Some("webStore")
    }

    pub fn supports_setup(&self) -> bool {
        if self.chrome_available == Some(false) || self.extension_flow_supported == Some(false) {
            return false;
        }
        match self.extension_setup_mode.as_deref() {
            Some("development" | "webStore") => true,
            None => self.chrome_available == Some(true) || self.has_development_extension(),
            Some(_) => false,
        }
    }

    pub fn installer(&self) -> Option<Destination> {
        if self.chrome_available != Some(true) || self.chrome_connected || !self.supports_setup() {
            return None;
        }
        if self.web_store() {
            return Some(Destination::WebStore);
        }
        self.has_development_extension()
            .then_some(Destination::Installer)
    }

    fn has_development_extension(&self) -> bool {
        self.development_extension_path
            .as_deref()
            .is_some_and(|path| !path.trim().is_empty())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Destination {
    WebStore,
    Installer,
    Extensions,
    Folder,
}

impl Destination {
    fn route(self) -> &'static str {
        match self {
            Self::WebStore => "/v1/browser-use/extension/web-store",
            Self::Installer => "/v1/browser-use/extension/install",
            Self::Extensions => "/v1/browser-use/extension/chrome",
            Self::Folder => "/v1/browser-use/extension/folder",
        }
    }

    pub async fn open(self, client: &Client) -> Result<Configuration> {
        client.post(self.route(), &serde_json::json!({})).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn installer(value: Value) -> Option<Destination> {
        serde_json::from_value::<Configuration>(value)
            .unwrap()
            .installer()
    }

    #[test]
    fn chrome_setup_uses_the_server_install_mode_without_opening_client_paths() {
        let dev = json!({"chromeAvailable":true, "developmentExtensionPath":"/server/extension"});
        assert_eq!(installer(dev.clone()), Some(Destination::Installer));
        let mut store = dev;
        store["extensionSetupMode"] = json!("webStore");
        assert_eq!(installer(store), Some(Destination::WebStore));
        assert_eq!(
            Destination::WebStore.route(),
            "/v1/browser-use/extension/web-store"
        );
        assert_eq!(
            Destination::Installer.route(),
            "/v1/browser-use/extension/install"
        );
    }

    #[test]
    fn managed_availability_is_independent_of_the_chrome_installer() {
        for managed in [Some(true), Some(false), None] {
            let mut value = json!({"chromeAvailable":true,"extensionSetupMode":"webStore"});
            if let Some(available) = managed {
                value["managedAvailable"] = json!(available);
            }
            let config: Configuration = serde_json::from_value(value).unwrap();
            assert_eq!(config.managed_available, managed);
            assert_eq!(config.installer(), Some(Destination::WebStore));
        }
        assert!(
            serde_json::from_value::<Configuration>(json!({"managedAvailable":"yes"})).is_err()
        );
    }

    #[test]
    fn settings_only_offers_an_installer_for_available_disconnected_chrome() {
        for value in [
            json!({"chromeAvailable":true, "chromeConnected":true, "extensionSetupMode":"webStore"}),
            json!({"chromeAvailable":true, "extensionFlowSupported":false, "extensionSetupMode":"webStore"}),
            json!({"chromeAvailable":true, "extensionSetupMode":"unknown", "developmentExtensionPath":"/extension"}),
            json!({"chromeAvailable":true, "developmentExtensionPath":" "}),
            json!({"chromeAvailable":false, "developmentExtensionPath":"/server/extension"}),
            json!({"extensionSetupMode":"webStore"}),
            json!({"chromeAvailable":true}),
        ] {
            assert_eq!(installer(value), None);
        }
    }
}
