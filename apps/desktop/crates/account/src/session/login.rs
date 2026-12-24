use super::*;
use crate::restore::{Attempt, Retry};

enum Source {
    Interactive,
    Remembered(Duration),
}

impl Source {
    fn roster_retry(
        &self,
        error: Option<Problem>,
        schedule: impl FnOnce(Duration, Arc<()>) -> Task<()>,
    ) -> Option<RosterRetry> {
        if !error?.retryable() {
            return None;
        }
        let delay = match self {
            Self::Interactive => restore::INITIAL_DELAY,
            Self::Remembered(delay) => *delay,
        };
        Some(RosterRetry::schedule(RosterLoad::Initial, delay, schedule))
    }

    fn success_event(self, api: &Origin, token: &Token) -> AccountEvent {
        let origin = api.as_str().to_owned();
        let token = token.value().to_owned();
        match self {
            Self::Interactive => AccountEvent::SignedIn { origin, token },
            Self::Remembered(_) => AccountEvent::Restored { origin, token },
        }
    }

    fn failure_event(self, error: Problem) -> Option<AccountEvent> {
        matches!((self, error), (Self::Remembered(_), Problem::Expired))
            .then_some(AccountEvent::SignedOut)
    }
}

struct Validated {
    cloud: Cloud,
    user: User,
    token: Token,
    identity: Arc<Identity>,
    snapshot: Snapshot,
    refresh_error: Option<Problem>,
    local_machine: anyhow::Result<Option<local::LocalMachine>>,
}

impl Snapshot {
    fn initial(result: Result<Self>) -> Result<(Self, Option<Problem>)> {
        match result {
            Ok(snapshot) => Ok((snapshot, None)),
            Err(Problem::Expired) => Err(Problem::Expired),
            Err(error) => Ok((
                Self {
                    machines: Roster::default(),
                    #[cfg(feature = "relay")]
                    pins: Err(error),
                },
                Some(error),
            )),
        }
    }
}

impl Validated {
    async fn load(
        cloud: Cloud,
        token: Token,
        identity: Option<Arc<Identity>>,
        load: Option<LoadIdentity>,
        local: Option<Local>,
    ) -> Result<Self> {
        let user = cloud.user(&token).await?;
        let fetched = Snapshot::fetch(
            &cloud,
            &token,
            #[cfg(feature = "relay")]
            &user.id,
            #[cfg(feature = "relay")]
            None,
        )
        .await;
        let (snapshot, refresh_error) = Snapshot::initial(fetched)?;
        let identity = match (identity, load) {
            (Some(id), _) => id,
            (None, Some(load)) => Arc::new(load().await.map_err(|_| Problem::Identity)?),
            (None, None) => Arc::new(Identity::new()?),
        };
        let local_machine = match local {
            Some(local) => local.resolve(&cloud.origin, &token).await,
            None => Ok(None),
        };
        Ok(Self {
            cloud,
            user,
            token,
            identity,
            snapshot,
            refresh_error,
            local_machine,
        })
    }
}

impl AccountPane {
    pub fn restoring_session(&self) -> bool {
        self.restore.pending()
    }

    pub fn restore_token(&mut self, token: String, cx: &mut Context<Self>) -> bool {
        let (Ok(origin), Ok(token)) = (&self.origin, Token::new(token)) else {
            return false;
        };
        if self.session.is_some()
            || self.browser.is_some()
            || self.committing
            || !matches!(self.page, Page::Home)
            || (self.cloud.is_some() && self.job.is_some())
        {
            return false;
        }
        if !self.restore.begin(origin, token) {
            return false;
        }
        self.check_restore(cx);
        true
    }

    pub fn cancel_restore(&mut self, cx: &mut Context<Self>) {
        if let Some(session) = &mut self.session
            && session.roster_retry.take().is_some()
        {
            session.refresh = None;
            cx.notify();
        }
        if self.restore.cancel() {
            if self.cloud.is_none() {
                self.job = None;
            }
            cx.notify();
        }
    }

    pub fn retry_restore(&mut self, cx: &mut Context<Self>) -> bool {
        if self
            .session
            .as_ref()
            .is_some_and(Session::waiting_for_roster)
        {
            self.refresh_machines(Duration::ZERO, cx);
            return true;
        }
        self.resume_restore(Retry::Manual, cx)
    }

