use super::api::Operation;
use super::guide::{Action, Guide, Resolution};
use super::{Connect, ConnectEvent, Form, guide_api};
use anyhow::Result;
use desktop_ui::run_in;
use gpui::{App, Context, Entity, Window};
use gpui_component::input::InputState;

impl Connect {
    pub(super) fn resume_guide(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.task.is_none()
            && let Some(guide) = self.guide_mut()
            && guide.waiting_for_cloud()
        {
            guide.signed_in();
            self.resolve_guide(true, window, cx);
            return true;
        }
        false
    }

    pub(super) fn resolve_guide(&mut self, resume: bool, window: &Window, cx: &mut Context<Self>) {
        let Some(guide) = self.form.as_ref().and_then(Form::guide) else {
            return;
        };
        if self.task.is_some() {
            return;
        }
        self.error = None;
        self.task = Some(run_in(
            window,
            cx,
            guide_api::resolve(self.client.clone(), guide.target(), resume),
            move |view, result, window, cx| {
                view.task = None;
                let Some(form) = view.form.as_mut() else {
                    return;
                };
                match result.and_then(|response| form.apply_guide(response)) {
                    Ok(true) if view.focus.contains_focused(window, cx) => {
                        view.focus_step(None, window, cx)
                    }
                    Ok(false) if resume => {
                        view.error = Some(
                            "Codevisor Cloud isn’t connected on this machine yet. Try again."
                                .into(),
                        );
                    }
                    Ok(_) => {}
                    Err(error) => view.error = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }

    pub(super) fn continue_guide(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(form) = &self.form else { return false };
        let Some(guide) = form.guide() else {
            return false;
        };
        match guide.action(&form.page.fields, |i| form.value(i, cx)) {
            Ok(Action::SignIn) => cx.emit(ConnectEvent::RequestCloudSignIn),
            Ok(Action::Retry) => self.resolve_guide(false, window, cx),
            Ok(Action::Next(link)) => {
                if let Some(url) = link {
                    cx.open_url(&url);
                }
                if let Some(guide) = self.guide_mut() {
                    guide.advance();
                }
                self.error = None;
                self.focus_step(None, window, cx);
            }
            Ok(Action::Connect) => return true,
            Err(error) => self.error = Some(error.to_string()),
        }
        cx.notify();
        false
    }

    pub(super) fn revisit(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        if self.task.is_none()
            && let Some(guide) = self.guide_mut()
            && guide.can_revisit(index)
        {
            guide.revisit(index);
            self.error = None;
            self.focus_step(None, window, cx);
            cx.notify();
        }
    }

    pub(super) fn reject_field(
        &mut self,
        key: &str,
        message: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(guide) = self.guide_mut() {
            guide.reject(key);
        }
        self.error = Some(message);
        if self.focus.contains_focused(window, cx) {
            self.focus_step(Some(key), window, cx);
        }
    }

    fn guide_mut(&mut self) -> Option<&mut Guide> {
        match &mut self.form.as_mut()?.page.operation {
            Operation::Guide(guide) => Some(guide),
            _ => None,
        }
    }

    pub(super) fn focus_step(
        &self,
        key: Option<&str>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(form) = &self.form
            && let Some(editor) = form.step_editor(key, cx)
        {
            editor.update(cx, |input, cx| input.focus(window, cx));
        } else {
            self.focus.focus(window, cx);
        }
    }
}

impl Form {
    fn step_editor(&self, key: Option<&str>, cx: &App) -> Option<&Entity<InputState>> {
        let guide = self.guide()?;
        let step = &guide.steps[guide.current()?];
        let fields = &self.page.fields;
        let index = step.indices(fields).find(|&i| {
            let field = &fields[i];
            field.text_input()
                && key.is_none_or(|key| field.key == key)
                && field.visible(fields, |i| self.value(i, cx))
        })?;
        self.editors.get(index)
    }

    fn apply_guide(&mut self, resolution: Resolution) -> Result<bool> {
        let Operation::Guide(guide) = &mut self.page.operation else {
            return Ok(false);
        };
        let Some(title) = guide.apply(resolution, &self.page.fields)? else {
            return Ok(false);
        };
        self.page.title = title;
        Ok(true)
    }

    pub(super) fn ready(&self, guide: &Guide, cx: &App) -> bool {
        let fields = &self.page.fields;
        !fields.iter().enumerate().any(|(i, field)| {
            field.required
                && guide.checks(field)
                && field.visible(fields, |i| self.value(i, cx))
                && self.editors[i].read(cx).value().trim().is_empty()
        })
    }
}
