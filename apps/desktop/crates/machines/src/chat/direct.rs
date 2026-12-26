use super::{ChatAvailability, ChatMachines, SandboxProfile};
use crate::{catalog::cloud_hosted, sandbox::valid_id};
use anyhow::{Result, ensure};
use desktop_core::Client;
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize)]
struct Listing {
    profiles: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    id: String,
    name: String,
    provider: String,
}

impl ChatMachines {
    pub async fn direct_profiles(client: &Client, reason: &str) -> Result<Vec<SandboxProfile>> {
        ensure!(
            !client.is_relayed() && !client.is_runner() && client.verified_server_id().is_some(),
            "Connect to the original machine before listing sandbox profiles."
        );
        let listing: Listing = client.get("/v1/sandbox-profiles").await?;
        if !listing.profiles.is_empty() {
            client.verify_connection().await?;
        }
        listing.choices(reason)
    }
}

impl Listing {
    fn choices(self, reason: &str) -> Result<Vec<SandboxProfile>> {
        let mut ids = HashSet::new();
        let mut choices = Vec::with_capacity(self.profiles.len());
        for entry in self.profiles {
            ensure!(
                valid_id(&entry.id)
                    && ids.insert(entry.id.to_ascii_lowercase())
                    && valid_id(&entry.provider)
                    && !entry.name.trim().is_empty()
                    && !entry.name.contains(char::is_control),
                "Couldn’t verify sandbox profile details."
            );
            choices.push(SandboxProfile {
                id: entry.id,
                name: entry.name,
                runs_in_cloud: cloud_hosted(&entry.provider),
                provider: entry.provider,
                machine_noun: "sandbox".into(),
                account_id: None,
                account_name: None,
                host_machine_id: None,
                host_name: None,
                capability: None,
                waits_for_send: true,
                availability: ChatAvailability::Unavailable(reason.into()),
            });
        }
        Ok(choices)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn listing(ids: &[&str]) -> Listing {
        let profiles: Vec<_> = ids
            .iter()
            .map(|id| {
                json!({
                    "id": id, "name":"Build", "provider":"tart", "accountId":"other",
                    "values":{"machineId":"host"}, "availability":"available"
                })
            })
            .collect();
        serde_json::from_value(json!({"profiles":profiles})).unwrap()
    }

    #[test]
    fn direct_metadata_cannot_offer_a_reservation_or_imply_a_host() {
        let catalog = ChatMachines {
            profiles: listing(&["setup"]).choices("Connect first").unwrap(),
            ..Default::default()
        };
        let profile = catalog.profile("setup").unwrap();
        assert_eq!(profile.name, "Build");
        assert_eq!(profile.provider, "tart");
        assert_eq!(profile.availability.reason(), Some("Connect first"));
        assert!(profile.account_id.is_none() && profile.host_machine_id.is_none());
        assert!(profile.waits_for_send);
        assert!(catalog.available_creator("setup").is_err());
        assert!(catalog.creator("setup").is_err());
        assert!(catalog.machines.is_empty());
    }

    #[test]
    fn ambiguous_profile_namespaces_cannot_select_an_arbitrary_record() {
        assert!(listing(&[]).choices("Connect first").unwrap().is_empty());
        for ids in [vec!["x", "X"], vec!["x", "x"], vec![""], vec!["../host"]] {
            assert!(listing(&ids).choices("Connect first").is_err());
        }
    }

    #[tokio::test]
    async fn a_direct_connection_needs_an_established_server_identity_before_listing() {
        let client = Client::new("https://example.invalid", None).unwrap();
        let result = ChatMachines::direct_profiles(&client, "Sign in").await;
        assert!(result.unwrap_err().to_string().contains("original machine"));
    }
}
