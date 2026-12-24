use super::*;
use desktop_core::navigation::Pane;

impl Review {
    pub fn apply(&mut self, pane: &Pane, cx: &mut Context<Self>) {
        if !self.active() || self.client.is_runner() {
            return;
        }
        let next = if let Some(binding) = &mut self.binding {
            let Some(next) = binding.receive(pane, &self.preferences) else {
                return;
            };
            next
        } else {
            let Some(binding) = Binding::bind(pane, self.preferences.mode) else {
                return;
            };
            let next = binding.initial();
            self.binding = Some(binding);
            next
        };
        if self
            .binding
            .as_ref()
            .is_some_and(|binding| binding.confirmed(&next))
        {
            self.sync_error = None;
        }
        let previous = std::mem::replace(&mut self.preferences, next);
        if !self.preferences.same_comparison(&previous) {
            self.reload(cx);
        } else if previous.viewed != self.preferences.viewed {
            self.reconcile_marks(&previous.viewed, cx);
        }
        cx.notify();
    }

    pub fn set_project_base(&mut self, base: Option<String>, cx: &mut Context<Self>) {
        if self.project_base == base {
            return;
        }
        self.project_base = base;
        if self.preferences.mode == Scope::Branch && self.preferences.base.is_none() {
            self.reload(cx);
        }
    }

    pub(super) fn requested_base(&self) -> Option<&str> {
        self.preferences
            .base
            .as_deref()
            .or(self.project_base.as_deref())
    }

    pub(super) fn change_base(&mut self, name: String, cx: &mut Context<Self>) {
        let base = (self.project_base.as_ref() != Some(&name)).then_some(name);
        if self.preferences.mode == Scope::Branch && self.preferences.base == base {
            self.picking = false;
            cx.notify();
            return;
        }
        self.preferences.base = base;
        self.change_scope(Scope::Branch, cx);
    }

    pub(super) fn change_scope(&mut self, scope: Scope, cx: &mut Context<Self>) {
        self.preferences.mode = scope;
        self.persist(cx);
        self.reload(cx);
    }

    pub(super) fn active(&self) -> bool {
        self.profile
            .as_ref()
            .is_none_or(crate::InspectorProfile::active)
    }

    pub(super) fn persist(&mut self, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        self.sync_error = None;
        let Some(binding) = &mut self.binding else {
            return;
        };
        let Some((url, body)) = binding.begin(&self.preferences) else {
            return;
        };
        let client = self.client.clone();
        let review = cx.entity();
        let profile = self.profile.clone();
        cx.spawn(async move |_, cx| {
            if profile.is_some_and(|profile| !profile.active()) {
                return;
            }
            let result =
                desktop_core::background(async move { client.patch::<Pane>(&url, &body).await })
                    .await;
            review.update(cx, |this, cx| this.finish_write(result, cx));
        })
        .detach();
    }

    fn finish_write(&mut self, result: anyhow::Result<Pane>, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        let Some(binding) = &self.binding else {
            return;
        };
        let result = result.and_then(|pane| {
            binding.validate(&pane)?;
            Ok(pane)
        });
        if let Ok(pane) = &result {
            self.apply(pane, cx);
        }
        let Some(binding) = &mut self.binding else {
            return;
        };
        binding.finish();
        if let Err(error) = result
            && !binding.confirmed(&self.preferences)
        {
            self.sync_error = Some(format!("Couldn’t save review changes: {error}"));
        } else {
            self.persist(cx);
        }
        cx.notify();
    }

    fn reconcile_marks(&self, previous: &Viewed, cx: &mut Context<Self>) {
        if let Some(state) = &self.state
            && let Some(page) = self.changes.page()
        {
            let (collapse, expand) =
                self.preferences
                    .viewed
                    .reconcile(previous, &page.prepared, &page.prepared);
            state.update(cx, |state, cx| {
                state.set_files_collapsed(collapse, true, cx);
                state.set_files_collapsed(expand, false, cx);
            });
        }
    }
}
