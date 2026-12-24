use super::*;
use anyhow::{Context as _, ensure};
use serde::Serialize;
use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const NAMESPACE: &str = "harness-credentials";
const PATH: &str = "/v1/sync/harness-credentials";
const RECONCILE: &str = "/v1/sync/credentials/reconcile";

pub(super) fn key_field() -> Field {
    Field::new("apiKey", "API Key")
        .hint("Paste key")
        .secret()
        .required()
}

pub(super) fn api_key(values: &Values) -> Result<&str> {
    values
        .optional("apiKey")
        .filter(|key| !key.contains(char::is_control))
        .context("Enter an API key.")
}

#[derive(Clone, PartialEq, Eq)]
pub(super) enum Source {
    Devin,
    Pi,
    OpenCode,
    Profile(String),
    Profiles,
}

impl Source {
    pub fn providers(profile: Option<&str>) -> Self {
        match profile {
            None => Self::Pi,
            Some("default") => Self::OpenCode,
            Some(id) => Self::Profile(id.into()),
        }
    }

    fn key(&self) -> String {
        match self {
            Self::Devin => "devin-credentials-file".into(),
            Self::Pi => "pi-auth".into(),
            Self::OpenCode => "opencode-auth".into(),
            Self::Profile(id) => format!("opencode-profile:{id}"),
            Self::Profiles => "profiles:opencode".into(),
        }
    }
}

#[derive(Deserialize)]
pub(super) struct Document {
    namespace: String,
    entries: Vec<Entry>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
struct Stamp {
    wall_ms: u64,
    counter: u64,
    device_id: String,
}

impl Stamp {
    fn valid(&self) -> bool {
        const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
        self.wall_ms <= MAX_SAFE_INTEGER
            && self.counter <= MAX_SAFE_INTEGER
            && !self.device_id.trim().is_empty()
    }
}

#[derive(Deserialize)]
struct Entry {
    key: String,
    value: Value,
    timestamp: Stamp,
    #[serde(default)]
    deleted: bool,
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Revision {
    source: Source,
    stamp: Option<Stamp>,
}

impl Revision {
    pub fn absent(source: Source) -> Self {
        Self {
            source,
            stamp: None,
        }
    }
}

pub(super) struct Change {
    source: Source,
    content: Option<String>,
}

impl Change {
    pub fn put(source: Source, value: String) -> Self {
        Self {
            source,
            content: Some(value),
        }
    }

    pub fn remove(source: Source) -> Self {
        Self {
            source,
            content: None,
        }
    }
}

#[derive(Deserialize)]
struct Reconciliation {
    failed: Vec<Failure>,
}

#[derive(Deserialize)]
struct Failure {
    id: String,
}

pub(super) enum Outcome {
    Saved,
    Conflict,
    Pending,
    Unsupported,
}

impl Outcome {
    pub fn present(self, pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
        pane.saved(cx);
        pane.message = match self {
            Self::Saved => None,
            Self::Conflict => Some("Credentials changed. Check the latest settings before trying again.".into()),
            Self::Pending => Some("The server saved the change but couldn’t confirm it was applied. Check the selected machine.".into()),
            Self::Unsupported => Some("This machine can’t sync these credentials. Check its configuration and try again.".into()),
        };
    }
}

impl Document {
    pub async fn load(host: &Host) -> Result<Self> {
        let document: Self = host.send(Call::Get(PATH.into())).await?;
        document.validate()?;
        Ok(document)
    }

    fn validate(&self) -> Result<()> {
        let mut seen = HashSet::new();
        ensure!(
            self.namespace == NAMESPACE
                && self
                    .entries
                    .iter()
                    .all(|entry| { entry.timestamp.valid() && seen.insert(&entry.key) }),
            "Unexpected credential document"
        );
        Ok(())
    }

    fn entry(&self, source: &Source) -> Option<&Entry> {
        let key = source.key();
        self.entries.iter().find(|entry| entry.key == key)
    }

    pub fn content(&self, source: &Source) -> Result<Option<&str>> {
        self.entry(source)
            .filter(|entry| !entry.deleted)
            .map(|entry| entry.value.as_str().context("Invalid credential document"))
            .transpose()
    }

    pub fn revision(&self, source: Source) -> Revision {
        let stamp = self.entry(&source).map(|entry| entry.timestamp.clone());
        Revision { source, stamp }
    }

    pub(super) fn current(&self, revisions: &[Revision]) -> bool {
        revisions
            .iter()
            .all(|version| self.revision(version.source.clone()) == *version)
    }

    pub fn edit(
        host: &Host,
        versions: Vec<Revision>,
        make: impl Fn(&Self) -> Result<Vec<Change>> + Send + Sync + 'static,
    ) -> Action {
        let make = std::sync::Arc::new(make);
        let host = host.clone();
        Action::new(move |pane, cx| {
            let host = host.clone();
            let make = make.clone();
            let versions = versions.clone();
            pane.run(
                cx,
                async move { Self::update(&host, &versions, |doc| make(doc)).await },
                |pane, outcome, cx| outcome.present(pane, cx),
            );
        })
    }

