use crate::{
    MachinesPane, Page, invite::Invite, machine::ServerInfo, operation::failure, sandbox::Sandbox,
    sandbox_api::Source,
};
use chrono::Utc;
use gpui::{ClipboardItem, Context};
use std::time::Duration;

const PRESENCE: Duration = Duration::from_secs(10);
const SETUP: Duration = Duration::from_secs(2);
const PAUSE_UNCONFIRMED: &str =
    "The provider hasn’t confirmed the pause. Check the status before trying again.";

impl MachinesPane {
    pub fn show_connected_machine(&mut self, cx: &mut Context<Self>) {
        if self.sandboxes
            || self.api.server.is_runner()
            || self.write.is_some()
            || self.confirmation.is_some()
            || matches!(self.page, Page::KeyReview(_))
        {
            return;
        }
        if let Some(current) = self.data.current() {
            self.open_machine(current.id.clone(), cx);
        } else {
            self.open_current = true;
            if self.read.is_none() {
                self.load_data(cx);
            }
        }
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        if self.write.is_some() || self.confirmation.is_some() {
            return;
        }
        match &self.page {
            Page::Main | Page::Roles | Page::Added(_) => self.load_data(cx),
            Page::Machine(id) if self.data.machine(id).is_some_and(|m| m.is_current) => {
                self.local_status(cx)
            }
            Page::Machine(_) => self.load_data(cx),
            Page::Sandbox { id, expanded, .. } => self.sandbox_status(id.clone(), *expanded, cx),
            Page::Editor(_) | Page::Invite(_) | Page::Vendors | Page::KeyReview(_) => return,
        }
        cx.notify();
    }

