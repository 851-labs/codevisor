use super::{Preferences, SavedServer};
use desktop_credentials::Kind;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PendingCredentials {
    direct: BTreeMap<String, Uuid>,
    cloud: Option<(String, Uuid)>,
    delete_direct: BTreeMap<String, Uuid>,
    delete_cloud: BTreeMap<String, Uuid>,
}

impl PendingCredentials {
    pub fn removals(&self) -> impl Iterator<Item = (Kind, String)> + '_ {
        self.delete_direct
            .keys()
            .cloned()
            .map(|url| (Kind::Direct, url))
            .chain(
                self.delete_cloud
                    .keys()
                    .cloned()
                    .map(|url| (Kind::Cloud, url)),
            )
    }

    pub fn deletion(&self, kind: Kind, origin: &str) -> Option<Uuid> {
        match kind {
            Kind::Direct => self.delete_direct.get(origin).copied(),
            Kind::Cloud => self.delete_cloud.get(origin).copied(),
            Kind::Device => None,
        }
    }

    pub fn acknowledge(&mut self, kind: Kind, origin: &str, version: Uuid) -> bool {
        if self.deletion(kind, origin) != Some(version) {
            return false;
        }
        match kind {
            Kind::Direct => self.delete_direct.remove(origin),
            Kind::Cloud => self.delete_cloud.remove(origin),
            Kind::Device => None,
        }
        .is_some()
    }
}

#[derive(Clone)]
pub struct Replacement {
    pub origin: String,
    version: Uuid,
    server: Option<SavedServer>,
}

impl Replacement {
    pub fn kind(&self) -> Kind {
        if self.server.is_some() {
            Kind::Direct
        } else {
            Kind::Cloud
        }
    }

    pub fn commit(&self, settings: &mut Preferences, success: bool) -> bool {
        let pending = &mut settings.pending_credentials;
        if let Some(server) = &self.server {
            if pending.direct.get(&self.origin) != Some(&self.version) {
                return false;
            }
            if success {
                pending.direct.remove(&self.origin);
                settings
                    .remembered
                    .insert(self.origin.clone(), server.clone());
            }
        } else {
            if !pending
                .cloud
                .as_ref()
                .is_some_and(|(origin, version)| *version == self.version && origin == &self.origin)
            {
                return false;
            }
            if success {
                pending.cloud = None;
                settings.cloud_origin = Some(self.origin.clone());
            }
        }
        true
    }
}

impl Preferences {
    pub fn replace_token(&mut self, origin: String, server: SavedServer) -> Replacement {
        self.remembered.remove(&origin);
        self.pending_credentials.delete_direct.remove(&origin);
        let version = Uuid::new_v4();
        self.pending_credentials
            .direct
            .insert(origin.clone(), version);
        Replacement {
            origin,
            version,
            server: Some(server),
        }
    }

    pub fn forget_direct(&mut self, origin: &str) -> bool {
        let prior = self.remembered.remove(origin);
        let pending = &mut self.pending_credentials;
        let delete =
            pending.direct.remove(origin).is_some() || prior.is_some_and(|s| s.needs_token);
        if delete {
            pending.delete_direct.insert(origin.into(), Uuid::new_v4());
        }
        delete
    }

    pub fn direct_credentials(&self) -> Vec<String> {
        self.remembered
            .iter()
            .filter(|(_, s)| s.needs_token)
            .map(|(url, _)| url)
            .chain(self.pending_credentials.direct.keys())
            .cloned()
            .collect()
    }

    pub fn replace_cloud(&mut self, origin: String) -> (Replacement, Option<String>) {
        let old = self.forget_cloud().filter(|old| old != &origin);
        self.pending_credentials.delete_cloud.remove(&origin);
        let version = Uuid::new_v4();
        self.pending_credentials.cloud = Some((origin.clone(), version));
        self.device_origins.insert(origin.clone());
        (
            Replacement {
                origin,
                version,
                server: None,
            },
            old,
        )
    }

    pub fn cloud_credential(&self) -> Option<&str> {
        self.cloud_origin.as_deref().or_else(|| {
            self.pending_credentials
                .cloud
                .as_ref()
                .map(|(origin, _)| origin.as_str())
        })
    }