    pub(super) fn resume_restore(&mut self, retry: Retry, cx: &mut Context<Self>) -> bool {
        if !self.restore.retry(retry) {
            return false;
        }
        self.check_restore(cx);
        true
    }

    pub(crate) fn discover(&mut self, cx: &mut Context<Self>) {
        if self.busy() || self.cloud.is_some() {
            return;
        }
        let origin = self.origin.clone();
        self.run(
            cx,
            async move { Cloud::discover(origin?).await },
            |pane, result, cx| match result {
                Ok(cloud) => {
                    pane.cloud = Some(cloud);
                    pane.check_restore(cx);
                }
                Err(error) => {
                    if !pane
                        .restore
                        .discovery_failed(error, |delay, owner| Self::retry_timer(delay, owner, cx))
                    {
                        pane.error = Some(error);
                    }
                }
            },
        );
    }

    fn check_restore(&mut self, cx: &mut Context<Self>) {
        let Some(cloud) = &self.cloud else {
            self.discover(cx);
            cx.notify();
            return;
        };
        let started = self
            .restore
            .check(&cloud.origin, &cloud.api, |token, owner| {
                let validation = Validated::load(
                    cloud.clone(),
                    token,
                    self.identity.clone(),
                    self.load_identity.clone(),
                    self.local.clone(),
                );
                desktop_ui::run(
                    cx,
                    async move { Ok(validation.await) },
                    move |pane, result, cx| {
                        pane.restored(&owner, result.unwrap_or(Err(Problem::Network)), cx);
                    },
                )
            });
        if let Err(error) = started {
            self.error = Some(error);
        }
        cx.notify();
    }

    fn restored(
        &mut self,
        owner: &Arc<Attempt>,
        result: Result<Validated>,
        cx: &mut Context<Self>,
    ) {
        let Some(result) = self.restore.complete(owner, result, |delay, owner| {
            Self::retry_timer(delay, owner, cx)
        }) else {
            return;
        };
        self.finish_login(result, Source::Remembered(owner.delay), cx);
    }

