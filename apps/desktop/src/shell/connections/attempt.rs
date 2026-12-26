use super::{preparation::Source, worktree::Worktree, *};
use crate::shell::remember::Persistence;
use futures_util::future::BoxFuture;

enum Request {
    Fixed(BoxFuture<'static, anyhow::Result<Client>>),
    Worktree(Worktree),
}

pub(in crate::shell) struct ConnectionAttempt {
    pub(super) device: Option<String>,
    pub(super) worktree: bool,
    _task: Task<()>,
    _progress: Task<()>,
    wake: tokio::sync::watch::Sender<()>,
}

impl ConnectionAttempt {
    pub(in crate::shell) fn retry(&self) {
        self.wake.send_replace(());
    }
}

impl Shell {
    pub(in crate::shell) fn connect(
        &mut self,
        address: String,
        token: Option<String>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.start_connection(
            async move { Client::new(&address, token) },
            None,
            Persistence::Temporary,
            w,
            cx,
        );
    }

    pub(in crate::shell) fn start_connection(
        &mut self,
        client: impl Future<Output = anyhow::Result<Client>> + Send + 'static,
        relay: Option<(machines::Opening, desktop_core::ConnectionId)>,
        persistence: Persistence,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.start_request(Request::Fixed(Box::pin(client)), relay, persistence, w, cx);
    }

    pub(in crate::shell) fn connect_worktree(
        &mut self,
        worktree: Worktree,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.connecting.is_some() || self.resetting {
            return;
        }
        self.token
            .update(cx, |input, cx| input.set_value("", w, cx));
        self.remember = false;
        self.start_request(
            Request::Worktree(worktree),
            None,
            Persistence::Temporary,
            w,
            cx,
        );
    }

    fn start_request(
        &mut self,
        request: Request,
        relay: Option<(machines::Opening, desktop_core::ConnectionId)>,
        persistence: Persistence,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.select(None, w, cx);
        self.error = None;
        self.connecting_setup(w, cx);
        let device = relay.as_ref().map(|(opening, _)| opening.device.clone());
        let expected_device = device.clone();
        let worktree = matches!(request, Request::Worktree(_));
        let recovering = matches!(&request, Request::Worktree(tree) if tree.is_recovering());
        let (wake, retry) = tokio::sync::watch::channel(());
        let (send, mut progress) = tokio::sync::watch::channel(None);
        let observer = cx.spawn_in(w, async move |weak, cx| {
            while progress.changed().await.is_ok() {
                let Some(phase) = progress.borrow_and_update().clone() else {
                    continue;
                };
                let _ = cx.update(|w, cx| {
                    let _ = weak.update(cx, |shell, cx| {
                        if shell.connecting.is_some() {
                            shell.preparing_server(phase, w, cx);
                        }
                    });
                });
            }
        });
        let task = run_in(
            w,
            cx,
            async move {
                let source = match request {
                    Request::Fixed(client) => Source::Fixed(client.await?),
                    Request::Worktree(repo) => Source::Worktree(worktree::Attempt::new(repo)),
                };
                preparation::prepare(source, expected_device, send, retry).await
            },
            move |this, result, window, cx| {
                this.connecting = None;
                match result {
                    Ok((client, machine)) => {
                        if worktree && !recovering && client.is_packaged_server() {
                            this.remember_packaged(&machine, cx);
                        }
                        if worktree && let Some(index) = this.open_worktree(&client, &machine, cx) {
                            this.select(Some(index), window, cx);
                            this.check_first_run(window, cx);
                            return;
                        }
                        let remembered =
                            match this.save_connection(persistence, &client, &machine, cx) {
                                Ok(id) => id,
                                Err(error) => {
                                    this.connection_failed(error.to_string(), window, cx);
                                    return;
                                }
                            };
                        if worktree {
                            this.watch_local(&client, recovering, window, cx);
                        }
                        this.connected(
                            client,
                            machine,
                            relay.map(|(opening, _)| opening),
                            remembered,
                            window,
                            cx,
                        );
                    }
                    Err(e) => {
                        if let Some(origin) = persistence.rejected_origin(&e) {
                            this.profile
                                .update(cx, |p, cx| p.previews.forget_direct(origin, cx));
                        }
                        if let Some((opening, connection)) = relay
                            && desktop_core::sync::is_identity_mismatch(&e)
                        {
                            this.retire_relay(&opening.device, connection, cx);
                        }
                        this.connection_failed(format!("{e:#}"), window, cx);
                    }
                }
            },
        );
        self.connecting = Some(ConnectionAttempt {
            device,
            worktree,
            _task: task,
            _progress: observer,
            wake,
        });
        cx.notify();
    }

    fn open_worktree(&self, client: &Client, machine: &Machine, cx: &gpui::App) -> Option<usize> {
        use crate::profile::sidebar::Owner;
        let owner = Owner::new(machine, Worktree::route(client));
        self.desks.iter().position(|server| {
            let desk = server.desk.read(cx);
            desk.owner() == &owner && same_process(client, &desk.connected_client())
        })
    }
}

fn same_process(left: &Client, right: &Client) -> bool {
    left.is_packaged_server() == right.is_packaged_server()
        && left.local_boot().is_some()
        && left.local_boot() == right.local_boot()
        && left.base_url() == right.base_url()
}

#[cfg(test)]
mod tests {
    use super::same_process;
    use desktop_core::Client;

    #[test]
    fn checking_the_current_process_keeps_its_workspace_but_restarts_require_a_new_desk() {
        let client = Client::worktree(5000, 43, "first".into()).unwrap();
        let another_attempt = Client::worktree(5000, 43, "first".into()).unwrap();
        assert!(same_process(&client, &another_attempt));
        for changed in [
            Client::worktree(5000, 43, "next".into()).unwrap(),
            Client::worktree(5000, 44, "first".into()).unwrap(),
            Client::worktree(5001, 43, "first".into()).unwrap(),
            Client::remote(client.base_url(), "token".into()).unwrap(),
        ] {
            assert!(!same_process(&client, &changed));
        }
    }
}
