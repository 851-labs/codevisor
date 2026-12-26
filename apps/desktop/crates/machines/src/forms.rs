use crate::{
    MachinesPane, Page,
    controller::FollowUp,
    editor::{Editor, Target},
    fields::{Section, Value},
};
use gpui::{App, Context, FocusHandle, Focusable, ScrollHandle, Window, prelude::*};
use gpui_component::input::{InputEvent, InputState};

impl Editor {
    pub(super) fn initial_focus(&self, cx: &App) -> Option<FocusHandle> {
        let mut visible = self.fields.iter().filter(|f| {
            f.visible(&self.draft) && (f.section != Section::Advanced || self.advanced)
        });
        let field = visible
            .clone()
            .find(|f| self.invalid.as_ref().is_some_and(|e| e.key == f.key))
            .or_else(|| {
                visible
                    .clone()
                    .find(|f| f.required && self.text(&f.key).is_empty())
            })
            .or_else(|| visible.find(|f| f.text_input() || f.choices.is_some()))?;
        self.inputs
            .get(&field.key)
            .map(|(input, _)| input.focus_handle(cx))
            .or_else(|| self.pickers.get(&field.key).cloned())
    }

    pub(super) fn mount(&mut self, window: &mut Window, cx: &mut Context<MachinesPane>) {
        for field in self
            .fields
            .iter()
            .filter(|f| f.choices.as_ref().is_some_and(|c| !c.is_empty()))
        {
            self.pickers
                .entry(field.key.clone())
                .or_insert_with(|| cx.focus_handle());
        }
        for field in self.fields.iter().filter(|f| f.text_input()) {
            if self.inputs.contains_key(&field.key) {
                continue;
            }
            let value = self.text(&field.key);
            let placeholder = field.prompt(self.saved_secret(&field.key));
            let input = cx.new(|cx| {
                InputState::new(window, cx)
                    .masked(field.secret())
                    .placeholder(placeholder)
                    .default_value(value)
            });
            let key = field.key.clone();
            let subscription = cx.subscribe(&input, move |pane, input, event, cx| {
                let Page::Editor(editor) = &pane.page else {
                    return;
                };
                if pane.confirmation.is_some()
                    || editor.guide
                    || !editor
                        .inputs
                        .get(&key)
                        .is_some_and(|(mounted, _)| mounted == &input)
                {
                    return;
                }
                match event {
                    InputEvent::Change => {
                        let text = input.read(cx).value().to_string();
                        pane.edit_value(&key, Value::Text(text), false, cx);
                    }
                    InputEvent::PressEnter { .. } => pane.submit(cx),
                    InputEvent::Blur if editor.editing_profile() && editor.dirty() => {
                        pane.commit(cx)
                    }
                    _ => {}
                }
            });
            self.inputs.insert(field.key.clone(), (input, subscription));
        }
    }
}

impl MachinesPane {
    pub(super) fn edit(&mut self, editor: Editor, cx: &mut Context<Self>) {
        self.show(Page::Editor(Box::new(editor)), cx);
    }

    pub(super) fn edit_machine(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(machine) = self.data.machine(id) else {
            return;
        };
        let server = self.data.info.as_ref();
        let Some(device) = self.data.presence.for_machine(machine, server) else {
            return;
        };
        let fallback = if machine.is_current {
            server.and_then(|s| s.icon.as_deref())
        } else {
            None
        };
        self.edit(Editor::machine(id, device, fallback), cx);
    }

    pub(super) fn edit_provider(&mut self, vendor: &str, id: Option<&str>, cx: &mut Context<Self>) {
        let Some(vendor) = self.data.catalog.vendor(vendor) else {
            return;
        };
        let account = match id {
            Some(id) => {
                let Some(account) = self.data.catalog.account(id) else {
                    return;
                };
                Some(account)
            }
            None => None,
        };
        self.edit(Editor::provider(&self.data, vendor, account), cx);
    }

