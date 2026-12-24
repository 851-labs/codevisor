use super::{Content, Desk, Pane};
use desktop_terminal::{ShellTarget, TerminalPane};
use gpui::{App, Context, Entity};

pub(in crate::desk) fn terminal_key<'a>(pane: &'a Pane, server: &str) -> Option<&'a str> {
    if pane.provider_id != "codevisor"
        || pane.pane_type != "terminal"
        || pane
            .resource_kind
            .as_deref()
            .is_some_and(|kind| kind != "terminal")
        || pane
            .resource_server_id
            .as_deref()
            .is_some_and(|id| id != server)
    {
        return None;
    }
    Some(pane.resource_id.as_deref().unwrap_or(&pane.id)).filter(|key| !key.is_empty())
}

pub(super) struct Mounted {
    view: Entity<TerminalPane>,
    target: ShellTarget,
}

impl Desk {
    pub(super) fn terminal_view(&self, pane: &Pane) -> Option<Entity<TerminalPane>> {
        let key = terminal_key(pane, self.machine_id())?;
        match self.views.get(&pane.id) {
            Some(Content::Terminal(current, view)) if current == key => Some(view.clone()),
            _ => None,
        }
    }

    pub(super) fn mounted_shell(&self, pane: &Pane, cx: &App) -> Option<Mounted> {
        let view = self.terminal_view(pane)?;
        let target = view.read(cx).shell_target()?;
        Some(Mounted { view, target })
    }

    pub(super) fn close_terminal(
        &self,
        pane: &Pane,
        captured: Option<Mounted>,
        restored: Option<ShellTarget>,
        cx: &mut Context<Self>,
    ) {
        let Some(key) = terminal_key(pane, self.machine_id()) else {
            return;
        };
        if self
            .nav
            .panes
            .iter()
            .any(|other| other.id != pane.id && terminal_key(other, self.machine_id()) == Some(key))
        {
            return;
        }
        let job = match captured {
            Some(Mounted { view, target }) => {
                Some(view.update(cx, |term, _| term.finish_close(target)))
            }
            None if restored.is_none() => self
                .terminal_view(pane)
                .map(|view| view.update(cx, |term, _| term.will_delete())),
            None => None,
        };
        let runner = self.client.is_runner();
        let key = key.to_owned();
        let client = self.client.clone();
        desktop_ui::run(
            cx,
            async move {
                if let Some(job) = job {
                    return job.await?;
                }
                let target = if runner {
                    ShellTarget::lookup(client, key).await?
                } else {
                    restored
                };
                if let Some(target) = target {
                    target.close().await?;
                }
                Ok(())
            },
            |desk, result, _| {
                if let Err(error) = result {
                    desk.notice = Some(format!("{error:#}"));
                }
            },
        )
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn terminal_cleanup_targets_only_the_owned_shell() {
        let mut pane: Pane = serde_json::from_value(json!({
            "id":"p","workspaceId":"ws","title":"Terminal","providerId":"codevisor",
            "paneType":"terminal","revision":1,"createdAt":""
        }))
        .unwrap();
        assert_eq!(terminal_key(&pane, "host"), Some("p"));
        pane.resource_id = Some("shell".into());
        pane.resource_kind = Some("terminal".into());
        pane.resource_server_id = Some("host".into());
        assert_eq!(terminal_key(&pane, "host"), Some("shell"));
        assert_eq!(terminal_key(&pane, "guest"), None);
        pane.resource_kind = Some("session".into());
        assert_eq!(terminal_key(&pane, "host"), None);
        pane.resource_kind = None;
        pane.provider_id = "plugin:other".into();
        assert_eq!(terminal_key(&pane, "host"), None);
        pane.provider_id = "codevisor".into();
        pane.pane_type = "chat".into();
        assert_eq!(terminal_key(&pane, "host"), None);
    }
}
