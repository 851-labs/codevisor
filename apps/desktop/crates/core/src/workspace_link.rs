use crate::{Client, ConnectionId};
use std::sync::{Arc, Weak};
use url::Url;

#[derive(Clone)]
pub struct WorkspaceLink {
    origin: ConnectionId,
    address: Weak<Url>,
}

impl WorkspaceLink {
    pub fn new(source: &Client, address: &Arc<Url>) -> Option<Self> {
        source.verified_server_id()?;
        if !crate::web_address::shareable(address) {
            return None;
        }
        Some(Self {
            origin: source.connection_id(),
            address: Arc::downgrade(address),
        })
    }

    pub fn address_on(&self, target: &Client) -> Option<String> {
        if self.origin != target.connection_id() {
            return None;
        }
        Some(self.address.upgrade()?.as_str().to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn source() -> Client {
        let source = Client::new("http://localhost:31415", None).unwrap();
        source.confirm_identity(None, json!({
            "id":"server","name":"Work","platform":"linux","version":"1","machineId":"installation"
        })).unwrap();
        source
    }

    #[test]
    fn an_address_cannot_move_between_connections_or_outlive_its_page() {
        let client = source();
        let url = Arc::new(Url::parse("http://localhost:9001/foo%20bar").unwrap());
        let item = WorkspaceLink::new(&client, &url).unwrap();
        assert_eq!(
            item.address_on(&client.clone()).as_deref(),
            Some(url.as_str())
        );
        assert!(item.address_on(&source()).is_none());
        drop(url);
        assert!(item.address_on(&client).is_none());
    }

    #[test]
    fn only_verified_connections_and_web_addresses_without_credentials_are_eligible() {
        let client = Client::new("http://localhost:31415", None).unwrap();
        let page = Arc::new(Url::parse("http://localhost:8080/").unwrap());
        assert!(WorkspaceLink::new(&client, &page).is_none());
        for link in [
            "https://example.net/?access_token=private",
            "https://user:pass@example.net/",
            "file:///tmp/test",
            "about:blank",
        ] {
            let url = Arc::new(Url::parse(link).unwrap());
            assert!(WorkspaceLink::new(&source(), &url).is_none());
        }
    }
}
