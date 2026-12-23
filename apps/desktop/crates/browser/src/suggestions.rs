use crate::{history::Recent, location, privacy};
use anyhow::{Result, ensure};
use std::time::Duration;
use url::Url;

const MAX_ITEMS: usize = 9;
const MAX_BYTES: usize = 128 * 1024;

const MAX_PAGES: usize = 3;
const MAX_QUERY: usize = 200;

impl Recent {
    pub fn suggest(&self, typed: &str) -> Suggestions {
        let mut result = Suggestions::default();
        let typed = typed.trim();
        if typed.is_empty() || privacy::sensitive(typed) {
            return result;
        }
        let key = typed.to_lowercase();
        let host = host_prefix(&key);
        let mut other = Vec::new();
        for visit in self.visits() {
            let url = target(&visit.url, host);
            if result.has(url) {
                continue;
            }
            if let Some(completion) = complete(url, typed) {
                if result.items.is_empty() {
                    result.completion = Some(completion);
                    result.selected = Some(0);
                }
                result.items.push(Item::page(&visit.title, url));
                if result.items.len() == MAX_PAGES {
                    break;
                }
            } else if other.len() < MAX_PAGES
                && (visit.title.to_lowercase().contains(&key) || url.to_lowercase().contains(&key))
                && !other.iter().any(|item: &Item| item.value == url)
            {
                other.push(Item::page(&visit.title, url));
            }
        }
        result
            .items
            .extend(other.into_iter().take(MAX_PAGES - result.items.len()));
        if remote_allowed(typed) {
            result.remote = Some(typed.to_owned());
            result.items.push(Item::query(typed.to_owned()));
        } else if result.items.is_empty()
            && let Some(url) = location::address_bar(typed).filter(location::shareable)
        {
            result.items.push(Item::page(typed, url.as_str()));
        }
        result
    }
}

pub struct Item {
    pub title: String,
    pub value: String,
    pub search: bool,
}

impl Item {
    fn page(title: &str, url: &str) -> Self {
        Self {
            title: title.to_owned(),
            value: url.to_owned(),
            search: false,
        }
    }

    fn query(value: String) -> Self {
        Self {
            title: value.clone(),
            value,
            search: true,
        }
    }
}

#[derive(Default)]
pub struct Suggestions {
    pub items: Vec<Item>,
    pub selected: Option<usize>,
    pub completion: Option<String>,
    pub remote: Option<String>,
}

impl Suggestions {
    fn has(&self, value: &str) -> bool {
        self.items.iter().any(|i| i.value == value)
    }

    pub fn selected_row(&self) -> Option<usize> {
        let index = self.selected?;
        Some(index + usize::from(self.items.get(index)?.search))
    }

    pub fn select(&mut self, down: bool) {
        let Some(last) = self.items.len().checked_sub(1) else {
            return;
        };
        self.selected = Some(match (self.selected, down) {
            (None, true) => 0,
            (None, false) => last,
            (Some(i), true) => (i + 1).min(last),
            (Some(i), false) => i.saturating_sub(1),
        });
    }

    pub fn extend(&mut self, query: &str, values: Vec<String>) {
        if self.remote.as_deref() != Some(query) {
            return;
        }
        for value in values {
            if self.items.len() >= MAX_ITEMS {
                return;
            }
            let value = value.trim();
            if remote_allowed(value) && !self.has(value) {
                self.items.push(Item::query(value.to_owned()));
            }
        }
    }
}

fn remote_allowed(input: &str) -> bool {
    !input.trim().is_empty()
        && input.chars().take(MAX_QUERY + 1).count() <= MAX_QUERY
        && !input.contains(char::is_control)
        && !privacy::sensitive(input)
        && !input
            .split_whitespace()
            .any(|word| word.parse::<std::net::IpAddr>().is_ok())
        && !input.contains([':', '/', '\\', '@', '?', '#', '=', '%'])
        && !input.to_ascii_lowercase().contains("localhost")
        && (input.contains(char::is_whitespace) || !input.contains('.'))
}

fn host_prefix(input: &str) -> Option<&str> {
    let host = input.split_once("://").map_or(input, |(_, host)| host);
    let host = host.strip_suffix('/').unwrap_or(host);
    let host = host.strip_prefix("www.").unwrap_or(host);
    if host.is_empty() || host.contains(['/', '?', '#']) || host.contains(char::is_whitespace) {
        return None;
    }
    Some(host)
}

fn target<'a>(address: &'a str, host: Option<&str>) -> &'a str {
    let Some(prefix) = host else { return address };
    let Some((_, authority)) = address.split_once("://") else {
        return address;
    };
    let Some((domain, path)) = authority.split_once('/') else {
        return address;
    };
    if domain
        .strip_prefix("www.")
        .unwrap_or(domain)
        .starts_with(prefix)
    {
        &address[..address.len() - path.len()]
    } else {
        address
    }
}

fn complete(address: &str, input: &str) -> Option<String> {
    if input.ends_with("://") || input.contains(char::is_whitespace) {
        return None;
    }
    let mut rest = address;
    if !input.contains("://") {
        rest = address.split_once("://")?.1;
        if !input.to_ascii_lowercase().starts_with("www.") {
            rest = rest.strip_prefix("www.").unwrap_or(rest);
        }
    }
    if address.ends_with('/') && Url::parse(address).ok()?.path() == "/" {
        rest = rest.strip_suffix('/').unwrap_or(rest);
    }
    let prefix = rest.get(..input.len())?;
    (prefix.eq_ignore_ascii_case(input) && rest.len() > input.len())
        .then(|| format!("{input}{}", &rest[input.len()..]))
}

