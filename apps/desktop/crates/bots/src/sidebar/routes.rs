use super::{BotNavigation, BotSidebar, documents::Document, requests::Refresh};
use crate::{
    BotEvent,
    art::Artwork,
    conversation::{Bot, Navigation, valid_id, verify_bots},
};
use anyhow::{Result, ensure};
use desktop_core::{Client, ConnectionId, navigation::Machine, sync::verify_machine};
use gpui::Context;
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Weak},
};

#[derive(Default)]
pub(super) struct Routes {
    identities: HashMap<ConnectionId, (String, String)>,
}

impl Routes {
    pub fn filter(
        &mut self,
        mut routes: Vec<(Machine, Client)>,
    ) -> (Vec<(Machine, Client)>, Option<String>) {
        let mut known = HashSet::new();
        routes.retain(|(machine, client)| {
            known.insert((
                machine.id.clone(),
                machine.machine_id.clone(),
                client.connection_id(),
            ))
        });
        if routes.is_empty() {
            return (routes, Some("Connect to a machine to load bots.".into()));
        }
        let mut connections = Vec::new();
        for (i, (machine, client)) in routes.iter().enumerate() {
            if !approved(&routes, i) {
                continue;
            }
            let Some(instance) = &machine.machine_id else {
                continue;
            };
            let identity = (machine.id.clone(), instance.clone());
            let remembered = self
                .identities
                .entry(client.connection_id())
                .or_insert_with(|| identity.clone());
            if *remembered == identity {
                connections.push((machine.clone(), client.clone()));
            }
        }
        let error = (connections.len() != routes.len()).then(|| {
            "Some machine connections could not be verified. Reconnect to review them.".into()
        });
        (connections, error)
    }
}

pub(super) struct Server {
    pub machine: Machine,
    pub label: String,
    pub client: Client,
    pub art: Artwork,
    pub status: Status,
    pub loading: Option<super::requests::Load>,
    pub queued: Option<Refresh>,
    pub preview_error: bool,
    pub navigation: Option<BotNavigation>,
    pub sections: Document,
    registration: Arc<()>,
}

pub(super) enum Status {
    Pending,
    Checking,
    Ready,
    SectionsUnavailable,
    Failed(String),
}

impl Status {
    pub fn roster_pending(&self) -> bool {
        matches!(self, Self::Pending | Self::Checking)
    }

    pub fn registered(&self) -> bool {
        !matches!(self, Self::Failed(_))
    }

    pub fn archive_state(&self, archived: bool) -> Option<bool> {
        match self {
            Self::Ready | Self::SectionsUnavailable => Some(archived),
            Self::Checking if archived => Some(true),
            _ => None,
        }
    }

    pub fn recheck(&mut self) {
        if matches!(self, Self::Ready | Self::SectionsUnavailable) {
            *self = Self::Checking;
        }
    }
}

#[derive(Clone)]
pub(super) struct Origin {
    pub machine: Machine,
    pub client: Client,
    registration: Weak<()>,
}

#[derive(Clone)]
pub(super) enum Loaded {
    Roster {
        bots: Vec<Bot>,
        navigation: Option<Navigation>,
        sections: Option<Document>,
    },
    Navigation(Option<Navigation>),
    Sections(Option<Document>),
}

impl Server {
    pub fn new(machine: Machine, client: Client, cx: &mut Context<BotSidebar>) -> Self {
        Self {
            art: Artwork::new(client.clone(), cx),
            label: String::new(),
            machine,
            client,
            status: Status::Pending,
            loading: None,
            queued: None,
            preview_error: false,
            navigation: None,
            sections: Document::default(),
            registration: Arc::new(()),
        }
    }

    pub fn origin(&self) -> Origin {
        Origin {
            machine: self.machine.clone(),
            client: self.client.clone(),
            registration: Arc::downgrade(&self.registration),
        }
    }

    pub fn matches(&self, machine: &Machine, client: &Client) -> bool {
        self.machine.id == machine.id
            && self.machine.machine_id == machine.machine_id
            && self.client.connection_id() == client.connection_id()
    }

    pub fn available(&self) -> bool {
        matches!(self.status, Status::Ready | Status::SectionsUnavailable)
    }

    pub fn failed(&mut self, error: &anyhow::Error) {
        self.status = Status::Failed(if error.is::<reqwest::Error>() {
            "Couldn’t refresh bots. Check the connection and try again.".to_owned()
        } else {
            error.to_string()
        });
        self.registration = Arc::new(());
    }

