use super::{ActivityKey, Inspector, Scope};
use crate::{sidebar::Tab, widgets::tool};
use desktop_ui::run;
use gpui::{prelude::*, *};
use gpui_kit_assets::IconName as I;
use serde_json::{Value, json};

impl Inspector {
    pub(in crate::sidebar) fn remove(
        &self,
        url: String,
        title: &'static str,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        tool(url.clone(), I::Trash, title, cx).on_click(
            cx.listener(move |this, _, win, cx| this.confirm(None, url.clone(), title, win, cx)),
        )
    }

    pub(super) fn confirm(
        &mut self,
        key: Option<ActivityKey>,
        url: String,
        title: &'static str,
        win: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.tab != Tab::Info || self.pending.is_some() {
            return;
        }
        let delete = key.is_none();
        let (question, action) = match key.as_ref().map(|key| &key.scope) {
            None => (title, "Remove"),
            Some(Scope::Chat) => ("Cancel job?", title),
            Some(_) => ("Stop task?", title),
        };
        let answer = win.prompt(
            PromptLevel::Warning,
            question,
            None,
            &[
                PromptButton::Cancel("Go Back".into()),
                PromptButton::Other(action.into()),
            ],
            cx,
        );
        self.pending = Some(url.clone());
        cx.spawn(async move |weak, cx| {
            let accepted = matches!(answer.await, Ok(1));
            let _ = weak.update(cx, |this, cx| {
                if !accepted
                    || this.tab != Tab::Info
                    || key.as_ref().is_some_and(|k| !this.can_stop(k))
                {
                    this.pending = None;
                    cx.notify();
                    return;
                }
                let scope = key.as_ref().map(|k| &k.scope).unwrap_or(&Scope::Workspace);
                let Some(client) = this.clients.client(scope) else {
                    this.pending = None;
                    return;
                };
                run(
                    cx,
                    async move {
                        if delete {
                            client.delete::<Value>(&url).await
                        } else {
                            client.post::<Value>(&url, &json!({})).await
                        }
                    },
                    move |this, result, cx| {
                        this.pending = None;
                        if this.tab != Tab::Info || key.as_ref().is_some_and(|k| !this.showing(k)) {
                            return;
                        }
                        this.errors.remove("Action");
                        if let Err(err) = result {
                            this.errors.insert("Action", err.to_string());
                        } else {
                            this.close_activity();
                            if delete {
                                this.loading.remove("Mirrors");
                                this.load_changes(cx);
                            } else {
                                for request in ["Tasks", "Commands", "Jobs"] {
                                    this.loading.remove(request);
                                }
                                this.load_tasks(cx);
                            }
                        }
                    },
                )
                .detach();
            });
        })
        .detach();
    }
}
