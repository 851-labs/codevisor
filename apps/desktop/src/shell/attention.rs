use super::{Desk, Shell, tray};
use crate::desk::Announcement;
use desktop_core::ConnectionId;
use gpui::{App, Context, Entity, Window};
use uuid::Uuid;

fn app_active(window: &Window, cx: &mut App) -> bool {
    if window.is_window_active() {
        return true;
    }
    let main = window.window_handle();
    cx.windows().into_iter().any(|other| {
        other != main
            && other
                .update(cx, |_, w, _| w.is_window_active())
                .unwrap_or(false)
    })
}

fn target<'a>(
    machine: &str,
    session: &str,
    expected: Option<ConnectionId>,
    servers: impl Iterator<Item = (&'a str, ConnectionId)>,
) -> Option<usize> {
    if machine.trim().is_empty() || Uuid::try_parse(session).is_err() {
        return None;
    }
    let mut matches = servers
        .enumerate()
        .filter(|(_, (id, _))| id.eq_ignore_ascii_case(machine));
    let (index, (id, connection)) = matches.next()?;
    (id == machine
        && matches.next().is_none()
        && expected.is_none_or(|wanted| wanted == connection))
    .then_some(index)
}

impl Shell {
    fn notice_origin(&self, origin: &Entity<Desk>, cx: &App) -> bool {
        let Some(server) = self.desks.iter().find(|server| &server.desk == origin) else {
            return false;
        };
        let client = origin.read(cx).connected_client();
        !self.resetting
            && (!client.is_relayed()
                || server
                    .device
                    .as_deref()
                    .is_some_and(|device| self.owns_relay(device, &client, cx)))
    }

    pub(super) fn restore_issue(
        &self,
        origin: &Entity<Desk>,
        name: &str,
        message: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        use gpui_component::{
            WindowExt,
            notification::{Notification, NotificationDelivery},
        };
        let Some(visible) = self.current.map(|i| &self.desks[i].desk) else {
            return;
        };
        let owner = origin.read(cx);
        if !self.notice_origin(origin, cx)
            || (visible != origin
                && !visible.read(cx).recognizes_peer(
                    owner.connected_client().connection_id(),
                    origin,
                    cx,
                ))
        {
            return;
        }
        let label = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
        let title = format!("“{}” on {}", label(name), label(&owner.machine().name));
        window.push_notification(
            Notification::warning(message.to_owned())
                .title(title)
                .delivery(NotificationDelivery::InApp),
            cx,
        );
    }

    pub(super) fn harness_notice(
        &mut self,
        origin: &Entity<Desk>,
        notice: &desktop_core::sync::HarnessNotice,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        use gpui_component::{
            WindowExt,
            notification::{Notification, NotificationDelivery},
        };
        if !self.notice_origin(origin, cx)
            || !origin.update(cx, |desk, cx| desk.accept_harness_notice(notice, cx))
        {
            return;
        }
        let mut notification =
            Notification::info(notice.message.clone()).delivery(NotificationDelivery::InApp);
        let machine = origin.read(cx).machine().name.trim();
        if !machine.is_empty() && !machine.contains(char::is_control) {
            notification = notification.title(machine.to_owned());
        }
        window.push_notification(notification, cx);
    }

    pub(super) fn chat_notification(
        &mut self,
        origin: &Entity<Desk>,
        notice: &Announcement,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.resetting
            || tray::active(cx)
            || !self.desks.iter().any(|entry| &entry.desk == origin)
        {
            return;
        }
        let visible = self.current.map(|index| self.desks[index].desk.read(cx));
        let Some(event) =
            origin
                .read(cx)
                .notification_event(notice, visible, window.is_window_active())
        else {
            return;
        };
        let active = app_active(window, cx);
        self.notifications.deliver(
            event,
            self.profile
                .read(cx)
                .preferences
                .settings
                .notification_delivery(),
            active,
        );
    }

    pub(super) fn resume_notification(
        &mut self,
        origin: &Entity<Desk>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(index) = self.current else {
            return;
        };
        let connection = origin.read(cx).connected_client().connection_id();
        let pending = self.desks[index]
            .desk
            .update(cx, |desk, _| desk.take_notification(connection, w));
        if !self.showing_account
            && self.connecting.is_none()
            && self.desks.iter().any(|entry| &entry.desk == origin)
            && let Some(chat) = pending.and_then(|p| p.resolve(origin.read(cx)))
        {
            let machine = origin.read(cx).machine_id().to_owned();
            self.open_session(&machine, &chat, Some(connection), w, cx);
        }
    }

    pub(super) fn open_session(
        &mut self,
        machine: &str,
        session: &str,
        expected: Option<ConnectionId>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if self.resetting {
            return false;
        }
        let Some(index) = target(
            machine,
            session,
            expected,
            self.desks.iter().map(|entry| {
                let desk = entry.desk.read(cx);
                (desk.machine_id(), desk.connected_client().connection_id())
            }),
        ) else {
            return false;
        };
        let server = &self.desks[index];
        let desk = server.desk.clone();
        let client = desk.read(cx).connected_client();
        if client.is_relayed()
            && !server
                .device
                .as_deref()
                .is_some_and(|device| self.owns_relay(device, &client, cx))
        {
            return false;
        }
        let Some(chat) = desk.read(cx).notification_session(session) else {
            let Some(click) = desk.read(cx).offline_notification(session) else {
                return false;
            };
            return !self.showing_account
                && self.connecting.is_none()
                && self.current.is_some_and(|active| {
                    self.desks[active]
                        .desk
                        .update(cx, |host, _| host.defer_notification(click, w))
                });
        };
        let id = chat.id.clone();
        let source = client.connection_id();
        if let Some(host) = self.current.filter(|active| *active != index)
            && self.desks[host].desk.update(cx, |host, cx| {
                host.open_guest_notification(source, &id, w, cx)
            })
        {
            self.select(Some(host), w, cx);
            return true;
        }
        self.select(Some(index), w, cx);
        desk.update(cx, |desk, cx| desk.pick_session(&id, w, cx));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::target;
    use desktop_core::{Client, ConnectionId};

    const CHAT: &str = "44e030bc-7437-4bb5-a656-d7d31411a2dc";

    fn connection() -> ConnectionId {
        Client::worktree(4321, 41, "boot".into())
            .unwrap()
            .connection_id()
    }

    #[test]
    fn returning_from_a_call_requires_the_original_unambiguous_connection() {
        let original = connection();
        let replacement = connection();
        let find = |live: &[(&str, ConnectionId)]| {
            target("host", CHAT, Some(original), live.iter().copied())
        };
        assert_eq!(find(&[("peer", replacement), ("host", original)]), Some(1));
        assert_eq!(find(&[("host", replacement)]), None);
        assert_eq!(find(&[("host", original), ("Host", replacement)]), None);
        assert_eq!(find(&[("peer", original)]), None);
        assert_eq!(find(&[]), None);
    }

    #[test]
    fn a_notification_requires_an_unambiguous_live_machine_and_valid_chat_id() {
        let client = connection();
        let find = |server: &str, chat: &str, live: &[&str]| {
            target(server, chat, None, live.iter().map(|s| (*s, client)))
        };
        assert_eq!(find("host", CHAT, &["peer", "host"]), Some(1));
        for live in [
            &["other", "peer"],
            &["Host", "other"],
            &["host", "Host"],
            &["host", "host"],
        ] {
            assert_eq!(find("host", CHAT, live), None);
        }
        assert_eq!(find(" ", CHAT, &[" "]), None);
        assert_eq!(find("host", "test", &["host"]), None);
    }
}
