use crate::{
    location,
    navigation::{Proxy, Visit},
};
use anyhow::{Result, ensure};
use gpui::Global;
use std::{
    collections::{HashMap, VecDeque},
    time::Duration,
};
use url::Url;

const MAX_HISTORY: usize = 200;
const MAX_ITEMS: usize = 9;
const MAX_BYTES: usize = 128 * 1024;

#[derive(Default)]
pub struct History(HashMap<String, VecDeque<Visit>>);
impl Global for History {}

impl History {
    pub fn record(&mut self, profile: &str, visit: Visit) {
        let recent = self.0.entry(profile.to_owned()).or_default();
        recent.retain(|old| old.url != visit.url);
        recent.push_front(visit);
        recent.truncate(MAX_HISTORY);
    }

    pub fn suggest(&self, profile: &str, typed: &str) -> Suggestions {
        let mut result = Suggestions::default();
        let typed = typed.trim();
        if typed.is_empty() {
            return result;
        }
        let key = typed.to_lowercase();
        let mut pages = Vec::new();
        for visit in self.0.get(profile).into_iter().flatten() {
            let url = target(&visit.url, typed);
            let completion = complete(&url, typed);
            if completion.is_some()
                || visit.title.to_lowercase().contains(&key)
                || url.to_lowercase().contains(&key)
            {
                pages.push((completion, url, visit.title.clone()));
            }
        }
        pages.sort_by_key(|(completion, ..)| completion.is_none());
        for (completion, url, title) in pages {
            if result.items.iter().any(|item| item.value == url) {
                continue;
            }
            if result.items.is_empty() && completion.is_some() {
                result.completion = completion;
                result.selected = Some(0);
            }
            result.items.push(Item {
                value: url,
                title,
                search: false,
            });
            if result.items.len() == 3 {
                break;
            }
        }
        if remote_allowed(typed) {
            result.remote = Some(typed.to_owned());
            result.items.push(Item::query(typed.to_owned()));
        } else if result.items.is_empty()
            && let Some(url) = location::address_bar(typed).filter(location::shareable)
        {
            result.items.push(Item {
                title: typed.to_owned(),
                value: url.into(),
                search: false,
            });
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
            if !value.is_empty()
                && value.chars().count() <= 200
                && !self.items.iter().any(|i| i.value == value)
            {
                self.items.push(Item::query(value));
            }
        }
    }
}

fn remote_allowed(input: &str) -> bool {
    !input.is_empty()
        && input.chars().count() <= 200
        && !input.contains([':', '/', '\\', '@', '?', '#', '='])
        && !input.to_ascii_lowercase().contains("localhost")
        && (input.contains(char::is_whitespace) || !input.contains('.'))
}

fn target(address: &str, input: &str) -> String {
    let typed = input
        .split_once("://")
        .map_or(input, |(_, host)| host)
        .trim_end_matches('/')
        .to_ascii_lowercase();
    let typed = typed.strip_prefix("www.").unwrap_or(&typed);
    if !typed.is_empty()
        && !typed.contains(['/', '?', '#'])
        && let Ok(mut url) = Url::parse(address)
        && location::display(&url)
            .to_ascii_lowercase()
            .starts_with(typed)
    {
        url.set_path("/");
        url.set_query(None);
        url.set_fragment(None);
        url.into()
    } else {
        address.to_owned()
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
    if Url::parse(address).ok()?.path() == "/" {
        rest = rest.strip_suffix('/').unwrap_or(rest);
    }
    let prefix = rest.get(..input.len())?;
    (prefix.eq_ignore_ascii_case(input) && rest.len() > input.len())
        .then(|| format!("{input}{}", &rest[input.len()..]))
}

pub async fn fetch(proxy: Proxy, query: &str) -> Result<Vec<String>> {
    ensure!(remote_allowed(query), "Private address");
    tokio::time::sleep(Duration::from_millis(180)).await;
    let proxy = reqwest::Proxy::all(proxy.base)?.basic_auth(&proxy.username, &proxy.password);
    let mut response = reqwest::Client::builder()
        .proxy(proxy)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()?
        .get("https://suggestqueries.google.com/complete/search")
        .query(&[("client", "firefox"), ("q", query)])
        .send()
        .await?
        .error_for_status()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() < MAX_BYTES,
            "Oversized suggestions"
        );
        bytes.extend_from_slice(&chunk);
    }
    let values: serde_json::Value = serde_json::from_slice(&bytes)?;
    ensure!(values[0].as_str() == Some(query), "Mismatched response");
    let items: Vec<String> = serde_json::from_value(values[1].clone())?;
    Ok(items.into_iter().take(8).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_is_profile_specific_and_host_completion_drops_old_queries() {
        let mut history = History::default();
        let url = location::navigation("https://www.example.org/some?q=private").unwrap();
        history.record("a", Visit::from_page(&url, "Site").unwrap());
        let suggestions = history.suggest("a", "ex");
        assert_eq!(suggestions.completion.as_deref(), Some("example.org"));
        assert_eq!(
            suggestions.items[suggestions.selected.unwrap()].value,
            "https://www.example.org/"
        );
        assert_eq!(
            history.suggest("a", "example.org/so").completion.as_deref(),
            Some("example.org/some?q=private")
        );
        assert!(history.suggest("b", "ex").completion.is_none());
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
        ] {
            assert!(
                History::default().suggest("a", typed).remote.is_none(),
                "{typed}"
            );
        }
    }

    #[test]
    fn remote_suggestions_cannot_replace_a_newer_query_or_duplicate_the_input() {
        let mut s = History::default().suggest("a", "rust");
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
}
