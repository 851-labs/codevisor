use super::{BotSidebar, Status, requests::Refresh};
use crate::conversation::Navigation;
use desktop_core::{
    ConnectionId,
    navigation::{Machine, Navigation as Snapshot},
    sync::Delta,
};
use gpui::Context;

#[derive(Clone)]
pub struct BotNavigation {
    connection: ConnectionId,
    server: String,
    instance: String,
    cursor: u64,
    data: Navigation,
}

impl BotNavigation {
    pub fn from_verified(
        connection: ConnectionId,
        machine: &Machine,
        nav: &Snapshot,
    ) -> Option<Self> {
        let instance = machine.machine_id.as_ref().filter(|id| !id.is_empty())?;
        Some(Self {
            connection,
            server: machine.id.clone(),
            instance: instance.clone(),
            cursor: nav.event_cursor,
            data: Navigation::from_verified(nav),
        })
    }

    pub fn advance_if_unchanged(
        &mut self,
        connection: ConnectionId,
        machine: &Machine,
        nav: &Snapshot,
        delta: &Delta,
    ) -> bool {
        if !self.applies_to(machine, connection)
            || self.cursor != nav.event_cursor
            || delta.cursor() <= self.cursor
            || (delta.affects_bot_navigation() && !unchanged_session(nav, delta))
        {
            return false;
        }
        self.cursor = delta.cursor();
        true
    }

    pub(super) fn projection(&self) -> &Navigation {
        &self.data
    }

    fn applies_to(&self, machine: &Machine, connection: ConnectionId) -> bool {
        self.connection == connection
            && self.server == machine.id
            && machine.machine_id.as_ref() == Some(&self.instance)
    }

    fn install(&self, previous: &mut Option<Self>) -> bool {
        if let Some(old) = previous {
            if self.cursor < old.cursor {
                return false;
            }
            if self.data == old.data {
                old.cursor = self.cursor;
                return false;
            }
        }
        *previous = Some(self.clone());
        true
    }
}

fn unchanged_session(nav: &Snapshot, delta: &Delta) -> bool {
    let Some(next) = delta.single_session_update() else {
        return false;
    };
    let mut matches = nav
        .sessions
        .iter()
        .filter(|row| row.id.eq_ignore_ascii_case(&next.id));
    let Some(old) = matches.next() else {
        return false;
    };
    matches.next().is_none()
        && old.id == next.id
        && old.server_id == next.server_id
        && old.workspace_id == next.workspace_id
        && old.project_id == next.project_id
        && old.latest_bot_message.is_none()
        && next.latest_bot_message.is_none()
        && old.created_by_agent_id.is_none()
        && next.created_by_agent_id.is_none()
        && !nav
            .projects
            .iter()
            .any(|project| project.is_bot && project.id.eq_ignore_ascii_case(&next.project_id))
}

impl BotSidebar {
    pub fn apply_navigation(&mut self, update: &BotNavigation, cx: &mut Context<Self>) {
        if !self.uses_navigation_feed {
            return;
        }
        let Some(index) = self
            .servers
            .iter()
            .position(|server| update.applies_to(&server.machine, server.client.connection_id()))
        else {
            return;
        };
        let server = &mut self.servers[index];
        let changed = update.install(&mut server.navigation);
        if !server.available() {
            if server.loading.is_none() && (matches!(server.status, Status::Pending) || changed) {
                self.load(index, Refresh::Roster, cx);
            }
            return;
        }
        if !changed {
            return;
        }
        match self.update_previews(index, update.projection()) {
            Ok(()) => {
                self.update_search(cx);
                self.rebuild(false, cx);
            }
            Err(error) => {
                self.retire_mismatched_roster(index, error, cx);
                self.publish(false, cx);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    mod changes;
    use super::*;
    use desktop_core::Client;
    use serde_json::json;
    fn machine() -> Machine {
        serde_json::from_value(json!({
            "id":"mac", "machineId":"install", "name":"Test", "platform":"macos", "version":"1"
        }))
        .unwrap()
    }

    fn connection() -> ConnectionId {
        Client::new("http://127.0.0.1:6701", None)
            .unwrap()
            .connection_id()
    }

    #[test]
    fn a_projection_cannot_cross_connection_or_installation_boundaries() {
        let id = connection();
        let mut host = machine();
        let view = BotNavigation::from_verified(id, &host, &Snapshot::default()).unwrap();
        assert!(view.applies_to(&host, id));
        assert!(!view.applies_to(&host, connection()));
        host.id = "linux".into();
        assert!(!view.applies_to(&host, id));
        host.id = "mac".into();
        host.machine_id = Some("other".into());
        assert!(!view.applies_to(&host, id));
        host.machine_id = None;
        assert!(BotNavigation::from_verified(id, &host, &Snapshot::default()).is_none());
    }

    #[test]
    fn unrelated_events_advance_the_cursor_without_rebuilding_or_accepting_late_previews() {
        let id = connection();
        let machine = machine();
        let mut current = None;
        let mut nav = Snapshot::default();
        let offer = |nav: &Snapshot| BotNavigation::from_verified(id, &machine, nav).unwrap();
        assert!(offer(&nav).install(&mut current));
        for cursor in 1..=100 {
            nav.event_cursor = cursor;
            assert!(!offer(&nav).install(&mut current));
        }
        nav.sessions.push(
            serde_json::from_value(json!({
                "id":"chat", "title":"Test", "createdAt":"now", "projectId":"p", "harnessId":"dev",
                "latestBotMessage":{"text":"Hello", "attachmentNames":[]}
            }))
            .unwrap(),
        );
        nav.event_cursor = 3;
        assert!(!offer(&nav).install(&mut current));
        nav.event_cursor = 101;
        assert!(offer(&nav).install(&mut current));
        assert!(!offer(&nav).install(&mut current));
    }
}