    pub fn update_labels(servers: &mut [Self]) {
        let mut counts = HashMap::<String, usize>::new();
        for server in servers.iter() {
            *counts
                .entry(server.machine.name.trim().to_lowercase())
                .or_default() += 1;
        }
        for server in servers {
            let name = server.machine.name.trim();
            server.label = if name.is_empty() || name.contains(char::is_control) {
                server.machine.id.clone()
            } else if counts[&name.to_lowercase()] > 1 {
                format!("{name} ({})", server.machine.id)
            } else {
                name.to_owned()
            };
        }
    }
}

impl Origin {
    pub fn connection(&self) -> ConnectionId {
        self.client.connection_id()
    }

    pub fn current(&self) -> bool {
        self.registration.strong_count() > 0
    }

    pub fn accepts_editor_session(&self, status: &Status, event: &BotEvent) -> bool {
        matches!(event, BotEvent::OpenMachineSession {machine_id, session_id, connection}
            if status.registered()
                && self.current()
                && machine_id == &self.machine.id
                && *connection == self.connection()
                && valid_id(session_id))
    }

    pub fn check(&self) -> Result<()> {
        ensure!(self.current(), "The machine connection changed. Try again.");
        Ok(())
    }

    pub async fn verify(&self) -> Result<()> {
        self.check()?;
        verify_machine(self.client.clone(), &self.machine).await?;
        self.check()
    }

    pub async fn verify_bot(&self, bot: &Bot) -> Result<()> {
        bot.require_machine(&self.machine.id)?;
        self.verify().await?;
        let current: Bot = self.client.get(&bot.path()).await?;
        bot.require_current(&current)?;
        self.verify().await
    }

    pub async fn load(&self, refresh: Refresh, uses_navigation_feed: bool) -> Result<Loaded> {
        self.verify().await?;
        if refresh == Refresh::Sections {
            let sections = Document::load(&self.client).await.ok();
            self.verify().await?;
            return Ok(Loaded::Sections(sections));
        }
        if refresh == Refresh::Navigation {
            let navigation = self.client.get("/v1/navigation").await.ok();
            self.verify().await?;
            return Ok(Loaded::Navigation(navigation));
        }
        let (bots, sections) = tokio::join!(
            self.client.get::<Vec<Bot>>("/v1/bots"),
            Document::load(&self.client)
        );
        let bots = bots?;
        verify_bots(&self.machine.id, &bots)?;
        let navigation = if !uses_navigation_feed && !bots.is_empty() {
            self.check()?;
            Some(self.client.get("/v1/navigation").await?)
        } else {
            None
        };
        self.verify().await?;
        Ok(Loaded::Roster {
            bots,
            navigation,
            sections: sections.ok(),
        })
    }
}

fn machine_key(id: &str) -> bool {
    valid_id(id)
        && !id.split_once(':').is_some_and(|(prefix, _)| {
            prefix.eq_ignore_ascii_case("cloud") || prefix.eq_ignore_ascii_case("sandbox")
        })
}

