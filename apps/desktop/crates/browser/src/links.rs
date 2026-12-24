use crate::{favicon, location};
use url::Url;

#[derive(Clone, Eq, PartialEq)]
pub struct BrowserLink(Url);

impl BrowserLink {
    pub fn parse(text: &str) -> Option<Self> {
        location::document(text).map(Self)
    }

    pub fn into_address(self) -> String {
        self.0.into()
    }

    pub fn metadata(&self, favicon: Option<&str>) -> Option<String> {
        if !location::shareable(&self.0) {
            return None;
        }
        let mut metadata = serde_json::json!({"url":self.0.as_str()});
        if let Some(icon) = favicon.filter(|reference| favicon::valid_reference(reference)) {
            metadata["favicon"] = serde_json::json!(icon);
        }
        Some(metadata.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_links_are_usable_locally_but_never_exported_with_the_tab() {
        for url in [
            "https://example.org/?access_token=private",
            "https://example.org/authorize#id_token=private",
            "https://example.org/callback?code=secret&state=auth",
        ] {
            let link = BrowserLink::parse(url).unwrap();
            assert!(link.metadata(Some(&"a".repeat(64))).is_none());
            assert_eq!(link.into_address(), url);
        }
    }

    #[test]
    fn tab_descriptor_canonicalizes_urls_and_only_links_content_addressed_icons() {
        let link = BrowserLink::parse("https://EXAMPLE.org:443/help").unwrap();
        let descriptor = |reference: &str| {
            serde_json::from_str::<serde_json::Value>(&link.metadata(Some(reference)).unwrap())
                .unwrap()
        };
        for reference in ["bad", "../../../etc", "https://example.org/ico", ""] {
            assert_eq!(
                descriptor(reference),
                serde_json::json!({"url":"https://example.org/help"})
            );
        }
        let hash = "01af".repeat(16);
        assert_eq!(
            descriptor(&hash),
            serde_json::json!({"url":"https://example.org/help","favicon":hash})
        );
    }

    #[test]
    fn only_native_web_documents_are_accepted_for_link_destinations() {
        for text in [
            "file:///test",
            "javascript:history.back()",
            "codevisor://session/bad",
            "https://test:pw@example.org/",
            "https://example.org/v1/plugins/panes/test/",
        ] {
            assert!(BrowserLink::parse(text).is_none(), "{text}");
        }
    }
}
