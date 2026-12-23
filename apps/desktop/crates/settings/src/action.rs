use super::*;
use serde::de::DeserializeOwned;
use std::rc::Rc;
use url::Url;

type Handler = dyn Fn(&mut SettingsPane, &mut Context<SettingsPane>);

#[derive(Clone)]
pub(super) struct Action(Rc<Handler>);

#[derive(Clone)]
pub(super) struct Confirmation {
    pub title: String,
    pub detail: String,
    pub submit: &'static str,
    pub action: Action,
}

impl Action {
    pub fn new(f: impl Fn(&mut SettingsPane, &mut Context<SettingsPane>) + 'static) -> Self {
        Self(Rc::new(f))
    }

    pub fn invoke(&self, pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
        if pane.saving {
            return;
        }
        (self.0)(pane, cx);
        cx.notify();
    }

    pub fn go(page: Page) -> Self {
        Self::new(move |pane, cx| pane.navigate(page.clone(), cx))
    }

    pub fn event(event: SettingsEvent) -> Self {
        Self::new(move |_, cx| cx.emit(event.clone()))
    }

    pub fn edit(make: impl Fn() -> Form + 'static) -> Self {
        Self::new(move |pane, cx| pane.edit(make(), cx))
    }

    pub fn confirm(
        self,
        title: impl Into<String>,
        detail: impl Into<String>,
        submit: &'static str,
    ) -> Self {
        let confirmation = Confirmation {
            title: title.into(),
            detail: detail.into(),
            submit,
            action: self,
        };
        Self::new(move |pane, _| {
            pane.error = None;
            pane.focus_pending = true;
            pane.confirmation = Some(confirmation.clone());
        })
    }

    pub fn link(url: impl Into<String>) -> Self {
        let target = url.into();
        Self::new(move |pane, cx| {
            if safe_link(&target) {
                cx.open_url(&target);
            } else {
                pane.error = Some("This link cannot be opened safely.".into());
            }
        })
    }
}

pub(super) fn safe_link(target: &str) -> bool {
    Url::parse(target).is_ok_and(|url| {
        let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && (url.scheme() == "https" || (loopback && url.scheme() == "http"))
    })
}

#[derive(Clone)]
pub(super) enum Call {
    Get(String),
    Post(String, Value),
    PostField(String, Value, &'static str),
    Put(String, Value),
    Patch(String, Value),
    Delete(String),
}

impl Call {
    pub async fn send<T: DeserializeOwned>(&self, client: &Client) -> Result<T> {
        match self {
            Self::Get(path) => client.get(path).await,
            Self::Post(path, body) => client.post(path, body).await,
            Self::PostField(path, body, key) => {
                let mut envelope = client.post::<Value>(path, body).await?;
                Ok(serde_json::from_value(envelope[*key].take())?)
            }
            Self::Put(path, body) => client.put(path, body).await,
            Self::Patch(path, body) => client.patch(path, body).await,
            Self::Delete(path) => client.delete(path).await,
        }
    }

    pub fn then<T: DeserializeOwned + Send + 'static>(
        self,
        finish: impl Fn(&mut SettingsPane, T, &mut Context<SettingsPane>) + 'static,
    ) -> Action {
        let finish = Rc::new(finish);
        Action::new(move |pane, cx| {
            let request = self.clone();
            let client = pane.client.clone();
            let done = finish.clone();
            pane.run(
                cx,
                async move { request.send::<T>(&client).await },
                move |pane, value, cx| done(pane, value, cx),
            );
        })
    }

    pub fn save(self) -> Action {
        self.then(|pane, _: Value, cx| pane.saved(cx))
    }

    pub fn returning(self, tab: SettingsTab) -> Action {
        self.then(move |pane, _: Value, cx| {
            pane.history.forget_current();
            pane.show(tab, cx);
            pane.changed(cx);
        })
    }
}

impl SettingsPane {
    pub(super) fn run<T: Send + 'static>(
        &mut self,
        cx: &mut Context<Self>,
        work: impl Future<Output = Result<T>> + Send + 'static,
        finish: impl FnOnce(&mut Self, T, &mut Context<Self>) + 'static,
    ) {
        if self.saving {
            return;
        }
        self.poll = None;
        self.loading = None;
        self.saving = true;
        self.error = None;
        self.message = None;
        desktop_ui::run(cx, work, move |pane, result, cx| {
            pane.saving = false;
            match result {
                Ok(value) => finish(pane, value, cx),
                Err(error) => pane.error = Some(failure(&error, "complete this action")),
            }
        })
        .detach();
        cx.notify();
    }

    pub(super) fn saved(&mut self, cx: &mut Context<Self>) {
        if self.form.take().is_some() {
            self.focus_pending = true;
            self.scroll = gpui::ScrollHandle::new();
        }
        self.changed(cx);
        self.reload(cx);
    }
}

pub(super) fn failure(error: &anyhow::Error, action: &str) -> String {
    let reason = match error
        .downcast_ref::<desktop_core::ServerError>()
        .map(|e| e.status.as_u16())
    {
        Some(400 | 422) => "Check the supplied values and try again.",
        Some(401 | 403) => "Check your credentials and permissions.",
        Some(404) => "This item is unavailable. Refresh and try again.",
        Some(409) => "The server reported a conflict. Refresh and try again.",
        Some(429) => "Too many requests. Try again later.",
        Some(501) => "This server does not support this operation.",
        Some(_) => "The server returned an error. Try again.",
        None => "Check your connection and try again.",
    };
    format!("Couldn't {action}. {reason}")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn links_only_open_web_destinations_without_embedded_credentials() {
        for link in [
            "file:///tmp/log",
            "javascript:void(0)",
            "http://example.com",
            "https://user:pass@example.com",
            "http://localhost.invalid",
        ] {
            assert!(!safe_link(link));
        }
        for link in [
            "https://example.com/sign-in?state=abc",
            "http://127.0.0.1:4321/auth",
        ] {
            assert!(safe_link(link));
        }
    }
    #[test]
    fn errors_never_echo_server_content() {
        let error = anyhow::anyhow!("invalid secret: sensitive");
        assert!(!failure(&error, "save").contains("sensitive"));
    }
}
