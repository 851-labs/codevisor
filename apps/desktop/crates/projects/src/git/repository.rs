use super::{CloneSheet, checkout::Destination, publish::Publish};
mod access;
pub use access::RepositoryAccess;
pub(super) struct AccessGranted;
use crate::{
    catalog::{self, Project},
    picker::AddEvent,
    routes::{Host, RepositoryHost},
};
use anyhow::{Context as _, Result, ensure};
use chrono::{DateTime, Utc};
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, IntoElement, Render, Window,
    prelude::*,
};

#[cfg(test)]
mod tests;

const CHANGED: &str = "The project or machine changed. Reopen project setup.";

#[derive(Clone, Eq, PartialEq)]
pub struct RepositoryCheckout {
    pub id: String,
    pub machine: String,
    pub folder: String,
    pub location: String,
    pub created_at: DateTime<Utc>,
    pub repository: Option<String>,
    pub remote: Option<String>,
}

impl RepositoryCheckout {
    fn from_project(project: &Project) -> Result<Self> {
        ensure!(project.verified_checkout(), "{CHANGED}");
        Ok(Self {
            id: project.id.clone(),
            machine: project.machine().context(CHANGED)?.into(),
            folder: project.path().into(),
            location: project.folder_id().context(CHANGED)?.into(),
            created_at: project.created_at.context(CHANGED)?,
            repository: project.repository().map(str::to_owned),
            remote: project.remote().map(str::to_owned),
        })
    }

    fn verify(&self, project: &Project) -> Result<()> {
        ensure!(
            *self == Self::from_project(project)?
                && (project.remote().is_some() || project.can_publish()),
            "{CHANGED}"
        );
        Ok(())
    }
}

pub struct RepositorySetup {
    target: Host,
    source: Option<(Host, Project)>,
}

impl RepositorySetup {
    pub async fn prepare<H: RepositoryHost>(
        target: H,
        from: Option<(H, RepositoryCheckout)>,
    ) -> Result<Self> {
        let target = Host::repository(target)?;
        target.route.verified().await?;
        let Some((access, selected)) = from else {
            return Ok(Self {
                target,
                source: None,
            });
        };
        let source = Host::repository(access)?;
        ensure!(
            source.route.server_id() == Some(&selected.machine),
            "{CHANGED}"
        );
        source.route.verify_transfer_to(&target.route).await?;
        let project = catalog::resolve(source.route.checked()?, &selected.machine, &selected.id)
            .await?
            .context(CHANGED)?;
        selected.verify(&project)?;
        source.route.checked()?;
        target.route.checked()?;
        Ok(Self {
            target,
            source: Some((source, project)),
        })
    }

    pub fn mount(self, window: &mut Window, cx: &mut App) -> Result<Entity<RepositorySheet>> {
        self.open(None, window, cx)
    }

    fn open(
        self,
        check: Option<super::api::Check>,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<Entity<RepositorySheet>> {
        let target = self.target.route.clone();
        target.checked()?;
        let mut grants = vec![self.target];
        let sheet = if let Some((source, project)) = self.source {
            source.route.checked()?;
            let route = source.route.clone();
            grants.push(source);
            if project.can_publish() {
                let plan = Box::new(Publish::new(route, target, project));
                cx.new(|cx| CloneSheet::publishing(plan, false, window, cx))
            } else {
                let plan = Destination::from_folder(&route, &target, &project)?;
                cx.new(|cx| match check {
                    Some(check) => {
                        let mut sheet = CloneSheet::build(plan, super::Purpose::Access, window, cx);
                        sheet.phase = super::Phase::Checked(check);
                        sheet
                    }
                    None => CloneSheet::new(plan, window, cx),
                })
            }
        } else {
            cx.new(|cx| CloneSheet::new(target.into(), window, cx))
        };
        Ok(cx.new(|cx| {
            cx.subscribe(
                &sheet,
                |this: &mut RepositorySheet, _, _: &AccessGranted, cx| {
                    if this.connected(cx) {
                        cx.emit(RepositoryEvent::AccessGranted);
                    }
                },
            )
            .detach();
            cx.subscribe(
                &sheet,
                |this: &mut RepositorySheet, _, event: &AddEvent, cx| match event {
                    AddEvent::Cancel => cx.emit(RepositoryEvent::Cancel),
                    AddEvent::Added(project) => {
                        let checkout = RepositoryCheckout::from_project(project)
                            .ok()
                            .filter(|_| this.connected(cx));
                        cx.emit(RepositoryEvent::Added(checkout));
                    }
                    _ => {}
                },
            )
            .detach();
            RepositorySheet {
                sheet,
                _grants: grants,
            }
        }))
    }
}

pub enum RepositoryEvent {
    Cancel,
    AccessGranted,
    Added(Option<RepositoryCheckout>),
}

pub struct RepositorySheet {
    sheet: Entity<CloneSheet>,
    _grants: Vec<Host>,
}

impl EventEmitter<RepositoryEvent> for RepositorySheet {}

impl RepositorySheet {
    pub fn connected(&self, cx: &App) -> bool {
        self.sheet.read(cx).connected()
    }

    pub fn cancel(&self, window: &mut Window, cx: &mut App) {
        self.sheet.update(cx, |view, cx| view.cancel(window, cx));
    }
}

impl Focusable for RepositorySheet {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.sheet.focus_handle(cx)
    }
}

impl Render for RepositorySheet {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.sheet.clone()
    }
}
