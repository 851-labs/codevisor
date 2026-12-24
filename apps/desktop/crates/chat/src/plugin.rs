mod api;
mod fields;
mod guide;
mod guide_api;
mod guide_flow;
mod guide_view;
#[cfg(test)]
mod tests;
mod view;

use self::api::{Call, Operation, Outcome, Page};
use self::guide::Guide;
use crate::ChatPane;
use anyhow::Result;
use desktop_core::Client;
use desktop_transcript::question::PluginRequest;
use desktop_ui::run_in;
use gpui::{App, Context, Entity, EventEmitter, FocusHandle, Focusable, Task, Window, prelude::*};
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

enum ConnectEvent {
    Dismiss,
    Saved,
    RequestCloudSignIn,
}
impl EventEmitter<ConnectEvent> for Connect {}

#[derive(Clone, Copy, Debug)]
pub struct PluginCloudSignInRequested(gpui::EntityId);
impl EventEmitter<PluginCloudSignInRequested> for ChatPane {}

impl ChatPane {
    pub(crate) fn focus_plugin(&self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(plugin) = &self.plugin else {
            return false;
        };
        plugin.update(cx, |view, cx| view.focus_step(None, window, cx));
        true
    }

    pub fn resume_plugin_after_cloud_sign_in(
        &mut self,
        requested: PluginCloudSignInRequested,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        self.can_compose(cx)
            && self.plugin.as_ref().is_some_and(|plugin| {
                plugin.entity_id() == requested.0
                    && plugin.update(cx, |view, cx| view.resume_guide(window, cx))
            })
    }

    pub(crate) fn connect_plugin(
        &mut self,
        request: &PluginRequest,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.api.client.is_runner() || !self.can_compose(cx) || self.plugin.is_some() {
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
            connect.load(window, cx);
            connect
        });
        cx.subscribe_in(
            &view,
            window,
            |pane, view, event: &ConnectEvent, window, cx| {
                if pane.plugin.as_ref() != Some(view) {
                    return;
                }
                if matches!(event, ConnectEvent::RequestCloudSignIn) {
                    if pane.can_compose(cx) {
                        cx.emit(PluginCloudSignInRequested(view.entity_id()));
                    }
                    return;
                }
                pane.close_plugin(window, cx);
                if matches!(event, ConnectEvent::Saved) {
                    pane.changed(window, cx);
                } else {
                    pane.transcript
                        .update(cx, |transcript, cx| transcript.refresh(cx));
                }
            },
        )
        .detach();
        self.plugin = Some(view);
        self.focus_plugin(window, cx);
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
        let guided = matches!(page.operation, Operation::Guide(_));
        let label = matches!(page.operation, Operation::Account { .. })
            .then(|| cx.new(|cx| InputState::new(window, cx).placeholder("Optional")));
        let editors = page
            .fields
            .iter()
            .map(|field| {
                let input = cx.new(|cx| {
                    InputState::new(window, cx)
                        .masked(field.kind == "secret")
                        .placeholder(field.placeholder.clone().unwrap_or_else(|| {
                            if guided {
                                field.label.clone()
                            } else {
                                String::new()
                            }
                        }))
                        .default_value(field.initial())
                });
                cx.subscribe_in(
                    &input,
                    window,
                    move |view, editor, event: &InputEvent, w, cx| {
                        if matches!(event, InputEvent::Change) {
                            if guided {
                                view.error = None;
                            }
                            cx.notify();
                        } else if guided
                            && matches!(event, InputEvent::PressEnter { shift: false, .. })
                            && !editor.read(cx).is_composing()
                            && editor.focus_handle(cx).is_focused(w)
                        {
                            view.submit(w, cx);
                        }
                    },
                )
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
        if guided {
            self.resolve_guide(false, window, cx);
        }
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
        let guided = match form.page.operation {
            Operation::Close => return cx.emit(ConnectEvent::Dismiss),
            Operation::Refresh => return self.load(window, cx),
            Operation::Guide(_) => true,
            _ => false,
        };
        if guided && !self.continue_guide(window, cx) {
            return;
        }
        let Some(form) = &self.form else { return };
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
                    Ok(Outcome::Browser(auth)) => {
                        cx.open_url(&auth.authorization_url);
                        view.show(Page::browser(&view.request, auth), w, cx);
                    }
                    Ok(Outcome::Refresh) => view.load(w, cx),
                    Ok(Outcome::Saved) => cx.emit(ConnectEvent::Saved),
                    Ok(Outcome::Rejected { key, message }) => {
                        view.reject_field(&key, message, w, cx)
                    }
                    Err(error) => view.error = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }
}

impl Form {
    fn guide(&self) -> Option<&Guide> {
        match &self.page.operation {
            Operation::Guide(guide) => Some(guide),
            _ => None,
        }
    }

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

    fn primary(&self) -> &str {
        match &self.page.operation {
            Operation::Guide(guide) => guide.primary(),
            Operation::Account { oauth: true, .. } | Operation::Mcp { .. } => "Sign In",
            Operation::Account { .. } => "Save",
            Operation::Install { .. } => "Install",
            Operation::Callback { .. } => "Complete Sign-In",
            Operation::Refresh => "Check Connection",
            Operation::Close => "Done",
        }
    }
}
