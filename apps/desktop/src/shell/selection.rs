use super::Shell;
use gpui::{Context, Window};

impl Shell {
    pub(super) fn restore_selection(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(index) = self.current else {
            return;
        };
        if self.resetting || self.showing_account {
            return;
        }
        let source = self.desks[index].desk.clone();
        if self.continue_bot_connection(&source, window, cx) {
            return;
        }
        let Some(plan) = self.connected_workspace_plan(&source, cx).or_else(|| {
            source.read(cx).selection_plan(
                |device| {
                    self.restoring_cloud.is_some()
                        || self.account.as_ref().is_some_and(|a| {
                            a.read(cx).restoring_session() || a.read(cx).destination_pending(device)
                        })
                        || self.machines.connecting(device)
                },
                cx,
            )
        }) else {
            return;
        };

        let target = if plan.connection == source.read(cx).connected_client().connection_id() {
            index
        } else {
            let Some(peer) = self.desks.iter().position(|entry| {
                entry.desk != source
                    && source
                        .read(cx)
                        .recognizes_peer(plan.connection, &entry.desk, cx)
            }) else {
                return;
            };
            self.desks[peer]
                .desk
                .update(cx, |desk, cx| desk.prepare_selection(&plan, window, cx));
            self.history.switching(true);
            self.select(Some(peer), window, cx);
            self.history.switching(false);
            peer
        };
        self.desks[target]
            .desk
            .update(cx, |desk, cx| desk.apply_selection(plan, window, cx));
    }
}
