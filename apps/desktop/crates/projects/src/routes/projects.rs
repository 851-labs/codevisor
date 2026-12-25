use std::time::Duration;

use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, navigation};
use futures_util::future::join_all;
use serde::Deserialize;
use tokio::time::timeout;

use super::{CHANGED, Identity, Route, Routes};

const VERIFY_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Clone)]
pub(crate) struct ProjectRoutes {
    current: Route,
    peers: Vec<Route>,
}

#[derive(Deserialize)]
struct Roster {
    machines: Vec<Member>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Member {
    id: String,
    is_current: bool,
    online: bool,
    ephemeral: Option<serde::de::IgnoredAny>,
}

impl Routes {
    pub fn projects(&self) -> ProjectRoutes {
        let current = self.current.clone();
        let peers = self
            .peers()
            .into_iter()
            .filter(|peer| current.shares_projects_with(peer))
            .collect();
        ProjectRoutes { current, peers }
    }
}

impl Route {
    fn shares_projects_with(&self, peer: &Route) -> bool {
        self.name.is_some()
            && !self.client.is_runner()
            && (!self.client.is_remote() || self.client.is_relayed())
            && !peer.client.is_runner()
            && (peer.client.is_relayed() || self.client.is_relayed() && !peer.client.is_remote())
    }

    pub(crate) async fn verify_transfer_to(&self, destination: &Route) -> Result<()> {
        let target = destination.server_id().context(CHANGED)?;
        ensure!(
            self.shares_projects_with(destination)
                && destination.name.is_some()
                && self
                    .server_id()
                    .is_some_and(|id| !id.eq_ignore_ascii_case(target))
                && self.checked()?.connection_id() != destination.checked()?.connection_id()
                && self.client.verified_server_id() == self.server_id()
                && destination.client.verified_server_id() == Some(target),
            "{CHANGED}"
        );
        let pair = ProjectRoutes {
            current: self.clone(),
            peers: vec![destination.clone()],
        };
        pair.for_write(target).await?;
        Ok(())
    }

    async fn verify_project_machine(&self) -> Result<()> {
        if self.authorization.is_some() {
            self.verified().await?;
            return Ok(());
        }
        let client = self.checked()?;
        ensure!(
            !client.is_runner() && (!client.is_relayed() || self.name.is_some()),
            "{CHANGED}"
        );
        let machine = client.get::<navigation::Machine>("/v1/info").await?;
        ensure!(
            machine.machine_id.is_none() || client.machine_scope(&machine).is_some(),
            "{CHANGED}"
        );
        self.identify(Identity {
            id: machine.id,
            machine_id: machine.machine_id,
        })
    }

    pub(crate) fn installation(&self) -> Option<&str> {
        self.instance.get()?.machine_id.as_deref()
    }
}

impl ProjectRoutes {
    pub fn has_peers(&self) -> bool {
        self.current.installation().is_some() && !self.peers.is_empty()
    }

    pub async fn available(&self) -> Result<Vec<Route>> {
        if !self.has_peers() {
            return Ok(Vec::new());
        }
        timeout(VERIFY_TIMEOUT, self.current.verify_project_machine()).await??;
        let roster = timeout(VERIFY_TIMEOUT, self.roster()).await??;
        let checks = self
            .peers
            .iter()
            .filter(|peer| self.allowed(&roster, peer))
            .map(|peer| async move {
                timeout(VERIFY_TIMEOUT, self.verify_peer(peer))
                    .await
                    .ok()?
                    .ok()?;
                Some(peer)
            });
        let verified = join_all(checks).await;
        self.current.checked()?;
        Ok(verified
            .into_iter()
            .flatten()
            .filter(|peer| self.distinct(peer) && peer.live())
            .cloned()
            .collect())
    }

    pub fn checked(&self, machine: &str) -> Result<&Client> {
        self.route(machine)?.checked()
    }

