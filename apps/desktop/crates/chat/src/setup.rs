mod archive;
mod model;
#[cfg(test)]
mod tests;
mod view;

use self::{
    archive::Archive,
    model::{Action, Browser, Mode, permission_answer},
};
use crate::ChatPane;
use desktop_core::{Client, background};
use desktop_transcript::question::Setup;
use desktop_ui::run;
use gpui::{Context, FocusHandle, Task, Window};
use serde::Deserialize;
use std::time::Duration;

#[derive(Deserialize)]
struct Machine {
    name: String,
}

pub(crate) struct Flow {
    mode: Mode,
    machine: String,
    focus: FocusHandle,
    sheet: Option<Sheet>,
    error: Option<String>,
    opening: Option<Task<()>>,
    _machine: Task<()>,
    _watch: Option<Task<()>>,
}

enum Sheet {
    Permissions {
        confirmed: bool,
    },
    Extensions {
        opened: bool,
        archive: Option<Archive>,
        loading: Option<Task<()>>,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Destination {
    WebStore,
    Extensions,
    Folder,
}

impl Destination {
    fn route(self) -> &'static str {
        match self {
            Self::WebStore => "/v1/browser-use/extension/web-store",
            Self::Extensions => "/v1/browser-use/extension/chrome",
            Self::Folder => "/v1/browser-use/extension/folder",
        }
    }
}

impl Flow {
    pub fn new(kind: Setup, client: Client, cx: &mut Context<ChatPane>) -> Self {
        let mac = cfg!(target_os = "macos");
        let mode = Mode::new(kind, client.is_remote(), mac);
        let machine = if kind == Setup::ComputerUse || (mac && !client.is_remote()) {
            "the Mac running this chat"
        } else {
            "the machine running this chat"
        };
        let watch = mode
            .watches_chrome()
            .then(|| watch_chrome(client.clone(), cx));
        let name = run(
            cx,
            async move { client.get::<Machine>("/v1/info").await },
            |pane, info, cx| {
                if let Some(flow) = &mut pane.setup
                    && let Ok(info) = info
                    && !info.name.trim().is_empty()
                {
                    flow.machine = info.name;
                    pane.invalidate_question(false, cx);
                }
            },
        );
        Self {
            mode,
            machine: machine.into(),
            focus: cx.focus_handle(),
            sheet: None,
            error: None,
            opening: None,
            _machine: name,
            _watch: watch,
        }
    }

    pub fn focused(&self, window: &Window, cx: &gpui::App) -> bool {
        self.focus.contains_focused(window, cx)
    }
}

fn watch_chrome(client: Client, cx: &mut Context<ChatPane>) -> Task<()> {
    cx.spawn(async move |weak, cx| {
        loop {
            let client = client.clone();
            let result =
                background(async move { client.get::<Browser>("/v1/browser-use").await }).await;
            let watching = weak.update(cx, |pane, cx| {
                let Some(flow) = &mut pane.setup else {
                    return false;
                };
                let changed = match result {
                    Ok(config) => {
                        if matches!(flow.mode, Mode::Chrome(None)) {
                            flow.error = None;
                        }
                        flow.mode.configure(config)
                    }
                    Err(_) if matches!(flow.mode, Mode::Chrome(None)) && flow.error.is_none() => {
                        flow.error = Some("Couldn’t load Chrome setup. Retrying…".into());
                        true
                    }
                    Err(_) => false,
                };
                if changed {
                    pane.invalidate_question(false, cx);
                    cx.notify();
                }
                true
            });
            if !matches!(watching, Ok(true)) {
                break;
            }
            cx.background_executor().timer(Duration::from_secs(2)).await;
        }
    })
}

impl ChatPane {
    fn start_setup(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(flow) = &mut self.setup else { return };
        if self.busy.is_some() || flow.opening.is_some() || flow.sheet.is_some() {
            return;
        }
        let Some(action) = flow.mode.card(&flow.machine).action else {
            return;
        };
        flow.error = None;
        flow.sheet = Some(match action {
            Action::WebStore => return self.open_chrome(Destination::WebStore, cx),
            Action::Permissions => Sheet::Permissions { confirmed: false },
            Action::Extensions => {
                let client = self.api.client.clone();
                let loading = run(cx, Archive::load(client), |pane, result, _| {
                    if let Some(Sheet::Extensions {
                        archive, loading, ..
                    }) = pane.setup.as_mut().and_then(|flow| flow.sheet.as_mut())
                    {
                        *archive = result.ok();
                        *loading = None;
                    }
                });
                Sheet::Extensions {
                    opened: false,
                    archive: None,
                    loading: Some(loading),
                }
            }
        });
        flow.focus.focus(window, cx);
        cx.notify();
    }

    fn open_chrome(&mut self, destination: Destination, cx: &mut Context<Self>) {
        let Some(flow) = &mut self.setup else { return };
        if flow.opening.is_some() || !flow.mode.watches_chrome() || self.busy.is_some() {
            return;
        }
        flow.error = None;
        let client = self.api.client.clone();
        flow.opening = Some(run(
            cx,
            async move {
                client
                    .post::<Browser>(destination.route(), &serde_json::json!({}))
                    .await
            },
            move |pane, result, cx| {
                let Some(flow) = &mut pane.setup else { return };
                flow.opening = None;
                match result {
                    Ok(config) => {
                        flow.mode.configure(config);
                        if destination == Destination::Extensions
                            && let Some(Sheet::Extensions { opened, .. }) = &mut flow.sheet
                        {
                            *opened = true;
                        }
                    }
                    Err(error) => flow.error = Some(error.to_string()),
                }
                pane.invalidate_question(false, cx);
            },
        ));
        self.invalidate_question(false, cx);
        cx.notify();
    }

    fn setup_continue(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(flow) = &mut self.setup else { return };
        let Some(question) = &self.question else {
            return;
        };
        match &flow.sheet {
            Some(Sheet::Permissions { confirmed }) => {
                if let Some(answers) = permission_answer(&question.request, *confirmed) {
                    self.respond(Some(answers), window, cx);
                }
            }
            Some(Sheet::Extensions { .. }) if flow.mode.connected() => {
                flow.sheet = None;
                self.focus_editor(window, cx);
                cx.notify();
            }
            _ => {}
        }
    }

    fn decline_setup(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.setup.is_some() {
            self.respond(None, window, cx);
        }
    }
}
