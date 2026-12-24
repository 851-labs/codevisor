use super::{BotSidebar, Entry, SavedBots, Status};
use crate::conversation::{Bot, qualified};
use gpui::{Context, EventEmitter};
use std::rc::Rc;

#[derive(Clone, Eq, PartialEq)]
pub struct BotMachine {
    pub account: String,
    pub device: String,
    pub verified_key: String,
    pub sandbox: Option<SandboxLink>,
}

#[derive(Clone, Eq, PartialEq)]
pub struct SandboxLink {
    pub id: String,
    pub workspace: String,
    pub wake: bool,
}

#[derive(Clone, Eq, PartialEq)]
pub struct ConnectBot {
    pub machine: BotMachine,
    pub server: String,
    pub installation: String,
    bot: Entry,
}

impl ConnectBot {
    pub(super) fn waking(&self) -> bool {
        self.machine.sandbox.as_ref().is_some_and(|s| s.wake)
    }

    pub fn session(&self) -> &str {
        &self.bot.session
    }

    fn matches(&self, live: &Bot) -> bool {
        !live.is_archived
            && !self.bot.archived
            && live.server_id == self.server
            && live.id == self.bot.id
            && live.session_id == self.bot.session
            && live.workspace_id == self.bot.workspace
            && live.project_id == self.bot.project
    }

    pub(super) fn points_to(&self, list: &SavedBots, entry: &Entry) -> bool {
        self.server == list.server
            && self.installation == list.installation
            && self.bot.id == entry.id
    }
}

impl SavedBots {
    pub(in crate::sidebar) fn offers_any(&self) -> bool {
        self.connect.is_some()
            && self
                .entries
                .iter()
                .any(|entry| !entry.archived && !entry.project.is_empty())
    }

    pub fn active_workspaces(&self) -> Vec<String> {
        self.entries
            .iter()
            .filter(|entry| !entry.archived && !entry.project.is_empty())
            .map(|entry| entry.workspace.clone())
            .collect()
    }

    pub fn with_connection(mut self, machine: BotMachine) -> Self {
        if let Some(link) = &machine.sandbox {
            self.entries = self
                .entries
                .iter()
                .filter(|entry| {
                    entry.workspace == link.workspace
                        && !entry.archived
                        && !entry.project.is_empty()
                })
                .cloned()
                .collect();
        }
        self.connect = Some(machine);
        self
    }

    pub(super) fn request(&self, entry: &Entry) -> Option<ConnectBot> {
        let machine = self.connect.as_ref()?;
        if entry.archived || entry.project.is_empty() {
            return None;
        }
        Some(ConnectBot {
            machine: machine.clone(),
            server: self.server.clone(),
            installation: self.installation.clone(),
            bot: entry.clone(),
        })
    }

    pub fn offers(&self, request: &ConnectBot) -> bool {
        self.connect.as_ref() == Some(&request.machine)
            && self.server == request.server
            && self.installation == request.installation
            && !request.bot.archived
            && self.entries.contains(&request.bot)
    }
}

impl EventEmitter<ConnectBot> for BotSidebar {}

impl BotSidebar {
    pub fn offers(&self, request: &ConnectBot) -> bool {
        self.connecting.upgrade().is_none()
            && self.server(&request.server).is_none()
            && self.saved.iter().any(|list| list.offers(request))
    }

    pub fn connecting(&mut self, action: &Rc<ConnectBot>, cx: &mut Context<Self>) {
        self.connecting = Rc::downgrade(action);
        cx.notify();
    }