    pub async fn update(
        host: &Host,
        versions: &[Revision],
        make: impl FnOnce(&Self) -> Result<Vec<Change>>,
    ) -> Result<Outcome> {
        if !reconcile(host, versions).await? {
            return Ok(Outcome::Unsupported);
        }
        let current = Self::load(host).await?;
        if !current.current(versions) {
            return Ok(Outcome::Conflict);
        }
        let changes = make(&current)?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
        let body = current.request(versions, changes, now, &Uuid::new_v4().to_string())?;
        drop(current);
        let merged: Self = host.send(Call::Put(PATH.into(), body.clone())).await?;
        merged.validate()?;
        if !merged.accepted(&body, versions) {
            return Ok(Outcome::Conflict);
        }
        drop(merged);
        if !reconcile(host, versions).await.unwrap_or(false) {
            return Ok(Outcome::Pending);
        }
        Ok(Self::confirmation(Self::load(host).await, &body, versions))
    }

    fn confirmation(document: Result<Self>, body: &Value, versions: &[Revision]) -> Outcome {
        match document {
            Ok(document) if document.accepted(body, versions) => Outcome::Saved,
            Ok(_) => Outcome::Conflict,
            Err(_) => Outcome::Pending,
        }
    }

    fn request(
        &self,
        versions: &[Revision],
        changes: Vec<Change>,
        now: u64,
        device: &str,
    ) -> Result<Value> {
        let latest = self.entries.iter().map(|entry| &entry.timestamp).max();
        let mut stamp = Stamp {
            wall_ms: now,
            counter: 0,
            device_id: device.into(),
        };
        if let Some(previous) = latest.filter(|last| last.wall_ms >= now) {
            stamp.wall_ms = previous.wall_ms;
            stamp.counter = previous.counter.checked_add(1).context("Invalid clock")?;
        }
        ensure!(!changes.is_empty(), "No credential changes");
        let mut entries = Vec::with_capacity(changes.len());
        let mut seen = HashSet::new();
        for change in changes {
            ensure!(stamp.valid(), "Invalid credential timestamp");
            let key = change.source.key();
            ensure!(
                versions.iter().any(|v| v.source == change.source) && seen.insert(key.clone()),
                "Unexpected credential change"
            );
            let mut entry = json!({"key":key,"value":change.content,"timestamp":stamp});
            if change.content.is_none() {
                entry["deleted"] = json!(true);
            }
            entries.push(entry);
            stamp.counter = stamp.counter.checked_add(1).context("Invalid clock")?;
        }
        Ok(json!({"entries": entries}))
    }

