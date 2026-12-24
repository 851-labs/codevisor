use super::*;

enum Source {
    Interactive,
    Remembered,
}

impl Source {
    fn success_event(self, api: &Origin, token: &Token) -> AccountEvent {
        let origin = api.as_str().to_owned();
        let token = token.value().to_owned();
        match self {
            Self::Interactive => AccountEvent::SignedIn { origin, token },
            Self::Remembered => AccountEvent::Restored { origin, token },
        }
    }

    fn failure_event(self, error: Problem) -> Option<AccountEvent> {
        matches!((self, error), (Self::Remembered, Problem::Expired))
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
    pub fn restore_token(&mut self, token: String, cx: &mut Context<Self>) -> bool {
        let Ok(token) = Token::new(token) else {
            return false;
        };
        if !self.can_persist()
            || self.session.is_some()
            || self.pending_restore.is_some()
            || self.browser.is_some()
            || self.committing
            || !matches!(self.page, Page::Home)
            || (self.cloud.is_some() && self.job.is_some())
        {
            return false;
        }
        if let Some(cloud) = self.cloud.clone() {
            self.validate(cloud, token, Source::Remembered, cx);
        } else {
            self.pending_restore = Some(token);
            if self.job.is_none() {
                self.discover(cx);
            }
        }
        true
    }

    pub(crate) fn discover(&mut self, cx: &mut Context<Self>) {
        let origin = self.origin.clone();
        self.run(
            cx,
            async move { Cloud::discover(origin?).await },
            |pane, result, cx| match result {
                Ok(cloud) => {
                    pane.cloud = Some(cloud.clone());
                    if let Some(token) = pane.pending_restore.take() {
                        pane.validate(cloud, token, Source::Remembered, cx);
                    }
                }
                Err(e) => pane.error = Some(e),
            },
        );
    }

    pub(crate) fn adopt(&mut self, result: Result<Token>, cx: &mut Context<Self>) {
        match (self.cloud.clone(), result) {
            (Some(cloud), Ok(token)) => self.validate(cloud, token, Source::Interactive, cx),
            (_, Err(e)) => self.error = Some(e),
            _ => {}
        }
    }

    fn validate(&mut self, cloud: Cloud, token: Token, source: Source, cx: &mut Context<Self>) {
        self.page = Page::Home;
        self.committing = true;
        let validation = Validated::load(
            cloud,
            token,
            self.identity.clone(),
            self.load_identity.clone(),
            self.local.clone(),
        );
        self.run(cx, validation, move |pane, result, cx| match result {
            Ok(login) => pane.signed_in(login, source, cx),
            Err(e) => {
                pane.error = Some(e);
                if let Some(event) = source.failure_event(e) {
                    cx.emit(event);
                }
            }
        });
    }

    fn signed_in(&mut self, login: Validated, source: Source, cx: &mut Context<Self>) {
        #[cfg(feature = "relay")]
        self.close_remotes(cx);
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
        });
        cx.emit(source.success_event(&cloud.api, &token));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn restoring_access_does_not_request_another_token_write() {
        let api = Origin::parse("https://api.example:443").unwrap();
        let token = Token::new("unchanged".into()).unwrap();
        let restored = Source::Remembered.success_event(&api, &token);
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
            Source::Remembered.failure_event(Problem::Expired),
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
            assert!(Source::Remembered.failure_event(error).is_none());
        }
        assert!(
            Source::Interactive
                .failure_event(Problem::Expired)
                .is_none()
        );
    }
}