    pub fn rejoined(
        &self,
        action: &ConnectBot,
    ) -> Result<Option<desktop_core::ConnectionId>, &'static str> {
        let Some(server) = self.server(&action.server) else {
            return Ok(None);
        };
        if server.machine.machine_id.as_ref() != Some(&action.installation) {
            return Err("The machine changed. Check its identity in Machines.");
        }
        if server.status.roster_pending() {
            return Ok(None);
        }
        if matches!(server.status, Status::Failed(_)) {
            return Err("Couldn’t refresh the bot list. Try again from the sidebar.");
        }
        if !self
            .roster
            .by_id(&qualified(&action.server, &action.bot.id))
            .is_some_and(|item| action.matches(&item.bot))
        {
            return Err("This bot is no longer available on that machine.");
        }
        Ok(Some(server.client.connection_id()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn bot() -> Bot {
        serde_json::from_value(json!({"id":"side","serverId":"server","sessionId":"chat","workspaceId":"home","projectId":"project","name":"Rain","harnessId":"h","createdAt":"2026-12-01"})).unwrap()
    }

    fn local() -> SavedBots {
        SavedBots {
            server: "server".into(),
            installation: "instance".into(),
            name: "Studio".into(),
            entries: vec![Entry::from(&bot())].into(),
            connect: None,
        }
    }

    fn device() -> BotMachine {
        BotMachine {
            device: "mac".into(),
            sandbox: None,
            verified_key: "approved".into(),
            account: "test".into(),
        }
    }

    #[test]
    fn reconnect_is_an_explicit_offer_that_never_survives_serialization() {
        let bots = local();
        let entry = &bots.entries[0];
        assert!(bots.request(entry).is_none());
        let live = bots.clone().with_connection(device());
        let request = live.request(entry).unwrap();
        assert!(live.offers_any());
        assert!(live.offers(&request));
        assert!(!bots.offers_any());
        assert!(!bots.offers(&request));
        let cold: SavedBots = serde_json::from_slice(&serde_json::to_vec(&live).unwrap()).unwrap();
        assert!(!cold.offers(&request));
        assert!(
            !local()
                .with_connection(BotMachine {
                    verified_key: "replacement".into(),
                    ..device()
                })
                .offers(&request)
        );
        assert!(
            !local()
                .with_connection(BotMachine {
                    account: "replacement".into(),
                    ..device()
                })
                .offers(&request)
        );
        assert!(
            live.request(&Entry {
                archived: true,
                ..entry.clone()
            })
            .is_none()
        );
        assert!(
            live.request(&Entry {
                project: String::new(),
                ..entry.clone()
            })
            .is_none()
        );
    }

    #[test]
    fn sandbox_links_expose_only_the_approved_workspace_and_do_not_transfer_wake_consent() {
        let mut list = local();
        list.entries = vec![
            list.entries[0].clone(),
            Entry {
                id: "other".into(),
                workspace: "other-home".into(),
                session: "other-chat".into(),
                ..list.entries[0].clone()
            },
        ]
        .into();
        assert_eq!(list.active_workspaces(), ["home", "other-home"]);
        let guest = |workspace: &str, wake| BotMachine {
            sandbox: Some(SandboxLink {
                id: "box".into(),
                workspace: workspace.into(),
                wake,
            }),
            ..device()
        };
        let ready = list.clone().with_connection(guest("home", false));
        assert_eq!(ready.active_workspaces(), ["home"]);
        let action = ready.request(&ready.entries[0]).unwrap();
        assert!(!action.waking());
        let paused = list.clone().with_connection(guest("home", true));
        assert!(!paused.offers(&action));
        assert!(paused.request(&paused.entries[0]).unwrap().waking());
        assert!(list.with_connection(guest("missing", true)).is_empty());
    }

    #[test]
    fn open_the_live_bot_after_a_rename_but_never_a_substitute_or_archived_session() {
        let list = local().with_connection(device());
        let action = list.request(&list.entries[0]).unwrap();
        assert!(action.matches(&Bot {
            name: "new label".into(),
            ..bot()
        }));
        for other in [
            Bot {
                id: "changed".into(),
                ..bot()
            },
            Bot {
                server_id: "changed".into(),
                ..bot()
            },
            Bot {
                session_id: "changed".into(),
                ..bot()
            },
            Bot {
                workspace_id: "changed".into(),
                ..bot()
            },
            Bot {
                project_id: "changed".into(),
                ..bot()
            },
            Bot {
                is_archived: true,
                ..bot()
            },
        ] {
            assert!(!action.matches(&other));
        }
    }
}
