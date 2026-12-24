mod cloud;
mod outbox;
mod receipt;
#[cfg(test)]
mod tests;

use super::*;
use cloud::Delivery;
use desktop_core::ConnectionId;
use outbox::{Outbox, Owner};
pub(super) use receipt::{Metadata, Receipt};
use std::{
    path::{Path, PathBuf},
    rc::Rc,
    sync::{Arc, Weak},
};

const UNAVAILABLE: &str =
    "Couldn’t save plugin consent in this Rust Alpha profile. Check the profile and try again.";
const SESSION_CHANGED: &str =
    "Your connection or Cloud session changed. Review the plugin again before continuing.";

#[derive(Clone)]
pub(super) enum Grant {
    Catalog(catalog::Preview),
    Custom(Receipt),
}

#[derive(Clone)]
pub(super) struct Approval {
    grant: Grant,
    connection: ConnectionId,
    session: Weak<ConsentSession>,
}

struct Profile {
    root: PathBuf,
    current: Arc<ConsentSession>,
}

struct ConsentSession {
    outbox: Outbox,
    delivery: Option<Arc<Delivery>>,
}

impl gpui::Global for Profile {}

impl SettingsPane {
    pub fn configure_plugin_consent(profile_dir: &Path, cx: &mut App) {
        if let Some(profile) = cx.try_global::<Profile>() {
            if profile.root == profile_dir {
                return;
            }
            profile.current.outbox.deactivate();
            profile.current.close();
        }
        cx.set_global(Profile::new(profile_dir));
    }

    pub fn sync_plugin_consent(session: Option<&CloudSession>, cx: &mut App) {
        if cx.has_global::<Profile>() {
            cx.global_mut::<Profile>().sync(session);
        }
    }

    pub fn reset_plugin_consent(
        cx: &mut App,
    ) -> impl Future<Output = Result<()>> + Send + 'static + use<> {
        let reset = cx.has_global::<Profile>().then(|| {
            let profile = cx.global_mut::<Profile>();
            let mut outbox = profile.current.outbox.clone();
            let reset = outbox.reset();
            profile.replace(outbox, None);
            reset
        });
        async move {
            if let Some(reset) = reset {
                reset.await?;
            }
            Ok(())
        }
    }
}

impl Profile {
    fn new(root: &Path) -> Self {
        Self {
            root: root.to_owned(),
            current: Arc::new(ConsentSession {
                outbox: Outbox::new(root),
                delivery: None,
            }),
        }
    }

    fn sync(&mut self, session: Option<&CloudSession>) {
        if !self.current.matches(session) {
            let delivery = session
                .and_then(|client| Delivery::new(client).ok())
                .map(Arc::new);
            self.replace(self.current.outbox.clone(), delivery);
        }
        self.current.retry();
    }

    fn replace(&mut self, outbox: Outbox, delivery: Option<Arc<Delivery>>) {
        self.current.close();
        self.current = Arc::new(ConsentSession { outbox, delivery });
    }

    fn approval(&self, client: &Client, grant: Grant) -> Approval {
        Approval {
            grant,
            connection: client.connection_id(),
            session: Arc::downgrade(&self.current),
        }
    }
}

impl ConsentSession {
    fn notice(&self) -> &'static str {
        match self.delivery {
            Some(_) => "Codevisor will sync this approval with your Cloud account.",
            None => {
                "Codevisor will save this approval in this profile and sync it with the next Cloud account you sign in to."
            }
        }
    }

    fn close(&self) {
        if let Some(delivery) = &self.delivery {
            delivery.session.close();
        }
    }

    fn retry(&self) {
        if let Some(delivery) = &self.delivery {
            delivery.retry(self.outbox.clone());
        }
    }

    fn matches(&self, session: Option<&CloudSession>) -> bool {
        match (&self.delivery, session) {
            (None, None) => true,
            (Some(delivery), Some(session)) => {
                delivery.session.active() && delivery.matches(session)
            }
            _ => false,
        }
    }
}

impl Grant {
    pub fn review(
        self,
        title: String,
        detail: String,
        submit: &'static str,
        proceed: impl Fn(Approval) -> Action + 'static,
    ) -> Action {
        let proceed = Rc::new(proceed);
        Action::with_client(move |pane, client, cx| {
            let Some(profile) = cx.try_global::<Profile>() else {
                pane.error = Some(UNAVAILABLE.into());
                return;
            };
            let approval = profile.approval(&client, self.clone());
            let detail = format!("{detail}\n\n{}", profile.current.notice());
            let proceed = proceed.clone();
            Action::new(move |pane, cx| {
                if approval.check(pane) {
                    proceed(approval.clone()).invoke(pane, cx);
                }
            })
            .review(title.clone(), detail, submit)
            .invoke(pane, cx);
        })
    }
}

impl Approval {
    fn session(&self, client: &Client) -> Option<Arc<ConsentSession>> {
        if self.connection != client.connection_id() {
            return None;
        }
        self.session.upgrade().filter(|s| s.outbox.active())
    }

    fn check(&self, pane: &mut SettingsPane) -> bool {
        if pane
            .client()
            .and_then(|client| self.session(client))
            .is_some_and(|s| s.matches(pane.cloud.as_ref()))
        {
            return true;
        }
        pane.error = Some(SESSION_CHANGED.into());
        false
    }

    pub fn before(self, action: Action) -> Action {
        Action::with_client(move |pane, client, cx| {
            let approval = self.clone();
            let action = action.clone();
            pane.run(
                cx,
                async move {
                    let outcome = approval.record(&client).await?;
                    Ok((approval, outcome))
                },
                move |pane, (approval, outcome), cx| {
                    if !approval.check(pane) {
                        return;
                    }
                    match outcome {
                        Recorded::Saved => action.invoke(pane, cx),
                        Recorded::Changed => catalog::changed(pane, cx),
                        Recorded::Unavailable => pane.error = Some(UNAVAILABLE.into()),
                    }
                },
            );
        })
    }

    async fn record(&self, client: &Client) -> Result<Recorded> {
        if self.session(client).is_none() {
            return Ok(Recorded::Unavailable);
        }
        let receipt = match &self.grant {
            Grant::Catalog(entry) if entry.current(client).await? => entry.receipt(),
            Grant::Catalog(_) => return Ok(Recorded::Changed),
            Grant::Custom(receipt) => receipt.clone(),
        };
        let Some(session) = self.session(client) else {
            return Ok(Recorded::Unavailable);
        };
        let owner = session
            .delivery
            .as_ref()
            .map_or(Owner::SignedOut, |d| d.owner());
        let outbox = session.outbox.clone();
        drop(session);
        if outbox.record(owner, receipt).await.is_err() {
            return Ok(Recorded::Unavailable);
        }
        if let Some(session) = self.session(client) {
            session.retry();
        }
        Ok(Recorded::Saved)
    }
}

enum Recorded {
    Saved,
    Changed,
    Unavailable,
}