    fn accepted(&self, body: &Value, versions: &[Revision]) -> bool {
        body["entries"].as_array().is_some_and(|writes| {
            let watched_unchanged = versions
                .iter()
                .filter(|revision| {
                    !writes
                        .iter()
                        .any(|write| write["key"] == revision.source.key())
                })
                .all(|revision| self.revision(revision.source.clone()) == *revision);
            watched_unchanged
                && !writes.is_empty()
                && writes.iter().all(|write| {
                    self.entries.iter().any(|entry| {
                        write["key"] == entry.key
                            && write["timestamp"] == json!(entry.timestamp)
                            && write["value"] == entry.value
                            && (write["deleted"] == true) == entry.deleted
                    })
                })
        })
    }
}

async fn reconcile(host: &Host, versions: &[Revision]) -> Result<bool> {
    let status: Reconciliation = host.send(Call::Post(RECONCILE.into(), json!({}))).await?;
    Ok(!status
        .failed
        .iter()
        .any(|failure| versions.iter().any(|v| failure.id == v.source.key())))
}

#[cfg(test)]
pub(super) fn fixture(entries: &[(&str, &str)]) -> Document {
    let entries = entries.iter().enumerate().map(|(counter, (key, value))| {
        json!({"key":key,"value":value,"timestamp":{"wallMs":10,"counter":counter,"deviceId":"fixture"}})
    }).collect::<Vec<_>>();
    serde_json::from_value(json!({"namespace":NAMESPACE, "entries":entries})).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_single_provider_document_is_the_entire_write_even_when_other_secrets_are_newer() {
        let doc = fixture(&[
            ("pi-auth", "{}"),
            ("devin-credentials-file", "unrelated"),
            ("opencode-auth", "{}"),
        ]);
        let versions = [doc.revision(Source::Pi)];
        let body = doc
            .request(
                &versions,
                vec![Change::put(Source::Pi, "updated".into())],
                7,
                "editor",
            )
            .unwrap();
        assert_eq!(
            body,
            json!({"entries":[{
                "key":"pi-auth", "value":"updated",
                "timestamp":{"wallMs":10, "counter":3, "deviceId":"editor"}
            }]})
        );
        assert!(
            doc.request(&versions, vec![Change::remove(Source::Devin)], 11, "editor")
                .is_err()
        );
        assert!(
            doc.request(
                &versions,
                vec![Change::remove(Source::Pi), Change::remove(Source::Pi)],
                11,
                "editor"
            )
            .is_err()
        );
    }

    #[test]
    fn stale_credentials_or_an_active_profile_change_invalidate_the_edit() {
        let doc = fixture(&[("profiles:opencode", "profiles"), ("opencode-auth", "old")]);
        let versions = [
            doc.revision(Source::Profiles),
            doc.revision(Source::OpenCode),
        ];
        let change = Change::put(Source::OpenCode, "updated".into());
        let body = doc.request(&versions, vec![change], 11, "editor").unwrap();
        assert!(doc.current(&versions));
        assert!(!doc.accepted(&body, &versions));
        let mut merged = fixture(&[("profiles:opencode", "profiles")]);
        merged
            .entries
            .push(serde_json::from_value(body["entries"][0].clone()).unwrap());
        assert!(merged.accepted(&body, &versions));
        assert!(!merged.current(&versions));
        merged.entries[1].value = json!("different");
        assert!(!merged.accepted(&body, &versions));
        merged.entries[1].value = json!("updated");
        merged.entries[0].timestamp.counter += 1;
        assert!(!merged.accepted(&body, &versions));
    }

    #[test]
    fn a_successful_merge_alone_cannot_confirm_a_key_replacement() {
        let doc = fixture(&[("pi-auth", "{}")]);
        let versions = [doc.revision(Source::Pi)];
        let change = Change::put(
            Source::Pi,
            r#"{"example":{"type":"api_key","key":"new"}}"#.into(),
        );
        let body = doc.request(&versions, vec![change], 11, "editor").unwrap();
        let merged = || -> Document {
            serde_json::from_value(json!({"namespace":NAMESPACE,"entries":body["entries"]}))
                .unwrap()
        };
        assert!(merged().accepted(&body, &versions));
        let confirm = |document| Document::confirmation(document, &body, &versions);
        assert!(matches!(confirm(Ok(merged())), Outcome::Saved));
        let mut republished = merged();
        republished.entries[0].timestamp.wall_ms = 12;
        republished.entries[0].value = json!("{}");
        assert!(matches!(confirm(Ok(republished)), Outcome::Conflict));
        assert!(matches!(
            confirm(Err(anyhow::anyhow!("offline"))),
            Outcome::Pending
        ));
    }

    #[test]
    fn deleted_credentials_are_absent_but_keep_their_revision() {
        let doc = fixture(&[("devin-credentials-file", "fixture")]);
        let versions = [doc.revision(Source::Devin)];
        let body = doc
            .request(&versions, vec![Change::remove(Source::Devin)], 12, "editor")
            .unwrap();
        assert_eq!(
            body["entries"][0],
            json!({
                "key":"devin-credentials-file","deleted":true,"value":null,
                "timestamp":{"wallMs":12,"counter":0,"deviceId":"editor"}
            })
        );
        let deleted: Document = serde_json::from_value(json!({
            "namespace":NAMESPACE,"entries":body["entries"]
        }))
        .unwrap();
        assert!(deleted.accepted(&body, &versions));
        assert!(deleted.content(&Source::Devin).unwrap().is_none());
        assert!(!deleted.current(&[Revision::absent(Source::Devin)]));
    }

    #[test]
    fn profile_creation_writes_only_the_index_and_the_new_profiles_empty_document() {
        let profile = Source::Profile("shared-example".into());
        let doc = fixture(&[("opencode-auth", "preserve")]);
        let versions = [
            Revision::absent(Source::Profiles),
            Revision::absent(profile.clone()),
        ];
        let writes = vec![
            Change::put(Source::Profiles, "next".into()),
            Change::put(profile, "{}".into()),
        ];
        let body = doc.request(&versions, writes, 12, "editor").unwrap();
        assert_eq!(body["entries"].as_array().unwrap().len(), 2);
        assert_eq!(body["entries"][0]["key"], "profiles:opencode");
        assert_eq!(body["entries"][1]["key"], "opencode-profile:shared-example");
        assert_eq!(body["entries"][1]["value"], "{}");
        assert_eq!(body["entries"][1]["timestamp"]["counter"], 1);
    }

    #[test]
    fn a_counter_beyond_the_servers_safe_integer_range_cannot_be_read_or_written() {
        let mut doc = fixture(&[("pi-auth", "one")]);
        doc.entries[0].timestamp.counter = (1 << 53) - 1;
        let versions = [doc.revision(Source::Pi)];
        assert!(
            doc.request(&versions, vec![Change::remove(Source::Pi)], 1, "editor")
                .is_err()
        );
        doc.entries[0].timestamp.counter += 1;
        assert!(doc.validate().is_err());
    }

    #[test]
    fn unexpected_namespaces_duplicate_entries_and_non_text_values_fail_closed() {
        let mut doc = fixture(&[("pi-auth", "one"), ("pi-auth", "two")]);
        assert!(doc.validate().is_err());
        doc.entries.pop();
        assert!(doc.validate().is_ok());
        doc.namespace = "settings".into();
        assert!(doc.validate().is_err());
        doc.entries[0].value = json!({"credential":"fixture"});
        assert!(doc.content(&Source::Pi).is_err());
    }
}