    pub async fn verified(&self, machine: &str) -> Result<&Client> {
        self.current.verify_project_machine().await?;
        let route = self.route(machine)?;
        if !route.same(&self.current) {
            let roster = self.roster().await?;
            ensure!(self.allowed(&roster, route), "{CHANGED}");
            self.verify_peer(route).await?;
        }
        self.checked(machine)
    }

    pub async fn for_write(&self, machine: &str) -> Result<&Client> {
        let client = self.verified(machine).await?;
        if self.current.server_id() != Some(machine) {
            self.current.checked()?.verify_connection().await?;
            self.checked(machine)?;
        }
        client.verify_connection().await?;
        self.checked(machine)
    }

    fn route(&self, machine: &str) -> Result<&Route> {
        self.current.checked()?;
        ensure!(self.peers.iter().all(Route::live), "{CHANGED}");
        if self.current.server_id() == Some(machine) {
            return Ok(&self.current);
        }
        self.peers
            .iter()
            .find(|route| route.server_id() == Some(machine) && self.distinct(route))
            .context(CHANGED)
    }

    async fn roster(&self) -> Result<Roster> {
        let roster = self.current.checked()?.get("/v1/machines").await?;
        self.current.checked()?;
        Ok(roster)
    }

    fn allowed(&self, roster: &Roster, peer: &Route) -> bool {
        self.current
            .server_id()
            .zip(peer.server_id())
            .is_some_and(|(source, target)| roster.allows(source, target))
    }

    async fn verify_peer(&self, peer: &Route) -> Result<()> {
        self.current.checked()?;
        if !peer.client.is_remote() {
            peer.checked()?.verify_connection().await?;
        }
        peer.verify_project_machine().await?;
        self.current.checked()?;
        Ok(())
    }

    fn distinct(&self, peer: &Route) -> bool {
        let Some(instance) = peer.installation() else {
            return false;
        };
        self.current
            .installation()
            .is_some_and(|source| !instance.eq_ignore_ascii_case(source))
            && !self.peers.iter().any(|other| {
                !peer.same(other)
                    && other
                        .installation()
                        .is_some_and(|id| instance.eq_ignore_ascii_case(id))
            })
    }
}

impl Roster {
    fn allows(&self, source: &str, target: &str) -> bool {
        self.machines
            .iter()
            .filter(|machine| machine.is_current)
            .count()
            == 1
            && self.ready(source, true)
            && self.ready(target, false)
    }