    pub(super) fn open_profile(
        &mut self,
        account_id: String,
        profile_id: Option<String>,
        cx: &mut Context<Self>,
    ) {
        let api = self.api.clone();
        let Some(source) = self.data.catalog.account(&account_id).map(|a| a.source) else {
            return;
        };
        let id = account_id.clone();
        self.read = Some(desktop_ui::run(
            cx,
            async move { source.options(&api, &id).await },
            move |pane, options, cx| {
                pane.read = None;
                let catalog = &pane.data.catalog;
                let Some(account) = catalog.account(&account_id) else {
                    return;
                };
                let Some(vendor) = catalog.vendor(&account.provider) else {
                    return;
                };
                let profile = profile_id.as_ref().and_then(|id| catalog.profile(id));
                if profile_id.is_some()
                    && !profile.is_some_and(|p| {
                        p.account_id.as_ref() == Some(&account_id)
                            && p.provider == account.provider
                            && p.source == account.source
                    })
                {
                    pane.error = Some("This profile isn’t available anymore.".into());
                    return;
                }
                let mut limits = pane.data.host_options(account);
                let missing = options.is_err();
                if let Ok(options) = options {
                    limits.maximums.extend(options.maximums);
                    limits.choices = options.choices;
                }
                pane.edit(Editor::profile(vendor, account, profile, &limits), cx);
                if missing {
                    pane.message = Some(
                        "Couldn’t load all provider options. Showing the available settings."
                            .into(),
                    );
                }
            },
        ));
        cx.notify();
    }

    pub(super) fn launch(&mut self, profile: Option<String>, cx: &mut Context<Self>) {
        let api = self.api.clone();
        self.read = Some(desktop_ui::run(
            cx,
            async move { api.projects().await },
            move |pane, result, cx| {
                pane.read = None;
                match result {
                    Ok(projects) => {
                        pane.edit(Editor::launch(&pane.data, projects, profile.as_deref()), cx)
                    }
                    Err(_) => {
                        pane.error = Some("Couldn’t load projects. Refresh and try again.".into())
                    }
                }
            },
        ));
        cx.notify();
    }

    pub(super) fn edit_value(
        &mut self,
        key: &str,
        value: Value,
        commit: bool,
        cx: &mut Context<Self>,
    ) {
        let Page::Editor(editor) = &mut self.page else {
            return;
        };
        if self.confirmation.is_some() || (self.write.is_some() && !editor.editing_profile()) {
            return;
        }
        editor.draft.insert(key.into(), value);
        editor.invalid = None;
        self.error = None;
        if commit && editor.editing_profile() {
            self.commit(cx);
        }
        cx.notify();
    }

    fn commit(&mut self, cx: &mut Context<Self>) {
        if let Some(work) = &mut self.write {
            if work.follow_up != FollowUp::Leave {
                work.follow_up = FollowUp::Save;
            }
        } else {
            self.submit(cx);
        }
    }

    pub(super) fn finish_editing(&mut self, cx: &mut Context<Self>) {
        if !matches!(&self.page, Page::Editor(e) if e.editing_profile()) {
            return;
        }
        if let Some(work) = &mut self.write {
            work.follow_up = FollowUp::Leave;
            return;
        }
        if matches!(&self.page, Page::Editor(editor) if editor.dirty()) {
            self.submit(cx);
            if let Some(work) = &mut self.write {
                work.follow_up = FollowUp::Leave;
            }
            return;
        }
        self.home(cx);
    }

    pub(super) fn submit(&mut self, cx: &mut Context<Self>) {
        if self.confirmation.is_some() || self.write.is_some() {
            return;
        }
        let Page::Editor(editor) = &mut self.page else {
            return;
        };
        if editor.guide || (editor.editing_profile() && !editor.dirty()) {
            return;
        }
        match editor.operation() {
            Ok(operation) => self.request(operation, cx),
            Err(invalid) => {
                editor.refuse(invalid);
                self.focus_pending = true;
                cx.notify();
            }
        }
    }

    pub(super) fn toggle_advanced(&mut self, cx: &mut Context<Self>) {
        if let Page::Editor(editor) = &mut self.page {
            editor.advanced = !editor.advanced;
            cx.notify();
        }
    }

    pub(super) fn image_guide(&mut self, cx: &mut Context<Self>) {
        if let Page::Editor(editor) = &mut self.page
            && matches!(editor.target, Target::Profile { .. })
        {
            editor.guide = true;
            self.focus_pending = true;
            self.scroll = ScrollHandle::new();
            self.message = None;
            cx.notify();
        }
    }
}
