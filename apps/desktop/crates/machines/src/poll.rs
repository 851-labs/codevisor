use crate::{MachinesPane, Page, machine::Invite, operation::failure};
use chrono::Utc;
use gpui::{ClipboardItem, Context};
use std::time::Duration;

const PRESENCE: Duration = Duration::from_secs(10);
const SETUP: Duration = Duration::from_secs(2);

impl MachinesPane {
    /// Reload the visible data without discarding a form or a confirmation.
    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        if self.write.is_some() || self.confirmation.is_some() {
            return;
        }
        match &self.page {
            Page::Main | Page::Roles => self.load_data(cx),
            Page::Machine(id) if self.data.machine(id).is_some_and(|m| m.is_current) => {
                self.local_status(cx)
            }
            Page::Machine(_) => self.load_data(cx),
            Page::Sandbox { id, expanded, .. } => self.sandbox_status(id.clone(), *expanded, cx),
            Page::Editor(_) | Page::Invite(_) | Page::Vendors => return,
        }
        cx.notify();
    }

    fn load_data(&mut self, cx: &mut Context<Self>) {
        let api = self.api.clone();
        let sandboxes = self.sandboxes;
        self.read = Some(desktop_ui::run(
            cx,
            async move { api.load(sandboxes).await },
            |pane, result, _| {
                pane.read = None;
                match result {
                    Ok(data) => {
                        pane.data = data;
                        pane.loaded = true;
                        pane.error = None;
                    }
                    Err(error) => pane.error = Some(failure(&error, "Couldn’t load settings.")),
                }
            },
        ));
    }

    fn local_status(&mut self, cx: &mut Context<Self>) {
        let linux = self
            .data
            .info
            .as_ref()
            .is_some_and(|i| i.platform == "linux");
        let api = self.api.clone();
        self.read = Some(desktop_ui::run(
            cx,
            async move { Ok(api.local_detail(linux).await) },
            |pane, result, _| {
                pane.read = None;
                match result {
                    Ok(detail) => pane.detail = detail,
                    Err(_) => pane.error = Some("Couldn’t check the machine.".into()),
                }
            },
        ));
    }

    fn sandbox_status(&mut self, id: String, expanded: bool, cx: &mut Context<Self>) {
        let api = self.api.clone();
        self.read = Some(desktop_ui::run(
            cx,
            async move { api.details(&id, expanded).await },
            |pane, result, _| {
                pane.read = None;
                match result {
                    Ok((sandbox, lines)) => {
                        if let Page::Sandbox { log, .. } = &mut pane.page {
                            *log = lines;
                        }
                        if let Some(previous) =
                            pane.data.sandboxes.iter_mut().find(|s| s.id == sandbox.id)
                        {
                            *previous = sandbox;
                        }
                        pane.error = None;
                    }
                    Err(error) => {
                        pane.error = Some(failure(&error, "Couldn’t load sandbox details."))
                    }
                }
            },
        ));
    }

    pub(super) fn toggle_log(&mut self, cx: &mut Context<Self>) {
        if let Page::Sandbox { expanded, log, .. } = &mut self.page {
            *expanded = !*expanded;
            *log = None;
            self.refresh(cx);
        }
    }

    pub(super) fn open_machine(&mut self, id: String, cx: &mut Context<Self>) {
        self.show(Page::Machine(id), cx);
        self.refresh(cx);
    }

    pub(super) fn open_sandbox(&mut self, id: String, cx: &mut Context<Self>) {
        self.show(
            Page::Sandbox {
                id,
                expanded: false,
                log: None,
            },
            cx,
        );
        self.refresh(cx);
    }

    pub(super) fn update_polling(&mut self, active: bool, cx: &mut Context<Self>) {
        self.polling = active.then(|| {
            cx.spawn(async move |weak, cx| {
                while let Ok(delay) = weak.read_with(cx, |pane, _| pane.interval()) {
                    cx.background_executor().timer(delay).await;
                    if weak.update(cx, |pane, cx| pane.poll(cx)).is_err() {
                        return;
                    }
                }
            })
        });
    }

    fn interval(&self) -> Duration {
        let busy = match &self.page {
            Page::Main => self.data.sandboxes.iter().any(|s| s.transitioning()),
            Page::Machine(_) => self.detail.desktop.as_ref().is_some_and(|d| d.busy()),
            Page::Sandbox { id, .. } => self.data.sandbox(id).is_some_and(|s| s.transitioning()),
            _ => false,
        };
        if busy { SETUP } else { PRESENCE }
    }

    fn poll(&mut self, cx: &mut Context<Self>) {
        if self.read.is_some() || self.write.is_some() || self.confirmation.is_some() {
            return;
        }
        if matches!(self.page, Page::Main) && self.sandboxes && self.loaded {
            // Availability probes can contact providers. Only poll live instances.
            let api = self.api.clone();
            self.read = Some(desktop_ui::run(
                cx,
                async move { api.list().await },
                |pane, result, _| {
                    pane.read = None;
                    match result {
                        Ok(list) => {
                            pane.data.sandboxes = list;
                            pane.error = None;
                        }
                        Err(e) => pane.error = Some(failure(&e, "Couldn’t refresh sandboxes.")),
                    }
                },
            ));
        } else {
            self.refresh(cx);
        }
    }

    pub(super) fn show_invite(&mut self, invite: Invite, cx: &mut Context<Self>) {
        let duration = (invite.expires_at - Utc::now())
            .to_std()
            .unwrap_or_default();
        self.show(Page::Invite(invite), cx);
        self.expiry = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(duration).await;
            let _ = weak.update(cx, |pane, cx| {
                pane.home(cx);
                pane.message = Some("The one-time invite expired.".into());
            });
        }));
    }

    pub(super) fn copy_invite(&mut self, cx: &mut Context<Self>) {
        if let Page::Invite(invite) = &self.page
            && invite.expires_at > Utc::now()
        {
            cx.write_to_clipboard(ClipboardItem::new_string(invite.code.clone()));
            self.message = Some("Invite copied.".into());
            cx.notify();
        }
    }
}
