use super::Shell;
use desktop_core::{Client, ConnectionId};
use gpui::{Context, Window};

fn archived_target(client: &Client, device: Option<&str>, archived: ConnectionId) -> bool {
    client.connection_id() == archived
        && client.runner_device().is_some_and(|id| Some(id) == device)
}

impl Shell {
    pub(super) fn runner_archived(
        &mut self,
        owner: ConnectionId,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(entry) = self.desks.iter().find(|entry| {
            archived_target(
                &entry.desk.read(cx).connected_client(),
                entry.device.as_deref(),
                owner,
            )
        }) else {
            return;
        };
        let desk = entry.desk.clone();
        if let Some(device) = entry.device.clone() {
            self.retire_relay(&device, owner, cx);
        }
        self.disconnect_matching(|entry| entry.desk == desk, window, cx);
        self.network_changed(cx);
        if self.current.is_none() {
            self.show_connections(window, cx);
        }
    }
}
