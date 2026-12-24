use desktop_media::tool_icons::ToolIcon;
use serde_json::Value;
use url::Url;

#[derive(Debug)]
pub(crate) enum Artwork {
    Browser,
    Computer,
    Codevisor,
    Plugin,
    Site(ToolIcon),
    Mcp(ToolIcon),
    App(ToolIcon),
}

impl Artwork {
    pub(super) fn execution(execution: &Value, settled: bool) -> Option<Self> {
        let candidates = if settled {
            ["icon", "activeIcon"]
        } else {
            ["activeIcon", "icon"]
        };
        candidates
            .into_iter()
            .find_map(|key| Self::reference(&execution[key]))
    }

    fn reference(value: &Value) -> Option<Self> {
        match value["kind"].as_str()? {
            "builtin" => Some(match value["id"].as_str()? {
                "browser" => Self::Browser,
                "computer" => Self::Computer,
                "codevisor" => Self::Codevisor,
                _ => Self::Plugin,
            }),
            "site" => {
                let origin = value["origin"].as_str()?;
                if origin.len() > 4096 || origin.contains(char::is_control) {
                    return None;
                }
                ToolIcon::site(&Url::parse(origin).ok()?).map(Self::Site)
            }
            "mcp" => {
                ToolIcon::mcp(value["serverId"].as_str()?, value["host"].as_str()).map(Self::Mcp)
            }
            "app" => ToolIcon::application(value["bundleId"].as_str()?, value["path"].as_str())
                .map(Self::App),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Artwork;
    use serde_json::json;

    #[test]
    fn active_steps_prefer_the_live_icon_then_return_to_the_workflow_icon() {
        let mut value = json!({"icon":{"kind":"builtin","id":"codevisor"},"activeIcon":{"kind":"builtin","id":"computer"}});
        assert!(matches!(
            Artwork::execution(&value, false),
            Some(Artwork::Computer)
        ));
        assert!(matches!(
            Artwork::execution(&value, true),
            Some(Artwork::Codevisor)
        ));
        value["icon"] = json!({"kind":"site","origin":"file:///path"});
        assert!(matches!(
            Artwork::execution(&value, true),
            Some(Artwork::Computer)
        ));
        value["activeIcon"] = json!({"kind":"mcp","serverId":""});
        assert!(Artwork::execution(&value, false).is_none());
    }

    #[test]
    fn recognize_remote_icons_and_redact_metadata_in_diagnostics() {
        for reference in [
            json!({"kind":"site","origin":"https://private.example.org"}),
            json!({"kind":"app","bundleId":"private.reader","path":"/Applications/Reader.app"}),
            json!({"kind":"mcp","serverId":"private-tools","host":"docs.example.org"}),
        ] {
            let icon = Artwork::reference(&reference).unwrap();
            assert!(matches!(
                icon,
                Artwork::Site(_) | Artwork::App(_) | Artwork::Mcp(_)
            ));
            assert!(!format!("{icon:?}").contains("private"));
        }
    }
}
