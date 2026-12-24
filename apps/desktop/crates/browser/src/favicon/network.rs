use super::image::{Icon, MAX_DOWNLOAD};
use crate::location;
use base64::{Engine, engine::general_purpose::STANDARD};
use desktop_core::Client;
use reqwest::{Method, RequestBuilder};
use serde_json::json;
use std::time::Duration;
use url::Url;

const MAX_RESPONSE: usize = 176 * 1024;
const MAX_CANDIDATES: usize = 16;
const MAX_ADDRESS: usize = 8192;

pub(super) async fn load(
    web: &reqwest::Client,
    page: &Url,
    declared: Vec<String>,
    cached: Option<Icon>,
    share_with: Option<&Client>,
) -> Option<Icon> {
    let fresh = discover(web, page, declared).await;
    let mut icon = match (fresh, cached) {
        (Some(new), Some(old)) if new.reference == old.reference => old,
        (Some(new), _) => new,
        (None, Some(old)) if share_with.is_some() => old,
        (None, _) => return None,
    };
    if !icon.shared
        && let Some(client) = share_with
    {
        icon.shared = publish(client, &icon).await;
    }
    Some(icon)
}

async fn discover(client: &reqwest::Client, page: &Url, declared: Vec<String>) -> Option<Icon> {
    let targets = candidates(page, declared);
    let load = async {
        for url in targets {
            if let Some(bytes) = read(client.get(url), MAX_DOWNLOAD).await
                && let Some(icon) = Icon::from_site(&bytes)
            {
                return Some(icon);
            }
        }
        None
    };
    tokio::time::timeout(Duration::from_secs(15), load)
        .await
        .ok()
        .flatten()
}

pub(super) async fn restore(client: &Client, reference: &str) -> Option<Icon> {
    let request = restore_request(client, reference)?;
    let bytes = read(request, MAX_RESPONSE).await?;
    Icon::from_server(reference, &bytes)
}

fn restore_request(client: &Client, reference: &str) -> Option<RequestBuilder> {
    client.request(Method::GET, &path(reference)?).ok()
}

async fn publish(client: &Client, icon: &Icon) -> bool {
    let Some(path) = path(&icon.reference) else {
        return false;
    };
    let body = json!({"data": STANDARD.encode(icon.image.bytes())});
    client.put::<serde_json::Value>(&path, &body).await.is_ok()
}

pub(super) fn path(reference: &str) -> Option<String> {
    if reference.len() != 64
        || !reference
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        return None;
    }
    Some(format!("/v1/browser/state/favicons/{reference}"))
}

async fn read(request: RequestBuilder, limit: usize) -> Option<Vec<u8>> {
    let mut response = request.send().await.ok()?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|len| len > limit as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > limit {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

fn candidates(page: &Url, declared: Vec<String>) -> Vec<Url> {
    if !location::shareable(page) {
        return vec![];
    }
    let mut urls = vec![];
    for address in declared
        .iter()
        .take(MAX_CANDIDATES)
        .map(String::as_str)
        .chain(["/favicon.ico"])
    {
        if address.len() > MAX_ADDRESS
            || address.contains(char::is_control)
            || address.contains('\\')
        {
            continue;
        }
        let Ok(target) = page.join(address) else {
            continue;
        };
        let Some(mut target) = location::document(target.as_str()) else {
            continue;
        };
        if target.origin() != page.origin()
            || target[..url::Position::AfterQuery] == page[..url::Position::AfterQuery]
            || !location::shareable(&target)
        {
            continue;
        }
        target.set_fragment(None);
        let target = location::proxied(&target);
        if !urls.contains(&target) {
            urls.push(target);
        }
    }
    urls
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_stays_on_the_public_page_origin_and_uses_machine_loopback() {
        let page = Url::parse("http://localhost:4000/a/b").unwrap();
        let declared = [
            "",
            "  ",
            "/a/b#anchor",
            "#anchor",
            "https://outside.test/favicon.ico",
            "http://localhost:4001/other",
            "http://user@localhost:4000/",
            "http://proxy.localhost:4000/icon.png",
            "/icon.png#duplicate",
            "/private?token=x",
            "/v1/plugins/apps/view",
            "file:///tmp/favicon.ico",
            "icons/a.png",
        ]
        .map(str::to_owned);
        let urls = candidates(&page, declared.to_vec());
        assert_eq!(
            urls.iter().map(Url::as_str).collect::<Vec<_>>(),
            [
                "http://proxy.localhost:4000/icon.png",
                "http://proxy.localhost:4000/a/icons/a.png",
                "http://proxy.localhost:4000/favicon.ico",
            ]
        );
        assert!(candidates(&page.join("?code=x").unwrap(), vec![]).is_empty());
    }

    #[test]
    fn invalid_references_never_construct_authenticated_requests() {
        let client = Client::new("https://machine.test", None).unwrap();
        for reference in ["../panes/other".to_owned(), "A".repeat(64), "9".repeat(63)] {
            assert!(restore_request(&client, &reference).is_none());
        }
        let hash = "1".repeat(64);
        let request = restore_request(&client, &hash).unwrap().build().unwrap();
        assert_eq!(
            request.url().path(),
            format!("/v1/browser/state/favicons/{hash}")
        );
    }
}
