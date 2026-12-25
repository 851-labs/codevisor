use super::*;

#[cfg(test)]
mod tests;

mod state;

pub(crate) use state::{Publisher, Store};
use std::sync::Weak;

pub(crate) fn manage(ui: &Ui) -> Div {
    ui.actions().when(ui.pane.cloud.is_some(), |buttons| {
        buttons.child(ui.button(
            "blocked-publishers",
            "Blocked Publishers",
            Action::go(Page::BlockedPublishers),
        ))
    })
}

pub(crate) async fn load(cloud: Option<CloudSession>) -> Result<Box<dyn Screen>> {
    if let Some(cloud) = cloud {
        cloud.load_publishers().await?;
    }
    Ok(Box::new(Blocked))
}

struct Blocked;

impl Screen for Blocked {
    fn body(&self, ui: &Ui) -> Div {
        let Some(cloud) = &ui.pane.cloud else {
            return ui.stack().child(ui.link(
                "sign-in",
                "Sign In",
                "Manage blocked publishers with your Codevisor account.",
                Action::event(SettingsEvent::Account),
            ));
        };
        let blocked = cloud.publishers.snapshot();
        let mut rows = Vec::new();
        for publisher in blocked.iter() {
            let id = publisher.id().to_owned();
            let review = Review::new(ui, cloud, publisher.clone(), Source::Blocked);
            rows.push(
                ui.line(id.clone(), "").child(
                    ui.button(format!("unblock-{id}"), "Unblock…", review.prompt(false))
                        .accessibility_label(format!("Unblock {id}")),
                ),
            );
        }
        if rows.is_empty() {
            rows.push(ui.empty("No blocked publishers"));
        }
        ui.stack().child(ui.section("", rows)).child(ui.note(
            "Blocked publishers’ plugins are hidden from Browse and can’t open on iOS. Installed desktop plugins stay available."
        ))
    }
}

pub(super) fn installed(ui: &Ui, server: &Server) -> Option<Div> {
    let cloud = ui.pane.cloud.as_ref()?;
    let installed = Installed::new(server)?;
    let publisher = Publisher::plugin(&installed.catalog)?;
    let id = publisher.id().to_owned();
    let blocked = cloud.publishers.blocked(&publisher);
    let review = Review::new(ui, cloud, publisher, Source::Installed(installed));
    let (detail, label, action) = match blocked {
        Some(true) => (
            "Blocked on iOS and hidden from Browse",
            "Unblock Publisher…",
            review.prompt(false),
        ),
        Some(false) => ("Publisher", "Block Publisher…", review.prompt(true)),
        None => ("Publisher", "Manage Publisher…", review.lookup()),
    };
    let row = ui
        .line(id, detail)
        .child(ui.button("publisher", label, action));
    Some(ui.section("", vec![row]))
}

pub(super) fn catalog(ui: &Ui, preview: &catalog::Preview, publisher: Publisher) -> Option<Action> {
    let cloud = ui.pane.cloud.as_ref()?;
    Some(Review::new(ui, cloud, publisher, Source::Catalog(preview.clone())).prompt(true))
}

#[derive(Clone, PartialEq)]
struct Installed {
    id: String,
    catalog: String,
}

impl Installed {
    fn new(server: &Server) -> Option<Self> {
        if server.builtin() || server.id.is_empty() {
            return None;
        }
        Some(Self {
            id: server.id.clone(),
            catalog: server.catalog_id.clone()?,
        })
    }

    fn matches(&self, servers: &[Server]) -> bool {
        let mut matching = servers.iter().filter(|s| s.id == self.id);
        matching.next().and_then(Self::new).as_ref() == Some(self) && matching.next().is_none()
    }
}

#[derive(Clone)]
enum Source {
    Catalog(catalog::Preview),
    Installed(Installed),
    Blocked,
}

impl Source {
    async fn verify(&self, client: Option<&Client>) -> Result<bool> {
        if matches!(self, Self::Blocked) {
            return Ok(true);
        }
        let Some(client) = client else {
            return Ok(false);
        };
        client.verify_connection().await?;
        match self {
            Self::Catalog(preview) => preview.current(client).await,
            Self::Installed(target) => {
                let servers: Vec<Server> = client.get("/v1/mcps").await?;
                Ok(target.matches(&servers))
            }
            Self::Blocked => Ok(true),
        }
    }
}

fn same_login(login: &Weak<()>, cloud: Option<&CloudSession>) -> bool {
    cloud.is_some_and(|cloud| login.ptr_eq(&cloud.login_key()))
}