    fn ready(&self, id: &str, current: bool) -> bool {
        let mut matches = self
            .machines
            .iter()
            .filter(|row| row.id.eq_ignore_ascii_case(id));
        let Some(row) = matches.next() else {
            return false;
        };
        matches.next().is_none()
            && row.id == id
            && row.is_current == current
            && row.online
            && row.ephemeral.is_none()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn relay(port: u16) -> Client {
        Client::remote(&format!("http://127.0.0.1:{port}"), "fixture".into()).unwrap()
    }

    fn bind(route: &Route, instance: &str) {
        route
            .identify(Identity {
                id: route.id.clone().unwrap(),
                machine_id: Some(instance.to_owned()),
            })
            .unwrap();
    }

    #[test]
    fn an_isolated_direct_server_keeps_its_own_checkout_without_acquiring_peer_access() {
        let direct = Client::new("https://server.invalid", None).unwrap();
        let mut routes = Routes::new(direct.clone(), Some("direct".into()));
        let before = routes.projects();
        assert!(!before.has_peers());
        assert_eq!(
            before.checked("direct").unwrap().connection_id(),
            direct.connection_id()
        );
        routes.replace(vec![
            ("direct".into(), "Server".into(), direct.clone()),
            ("peer".into(), "Peer".into(), relay(4009)),
        ]);
        bind(&routes.current, "instance");
        let opened = routes.projects();
        assert_eq!(
            opened.checked("direct").unwrap().connection_id(),
            direct.connection_id()
        );
        assert!(!opened.has_peers());
        assert!(opened.checked("peer").is_err());
    }

    #[test]
    fn a_missing_installation_id_never_authorizes_sharing_or_an_identity_upgrade() {
        let local = Client::new("http://127.0.0.1:4007", None).unwrap();
        let mut routes = Routes::new(local.clone(), Some("here".into()));
        routes.replace(vec![
            ("here".into(), "Here".into(), local),
            ("peer".into(), "Other".into(), relay(4008)),
        ]);
        routes
            .current
            .identify(Identity {
                id: "here".into(),
                machine_id: None,
            })
            .unwrap();
        let opened = routes.projects();
        bind(&opened.peers[0], "peer-instance");
        assert!(!opened.has_peers());
        assert!(opened.checked("here").is_ok());
        assert!(opened.checked("peer").is_err());
        assert!(
            routes
                .current
                .identify(Identity {
                    id: "here".into(),
                    machine_id: Some("replacement".into())
                })
                .is_err()
        );
    }

    #[test]
    fn checkout_requests_keep_their_own_client_and_cannot_follow_a_reconnected_peer() {
        let local = Client::new("http://127.0.0.1:4010", None).unwrap();
        let peer = relay(4011);
        let columns = vec![
            ("a".into(), "Laptop".into(), local.clone()),
            ("b".into(), "Desktop".into(), peer.clone()),
        ];
        let mut routes = Routes::new(local.clone(), Some("a".into()));
        routes.replace(columns.clone());
        let opened = routes.projects();
        bind(&opened.current, "first");
        bind(&opened.peers[0], "second");
        assert_eq!(
            opened.checked("a").unwrap().connection_id(),
            local.connection_id()
        );
        assert_eq!(
            opened.checked("b").unwrap().connection_id(),
            peer.connection_id()
        );
        assert!(opened.checked("B").is_err());
        assert!(opened.checked("other").is_err());
        routes.replace(vec![columns[0].clone()]);
        routes.replace(columns);
        assert!(opened.checked("b").is_err());
        assert!(opened.checked("a").is_err());
        assert!(routes.projects().checked("a").is_ok());
        assert!(routes.projects().checked("b").is_err());
        routes.revoke();
        assert!(opened.checked("a").is_err());
    }

    #[test]
    fn two_peer_aliases_and_an_alias_of_the_current_installation_are_never_destinations() {
        let local = Client::new("http://127.0.0.1:4020", None).unwrap();
        let mut routes = Routes::new(local.clone(), Some("here".into()));
        routes.replace(vec![
            ("here".into(), "Local".into(), local),
            ("alpha".into(), "Alpha".into(), relay(4021)),
            ("beta".into(), "Beta".into(), relay(4022)),
            ("gamma".into(), "Gamma".into(), relay(4023)),
            (
                "unapproved".into(),
                "Direct".into(),
                Client::new("https://direct.invalid", None).unwrap(),
            ),
        ]);
        let opened = routes.projects();
        bind(&opened.current, "current");
        for (peer, installation) in opened.peers.iter().zip(["shared", "SHARED", "CURRENT"]) {
            bind(peer, installation);
        }
        assert!(opened.checked("here").is_ok());
        for id in ["alpha", "beta", "gamma", "unapproved"] {
            assert!(opened.checked(id).is_err(), "{id}");
        }
    }

    #[test]
    fn the_source_roster_must_admit_a_unique_online_non_ephemeral_peer() {
        let source = json!({"id":"here", "online":true, "isCurrent":true});
        let target = json!({"id":"there", "online":true, "isCurrent":false});
        let allows = |rows: serde_json::Value| {
            serde_json::from_value::<Roster>(json!({"machines":rows}))
                .unwrap()
                .allows("here", "there")
        };
        assert!(allows(json!([source, target])));
        assert!(!allows(json!([source, target, target])));
        assert!(!allows(json!([source, source, target])));
        for (field, value) in [
            ("online", json!(false)),
            ("isCurrent", json!(true)),
            ("id", json!("THERE")),
            ("ephemeral", json!({"sandbox":"guest"})),
        ] {
            let mut invalid = target.clone();
            invalid[field] = value;
            assert!(!allows(json!([source, invalid])), "{field}");
        }
    }
}