    fn load_data(&mut self, cx: &mut Context<Self>) {
        let api = self.api.clone();
        let sandboxes = self.sandboxes;
        let check_network = !sandboxes && self.lan.as_ref().is_some_and(|lan| lan.enabled);
        self.read = Some(desktop_ui::run(
            cx,
            async move {
                let (data, denied) = tokio::join!(api.load(sandboxes), async {
                    if check_network {
                        api.network_denied().await
                    } else {
                        None
                    }
                });
                Ok((data?, denied))
            },
            |pane, result, cx| {
                pane.read = None;
                match result {
                    Ok((mut data, denied)) => {
                        if let Some(denied) = denied
                            && let Some(lan) = &mut pane.lan
                            && lan.enabled
                        {
                            lan.denied = denied;
                        }
                        pane.reconcile_sandboxes(&mut data.sandboxes);
                        data.hosts = std::mem::take(&mut pane.data.hosts);
                        pane.data = data;
                        pane.loaded = true;
                        pane.read_error = None;
                        if pane.suspend_if_key_changed(cx) {
                            return;
                        }
                        if let Some(archive) = pane.open_archive.take() {
                            pane.resolve_archive(archive, cx);
                        } else if std::mem::take(&mut pane.open_current) {
                            if let Some(current) = pane.data.current() {
                                pane.open_machine(current.id.clone(), cx);
                            } else {
                                pane.error = Some("The connected machine isn’t listed.".into());
                            }
                        }
                    }
                    Err(error) => {
                        pane.read_error = Some(failure(&error, "Couldn’t load settings."))
                    }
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
        self.read =
            Some(desktop_ui::run(
                cx,
                async move {
                    Ok(tokio::join!(
                        api.local_detail(linux),
                        api.server.get::<ServerInfo>("/v1/info")
                    ))
                },
                |pane, result, cx| {
                    pane.read = None;
                    match result {
                        Ok((detail, info)) => {
                            if let Ok(info) = info {
                                if pane.data.current().is_none_or(|m| m.id != info.id)
                                    || pane.data.info.as_ref().is_some_and(|old| {
                                        old.cloud_device_id != info.cloud_device_id
                                    })
                                {
                                    pane.home(cx);
                                    pane.message = Some("The connected machine changed.".into());
                                    return;
                                }
                                pane.data.info = Some(info);
                            }
                            pane.detail = detail;
                            pane.read_error = None;
                        }
                        Err(_) => pane.read_error = Some("Couldn’t check the machine.".into()),
                    }
                },
            ));
    }

    fn sandbox_status(&mut self, id: String, expanded: bool, cx: &mut Context<Self>) {
        let api = self.api.clone();
        let Some(source) = self.data.sandbox(&id).map(|s| s.source) else {
            return;
        };
        self.read = Some(desktop_ui::run(
            cx,
            async move {
                let (sandbox, log) = source.details(&api, &id, expanded).await?;
                let presence =
                    if source == Source::Cloud && sandbox.runner.is_some() && sandbox.active() {
                        Some(api.session()?.machines().await)
                    } else {
                        None
                    };
                Ok((sandbox, log, presence))
            },
            |pane, result, cx| {
                pane.read = None;
                match result {
                    Ok((mut sandbox, lines, presence)) => {
                        if let Page::Sandbox { log, .. } = &mut pane.page {
                            *log = lines;
                        }
                        if let Some(previous) =
                            pane.data.sandboxes.iter_mut().find(|s| s.id == sandbox.id)
                        {
                            if !sandbox.reconcile(previous, Utc::now()) {
                                pane.error = Some(PAUSE_UNCONFIRMED.into());
                            }
                            *previous = sandbox;
                        }
                        pane.read_error = match presence {
                            Some(Ok(presence)) => {
                                pane.data.presence = presence;
                                (!pane.data.cloud_connected())
                                    .then(|| "Couldn’t verify this sandbox’s Cloud account.".into())
                            }
                            Some(Err(_)) => {
                                Some("Couldn’t refresh the runner’s connection.".into())
                            }
                            None => None,
                        };
                    }
                    Err(error)
                        if error
                            .downcast_ref::<desktop_core::ServerError>()
                            .is_some_and(|e| e.status == reqwest::StatusCode::NOT_FOUND) =>
                    {
                        if let Page::Sandbox { id, .. } = &pane.page {
                            pane.data.sandboxes.retain(|s| &s.id != id);
                        }
                        pane.home(cx);
                        pane.message = Some("This sandbox is no longer available.".into());
                    }
                    Err(error) => {
                        pane.read_error = Some(failure(&error, "Couldn’t load sandbox details."))
                    }
                }
            },
        ));
    }

    fn reconcile_sandboxes(&mut self, current: &mut [Sandbox]) {
        let now = Utc::now();
        for previous in self.data.sandboxes.iter().filter(|s| s.transitioning()) {
            if let Some(sandbox) = current.iter_mut().find(|s| s.id == previous.id)
                && !sandbox.reconcile(previous, now)
            {
                self.error = Some(PAUSE_UNCONFIRMED.into());
            }
        }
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
        self.resume_polling(cx);
    }

    pub(super) fn resume_polling(&mut self, cx: &mut Context<Self>) {
        if self.polling.is_some() {
            self.update_polling(true, cx);
        }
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
            let api = self.api.clone();
            let cloud = self.data.cloud_connected();
            self.read = Some(desktop_ui::run(
                cx,
                async move { api.list(cloud).await },
                |pane, result, _| {
                    pane.read = None;
                    match result {
                        Ok(update) => {
                            let (mut list, warning) = update.apply(&pane.data.sandboxes);
                            pane.reconcile_sandboxes(&mut list);
                            pane.data.sandboxes = list;
                            pane.read_error = warning;
                        }
                        Err(e) => {
                            pane.read_error = Some(failure(&e, "Couldn’t refresh sandboxes."))
                        }
                    }
                },
            ));
        } else {
            self.refresh(cx);
        }
    }

    pub(super) fn show_invite(&mut self, invite: Invite, cx: &mut Context<Self>) {
        self.show(Page::Invite(invite), cx);
        self.tick_seconds(cx);
    }

    pub(super) fn tick_seconds(&mut self, cx: &mut Context<Self>) {
        self.ticker = Some(cx.spawn(async move |weak, cx| {
            loop {
                cx.background_executor().timer(Duration::from_secs(1)).await;
                let updated = weak.update(cx, |pane, cx| {
                    if let Page::Invite(invite) = &pane.page
                        && invite.remaining(Utc::now()).is_none()
                    {
                        pane.home(cx);
                        pane.message = Some("The one-time invite expired.".into());
                    }
                    cx.notify();
                });
                if updated.is_err() {
                    return;
                }
            }
        }));
    }

    pub(super) fn copy_invite(&mut self, cx: &mut Context<Self>) {
        if let Page::Invite(invite) = &self.page
            && invite.remaining(Utc::now()).is_some()
        {
            cx.write_to_clipboard(ClipboardItem::new_string(invite.code.raw.clone()));
            self.message = Some("Invite copied.".into());
            cx.notify();
        }
    }
}
