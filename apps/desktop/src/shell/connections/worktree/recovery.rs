use super::Worktree;
use crate::shell::Shell;
use desktop_core::{Client, ConnectionId};
use gpui::{Context, Window};
use std::time::{Duration, Instant};

impl Worktree {
    pub(in crate::shell::connections) fn is_recovering(&self) -> bool {
        self.recovering.is_some()
    }
}

impl Shell {
    pub(in crate::shell::connections) fn watch_local(
        &self,
        client: &Client,
        recovering: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(local) = self.worktree.as_ref().and_then(|tree| tree.local.as_ref()) else {
            return;
        };
        let Some((pid, boot)) = client.development_boot() else {
            return;
        };
        let Some(mut exited) = local.watch(pid, boot) else {
            return;
        };
        let connection = client.connection_id();
        let started = Instant::now();
        cx.spawn_in(w, async move |weak, cx| {
            let _ = exited.wait_for(|done| *done).await;
            let _ = cx.update(|w, cx| {
                let _ = weak.update(cx, |shell, cx| {
                    shell.local_stopped(
                        connection,
                        can_restart(recovering, started.elapsed()),
                        w,
                        cx,
                    );
                });
            });
        })
        .detach();
    }

    fn local_stopped(
        &mut self,
        connection: ConnectionId,
        restart: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(index) = self.desks.iter().position(|server| {
            server.desk.read(cx).connected_client().connection_id() == connection
        }) else {
            return;
        };
        let active = self.current == Some(index);
        let desk = self.desks[index].desk.clone();
        let owner = desk.read(cx).owner().clone();
        self.disconnect_matching(|server| server.desk == desk, w, cx);
        if !active || self.resetting || self.connecting.is_some() {
            return;
        }
        if restart && let Some(mut worktree) = self.worktree.clone() {
            worktree.recovering = Some(Box::new(owner));
            self.connect_worktree(worktree, w, cx);
        } else {
            self.show_connections(w, cx);
            self.error = Some("The local server stopped again. Check the development terminal, then choose Connect to Local Server to retry.".into());
            cx.notify();
        }
    }
}

fn can_restart(recovering: bool, uptime: Duration) -> bool {
    !recovering || uptime >= Duration::from_secs(60)
}

#[cfg(test)]
mod tests {
    use super::{Duration, can_restart};

    #[test]
    fn repeated_crashes_need_explicit_retry_until_the_server_stabilizes() {
        assert!(can_restart(false, Duration::ZERO));
        assert!(!can_restart(true, Duration::from_secs(59)));
        assert!(can_restart(true, Duration::from_secs(60)));
    }
}
