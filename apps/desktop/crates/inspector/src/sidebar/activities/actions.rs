use super::{ActivityKey, Inspector, Scope};
use crate::sidebar::Tab;
use desktop_ui::run;
use gpui::{prelude::*, *};
use serde_json::{Value, json};

impl Inspector {
    pub(super) fn confirm(
        &mut self,
        key: ActivityKey,
        url: String,
        title: &'static str,
        win: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.tab != Tab::Info || self.pending.is_some() || self.removing_mirror() {
            return;
        }
        let question = match &key.scope {
            Scope::Chat => "Cancel job?",
            _ => "Stop task?",
        };
        let answer = win.prompt(
            PromptLevel::Warning,
            question,
            None,
            &[
                PromptButton::Cancel("Go Back".into()),
                PromptButton::Other(title.into()),
            ],
            cx,
        );
        self.pending = Some(url.clone());
        cx.spawn(async move |weak, cx| {
            let accepted = matches!(answer.await, Ok(1));
            let _ = weak.update(cx, |this, cx| {
                if !accepted || !this.can_stop(&key) {
                    this.pending = None;
                    cx.notify();
                    return;
                }
                let Some(client) = this.clients.client(&key.scope) else {
                    this.pending = None;
                    return;
                };
                run(
                    cx,
                    async move { client.post::<Value>(&url, &json!({})).await },
                    move |this, result, cx| {
                        this.pending = None;
                        if this.tab != Tab::Info || !this.showing(&key) {
                            return;
                        }
                        this.errors.remove("Action");
                        if let Err(err) = result {
                            this.errors.insert("Action", err.to_string());
                        } else {
                            this.close_activity();
                            for request in ["Tasks", "Commands", "Jobs"] {
                                this.loading.remove(request);
                            }
                            this.load_tasks(cx);
                        }
                    },
                )
                .detach();
            });
        })
        .detach();
    }
}
