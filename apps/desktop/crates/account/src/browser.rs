use super::*;
use api::DeviceGrant;
use std::time::Duration;
use uuid::Uuid;

pub(super) struct Browser {
    id: Uuid,
    flow: Flow,
}

enum Flow {
    SignIn {
        user_code: String,
        url: Url,
        _poll: Task<()>,
    },
    Link {
        owner: Token,
        left: bool,
        grace: Option<Task<()>>,
    },
}

impl Browser {
    pub(super) fn sign_in_code(&self) -> Option<&str> {
        match &self.flow {
            Flow::SignIn { user_code, .. } => Some(user_code),
            Flow::Link { .. } => None,
        }
    }

    fn callback(&self, raw: &str, scheme: &str, current: &Token) -> Option<Callback> {
        let Flow::Link { owner, .. } = &self.flow else {
            return None;
        };
        if !owner.same_instance(current) {
            return None;
        }
        Callback::parse(raw, scheme)
    }

    fn finish(wait: &mut Option<Self>, id: Uuid) -> bool {
        wait.take_if(|browser| browser.id == id).is_some()
    }
}

impl AccountPane {
    pub(super) fn browser_sign_in(
        &mut self,
        cloud: Cloud,
        provider: Provider,
        cx: &mut Context<Self>,
    ) {
        if let Some(session) = &self.session {
            self.link_provider(cloud, provider, session.token.clone(), cx);
            return;
        }
        self.run(
            cx,
            DeviceGrant::request(cloud, provider),
            |pane, result, cx| match result {
                Ok(grant) => pane.wait_for_grant(grant, cx),
                Err(error) => pane.error = Some(error),
            },
        );
    }

    fn wait_for_grant(&mut self, grant: DeviceGrant, cx: &mut Context<Self>) {
        if self.session.is_some() {
            return;
        }
        let id = Uuid::new_v4();
        let user_code = grant.user_code.clone();
        let url = grant.url.clone();
        let poll = desktop_ui::run(
            cx,
            async move { Ok(grant.wait().await) },
            move |pane, result, cx| {
                if Browser::finish(&mut pane.browser, id) && pane.session.is_none() {
                    pane.adopt(result.unwrap_or(Err(Problem::Network)), cx);
                }
            },
        );
        self.browser = Some(Browser {
            id,
            flow: Flow::SignIn {
                user_code,
                url,
                _poll: poll,
            },
        });
        self.open_sign_in(cx);
    }

    pub(super) fn open_sign_in(&self, cx: &mut Context<Self>) {
        if let Some(Browser {
            flow: Flow::SignIn { url, .. },
            ..
        }) = &self.browser
        {
            cx.open_url(url.as_str());
        }
    }

    fn link_provider(
        &mut self,
        cloud: Cloud,
        provider: Provider,
        owner: Token,
        cx: &mut Context<Self>,
    ) {
        let Some(scheme) = self.scheme.clone().filter(|scheme| {
            desktop_ui::browser_sign_in::ready(cx)
                && desktop_ui::browser_sign_in::scheme(cx).as_ref() == Some(scheme)
        }) else {
            self.error = Some(Problem::Message(
                "Enable Browser Sign-In to receive a link from your browser.",
            ));
            cx.notify();
            return;
        };
        let token = owner.clone();
        self.run(
            cx,
            async move {
                let ott = cloud.link_token(&token).await?;
                cloud.origin.link_url(&scheme, provider, ott.value())
            },
            move |pane, result, cx| {
                if !pane.owns_session(&owner) {
                    return;
                }
                match result {
                    Ok(url) => {
                        pane.browser = Some(Browser {
                            id: Uuid::new_v4(),
                            flow: Flow::Link {
                                owner,
                                left: false,
                                grace: None,
                            },
                        });
                        cx.open_url(url.as_str());
                    }
                    Err(error) => pane.fail(error, cx),
                }
            },
        );
    }

    pub(super) fn receive_link(&mut self, raw: &str, cx: &mut Context<Self>) -> bool {
        let (Some(browser), Some(scheme), Some((cloud, owner))) =
            (&self.browser, &self.scheme, self.credentials())
        else {
            return false;
        };
        let Some(callback) = browser.callback(raw, scheme, &owner) else {
            return false;
        };
        self.browser = None;
        let Callback::Token(ott) = callback else {
            self.error = Some(Problem::Link);
            cx.notify();
            return true;
        };
        let token = owner.clone();
        self.run(
            cx,
            async move { cloud.verify_link(ott, &token).await },
            move |pane, result, cx| {
                if !pane.owns_session(&owner) {
                    return;
                }
                match result {
                    Ok(()) => pane.accounts(cx),
                    Err(_) => pane.error = Some(Problem::Link),
                }
            },
        );
        true
    }

    fn owns_session(&self, owner: &Token) -> bool {
        self.session
            .as_ref()
            .is_some_and(|session| session.token.same_instance(owner))
    }

    pub(super) fn browser_activation(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Browser {
            id,
            flow: Flow::Link { left, grace, .. },
        }) = &mut self.browser
        else {
            return;
        };
        if !window.is_window_active() {
            *left = true;
            *grace = None;
        } else if *left && grace.is_none() {
            let id = *id;
            *grace = Some(cx.spawn(async move |weak, cx| {
                cx.background_executor().timer(Duration::from_secs(2)).await;
                let _ = weak.update(cx, |pane, cx| {
                    if Browser::finish(&mut pane.browser, id) {
                        cx.notify();
                    }
                });
            }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCHEME: &str = "codevisor-dev-0123456789";
    const CALLBACK: &str = "codevisor-dev-0123456789://cloud-auth?ott=fixture";

    #[test]
    fn neither_an_old_browser_return_nor_a_late_poll_can_finish_a_retry() {
        let first = Uuid::from_u128(1);
        let retry = Uuid::from_u128(2);
        let mut active = Some(Browser {
            id: retry,
            flow: Flow::SignIn {
                user_code: "ABCD-EFGH".into(),
                url: Url::parse("https://cloud.example/login/github").unwrap(),
                _poll: Task::ready(()),
            },
        });
        let old = Token::new("old".into()).unwrap();
        let wait = active.as_ref().unwrap();
        assert!(wait.callback(CALLBACK, SCHEME, &old).is_none());
        assert!(!Browser::finish(&mut active, first));
        assert!(Browser::finish(&mut active, retry));
        assert!(!Browser::finish(&mut active, retry));
    }

    #[test]
    fn only_the_linking_session_and_its_registered_scheme_can_receive_a_return() {
        let token = || Token::new("session".into()).unwrap();
        let owner = token();
        let wait = Browser {
            id: Uuid::from_u128(1),
            flow: Flow::Link {
                owner: owner.clone(),
                left: false,
                grace: None,
            },
        };
        assert!(wait.callback(CALLBACK, "codevisor-dev", &owner).is_none());
        assert!(wait.callback(CALLBACK, SCHEME, &token()).is_none());
        assert!(matches!(
            wait.callback(CALLBACK, SCHEME, &owner),
            Some(Callback::Token(value)) if value == "fixture"
        ));
    }
}
