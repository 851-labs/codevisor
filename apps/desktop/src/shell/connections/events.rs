use super::*;

impl Shell {
    pub(super) fn observe_desk(&self, desk: &Entity<Desk>, w: &mut Window, cx: &mut Context<Self>) {
        cx.observe_in(desk, w, |this, desk, w, cx| {
            if this.current.is_some_and(|i| this.desks[i].desk == desk) {
                this.restore_selection(w, cx);
                this.resume_questions(w, cx);
            } else if this.current.is_none() {
                this.sync_local_projects(w, cx);
            }
        })
        .detach();
        self.watch_bot_lists(desk, w, cx);
        cx.subscribe(desk, Self::projects_changed).detach();
        cx.subscribe(desk, Self::workspace_index_changed).detach();
        cx.subscribe_in(desk, w, Self::chat_notification).detach();
        cx.subscribe_in(desk, w, Self::harness_notice).detach();

        cx.subscribe_in(desk, w, Self::desk_event).detach();
    }

    fn desk_event(
        &mut self,
        desk: &Entity<Desk>,
        event: &DeskEvent,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let DeskEvent::RestoreIssue { name, message } = event {
            self.restore_issue(desk, name, message, w, cx);
            return;
        }
        if let DeskEvent::RunnerArchived(owner) = event {
            self.check_cloud_archives(cx);
            self.runner_archived(*owner, w, cx);
            return;
        }
        if matches!(event, DeskEvent::CheckCloudArchives) {
            if self.desks.iter().any(|server| &server.desk == desk)
                && desk.read(cx).can_connect_draft()
            {
                self.check_cloud_archives(cx);
            }
            return;
        }
        if matches!(event, DeskEvent::IdentityMismatch) {
            self.identity_mismatch(desk, w, cx);
            return;
        }
        if matches!(
            event,
            DeskEvent::SandboxProfilesChanged | DeskEvent::SandboxRecordsChanged
        ) {
            if self.desks.iter().any(|server| &server.desk == desk) {
                if desk.read(cx).can_connect_draft() {
                    if matches!(event, DeskEvent::SandboxRecordsChanged) {
                        self.sandbox_records_changed(w, cx);
                    } else {
                        self.machines_changed(w, cx);
                    }
                } else if matches!(event, DeskEvent::SandboxProfilesChanged) {
                    desk.update(cx, |desk, cx| desk.machines_changed(cx));
                } else {
                    desk.update(cx, |desk, cx| desk.refresh_machine_settings(cx));
                }
            }
            return;
        }
        if matches!(event, DeskEvent::Reconnected) {
            self.resume_notification(desk, w, cx);
            if desk.read(cx).connected_client().is_remote() {
                return;
            }
            self.network_changed(cx);
        }
        if matches!(event, DeskEvent::Reconnected | DeskEvent::SetupChanged) {
            self.setup_changed(desk, w, cx);
            return;
        }
        if !self
            .current
            .is_some_and(|index| &self.desks[index].desk == desk)
        {
            return;
        }
        match event {
            DeskEvent::ReconnectWorkspace(request) => {
                self.connect_saved_workspace(desk, request, cx)
            }
            DeskEvent::Peer(target) => {
                let peer = self.desks.iter().position(|entry| {
                    &entry.desk != desk
                        && desk
                            .read(cx)
                            .recognizes_peer(target.connection, &entry.desk, cx)
                        && target.action.available(entry.desk.read(cx), cx)
                });
                if let Some(index) = peer {
                    if target.action.activates() {
                        self.history.switching(true);
                        self.select(Some(index), w, cx);
                        self.history.switching(false);
                    }
                    self.desks[index]
                        .desk
                        .update(cx, |peer, cx| peer.open_from_peer(&target.action, w, cx));
                }
            }
            DeskEvent::Settings(request) => self.open_settings(request.clone(), w, cx),
            DeskEvent::LaunchConnection { device, sandbox } => {
                let source = desk.read(cx).connected_client().connection_id();
                self.connect_draft(source, device, sandbox.as_deref(), w, cx);
            }
            DeskEvent::BotGuest {
                device,
                sandbox,
                refresh,
            } => {
                if desk.read(cx).can_connect_draft() {
                    self.connect_sandbox_guest(device, sandbox, *refresh, cx);
                }
            }
            DeskEvent::IdentityMismatch
            | DeskEvent::RestoreIssue { .. }
            | DeskEvent::SandboxProfilesChanged
            | DeskEvent::SandboxRecordsChanged
            | DeskEvent::CheckCloudArchives
            | DeskEvent::RunnerArchived(_)
            | DeskEvent::Reconnected
            | DeskEvent::SetupChanged => return,
            DeskEvent::Account => self.show_account(w, cx),
            DeskEvent::FeaturesChanged => self.sync_agent_access(cx),
            DeskEvent::ToggleDebug => self.toggle_metrics(w, cx),
            DeskEvent::CloseWindow => self.close_main(w, cx),
            DeskEvent::OtherServer => self.show_connections(w, cx),
        }
        cx.notify();
    }
}
