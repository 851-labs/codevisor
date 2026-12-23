mod api;
mod fields;
#[cfg(test)]
mod tests;
mod view;

use self::api::{Call, Operation, Page};
use crate::ChatPane;
use anyhow::Result;
use desktop_core::Client;
use desktop_transcript::question::PluginRequest;
use desktop_ui::run_in;
use gpui::{App, Context, Entity, EventEmitter, FocusHandle, Task, Window, prelude::*};
use gpui_component::input::{InputEvent, InputState};

pub(crate) struct Connect {
    client: Client,
    request: PluginRequest,
    focus: FocusHandle,
    form: Option<Form>,
    task: Option<Task<()>>,
    error: Option<String>,
}

struct Form {
    page: Page,
    editors: Vec<Entity<InputState>>,
    label: Option<Entity<InputState>>,
    use_oauth: bool,
}

struct Dismiss;
impl EventEmitter<Dismiss> for Connect {}

impl ChatPane {
    pub(crate) fn connect_plugin(
        &mut self,
        request: &PluginRequest,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.plugin.is_some() {
            return;
        }
        let view = cx.new(|cx| {
            let mut connect = Connect {
                client: self.api.client.clone(),
                request: request.clone(),
                focus: cx.focus_handle(),
                form: None,
                task: None,
                error: None,
            };
            connect.focus.focus(window, cx);
            connect.load(window, cx);
            connect
        });
        cx.subscribe_in(&view, window, |pane, view, _: &Dismiss, window, cx| {
            if pane.plugin.as_ref() == Some(view) {
                pane.close_plugin(window, cx);
                pane.transcript
                    .update(cx, |transcript, cx| transcript.refresh(cx));
            }
        })
        .detach();
        self.plugin = Some(view);
        cx.notify();
    }

    pub(crate) fn reconcile_plugin(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(plugin) = &self.plugin
            && self
                .transcript
                .read(cx)
                .plugin_connected(&plugin.read(cx).request)
        {
            self.close_plugin(window, cx);
        }
    }

    fn close_plugin(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(plugin) = self.plugin.take()
            && plugin.read(cx).focus.contains_focused(window, cx)
        {
            self.focus(window, cx);
        }
        cx.notify();
    }
}

impl Connect {
    fn show(&mut self, page: Page, window: &mut Window, cx: &mut Context<Self>) {
        let label = matches!(page.operation, Operation::Account { .. })
            .then(|| cx.new(|cx| InputState::new(window, cx).placeholder("Optional")));
        let editors = page
            .fields
            .iter()
            .map(|field| {
                let input = cx.new(|cx| {
                    InputState::new(window, cx)
                        .masked(field.kind == "secret")
                        .placeholder(field.placeholder.clone().unwrap_or_default())
                        .default_value(field.initial())
                });
                cx.subscribe(&input, |_, _, event: &InputEvent, cx| {
                    if matches!(event, InputEvent::Change) {
                        cx.notify();
                    }
                })
                .detach();
                input
            })
            .collect();
        self.form = Some(Form {
            page,
            editors,
            label,
            use_oauth: true,
        });
        self.error = None;
    }

    fn load(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.form = None;
        self.error = None;
        self.task = Some(run_in(
            window,
            cx,
            Page::load(self.client.clone(), self.request.clone()),
            |view, result, w, cx| {
                view.task = None;
                match result {
                    Ok(page) => view.show(page, w, cx),
                    Err(error) => view.error = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.task.is_some() {
            return;
        }
        let Some(form) = &self.form else {
            return self.load(window, cx);
        };
        match form.page.operation {
            Operation::Close => return cx.emit(Dismiss),
            Operation::Refresh => return self.load(window, cx),
            _ => {}
        }
        let call = match form.call(self.client.is_remote(), cx) {
            Ok(call) => call,
            Err(error) => {
                self.error = Some(error.to_string());
                cx.notify();
                return;
            }
        };
        self.error = None;
        self.task = Some(run_in(
            window,
            cx,
            call.send(self.client.clone()),
            |view, result, w, cx| {
                view.task = None;
                match result {
                    Ok(Some(auth)) => {
                        cx.open_url(&auth.authorization_url);
                        view.show(Page::browser(&view.request, auth), w, cx);
                    }
                    Ok(None) => view.load(w, cx),
                    Err(error) => view.error = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }
}

impl Form {
    fn value(&self, index: usize, cx: &App) -> String {
        self.editors[index].read(cx).value().to_string()
    }

    fn call(&self, remote: bool, cx: &App) -> Result<Call> {
        let values = fields::values(&self.page.fields, |i| self.value(i, cx))?;
        let label = self.label.as_ref().map(|input| input.read(cx).value());
        self.page
            .operation
            .call(values, label.as_deref(), self.use_oauth, remote)
    }

    fn primary(&self) -> &'static str {
        match self.page.operation {
            Operation::Account { oauth: true, .. } | Operation::Mcp { .. } => "Sign In",
            Operation::Account { .. } => "Save",
            Operation::Install { .. } => "Install",
            Operation::Callback { .. } => "Complete Sign-In",
            Operation::Refresh => "Check Connection",
            Operation::Close => "Done",
        }
    }
}