pub fn client(base: &Url, username: &str, password: &str) -> Result<reqwest::Client> {
    let proxy = reqwest::Proxy::all(base.clone())?.basic_auth(username, password);
    Ok(reqwest::Client::builder()
        .proxy(proxy)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()?)
}

pub async fn fetch(client: reqwest::Client, query: &str) -> Result<Vec<String>> {
    ensure!(remote_allowed(query), "Private address");
    tokio::time::sleep(Duration::from_millis(180)).await;
    let mut response = client
        .get("https://suggestqueries.google.com/complete/search")
        .query(&[("client", "firefox"), ("q", query)])
        .send()
        .await?
        .error_for_status()?;
    ensure!(
        response.status() == reqwest::StatusCode::OK,
        "Unexpected response"
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() < MAX_BYTES,
            "Oversized suggestions"
        );
        bytes.extend_from_slice(&chunk);
    }
    decode(&bytes, query)
}

fn decode(bytes: &[u8], query: &str) -> Result<Vec<String>> {
    let mut values: serde_json::Value = serde_json::from_slice(bytes)?;
    ensure!(values[0].as_str() == Some(query), "Mismatched response");
    let items: Vec<String> = serde_json::from_value(
        values
            .get_mut(1)
            .map(serde_json::Value::take)
            .unwrap_or_default(),
    )?;
    Ok(items.into_iter().take(8).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::navigation::Visit;

    #[test]
    fn host_completion_drops_old_queries_but_path_completion_keeps_them() {
        let mut history = Recent::default();
        let url = location::navigation("https://www.example.org/some?q=private").unwrap();
        history.record(Visit::from_page(&url, "Site").unwrap());
        let suggestions = history.suggest("ex");
        assert_eq!(suggestions.completion.as_deref(), Some("example.org"));
        assert_eq!(
            suggestions.items[suggestions.selected.unwrap()].value,
            "https://www.example.org/"
        );
        assert_eq!(
            history.suggest("example.org/so").completion.as_deref(),
            Some("example.org/some?q=private")
        );
        assert!(Recent::default().suggest("ex").completion.is_none());
    }

    #[test]
    fn addresses_and_private_queries_are_not_sent_for_remote_completion() {
        for typed in [
            "",
            "LOCALHOST",
            "devbox:3000",
            "example.org",
            "login?user=one",
            "alice@work",
            "https://host",
            "a/b",
            "test#fragment",
            "a=b",
            "Bearer test-access",
            "ghp_testSecretValue",
            "token%3Dtest",
            "127.0.0.1 server",
            "localhost%3A8080",
        ] {
            assert!(Recent::default().suggest(typed).remote.is_none(), "{typed}");
        }
    }

    #[test]
    fn a_suggestion_from_the_search_provider_cannot_navigate_to_an_address() {
        let mut s = Recent::default().suggest("rust");
        s.extend(
            "rust",
            vec![
                "https://host/?token=test".into(),
                "rust doc".into(),
                "example.org ".into(),
            ],
        );
        assert_eq!(
            s.items.iter().map(|i| i.value.as_str()).collect::<Vec<_>>(),
            ["rust", "rust doc"]
        );
    }

    #[test]
    fn remote_suggestions_cannot_replace_a_newer_query_or_duplicate_the_input() {
        let mut s = Recent::default().suggest("rust");
        s.extend("old", vec!["stale".into()]);
        s.extend(
            "rust",
            vec!["rust".into(), "rust lang".into(), "rust lang".into()],
        );
        s.select(true);
        s.select(true);
        s.select(true);
        assert_eq!(s.items[s.selected.unwrap()].value, "rust lang");
        assert_eq!(s.items.len(), 2);
    }

    #[test]
    fn prefixes_rank_before_titles_with_one_origin_per_host_and_three_page_rows() {
        let mut history = Recent::default();
        for (address, title) in [
            ("https://old.test/", "Rust book"),
            ("https://rust.test/one", "Old title"),
            ("https://www.rustlang.test/search?old=1", "Language"),
            ("https://rust.test/two", "Latest title"),
            ("https://learn.test/", "Learn Rust"),
        ] {
            let url = location::navigation(address).unwrap();
            history.record(Visit::from_page(&url, title).unwrap());
        }
        let mut s = history.suggest("RuSt");
        assert_eq!(s.completion.as_deref(), Some("RuSt.test"));
        assert_eq!(
            s.items.iter().map(|i| i.title.as_str()).collect::<Vec<_>>(),
            ["Latest title", "Language", "Learn Rust", "RuSt"]
        );
        assert_eq!(s.selected_row(), Some(0));
        for _ in 0..3 {
            s.select(true);
        }
        assert_eq!(s.selected_row(), Some(4));
        let full = history.suggest("https://www.rustlang.test/");
        assert!(full.completion.is_none() && full.selected.is_none());
        assert_eq!(full.items[0].value, "https://www.rustlang.test/");
        assert!(history.suggest("https://").completion.is_none());
    }

    #[test]
    fn malformed_or_mismatched_replies_are_rejected_and_results_are_bounded() {
        for reply in [
            r#"["other",["bad"]]"#,
            r#"["q"]"#,
            r#"["q",[1]]"#,
            "{}",
            "{",
        ] {
            assert!(decode(reply.as_bytes(), "q").is_err());
        }
        let values = decode(br#"["q",["a","b","c","d","e","f","g","h","i"],{}]"#, "q").unwrap();
        let mut s = Recent::default().suggest("q");
        s.extend("q", values);
        s.select(false);
        assert_eq!(s.items.len(), 9);
        assert_eq!(s.items[s.selected.unwrap()].value, "h");
    }
}