    pub fn forget_cloud(&mut self) -> Option<String> {
        let pending = self.pending_credentials.cloud.take().map(|(url, _)| url);
        let origin = self.cloud_origin.take().or(pending)?;
        self.pending_credentials
            .delete_cloud
            .insert(origin.clone(), Uuid::new_v4());
        Some(origin)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOST: &str = "https://example.invalid";

    fn server(name: &str) -> SavedServer {
        SavedServer {
            preview_id: None,
            name: name.into(),
            machine_id: name.into(),
            instance_id: None,
            needs_token: true,
        }
    }

    #[test]
    fn failed_replacement_cannot_restore_the_previous_token_even_across_a_restart() {
        let mut prefs = Preferences::default();
        prefs.remembered.insert(HOST.into(), server("old"));
        prefs.cloud_origin = Some(HOST.into());
        let direct = prefs.replace_token(HOST.into(), server("current"));
        let (cloud, old) = prefs.replace_cloud(HOST.into());
        assert!(old.is_none());
        let encoded = serde_json::to_string(&prefs).unwrap();
        let mut restored: Preferences = serde_json::from_str(&encoded).unwrap();
        assert!(restored.remembered.is_empty());
        assert!(restored.cloud_origin.is_none());
        assert_eq!(restored.direct_credentials(), [HOST]);
        assert!(direct.commit(&mut restored, false));
        assert!(cloud.commit(&mut restored, false));
        assert!(restored.remembered.is_empty());
        assert!(restored.cloud_origin.is_none());
        assert_eq!(restored.direct_credentials(), [HOST]);
        assert_eq!(restored.forget_cloud().as_deref(), Some(HOST));
    }

    #[test]
    fn superseded_writes_cannot_reenable_signin_or_overwrite_a_new_machine() {
        let mut prefs = Preferences::default();
        let old = prefs.replace_token(HOST.into(), server("old"));
        let newest = prefs.replace_token(HOST.into(), server("current"));
        assert!(!old.commit(&mut prefs, true));
        assert!(newest.commit(&mut prefs, true));
        assert_eq!(prefs.remembered[HOST].machine_id, "current");
        let (first, _) = prefs.replace_cloud(HOST.into());
        let (second, previous) = prefs.replace_cloud("https://two.invalid".into());
        assert_eq!(previous.as_deref(), Some(HOST));
        assert!(second.commit(&mut prefs, true));
        assert!(!first.commit(&mut prefs, true));
        assert_eq!(prefs.cloud_origin.as_deref(), Some("https://two.invalid"));
    }

    #[test]
    fn failed_removals_survive_restart_and_stale_results_cannot_delete_a_new_login() {
        let mut prefs = Preferences::default();
        let direct = prefs.replace_token(HOST.into(), server("first"));
        let (cloud, _) = prefs.replace_cloud(HOST.into());
        assert!(cloud.commit(&mut prefs, true));
        assert!(direct.commit(&mut prefs, true));
        assert!(prefs.forget_direct(HOST));
        prefs.forget_cloud();
        let mut restored: Preferences =
            serde_json::from_slice(&serde_json::to_vec(&prefs).unwrap()).unwrap();
        let pending = &restored.pending_credentials;
        assert_eq!(
            pending.removals().collect::<Vec<_>>(),
            [(Kind::Direct, HOST.into()), (Kind::Cloud, HOST.into())]
        );
        let old_direct = pending.deletion(Kind::Direct, HOST).unwrap();
        let old_cloud = pending.deletion(Kind::Cloud, HOST).unwrap();

        let direct = restored.replace_token(HOST.into(), server("second"));
        let (cloud, _) = restored.replace_cloud(HOST.into());
        assert_eq!(restored.pending_credentials.removals().count(), 0);
        assert!(direct.commit(&mut restored, true));
        assert!(cloud.commit(&mut restored, true));
        assert!(
            !restored
                .pending_credentials
                .acknowledge(Kind::Direct, HOST, old_direct)
        );
        assert_eq!(restored.remembered[HOST].machine_id, "second");
        restored.forget_cloud();
        let pending = &mut restored.pending_credentials;
        assert!(!pending.acknowledge(Kind::Cloud, HOST, old_cloud));
        let current = pending.deletion(Kind::Cloud, HOST).unwrap();
        assert!(pending.acknowledge(Kind::Cloud, HOST, current));
        assert_eq!(pending.removals().count(), 0);
    }

    #[test]
    fn changing_clouds_keeps_undelivered_deletions_separate() {
        let mut prefs = Preferences::default();
        for origin in [HOST, "https://second.invalid", "https://third.invalid"] {
            let (replacement, _) = prefs.replace_cloud(origin.into());
            assert!(replacement.commit(&mut prefs, true));
        }
        let pending = &prefs.pending_credentials;
        assert!(pending.deletion(Kind::Cloud, HOST).is_some());
        assert!(
            pending
                .deletion(Kind::Cloud, "https://second.invalid")
                .is_some()
        );
        assert!(
            pending
                .deletion(Kind::Cloud, "https://third.invalid")
                .is_none()
        );
        assert_eq!(prefs.cloud_credential(), Some("https://third.invalid"));
    }

    #[test]
    fn pending_credentials_are_discoverable_for_deletion_and_cannot_return_after_reset() {
        let mut prefs = Preferences::default();
        let direct = prefs.replace_token(HOST.into(), server("one"));
        let (cloud, _) = prefs.replace_cloud(HOST.into());
        assert!(prefs.forget_direct(HOST));
        assert_eq!(prefs.forget_cloud().as_deref(), Some(HOST));
        assert!(!direct.commit(&mut prefs, true));
        assert!(!cloud.commit(&mut prefs, true));
        assert!(prefs.direct_credentials().is_empty());
        assert!(prefs.cloud_origin.is_none());
    }
}