    fn retry_timer(delay: Duration, owner: Arc<Attempt>, cx: &mut Context<Self>) -> Task<()> {
        cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(delay).await;
            let _ = weak.update(cx, |pane, cx| {
                pane.resume_restore(Retry::Timer(owner), cx);
            });
        })
    }

    pub(crate) fn adopt(&mut self, result: Result<Token>, cx: &mut Context<Self>) {
        self.cancel_restore(cx);
        let token = match result {
            Ok(token) => token,
            Err(error) => {
                self.error = Some(error);
                return;
            }
        };
        let Some(cloud) = self.cloud.clone() else {
            return;
        };
        self.page = Page::Home;
        self.committing = true;
        let validation = Validated::load(
            cloud,
            token,
            self.identity.clone(),
            self.load_identity.clone(),
            self.local.clone(),
        );
        self.run(cx, validation, |pane, result, cx| {
            pane.finish_login(result, Source::Interactive, cx)
        });
    }

    fn finish_login(&mut self, result: Result<Validated>, source: Source, cx: &mut Context<Self>) {
        match result {
            Ok(login) => self.signed_in(login, source, cx),
            Err(e) => {
                self.error = Some(e);
                if let Some(event) = source.failure_event(e) {
                    cx.emit(event);
                }
            }
        }
    }

    fn signed_in(&mut self, login: Validated, source: Source, cx: &mut Context<Self>) {
        #[cfg(feature = "relay")]
        self.close_remotes(false, cx);
        let Validated {
            cloud,
            token,
            user,
            identity,
            snapshot,
            refresh_error,
            local_machine,
        } = login;
        self.identity = Some(identity.clone());
        if local_machine.is_err() {
            self.error = Some(Problem::Message(
                "Signed in, but this machine couldn't connect to Cloud.",
            ))
        }
        let hub = Self::hub(cloud.clone(), token.clone(), identity.clone(), cx);
        self.session = Some(Session {
            token: token.clone(),
            user,
            local_machine: local_machine.unwrap_or_default(),
            roster: snapshot.machines,
            #[cfg(feature = "relay")]
            remotes: remote::Remotes::new(identity, self.direct_paths, snapshot.pins),
            _hub: hub,
            hub_error: None,
            refresh: None,
            refresh_error,
            roster_retry: source.roster_retry(refresh_error, |delay, owner| {
                Self::roster_timer(delay, owner, cx)
            }),
        });
        cx.emit(source.success_event(&cloud.api, &token));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::tests::session;

    #[test]
    fn roster_failure_keeps_a_verified_login_but_never_grants_machine_access() {
        let (initial, warning) = Snapshot::initial(Err(Problem::Network)).unwrap();
        assert_eq!(warning, Some(Problem::Network));
        assert!(initial.machines.machines().next().is_none());
        #[cfg(feature = "relay")]
        assert!(initial.pins.is_err());
        assert!(matches!(
            Snapshot::initial(Err(Problem::Expired)),
            Err(Problem::Expired)
        ));
    }

    #[test]
    fn both_login_paths_wait_for_initial_discovery_only_while_it_is_recovering() {
        for (source, seconds) in [
            (Source::Interactive, 1),
            (Source::Remembered(Duration::from_secs(4)), 4),
        ] {
            let mut active = session("user");
            active.local_machine = Some(local::LocalMachine { id: "local".into() });
            let (_, error) = Snapshot::initial(Err(Problem::Network)).unwrap();
            active.refresh_error = error;
            assert!(!active.destination_pending("peer"));

            let mut timer = None;
            active.roster_retry = source.roster_retry(error, |delay, owner| {
                assert_eq!(delay, Duration::from_secs(seconds));
                timer = Some(owner);
                Task::ready(())
            });
            assert!(active.connection_needs_recovery());
            assert_eq!(active.destination_pending("peer"), cfg!(feature = "relay"));
            assert!(!active.destination_pending("local"));
            assert!(!active.destination_pending(" "));

            assert!(active.take_roster_timer(&timer.unwrap()));
            active.refresh = Some(Task::ready(()));
            assert!(!active.connection_needs_recovery());
            assert_eq!(active.destination_pending("peer"), cfg!(feature = "relay"));
            assert!(matches!(
                active.refreshed(Err(Problem::Http(403))),
                Effect::None
            ));
            assert!(!active.destination_pending("peer"));
            assert!(!active.connection_needs_recovery());

            for error in [None, Some(Problem::Http(403)), Some(Problem::Response)] {
                assert!(
                    source
                        .roster_retry(error, |_, _| panic!("unexpected retry"))
                        .is_none()
                );
            }
        }
    }

    #[test]
    fn restoring_access_does_not_request_another_token_write() {
        let api = Origin::parse("https://api.example:443").unwrap();
        let token = Token::new("unchanged".into()).unwrap();
        let restored = Source::Remembered(restore::INITIAL_DELAY).success_event(&api, &token);
        let interactive = Source::Interactive.success_event(&api, &token);

        for event in [&restored, &interactive] {
            let debug = format!("{event:?}");
            assert!(!debug.contains("unchanged") && !debug.contains("api.example"));
        }
        assert!(matches!(
            restored,
            AccountEvent::Restored { origin, token }
                if origin == "https://api.example" && token == "unchanged"
        ));
        assert!(matches!(
            interactive,
            AccountEvent::SignedIn { origin, token }
                if origin == "https://api.example" && token == "unchanged"
        ));
    }

    #[test]
    fn only_confirmed_rejection_of_a_remembered_session_signals_sign_out() {
        assert!(matches!(
            Source::Remembered(restore::INITIAL_DELAY).failure_event(Problem::Expired),
            Some(AccountEvent::SignedOut)
        ));
        for error in [
            Problem::Network,
            Problem::Protocol,
            Problem::Discovery,
            Problem::Response,
            Problem::Http(503),
            Problem::Identity,
        ] {
            assert!(
                Source::Remembered(restore::INITIAL_DELAY)
                    .failure_event(error)
                    .is_none()
            );
        }
        assert!(
            Source::Interactive
                .failure_event(Problem::Expired)
                .is_none()
        );
    }
}