#[derive(Clone)]
struct Review {
    login: Weak<()>,
    page: Page,
    connection: Option<desktop_core::ConnectionId>,
    publisher: Publisher,
    source: Source,
}

impl Review {
    fn new(ui: &Ui, cloud: &CloudSession, publisher: Publisher, source: Source) -> Self {
        Self {
            login: cloud.login_key(),
            page: ui.pane.history.current.clone(),
            connection: ui.pane.client().map(Client::connection_id),
            publisher,
            source,
        }
    }

    fn current(&self, pane: &SettingsPane) -> bool {
        self.page == pane.history.current
            && same_login(&self.login, pane.cloud.as_ref())
            && self.connection == pane.client().map(Client::connection_id)
    }

    fn lookup(self) -> Action {
        Action::new(move |pane, cx| {
            if !self.current(pane) || pane.busy() {
                return;
            }
            let Some(cloud) = pane.cloud.clone() else {
                return;
            };
            let review = self.clone();
            pane.loading = Some(desktop_ui::run(
                cx,
                async move {
                    cloud.load_publishers().await?;
                    Ok(cloud.publishers.snapshot())
                },
                move |pane, result, cx| {
                    pane.loading = None;
                    if !review.current(pane) || pane.busy() {
                        return;
                    }
                    match result {
                        Ok(blocked) => {
                            let block = !blocked.contains(&review.publisher);
                            review.prompt(block).invoke(pane, cx);
                        }
                        Err(error) => {
                            pane.error = Some(action::failure(&error, "check this publisher"))
                        }
                    }
                },
            ));
        })
    }

    fn prompt(self, block: bool) -> Action {
        let id = self.publisher.id().to_owned();
        let review = self.clone();
        let submit = Action::new(move |pane, cx| review.apply(pane, block, cx));
        let prompt = if block {
            submit.confirm(
                format!("Block {id}?"),
                "All plugins from this publisher will be hidden from Browse and won’t open on iOS. Installed desktop plugins stay available.",
                "Block Publisher",
            )
        } else {
            submit.review(
                format!("Unblock {id}?"),
                "This publisher’s plugins can appear in Browse and open on iOS again.",
                "Unblock Publisher",
            )
        };
        Action::new(move |pane, cx| {
            if self.current(pane) && pane.loading.is_none() && pane.confirmation.is_none() {
                prompt.invoke(pane, cx);
            }
        })
    }

    fn apply(&self, pane: &mut SettingsPane, block: bool, cx: &mut Context<SettingsPane>) {
        if !self.current(pane) {
            pane.error = Some("Your account or plugin changed. Review it again.".into());
            return;
        }
        let Some(cloud) = pane.cloud.clone() else {
            return;
        };
        let client = pane.client().cloned();
        let review = self.clone();
        let source = self.source.clone();
        let session = cloud.clone();
        pane.saving = true;
        pane.loading = None;
        pane.poll = None;
        desktop_ui::run(
            cx,
            async move {
                let (valid, ()) =
                    tokio::try_join!(source.verify(client.as_ref()), session.load_publishers())?;
                Ok(valid)
            },
            move |pane, result, cx| {
                pane.saving = false;
                if !review.current(pane) {
                    return;
                }
                match result {
                    Err(error) => {
                        pane.error = Some(action::failure(&error, "check this publisher"))
                    }
                    Ok(false) => {
                        pane.open_current(cx);
                        pane.error = Some(
                            "The plugin changed. Review the current publisher before continuing."
                                .into(),
                        );
                    }
                    Ok(true)
                        if cloud.publishers.snapshot().contains(&review.publisher) == block =>
                    {
                        review.done(pane, block)
                    }
                    Ok(true) => review.save(pane, cloud, block, cx),
                }
            },
        )
        .detach();
    }

    fn save(
        self,
        pane: &mut SettingsPane,
        cloud: CloudSession,
        block: bool,
        cx: &mut Context<SettingsPane>,
    ) {
        let publisher = self.publisher.clone();
        pane.saving = true;
        desktop_ui::run(
            cx,
            async move { cloud.set_blocked(&publisher, block).await },
            move |pane, result, _| {
                pane.saving = false;
                if !self.current(pane) {
                    return;
                }
                match result {
                    Ok(()) => self.done(pane, block),
                    Err(error) => {
                        pane.error = Some(action::failure(&error, "update this publisher"))
                    }
                }
            },
        )
        .detach();
    }

    fn done(&self, pane: &mut SettingsPane, block: bool) {
        pane.leave_form();
        pane.focus_pending = true;
        pane.message = Some(format!(
            "{} {}.",
            if block { "Blocked" } else { "Unblocked" },
            self.publisher.id()
        ));
    }
}
