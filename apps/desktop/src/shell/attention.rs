use super::{Desk, Shell, tray};
use crate::desk::Announcement;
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
    servers: impl Iterator<Item = &'a str>,
) -> Option<usize> {
    if machine.trim().is_empty() || Uuid::try_parse(session).is_err() {
        return None;
    }
    let mut matches = servers
        .enumerate()
        .filter(|(_, id)| id.eq_ignore_ascii_case(machine));
    let (index, id) = matches.next()?;
    (id == machine && matches.next().is_none()).then_some(index)
}

impl Shell {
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
        let Some(server) = self.desks.iter().find(|server| &server.desk == origin) else {
            return;
        };
        let client = origin.read(cx).connected_client();
        if self.resetting
            || (client.is_relayed()
                && !server
                    .device
                    .as_deref()
                    .is_some_and(|device| self.owns_relay(device, &client, cx)))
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

    pub(super) fn open_session(
        &mut self,
        machine: &str,
        session: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if self.resetting {
            return false;
        }
        let Some(index) = target(
            machine,
            session,
            self.desks
                .iter()
                .map(|entry| entry.desk.read(cx).machine_id()),
        ) else {
            return false;
        };
        let desk = self.desks[index].desk.clone();
        let Some(chat) = desk.read(cx).notification_session(session) else {
            return false;
        };
        let id = chat.id.clone();
        let source = desk.read(cx).connected_client().connection_id();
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

    const CHAT: &str = "44e030bc-7437-4bb5-a656-d7d31411a2dc";

    #[test]
    fn a_notification_requires_an_unambiguous_live_machine_and_valid_chat_id() {
        let find =
            |server: &str, chat: &str, live: &[&str]| target(server, chat, live.iter().copied());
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