fn approved(routes: &[(Machine, Client)], index: usize) -> bool {
    let (machine, client) = &routes[index];
    let Some(instance) = machine.machine_id.as_deref() else {
        return false;
    };
    if !machine_key(&machine.id) || !machine_key(instance) {
        return false;
    }
    routes
        .iter()
        .enumerate()
        .all(|(other, (peer, connection))| {
            index == other
                || (!machine.id.eq_ignore_ascii_case(&peer.id)
                    && !peer
                        .machine_id
                        .as_deref()
                        .is_some_and(|id| instance.eq_ignore_ascii_case(id))
                    && client.connection_id() != connection.connection_id()
                    && client.base_url() != connection.base_url())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn route(id: &str, instance: Option<&str>, url: &str) -> (Machine, Client) {
        let machine = Machine {
            id: id.into(),
            machine_id: instance.map(str::to_owned),
            name: "Studio".into(),
            platform: "linux".into(),
            version: "1".into(),
            icon: None,
            features: vec![],
        };
        (machine, Client::new(url, None).unwrap())
    }

    #[test]
    fn only_initial_load_and_revalidation_suspend_roster_selection() {
        assert!(Status::Pending.roster_pending());
        for mut status in [Status::Ready, Status::SectionsUnavailable] {
            assert!(!status.roster_pending());
            status.recheck();
            assert!(status.roster_pending());
        }
        assert!(!Status::Failed("offline".into()).roster_pending());
    }

    #[test]
    fn a_metadata_refresh_suspends_active_chats_without_reopening_archived_chats() {
        for mut status in [Status::Ready, Status::SectionsUnavailable] {
            assert_eq!(status.archive_state(false), Some(false));
            status.recheck();
            status.recheck();
            assert_eq!(status.archive_state(false), None);
            assert_eq!(status.archive_state(true), Some(true));
        }
        for status in [Status::Pending, Status::Failed("offline".into())] {
            assert_eq!(status.archive_state(false), None);
            assert_eq!(status.archive_state(true), None);
        }
    }

    #[test]
    fn conflicting_connections_are_rejected_without_hiding_other_approved_machines() {
        let home = route("home", Some("first"), "https://home.invalid");
        let peer = route("peer", Some("second"), "https://peer.invalid");
        let alternate = "https://other.invalid";
        let mut alias = route("alias", Some("third"), alternate);
        alias.1 = peer.1.clone();
        for conflict in [
            alias,
            route("PEER", Some("third"), alternate),
            route("other", Some("SECOND"), alternate),
            route("other", Some("third"), "https://PEER.invalid:443/"),
        ] {
            let (routes, error) =
                Routes::default().filter(vec![home.clone(), peer.clone(), conflict]);
            assert!(error.is_some());
            assert_eq!(routes.len(), 1);
            assert_eq!(routes[0].1.connection_id(), home.1.connection_id());
        }
        for invalid in [
            route("cloud:peer", Some("third"), alternate),
            route("peer", Some("ClOuD:device"), alternate),
            route("sandbox:peer", Some("third"), alternate),
            route("peer", None, alternate),
            route("peer|home", Some("third"), alternate),
        ] {
            let (routes, error) = Routes::default().filter(vec![invalid]);
            assert!(routes.is_empty());
            assert!(error.is_some());
        }
    }

    #[test]
    fn an_identical_route_is_loaded_once_and_a_changed_instance_requires_a_new_connection() {
        let mut routes = Routes::default();
        let home = route("home", Some("instance"), "https://home.invalid");
        let (sources, error) = routes.filter(vec![home.clone(), home.clone()]);
        assert!(error.is_none());
        assert_eq!(sources.len(), 1);
        routes.filter(vec![]);
        let mut replacement = route("home", Some("replacement"), "https://home.invalid");
        let fresh = replacement.1.clone();
        replacement.1 = home.1;
        let (sources, error) = routes.filter(vec![replacement.clone()]);
        assert!(sources.is_empty());
        assert!(error.is_some());
        replacement.1 = fresh;
        assert_eq!(routes.filter(vec![replacement]).0.len(), 1);
    }

    #[test]
    fn an_editor_can_open_a_newly_registered_guest_before_its_first_roster_arrives() {
        let mut routes = Routes::default();
        let home = route("home", Some("first"), "https://home.invalid");
        let guest = route("guest", Some("second"), "https://guest.invalid");
        let connection = guest.1.connection_id();
        let other = home.1.connection_id();
        routes.filter(vec![home.clone()]);
        let (mut active, error) = routes.filter(vec![home, guest]);
        assert!(error.is_none());
        let (machine, client) = active.pop().unwrap();
        let registration = Arc::new(());
        let target = Origin {
            machine,
            client,
            registration: Arc::downgrade(&registration),
        };
        let open = |id: &str, connection, session: &str| BotEvent::OpenMachineSession {
            machine_id: id.into(),
            session_id: session.into(),
            connection,
        };
        let event = open("guest", connection, "new");
        assert!(target.accepts_editor_session(&Status::Pending, &event));
        assert!(target.accepts_editor_session(&Status::Checking, &event));
        for wrong in [
            open("GUEST", connection, "new"),
            open("guest", other, "new"),
            open("guest", connection, "home|new"),
        ] {
            assert!(!target.accepts_editor_session(&Status::Ready, &wrong));
        }
        assert!(!target.accepts_editor_session(&Status::Failed("offline".into()), &event));
        drop(registration);
        assert!(!target.accepts_editor_session(&Status::Ready, &event));
    }

    #[test]
    fn reconnecting_the_same_client_cannot_revive_an_old_action() {
        let (machine, client) = route("peer", Some("instance"), "https://peer.invalid");
        let registration = Arc::new(());
        let action = Origin {
            machine,
            client,
            registration: Arc::downgrade(&registration),
        };
        let bot = action.clone();
        drop(registration);
        let active = Arc::new(());
        let reconnected = Origin {
            registration: Arc::downgrade(&active),
            ..action
        };
        assert_eq!(bot.connection(), reconnected.connection());
        assert!(bot.check().is_err());
        assert!(reconnected.check().is_ok());
    }
}
