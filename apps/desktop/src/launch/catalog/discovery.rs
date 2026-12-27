use super::{Catalog, Launcher, ModelPreferences};
use desktop_chat::model_picker::PickerKind;
use desktop_ui::run;
use gpui::Context;

impl Launcher {
    pub(in crate::launch) fn load_models(&mut self, cx: &mut Context<Self>) {
        if !self.routed() || self.selection.pending() || self.loading.is_some() {
            return;
        }
        if !self.runner_destination()
            && self.model_picker().is_none()
            && !self.catalog.has_models()
            && let Some(key) = self.selection.preferred(&self.draft)
            && let Some(query) = Catalog::preferred_directory(&self.client, self.cwd(), key, cx)
        {
            self.request_models(query, true, cx);
        } else {
            self.load_directory(cx);
        }
    }

    fn load_directory(&mut self, cx: &mut Context<Self>) {
        let query = Catalog::directory(&self.client, self.cwd(), cx);
        self.request_models(query, false, cx);
    }

    pub(in crate::launch) fn request_models(
        &mut self,
        query: impl Future<Output = anyhow::Result<Catalog>> + Send + 'static,
        retry_full: bool,
        cx: &mut Context<Self>,
    ) {
        let ready = ModelPreferences::ready(cx);
        self.loading = Some(run(
            cx,
            async move {
                let catalog = query.await?;
                ready.await;
                Ok(catalog)
            },
            move |this, result, cx| {
                this.loading = None;
                if !this.routed() {
                    return;
                }
                match result {
                    Err(_) if retry_full => this.load_directory(cx),
                    Err(e) => this.error = Some(format!("{e:#}")),
                    Ok(catalog) if !catalog.current() => this.catalog.invalidate(),
                    Ok(catalog) => {
                        this.catalog_loaded(catalog, cx);
                        this.load_alternatives(cx);
                    }
                }
                this.merge_commands(cx);
            },
        ));
        cx.notify();
    }

    pub(in crate::launch) fn load_alternatives(&mut self, cx: &mut Context<Self>) {
        let Some(picker) = self.model_picker() else {
            return;
        };
        if !self.catalog.preferred_only()
            || self.loading.is_some()
            || !self.routed()
            || picker.read(cx).kind() != PickerKind::Models
        {
            return;
        }
        let id = picker.entity_id();
        let connection = self.client.connection_id();
        let cwd = self.cwd().map(str::to_owned);
        let query = Catalog::directory(&self.client, self.cwd(), cx);
        let task = run(cx, query, move |this, result, cx| {
            let Some(picker) = this
                .model_picker()
                .filter(|picker| picker.entity_id() == id)
            else {
                return;
            };
            let relevant = this.client.connection_id() == connection
                && this.cwd() == cwd.as_deref()
                && this.routed()
                && this.loading.is_none()
                && this.catalog.current()
                && this.catalog.preferred_only();
            let full = result.ok().filter(Catalog::current);
            picker.update(cx, |picker, cx| {
                picker.finish_discovery(relevant && full.is_none(), cx)
            });
            let Some(full) = full.filter(|_| relevant) else {
                return;
            };
            if this
                .selection
                .model()
                .is_some_and(|m| this.catalog.retains_settings(&full, m))
            {
                this.catalog.refresh(full);
                this.refresh_picker(cx);
            } else {
                this.selection.reset();
                this.catalog_loaded(full, cx);
            }
            this.merge_commands(cx);
        });
        picker.update(cx, |picker, cx| picker.load_alternatives(task, cx));
    }
}
