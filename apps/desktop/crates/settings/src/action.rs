use super::*;
use serde::de::DeserializeOwned;
use std::rc::Rc;
use url::Url;

type Handler = dyn Fn(&mut SettingsPane, &mut Context<SettingsPane>);

#[derive(Clone)]
pub(super) struct Action(Rc<Handler>);

#[derive(Clone)]
pub(super) struct Confirmation {
    pub scroll: gpui::ScrollHandle,
    pub title: String,
    pub detail: String,
    pub submit: &'static str,
    pub destructive: bool,
    pub action: Action,
}

impl Action {
    pub fn new(f: impl Fn(&mut SettingsPane, &mut Context<SettingsPane>) + 'static) -> Self {
        Self(Rc::new(f))
    }

    pub fn with_client(
        f: impl Fn(&mut SettingsPane, Client, &mut Context<SettingsPane>) + 'static,
    ) -> Self {
        Self::new(move |pane, cx| {
            if let Some(client) = pane.client().cloned() {
                f(pane, client, cx);
            }
        })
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
        self.prompt(title.into(), detail.into(), submit, true)
    }

    pub fn review(
        self,
        title: impl Into<String>,
        detail: impl Into<String>,
        submit: &'static str,
    ) -> Self {
        self.prompt(title.into(), detail.into(), submit, false)
    }

    fn prompt(
        self,
        title: String,
        detail: String,
        submit: &'static str,
        destructive: bool,
    ) -> Self {
        Self::new(move |pane, _| {
            pane.error = None;
            pane.message = None;
            pane.focus_pending = true;
            pane.confirmation = Some(Confirmation {
                scroll: gpui::ScrollHandle::new(),
                title: title.clone(),
                detail: detail.clone(),
                submit,
                destructive,
                action: self.clone(),
            });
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

    pub fn copy(value: String, message: &'static str) -> Self {
        Self::new(move |pane, cx| {
            cx.write_to_clipboard(gpui::ClipboardItem::new_string(value.clone()));
            pane.message = Some(message.into());
        })
    }
}

pub(super) fn safe_link(target: &str) -> bool {
    if target.chars().any(char::is_control) {
        return false;
    }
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
        Action::with_client(move |pane, client, cx| {
            let request = self.clone();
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

    pub fn watch<T: DeserializeOwned + Send + 'static>(
        self,
        client: Client,
        cx: &mut Context<SettingsPane>,
        ready: impl Fn(&T) -> bool + 'static,
        finish: impl FnOnce(&mut SettingsPane, T, &mut Context<SettingsPane>) + 'static,
    ) -> Task<()> {
        use std::time::{Duration, Instant};
        const INTERVAL: Duration = Duration::from_secs(2);
        const TIMEOUT: Duration = Duration::from_secs(600);
        cx.spawn(async move |weak, cx| {
            let deadline = Instant::now() + TIMEOUT;
            loop {
                cx.background_executor().timer(INTERVAL).await;
                let Ok(busy) = weak.read_with(cx, |pane, _| pane.saving) else {
                    return;
                };
                if busy {
                    continue;
                }
                let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                    let _ = weak.update(cx, |pane, cx| {
                        pane.error = Some(
                            "Couldn’t verify sign-in. Check again or cancel and retry.".into(),
                        );
                        cx.notify();
                    });
                    return;
                };
                let call = self.clone();
                let client = client.clone();
                let result = desktop_core::background(async move {
                    tokio::time::timeout(remaining, call.send::<T>(&client)).await?
                })
                .await;
                if let Ok(value) = result
                    && ready(&value)
                    && matches!(weak.read_with(cx, |pane, _| pane.saving), Ok(false))
                {
                    let _ = weak.update(cx, |pane, cx| {
                        finish(pane, value, cx);
                        cx.notify();
                    });
                    return;
                }
            }
        })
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
        let local = self.local_project_connection();
        if self.machine.is_none() && local.is_none() || self.saving {
            return;
        }
        self.poll = None;
        self.loading = None;
        self.saving = true;
        self.error = None;
        self.message = None;
        desktop_ui::run(cx, work, move |pane, result, cx| {
            pane.saving = false;
            if local.is_some() && local != pane.local_project_connection() {
                return;
            }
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
            "https://example.com/\nunsafe",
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
